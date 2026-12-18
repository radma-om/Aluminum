/* الموارد البشرية — المرحلة 4 (3.78.0): commission policies with versions. The example of the task file:
   sales 2,000.000 before VAT, cost 1,300.000, profit 700.000, 5% → 100.000 on sales, 35.000 on profit, split 60:40 →
   21.000 and 14.000. Once per event, a new rate never touches what was counted, a missing cost waits, a
   cancellation after approval becomes a reversal, approvals by another manager. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const staff = require('../src/staff');
const inc = require('../src/hr-incentives');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };
const month = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7);

async function start(t, { cutover = true } = {}) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    // 3.82.1 (HR-F07): the policies are calculated only from a cutover month approved by two managers
    if (cutover) { inc.proposeCutover(db, '2020-01', BOSS); inc.approveCutover(db, OTHER); }
    const salem = staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'] });
    const huda = staff.create(db, { username: 'huda', display_name: 'هدى', password: 'pass-12345', permissions: ['quotes'] });
    // A product bought at 1,300.000, sold here at 2,000.000 before VAT
    const product = db.prepare("SELECT * FROM products WHERE active = 1 AND COALESCE(pricing_mode, '') <> 'lme' LIMIT 1").get();
    db.prepare('UPDATE products SET purchase_price = 1300 WHERE id = ?').run(product.id);
    // An invoice of Salem's quote, half paid today → it counts this month
    const sale = async () => {
        const q = saveQuote(db, { customer_name: 'خالد', customer_phone: '96891234567', source: 'staff',
            priced: { items: [{ product_id: product.id, name: product.name, unit: product.unit, quantity: 1, unit_price: 2000, line_total: 2000 }], subtotal: 2000, vat_percent: 5, vat: 100, total: 2100 },
            details: { staff_quote: true, created_by: 'سالم', created_by_id: salem.id } });
        const inv = (await call('POST', `/api/admin/quotes/${q.id}/invoice`, { deposit: { amount: 1050, method: 'cash' } })).body;
        assert.ok(inv.id, JSON.stringify(inv));
        return inv;
    };
    return { db, call, salem, huda, product, sale };
}

const policy = (extra) => ({ name: 'عمولة', kind: 'sales', basis: 'sales_net', rate_percent: 5, user_ids: [], roles: ['staff'], effective_from: month, ...extra });

test('pure parts: the split adds up exactly (60:40 and a rounding baisa); tiers marginal and whole', () => {
    assert.deepEqual(inc.distribute(35000, [{ user_id: 1, percent: 60 }, { user_id: 2, percent: 40 }]).map((s) => s.amount_bz), [21000, 14000]);
    const odd = inc.distribute(10001, [{ user_id: 1, percent: 50 }, { user_id: 2, percent: 50 }]);
    assert.equal(odd.reduce((s, x) => s + x.amount_bz, 0), 10001);
    assert.deepEqual(odd.map((s) => s.amount_bz), [5001, 5000], 'the baisa to the first written on a tie');
    const thirds = inc.distribute(100000, [{ user_id: 1, percent: 33.33 }, { user_id: 2, percent: 33.33 }, { user_id: 3, percent: 33.34 }]);
    assert.equal(thirds.reduce((s, x) => s + x.amount_bz, 0), 100000);
    // Over a target of 7,000: 8,000 → 1,000 over at 2.5% = 25 (as «المكافآت» today)
    assert.equal(inc.tiered(8000000, { threshold_bz: 7000000, rate_percent: 2.5 }), 25000);
    const tiers = JSON.stringify([{ from_bz: 0, percent: 2 }, { from_bz: 1000000, percent: 4 }]);
    assert.equal(inc.tiered(9500000, { threshold_bz: 7000000, tiers_json: tiers, tier_mode: 'marginal' }), 20000 + 60000, '1000×2% + 1500×4%');
    assert.equal(inc.tiered(9500000, { threshold_bz: 7000000, tiers_json: tiers, tier_mode: 'whole' }), 100000, '2500×4%');
});

test('the task\'s example: 100.000 on sales, 35.000 on profit, 21.000 + 14.000 split; once per event', async (t) => {
    const { db, call, salem, huda, sale } = await start(t);
    const inv = await sale();
    // Policies: drafts until another manager approves them
    let r = await call('POST', '/api/admin/hr/incentives/policies', policy({ name: 'عمولة المبيعات 5%', user_ids: [salem.id], roles: [] }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const salesV = r.body.policies[0].versions[0];
    assert.equal(salesV.status, 'draft');
    r = await call('POST', '/api/admin/hr/incentives/policies', policy({ name: 'عمولة الربح 5% لفريق', basis: 'gross_profit', user_ids: [salem.id], roles: [],
        split: [{ user_id: salem.id, percent: 60 }, { user_id: huda.id, percent: 40 }] }));
    const profitV = r.body.policies[0].versions[0];
    assert.equal((await call('POST', `/api/admin/hr/incentives/versions/${salesV.id}/approve`)).status, 403, 'its author does not approve it');
    // Nothing is counted from drafts
    assert.equal((await call('POST', '/api/admin/hr/incentives/calculate', { month })).body.result.added, 0);
    inc.versionAction(db, salesV.id, 'approve', OTHER);
    inc.versionAction(db, profitV.id, 'approve', OTHER);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const txns = r.body.transactions;
    const salesT = txns.find((x) => x.detail.basis === 'sales_net');
    assert.equal(salesT.amount, 100);
    assert.equal(salesT.basis, 2000);
    assert.equal(salesT.user_name, 'سالم');
    assert.equal(salesT.detail.invoice, inv.number);
    const profit = txns.filter((x) => x.detail.basis === 'gross_profit').sort((a, b) => b.amount - a.amount);
    assert.deepEqual(profit.map((x) => [x.user_name, x.amount]), [['سالم', 21], ['هدى', 14]]);
    assert.equal(profit[0].basis, 700);
    // Again: nothing new
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.deepEqual(r.body.result, { added: 0, updated: 0, pending_cost: 0, reversals: 0, voided: 0, conflicts: 0 });
    assert.equal(r.body.transactions.length, 3);
});

test('approval by another manager; a new rate never changes what was counted; a cancellation becomes a reversal', async (t) => {
    const { db, call, salem, sale } = await start(t);
    const inv = await sale();
    const id = (await call('POST', '/api/admin/hr/incentives/policies', policy({ user_ids: [salem.id], roles: [] }))).body.id;
    inc.versionAction(db, db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ?').get(id).id, 'approve', OTHER);
    const txns = (await call('POST', '/api/admin/hr/incentives/calculate', { month })).body.transactions;
    assert.equal((await call('POST', '/api/admin/hr/incentives/transactions/approve', { ids: txns.map((x) => x.id) })).status, 403, 'the one who calculated does not approve');
    assert.equal(inc.approveTxns(db, txns.map((x) => x.id), OTHER), 1);
    // A new version at 10% from this month: the counted invoice keeps its 5%
    await call('POST', `/api/admin/hr/incentives/policies/${id}/versions`, policy({ rate_percent: 10, user_ids: [salem.id], roles: [] }));
    const v2 = db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ? AND version = 2').get(id).id;
    assert.throws(() => inc.versionAction(db, v2, 'approve', OTHER), /يتداخل/, 'two versions for the same month');
    inc.versionAction(db, db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ? AND version = 1').get(id).id, 'retire', OTHER);
    inc.versionAction(db, v2, 'approve', OTHER);
    let r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.transactions.filter((x) => !x.is_reversal)[0].amount, 100, 'still 5% — not recalculated');
    // The invoice cancelled after approval: a reversal waiting for approval, the original kept
    const pay = require('../src/invoices').get(db, inv.id).payments[0];
    assert.equal((await call('DELETE', `/api/admin/invoices/${inv.id}/payments/${pay.id}`)).status, 200);
    assert.equal((await call('POST', `/api/admin/invoices/${inv.id}/cancel`, { reason: 'إلغاء' })).status, 200);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.result.reversals, 1);
    const rev = r.body.transactions.find((x) => x.is_reversal);
    assert.equal(rev.amount, -100);
    assert.equal(rev.status, 'calculated');
    assert.equal(r.body.transactions.find((x) => !x.is_reversal).status, 'approved', 'never edited');
    inc.approveTxns(db, [rev.id], OTHER);
    const net = inc.transactions(db, { period: month }).filter((x) => x.status === 'approved').reduce((s, x) => s + x.amount_bz, 0);
    assert.equal(net, 0);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.result.reversals, 0, 'reversed once');
});

test('a missing cost is never zero: the profit commission waits, then follows the cost once recorded', async (t) => {
    const { db, call, salem, product, sale } = await start(t);
    db.prepare('UPDATE products SET purchase_price = 0 WHERE id = ?').run(product.id);
    await sale();
    const id = (await call('POST', '/api/admin/hr/incentives/policies', policy({ basis: 'gross_profit', user_ids: [salem.id], roles: [] }))).body.id;
    inc.versionAction(db, db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ?').get(id).id, 'approve', OTHER);
    let r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    const t1 = r.body.transactions[0];
    assert.equal(t1.status, 'pending_cost');
    assert.equal(t1.amount, 0);
    assert.throws(() => inc.approveTxns(db, [t1.id], OTHER), /بانتظار التكلفة/);
    db.prepare('UPDATE products SET purchase_price = 1300 WHERE id = ?').run(product.id);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.result.updated, 1);
    assert.equal(r.body.transactions[0].status, 'calculated');
    assert.equal(r.body.transactions[0].amount, 35);
});

test('importing the current plans makes drafts only; a cap; managers only', async (t) => {
    // Before the cutover: the legacy screen still sets the plan
    const { db, call, salem } = await start(t, { cutover: false });
    require('../src/bonuses').setPlan(db, salem.id, { target: 7000, percent: 2.5 });
    staff.create(db, { username: 'clerk', display_name: 'موظفة', password: 'pass-12345', permissions: ['hr', 'hr_violations'] });
    const clerk = (await call('POST', '/api/auth/login', { username: 'clerk', password: 'pass-12345' }, '')).body.token;
    assert.equal((await call('GET', '/api/admin/hr/incentives/policies', null, clerk)).status, 403, 'managers only');
    let r = await call('POST', '/api/admin/hr/incentives/import', { effective_from: month });
    assert.equal(r.body.made, 1);
    const v = r.body.policies[0].versions[0];
    assert.equal(v.status, 'draft', 'never active by itself');
    assert.equal(v.basis, 'monthly_sales');
    assert.equal(v.threshold, 7000);
    assert.equal(v.rate_percent, 2.5);
    assert.equal((await call('POST', '/api/admin/hr/incentives/import', { effective_from: month })).body.made, 0, 'once');
    // Validation
    assert.equal((await call('POST', '/api/admin/hr/incentives/policies', policy({ rate_percent: 120 }))).status, 400);
    assert.equal((await call('POST', '/api/admin/hr/incentives/policies', policy({ roles: [], user_ids: [] }))).status, 400, 'who it applies to');
    assert.equal((await call('POST', '/api/admin/hr/incentives/policies', policy({ split: [{ user_id: salem.id, percent: 70 }] }))).status, 400, 'a split adds up to 100%');
});

test('backup: the commission sheets go out and come back', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const src = openDatabase(':memory:');
    inc.ensureTables(src);
    const u = staff.create(src, { username: 'aaa', display_name: 'أ', password: 'pass-12345', permissions: ['quotes'] });
    inc.createPolicy(src, policy({ user_ids: [u.id], roles: [] }), BOSS);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, await exportWorkbook(src));
    assert.equal(counts.hr_incentive_policies, 1);
    assert.equal(counts.hr_incentive_versions, 1);
});

test('Codex #267: a monthly commission follows its sources after approval; void comes back; the recalculating manager is recorded', async (t) => {
    const { db, call, salem, sale } = await start(t);
    const inv = await sale();
    // 1) Monthly sales over a target of 0 at 5%: 2,000 → 100, approved; the invoice cancelled → an adjustment of −100
    const mId = (await call('POST', '/api/admin/hr/incentives/policies', policy({ basis: 'monthly_sales', user_ids: [salem.id], roles: [] }))).body.id;
    inc.versionAction(db, db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ?').get(mId).id, 'approve', OTHER);
    let r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    const monthly = r.body.transactions.find((x) => x.event_key === `month:${month}`);
    assert.equal(monthly.amount, 100);
    inc.approveTxns(db, [monthly.id], OTHER);
    const pay = require('../src/invoices').get(db, inv.id).payments[0];
    await call('DELETE', `/api/admin/invoices/${inv.id}/payments/${pay.id}`);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    const adj = r.body.transactions.find((x) => x.event_key === `month:${month}` && x.is_reversal);
    assert.ok(adj, 'an adjustment');
    assert.equal(adj.amount, -100);
    assert.equal(r.body.transactions.find((x) => x.id === monthly.id).status, 'approved', 'the original never edited');
    // 2) The invoice paid again before the adjustment is approved: the adjustment is no longer needed
    await call('POST', `/api/admin/invoices/${inv.id}/payments`, { amount: 1050, method: 'cash' });
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.transactions.find((x) => x.id === adj.id).status, 'void');
    // 3) A void sales transaction comes back when the invoice qualifies again
    const sId = (await call('POST', '/api/admin/hr/incentives/policies', policy({ user_ids: [salem.id], roles: [] }))).body.id;
    inc.versionAction(db, db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ?').get(sId).id, 'approve', OTHER);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    const sale1 = r.body.transactions.find((x) => x.policy_id === sId);
    assert.equal(sale1.status, 'calculated');
    const pay2 = require('../src/invoices').get(db, inv.id).payments[0];
    await call('DELETE', `/api/admin/invoices/${inv.id}/payments/${pay2.id}`);
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.transactions.find((x) => x.id === sale1.id).status, 'void');
    await call('POST', `/api/admin/invoices/${inv.id}/payments`, { amount: 1050, method: 'cash' });
    r = await call('POST', '/api/admin/hr/incentives/calculate', { month });
    assert.equal(r.body.transactions.find((x) => x.id === sale1.id).status, 'calculated', 'eligible again');
    assert.equal(r.body.transactions.filter((x) => x.policy_id === sId).length, 1, 'still once per event');
    // 4) Another manager recalculates a changed amount: they are recorded, and do not approve it themselves
    db.prepare('UPDATE invoices SET subtotal = 1000 WHERE id = ?').run(inv.id);
    const res = inc.calculate(db, month, OTHER);
    assert.ok(res.updated >= 1);
    const changed = inc.transactions(db, { period: month }).find((x) => x.id === sale1.id);
    assert.equal(changed.amount, 50);
    assert.equal(changed.calculated_by_id, OTHER.id);
    assert.throws(() => inc.approveTxns(db, [sale1.id], OTHER), /غير الذي احتسبها/);
    assert.equal(inc.approveTxns(db, [sale1.id], BOSS), 1, 'the other manager approves');
});
