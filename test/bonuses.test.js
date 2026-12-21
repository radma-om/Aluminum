/* Monthly commissions: sales staff over their target (without installation and delivery);
   technicians a % of the installation they completed */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const staff = require('../src/staff');
const invoices = require('../src/invoices');
const workorders = require('../src/workorders');
const bonuses = require('../src/bonuses');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const month = bonuses.thisMonth();
const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);

/* A quote of goods + installation + delivery, priced by `owner`, invoiced today */
function sale(db, owner, goods, install = 0, delivery = 0, paid = 0.5) {
    const items = [{ name: 'شرائح', unit: 'm2', quantity: 1, unit_price: goods, line_total: goods, part: 'slats' }];
    if (install) items.push({ name: 'التركيب', type: 'السيب', unit: 'service', quantity: 1, unit_price: install, line_total: install, part: 'installation' });
    if (delivery) items.push({ name: 'التوصيل', type: 'السيب', unit: 'service', quantity: 1, unit_price: delivery, line_total: delivery, part: 'delivery' });
    const total = goods + install + delivery;
    const q = saveQuote(db, { customer_name: 'عميل', customer_phone: '9689' + Math.floor(1e7 + Math.random() * 8e7), source: 'staff',
        priced: { items, subtotal: total, vat_percent: 5, vat: total * 0.05, total: total * 1.05 }, details: { staff_quote: true, created_by: owner } });
    const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(q.id);
    const quote = { ...row, items: JSON.parse(row.items_json), details: JSON.parse(row.details_json) };
    const inv = invoices.createFromQuote(db, quote, { issue_date: today }, 'المكتب');
    // Half of it paid today: it counts this month (pass paid = 0 to leave it unpaid)
    if (paid > 0) invoices.addPayment(db, inv.id, { amount: Math.round(inv.total * paid * 100) / 100, method: 'cash', paid_on: today }, 'المكتب');
    return invoices.get(db, inv.id);
}

test('a salesperson: the % of what goes over the target, without installation and delivery', () => {
    const db = openDatabase(':memory:');
    const ahmed = staff.create(db, { username: 'ahmedo', display_name: 'أحمد عثمان عمر', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, ahmed.id, { target: 7000, percent: 2.5 });
    sale(db, 'أحمد عثمان عمر', 5000, 300, 50);
    sale(db, 'أحمد عثمان عمر', 3000, 200);
    let s = bonuses.statement(db, month);
    let me = s.people.find((p) => p.user_id === ahmed.id);
    assert.equal(me.base, 8000, 'installation and delivery left out');
    assert.equal(me.over, 1000);
    assert.equal(me.commission, 25, '1000 × 2.5%');
    assert.equal(me.reached, true);
    assert.equal(me.invoices[0].excluded, 350);

    // A discount on the invoice: the goods' share of the final amount
    const inv = sale(db, 'أحمد عثمان عمر', 900, 100, 0, 0);
    invoices.cancel(db, inv.id, 'خطأ', 'المدير');
    assert.equal(bonuses.statement(db, month).people.find((p) => p.user_id === ahmed.id).base, 8000, 'a cancelled invoice does not count');

    // Under the target: no commission
    const sara = staff.create(db, { username: 'sara', display_name: 'سارة', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, sara.id, { target: 7000, percent: 2.5 });
    sale(db, 'سارة', 6000);
    me = bonuses.statement(db, month).people.find((p) => p.user_id === sara.id);
    assert.deepEqual([me.base, me.over, me.commission, me.reached, me.progress], [6000, 0, 0, false, 85.7]);

    // Checked
    assert.throws(() => bonuses.setPlan(db, sara.id, { target: 7000, percent: 150 }), (e) => e.status === 400);
    assert.throws(() => bonuses.setPlan(db, sara.id, { target: -1, percent: 2 }), (e) => e.status === 400);
});

test('a technician: the % of the installation fee of the installations completed; each invoice once', () => {
    const db = openDatabase(':memory:');
    const tech = staff.create(db, { username: 'tech1', display_name: 'سعيد الفني', password: 'pass-12345', role: 'technician' });
    bonuses.setPlan(db, tech.id, { target: 5000, percent: 10 });
    const inv = sale(db, 'المكتب', 1000, 200, 50);
    const t = { role: 'technician', id: tech.id, display_name: 'سعيد الفني' };
    const done = (source) => {
        const o = workorders.create(db, { kind: 'installation', customer_name: 'عميل', customer_phone: inv.customer_phone, description: 'تركيب', scheduled_date: today, technician_id: tech.id }, 'المكتب', { source });
        workorders.setStatus(db, o.id, 'done', 'تم', t);
        return o;
    };
    done({ invoice: inv });
    done({ invoice: inv });             // a second visit on the same invoice
    done(null);                         // no invoice: no installation fee
    const me = bonuses.statement(db, month).people.find((p) => p.user_id === tech.id);
    assert.equal(me.target, null, 'no target for a technician');
    assert.equal(me.count, 3);
    assert.equal(me.base, 200);
    assert.equal(me.commission, 20, '10% of 200');
    assert.deepEqual(me.orders.map((o) => o.note), ['', 'تركيب هذه الفاتورة احتُسب في أمر سابق', 'بلا فاتورة أو عرض — لا مبلغ تركيب']);

    // A job done on an invoice that is then cancelled (a trial): not a job done, no commission
    const trial = sale(db, 'المكتب', 500, 100, 0, 0);
    const o = workorders.create(db, { kind: 'installation', customer_name: 'تجربة', customer_phone: trial.customer_phone, description: 'تركيب', scheduled_date: today, technician_id: tech.id }, 'المكتب', { source: { invoice: trial } });
    workorders.setStatus(db, o.id, 'done', 'تم', t);
    assert.equal(bonuses.statement(db, month).people.find((p) => p.user_id === tech.id).count, 4);
    invoices.cancel(db, trial.id, 'تجربة', 'المدير');
    const after = bonuses.statement(db, month).people.find((p) => p.user_id === tech.id);
    assert.deepEqual([after.count, after.base], [3, 200], 'the cancelled invoice\'s job is not counted');
});

test('the manager: the month, setting targets, approving (kept as it was); an employee sees only their own', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const ahmed = staff.create(db, { username: 'ahmedo', display_name: 'أحمد عثمان عمر', password: 'pass-12345', permissions: ['quotes', 'invoices'] });
    const tok = (await call('POST', '/api/auth/login', { username: 'ahmedo', password: 'pass-12345' }, null)).body.token;
    assert.equal((await call('PUT', `/api/admin/bonuses/plan/${ahmed.id}`, { target: 7000, percent: 2.5 })).status, 200);
    assert.equal((await call('PUT', `/api/admin/bonuses/plan/${ahmed.id}`, { target: 1, percent: 90 }, tok)).status, 403, 'not their own target');
    assert.equal((await call('GET', '/api/admin/bonuses', null, tok)).status, 403, 'not the others');
    sale(db, 'أحمد عثمان عمر', 8000, 500);
    const mine = (await call('GET', '/api/admin/me/bonus', null, tok)).body.bonus;
    assert.deepEqual([mine.target, mine.base, mine.commission], [7000, 8000, 25]);
    assert.ok(!('invoices' in mine));

    const s = (await call('GET', `/api/admin/bonuses?month=${month}`)).body;
    assert.equal(s.totals.commission, 25);
    // The running month cannot be approved (its figures are not final)
    assert.equal((await call('POST', `/api/admin/bonuses/${month}/approve`)).status, 400);
    // Last month: the same sale, paid then — approved, then kept as it was
    const last = bonuses.addMonths(month, -1);
    db.prepare('UPDATE invoices SET issue_date = ?').run(last + '-10');
    db.prepare('UPDATE payments SET paid_on = ?').run(last + '-12');
    const ok = await call('POST', `/api/admin/bonuses/${last}/approve`);
    assert.equal(ok.body.approved.by, 'المدير العام');
    assert.equal(ok.body.people[0].commission, 25);
    bonuses.setPlan(db, ahmed.id, { target: 1000, percent: 5 });
    assert.equal((await call('GET', `/api/admin/bonuses?month=${last}`)).body.people[0].commission, 25);
    assert.equal((await call('POST', `/api/admin/bonuses/${last}/approve`)).status, 400, 'once');
    // Withdrawn: computed again with the new figures
    const back = await call('DELETE', `/api/admin/bonuses/${last}/approve`);
    assert.equal(back.body.approved, null);
    assert.equal(back.body.people[0].commission, 350, '(8000 − 1000) × 5%');
    assert.equal((await call('GET', '/api/admin/bonuses?month=2026-13')).status, 400);
});

test('the month runs 1st to last day; pace and statistics; it closes by itself when it ends and everyone is told', async () => {
    const db = openDatabase(':memory:');
    const push = require('../src/push');
    const sent = [];
    push.setSenderForTests(async (sub, payload) => { sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }); });
    const ahmed = staff.create(db, { username: 'ahmedo', display_name: 'أحمد عثمان عمر', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, ahmed.id, { target: 7000, percent: 2.5 });
    const p = bonuses.period('2026-02', Date.parse('2026-02-10T06:00:00Z'));
    assert.deepEqual([p.from, p.to, p.days, p.days_passed, p.days_left, p.current], ['2026-02-01', '2026-02-28', 28, 10, 18, true]);

    // Last month: 8000 of goods → 25; this month: 4000 by now
    const last = bonuses.addMonths(month, -1);
    const lastInv = sale(db, 'أحمد عثمان عمر', 8000, 400);
    db.prepare('UPDATE invoices SET issue_date = ? WHERE id = ?').run(last + '-15', lastInv.id);
    db.prepare('UPDATE payments SET paid_on = ? WHERE invoice_id = ?').run(last + '-20', lastInv.id);
    sale(db, 'أحمد عثمان عمر', 4000);
    const s = bonuses.statement(db, month);
    const me = s.people.find((x) => x.user_id === ahmed.id);
    assert.equal(me.left_to_target, 3000);
    assert.equal(s.stats.with_target, 1);
    assert.equal(s.stats.reached, 0);
    if (s.period.days_passed >= 3) assert.equal(me.projected, Math.round(4000 / s.period.days_passed * s.period.days * 100) / 100);

    // The employee's own card: the % reached, the days left, last month's commission
    const mine = bonuses.mine(db, { id: ahmed.id, role: 'staff' }, month);
    assert.equal(mine.progress, 57.1);
    assert.equal(mine.period.to.slice(0, 7), month);
    assert.deepEqual([mine.previous.month, mine.previous.commission], [last, 25]);

    // A device for the general manager and for Ahmed
    await push.subscribe(db, { owner: true }, { endpoint: 'https://fcm.googleapis.com/send/boss', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } });
    await push.subscribe(db, { id: ahmed.id }, { endpoint: 'https://fcm.googleapis.com/send/ahmed', keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } });
    // The 1st of this month: last month closes as it stood, once
    const closed = bonuses.closeEndedMonth(db);
    assert.equal(closed.approved.by, 'إغلاق تلقائي بنهاية الشهر');
    assert.equal(closed.totals.commission, 25);
    await new Promise((r) => setTimeout(r, 30));
    const to = (who) => sent.find((m) => m.endpoint.endsWith(who));
    assert.match(to('boss').title, /أُغلق كشف عمولات/);
    assert.match(to('ahmed').title, /عمولتك لشهر/);
    assert.match(to('ahmed').body, /25\.000 ر\.ع — حققت 114\.3% من هدفك/);
    assert.equal(bonuses.closeEndedMonth(db), null, 'once');
    // The manager reopened it: not closed again by itself
    bonuses.unapprove(db, last);
    assert.equal(bonuses.closeEndedMonth(db), null);
    // The history: six months side by side
    const h = bonuses.history(db, month);
    assert.equal(h.length, 6);
    assert.deepEqual(h.slice(-2).map((x) => x.commission), [25, 0]);
});


test('a salesperson\'s invoice counts once half of it is paid — in the month that happened', () => {
    const db = openDatabase(':memory:');
    const ahmed = staff.create(db, { username: 'ahmedo', display_name: 'أحمد عثمان عمر', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, ahmed.id, { target: 1000, percent: 10 });
    const me = () => bonuses.statement(db, month).people.find((p) => p.user_id === ahmed.id);
    // Issued, nothing paid: waiting
    const inv = sale(db, 'أحمد عثمان عمر', 3000, 0, 0, 0);
    assert.deepEqual([me().base, me().pending, me().pending_base], [0, 1, 3000]);
    // 49% paid: still waiting
    invoices.addPayment(db, inv.id, { amount: Math.round(inv.total * 0.49 * 100) / 100, method: 'cash', paid_on: today }, 'المكتب');
    assert.equal(me().base, 0);
    assert.equal(me().pending_invoices[0].paid_percent, 49);
    // Reaches 50%: counted, with the invoice's full value (goods) — commission (3000 − 1000) × 10%
    invoices.addPayment(db, inv.id, { amount: Math.round(inv.total * 0.01 * 100) / 100 + 0.01, method: 'cash', paid_on: today }, 'المكتب');
    assert.deepEqual([me().base, me().pending, me().commission], [3000, 0, 200]);
    assert.equal(me().invoices[0].qualified_on, today);
    // An invoice of last month paid half this month counts this month, not last month
    const late = sale(db, 'أحمد عثمان عمر', 2000, 0, 0, 0);
    const last = bonuses.addMonths(month, -1);
    db.prepare('UPDATE invoices SET issue_date = ? WHERE id = ?').run(last + '-25', late.id);
    invoices.addPayment(db, late.id, { amount: late.total, method: 'bank', paid_on: today }, 'المكتب');
    assert.equal(me().base, 5000);
    assert.equal(bonuses.statement(db, last).people.find((p) => p.user_id === ahmed.id).base, 0);
    // A deposit dated before the invoice was issued (paid on the quote): counted in the month of issue
    const early = sale(db, 'أحمد عثمان عمر', 1000, 0, 0, 0);
    invoices.addPayment(db, early.id, { amount: early.total, method: 'cash', paid_on: last + '-20' }, 'المكتب');
    assert.equal(bonuses.statement(db, last).people.find((p) => p.user_id === ahmed.id).base, 0, 'not in the month before it was issued');
    assert.equal(me().base, 6000);
    assert.equal(me().invoices.find((i) => i.id === early.id).qualified_on, today);
    // The employee sees what is waiting, not the invoices
    const mine = bonuses.mine(db, { id: ahmed.id, role: 'staff' }, month);
    assert.equal(mine.pending, 0);
    assert.ok(!('pending_invoices' in mine));
});

test('automatic month close retries after the first run had no bonus plan', () => {
    const db = openDatabase(':memory:');
    const last = bonuses.addMonths(month, -1);
    assert.equal(bonuses.closeEndedMonth(db), null);
    const ahmed = staff.create(db, { username: 'late-plan', display_name: 'موظف لاحق', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, ahmed.id, { target: 1, percent: 5 });
    const inv = sale(db, 'موظف لاحق', 100);
    db.prepare('UPDATE invoices SET issue_date = ? WHERE id = ?').run(last + '-15', inv.id);
    const closed = bonuses.closeEndedMonth(db);
    assert.equal(closed.month, last);
    assert.equal(closed.approved.by, 'إغلاق تلقائي بنهاية الشهر');
});


test('a month approved before it ended (older versions allowed it) is dropped at start and counted live again', () => {
    const db = openDatabase(':memory:');
    const ahmed = staff.create(db, { username: 'ahmedo', display_name: 'أحمد عمر عثمان', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, ahmed.id, { target: 100, percent: 10 });
    const inv = sale(db, 'أحمد عمر عثمان', 1000, 0, 0, 0);
    // A snapshot saved mid-month the old way: the unpaid invoice counted
    db.prepare("INSERT INTO bonus_months (month, data_json, approved_by, approved_at) VALUES (?, ?, 'المدير', datetime('now'))")
        .run(month, JSON.stringify(bonuses.compute(db, month)));
    invoices.cancel(db, inv.id, 'تجربة', 'المدير');
    assert.ok(bonuses.statement(db, month).approved, 'frozen');
    assert.equal(bonuses.dropUnfinished(db), 1);
    const s = bonuses.statement(db, month);
    assert.equal(s.approved, null);
    assert.equal(s.people[0].base, 0, 'the cancelled invoice is gone');
    assert.equal(s.people[0].pending, 0);
});

test('a payment recorded late, dated in a month already closed: counted in the first open month', () => {
    const db = openDatabase(':memory:');
    const ahmed = staff.create(db, { username: 'ahmedo', display_name: 'أحمد عثمان عمر', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, ahmed.id, { target: 0, percent: 10 });
    const last = bonuses.addMonths(month, -1);
    // Last month: one invoice paid in time; the month is closed with it
    const inTime = sale(db, 'أحمد عثمان عمر', 1000, 0, 0, 0);
    db.prepare('UPDATE invoices SET issue_date = ? WHERE id = ?').run(last + '-05', inTime.id);
    invoices.addPayment(db, inTime.id, { amount: inTime.total, method: 'cash', paid_on: last + '-06' }, 'المكتب');
    // Another of last month, unpaid when the month closed
    const late = sale(db, 'أحمد عثمان عمر', 2000, 0, 0, 0);
    db.prepare('UPDATE invoices SET issue_date = ? WHERE id = ?').run(last + '-10', late.id);
    bonuses.approve(db, last, 'إغلاق تلقائي');
    const closed = bonuses.statement(db, last).people.find((p) => p.user_id === ahmed.id);
    assert.equal(closed.base, 1000);

    // Its payment is recorded now, dated last month (when the customer paid)
    invoices.addPayment(db, late.id, { amount: late.total, method: 'bank', paid_on: last + '-28' }, 'المكتب');
    assert.equal(bonuses.statement(db, last).people.find((p) => p.user_id === ahmed.id).base, 1000, 'the closed month does not change');
    const now = bonuses.statement(db, month).people.find((p) => p.user_id === ahmed.id);
    assert.equal(now.base, 2000, 'counted this month — not lost');
    assert.equal(now.commission, 200);
    assert.equal(now.invoices[0].late_from, last);
    assert.equal(now.invoices.some((i) => i.id === inTime.id), false, 'the one already counted is not counted again');

    // Reopened last month: it counts there again (its own month)
    bonuses.unapprove(db, last);
    assert.equal(bonuses.statement(db, last).people.find((p) => p.user_id === ahmed.id).base, 3000);
    assert.equal(bonuses.statement(db, month).people.find((p) => p.user_id === ahmed.id).base, 0);
});

test('a technician on an overhead / motors order: the commission is on the installation only, never the delivery', () => {
    const db = openDatabase(':memory:');
    const { overheadPrice } = require('../src/overhead');
    const { motorPrice } = require('../src/motors');
    const tech = staff.create(db, { username: 'tech2', display_name: 'ناصر الفني', password: 'pass-12345', role: 'technician' });
    bonuses.setPlan(db, tech.id, { target: 0, percent: 10 });
    const t = { role: 'technician', id: tech.id, display_name: 'ناصر الفني' };
    const nizwa = db.prepare("SELECT id FROM regions WHERE name = 'نزوى'").get().id;
    db.prepare('UPDATE regions SET overhead_delivery_fee = 15, motor_installation_fee = 25, motor_delivery_fee = 10 WHERE id = ?').run(nizwa);
    db.prepare('UPDATE motor_items SET cost = 100 WHERE cost IS NULL OR cost = 0').run();

    const motor = db.prepare('SELECT id FROM overhead_motors ORDER BY sort_order, id LIMIT 1').get().id;
    const section = db.prepare('SELECT id FROM motor_sections ORDER BY id LIMIT 1').get().id;
    const kit = db.prepare("SELECT id FROM motor_items WHERE kind = 'kit' AND section_id = ? ORDER BY id LIMIT 1").get(section).id;
    const orders = [
        overheadPrice(db, { gateType: 'Type A', heightCm: 250, widthCm: 415, motorId: motor, regionId: nizwa }),
        motorPrice(db, { sectionId: section, kitId: kit, kitCount: 1, regionId: nizwa })
    ];
    let installation = 0;
    for (const priced of orders) {
        const fee = (part) => priced.items.filter((i) => i.part === part).reduce((s, i) => s + i.line_total, 0);
        assert.ok(fee('delivery') > 0, 'the order has a delivery line');
        assert.ok(priced.items.filter((i) => i.part === 'delivery').every((i) => bonuses.isDelivery(i) && !bonuses.isInstallation(i)));
        installation += fee('installation');
        const q = saveQuote(db, { customer_name: 'عميل', customer_phone: '9689' + Math.floor(1e7 + Math.random() * 8e7), source: 'staff',
            priced, details: { staff_quote: true, created_by: 'المكتب' } });
        const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(q.id);
        const inv = invoices.createFromQuote(db, { ...row, items: JSON.parse(row.items_json), details: JSON.parse(row.details_json) }, { issue_date: today }, 'المكتب');
        const o = workorders.create(db, { kind: 'installation', customer_name: 'عميل', customer_phone: inv.customer_phone, description: 'تركيب', scheduled_date: today, technician_id: tech.id }, 'المكتب', { source: { invoice: invoices.get(db, inv.id) } });
        workorders.setStatus(db, o.id, 'done', 'تم', t);
    }
    const me = bonuses.statement(db, month).people.find((p) => p.user_id === tech.id);
    assert.equal(me.base, installation, 'installation 80 (overhead) + 25 (motor), without the delivery 15 + 10');
    assert.equal(me.base, 105);
});
