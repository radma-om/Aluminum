/* الموارد البشرية — المرحلة 2 (3.76.0): company expenses vs claims, a document's renewal cost once, advances
   (balance from repayments only, no overpayment, reversal), the employee's statement with the existing petty cash,
   and assets (one holder at a time, transfer, damage opens a review). Approvals: a manager other than the asker. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    staff.create(db, { username: 'hrclerk', display_name: 'موظفة الموارد', password: 'pass-12345', permissions: ['hr'] });
    const clerk = await login('hrclerk');
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'سالم' })).body.employee;
    return { db, call, login, clerk, emp };
}

test('amounts are whole baisa: 3 decimals at most, never floating point', () => {
    assert.equal(fin.toBz('100'), 100000);
    assert.equal(fin.toBz('0.1'), 100);
    assert.equal(fin.toBz('12.345'), 12345);
    assert.throws(() => fin.toBz('1.2345'), /ثلاث منازل/);
    assert.throws(() => fin.toBz('-5'));
    assert.throws(() => fin.toBz('0'));
    assert.deepEqual(fin.schedule(100000, 3, '2027-01').map((i) => [i.due_month, i.amount_bz]), [['2027-01', 33333], ['2027-02', 33333], ['2027-03', 33334]]);
    assert.equal(fin.schedule(100000, 3, '2026-12').reduce((s, i) => s + i.amount_bz, 0), 100000, 'they add up exactly');
});

test('a company expense is not a debt; a claim is owed to the employee until paid; approvals by another account', async (t) => {
    const { call, clerk, emp } = await start(t);
    const u = `/api/admin/hr/employees/${emp.id}/expenses`;
    assert.equal((await call('POST', u, { kind: 'x', category: 'سفر', reason: 'r', amount: '5' }, clerk)).status, 400);
    assert.equal((await call('POST', u, { kind: 'claim', category: 'سفر', reason: '', amount: '5' }, clerk)).status, 400);
    let r = await call('POST', u, { kind: 'company', category: 'فحص طبي', reason: 'فحص التجديد', amount: '20', expense_date: '2026-12-01' }, clerk);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const companyId = r.body.id;
    r = await call('POST', u, { kind: 'claim', category: 'نقل ووقود', reason: 'بترول مشوار نزوى', amount: '12.500', expense_date: '2026-12-02' }, clerk);
    const claimId = r.body.id;
    assert.equal(r.body.ledger.owed_to_employee.claims_pending, 12.5);
    assert.equal(r.body.ledger.owed_by_employee.advances_outstanding, 0, 'no expense becomes a debt on the employee');

    assert.equal((await call('POST', `/api/admin/hr/expenses/${claimId}/approve`, {}, clerk)).status, 403, 'the clerk does not approve');
    assert.equal((await call('POST', `/api/admin/hr/expenses/${claimId}/pay`, { method: 'cash' })).status, 400, 'paid only once approved');
    r = await call('POST', `/api/admin/hr/expenses/${claimId}/approve`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ledger.owed_to_employee.claims_approved_unpaid, 12.5);
    assert.equal((await call('POST', `/api/admin/hr/expenses/${claimId}/approve`, {})).status, 400, 'approved once');
    r = await call('POST', `/api/admin/hr/expenses/${claimId}/pay`, { method: 'bank', reference: 'TRX-1' });
    assert.equal(r.body.ledger.owed_to_employee.claims_approved_unpaid, 0);
    // The company expense: approved and paid → the company's cost, still nothing owed by the employee
    await call('POST', `/api/admin/hr/expenses/${companyId}/approve`, {});
    r = await call('POST', `/api/admin/hr/expenses/${companyId}/pay`, { method: 'cash' });
    assert.equal(r.body.ledger.company_costs.expenses_paid, 20);
    assert.equal(r.body.ledger.owed_by_employee.advances_outstanding, 0);
    // The manager's own request is approved by someone else
    const own = (await call('POST', u, { kind: 'claim', category: 'سفر', reason: 'r', amount: '1' })).body.id;
    assert.equal((await call('POST', `/api/admin/hr/expenses/${own}/approve`, {})).status, 403);
    assert.equal((await call('POST', `/api/admin/hr/expenses/${own}/reject`, {})).status, 403);
    assert.equal((await call('POST', `/api/admin/hr/expenses/${own}/cancel`, {})).status, 400, 'a reason is needed');
    assert.equal((await call('POST', `/api/admin/hr/expenses/${own}/cancel`, { note: 'خطأ' })).status, 200);
});

test('a document\'s renewal cost becomes one company expense, not two', async (t) => {
    const { db, call, clerk, emp } = await start(t);
    const docId = (await call('POST', `/api/admin/hr/employees/${emp.id}/documents`, { type_id: hr.types(db)[2].id, expiry_date: '2027-06-01', renewal_cost: 45 })).body.document_id;
    const u = `/api/admin/hr/employees/${emp.id}/expenses`;
    const body = { kind: 'company', category: 'تصاريح وتجديد وثائق', reason: 'تجديد تصريح العمل', amount: '45', document_id: docId };
    assert.equal((await call('POST', u, { ...body, kind: 'claim' }, clerk)).status, 400);
    assert.equal((await call('POST', u, body, clerk)).status, 201);
    assert.equal((await call('POST', u, body, clerk)).status, 400, 'not twice');
    const other = (await call('POST', '/api/admin/hr/employees', { name_ar: 'غيره' })).body.employee;
    assert.equal((await call('POST', `/api/admin/hr/employees/${other.id}/expenses`, body, clerk)).status, 400, 'not on another employee');
});

test('advances: 100 disbursed, 25 repaid → 75; no overpayment, reversal kept, settled at zero', async (t) => {
    const { call, clerk, emp } = await start(t);
    const u = `/api/admin/hr/employees/${emp.id}/advances`;
    assert.equal((await call('POST', u, { amount: '100', installments: 4, first_month: '2027-01' }, clerk)).status, 400, 'the agreement is required');
    assert.equal((await call('POST', u, { amount: '100', installments: 0, first_month: '2027-01', agreement: 'x' }, clerk)).status, 400);
    let r = await call('POST', u, { amount: '100', installments: 4, first_month: '2027-01', agreement: 'سلفة 100 ر.ع على 4 أقساط من يناير، تُسدد نقداً أو بتحويل' }, clerk);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const a = r.body.advance;
    assert.deepEqual(a.installments.map((i) => i.amount), [25, 25, 25, 25]);
    assert.equal(r.body.ledger.owed_by_employee.advances_outstanding, 0, 'nothing owed before it is paid out');
    const act = (what, body = {}, tok = OWNER) => call('POST', `/api/admin/hr/advances/${a.id}/${what}`, body, tok);
    assert.equal((await act('repay', { amount: '25', method: 'cash' })).status, 400, 'not before it is paid out');
    assert.equal((await act('approve', {}, clerk)).status, 403);
    assert.equal((await act('disburse', { method: 'cash' })).status, 400, 'approved first');
    assert.equal((await act('approve')).status, 200);
    r = await act('disburse', { method: 'bank', reference: 'TRX-9', disbursed_on: '2026-12-20' });
    assert.equal(r.body.advance.outstanding, 100);
    assert.equal(r.body.ledger.owed_by_employee.advances_outstanding, 100);
    r = await act('repay', { amount: '25', method: 'cash', paid_on: '2027-01-30' }, clerk);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.advance.outstanding, 75);
    assert.equal(r.body.advance.installments[0].done, true);
    assert.equal((await act('repay', { amount: '80', method: 'cash' })).status, 400, 'more than what is left');
    assert.equal((await act('repay', { amount: '25', method: 'payroll' })).status, 400, 'no salary deduction before the payroll phase');
    // A mistaken repayment is reversed (with its reason), never deleted
    const rid = r.body.advance.repayments[0].id;
    assert.equal((await act('reverse', { repayment_id: rid }, OWNER)).status, 400, 'a reason is needed');
    r = await act('reverse', { repayment_id: rid, reason: 'سُجل مرتين' });
    assert.equal(r.body.advance.outstanding, 100);
    assert.equal(r.body.advance.repayments[0].reversed, true);
    assert.equal((await act('reverse', { repayment_id: rid, reason: 'x' })).status, 400, 'reversed once');
    r = await act('repay', { amount: '100', method: 'bank' });
    assert.equal(r.body.advance.status, 'settled');
    assert.equal(r.body.ledger.owed_by_employee.advances_outstanding, 0);
    assert.equal((await act('cancel', { note: 'x' })).status, 400, 'a paid-out advance is not cancelled');
    const lines = r.body.ledger.lines.map((l) => l.kind);
    assert.ok(lines.includes('advance') && lines.includes('advance_repayment'));
});

test('the statement shows the existing petty cash of the employee\'s account, without copying it', async (t) => {
    const { db, call } = await start(t);
    const u = staff.create(db, { username: 'tech', display_name: 'فني', password: 'pass-12345', role: 'technician' });
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'الفني', user_id: u.id })).body.employee;
    require('../src/wallets').add(db, u.id, { kind: 'receive', amount: 50, details: 'عهدة' }, { id: null, name: 'المدير العام', manager: true }, {});
    const r = await call('GET', `/api/admin/hr/employees/${emp.id}/ledger`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ledger.custody.petty_cash_balance, 50);
    const plain = (await call('POST', '/api/admin/hr/employees', { name_ar: 'بلا حساب' })).body.employee;
    assert.equal((await call('GET', `/api/admin/hr/employees/${plain.id}/ledger`)).body.ledger.custody.petty_cash_balance, null);
});

test('assets: one holder at a time, transfer in one step, damage opens a review, overdue returns', async (t) => {
    const { call, clerk, emp } = await start(t);
    const other = (await call('POST', '/api/admin/hr/employees', { name_ar: 'خالد' })).body.employee;
    let r = await call('POST', '/api/admin/hr/assets', { code: 'DRL-01', description: 'دريل بوش', category: 'عدد كهربائية', value: '45.5', serial: 'SN1' }, clerk);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = r.body.asset.id;
    assert.equal((await call('POST', '/api/admin/hr/assets', { code: 'DRL-01', description: 'مكرر' }, clerk)).status, 400);
    const act = (what, body) => call('POST', `/api/admin/hr/assets/${id}/${what}`, body, clerk);
    r = await act('assign', { employee_id: emp.id, assigned_on: '2026-12-01', due_return: '2026-12-10', condition: 'جديد', acknowledged: true });
    assert.equal(r.body.asset.status, 'assigned');
    assert.equal(r.body.asset.holder.employee_name, 'سالم');
    assert.equal(r.body.asset.overdue, true, 'past its return date');
    assert.equal((await act('assign', { employee_id: other.id })).status, 400, 'never two holders at once');
    r = await act('transfer', { employee_id: other.id, returned_on: '2026-12-05', assigned_on: '2026-12-05', condition_in: 'سليم' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.asset.holder.employee_name, 'خالد');
    assert.equal(r.body.asset.assignments.length, 2);
    assert.equal(r.body.asset.assignments[1].returned_on, '2026-12-05');
    assert.equal((await act('status', { status: 'damaged' })).status, 400, 'what happened is required');
    r = await act('status', { status: 'damaged', note: 'سقط من السلم' });
    assert.equal(r.body.asset.status_label, 'تالف — قيد المراجعة');
    assert.equal(r.body.asset.holder.employee_name, 'خالد', 'the holder stays on record for the review');
    const ledger = (await call('GET', `/api/admin/hr/employees/${other.id}/ledger`)).body.ledger;
    assert.equal(ledger.custody.assets[0].code, 'DRL-01');
    assert.equal(ledger.owed_by_employee.advances_outstanding, 0, 'nothing taken from the employee for the damage');
    r = await act('status', { status: 'maintenance', note: 'للتصليح' });
    assert.equal(r.body.asset.holder, null, 'taken back for maintenance');
    assert.equal((await call('GET', '/api/admin/hr/assets?status=maintenance', null, clerk)).body.assets.length, 1);
    const meta = (await call('GET', '/api/admin/hr/finance/meta', null, clerk)).body;
    assert.equal(meta.summary.assets_assigned, 0);
});

test('backup: the phase-2 sheets go out and come back; a 3.75.0 file clears them', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const actor = { id: 1, name: 'موظفة', manager: false };
    const boss = { id: null, name: 'المدير العام', manager: true };
    const src = openDatabase(':memory:');
    fin.ensureTables(src);
    const e = hr.create(src, { name_ar: 'منى' }, boss);
    const adv = fin.addAdvance(src, e, { amount: '60', installments: 2, first_month: '2027-01', agreement: 'اتفاق' }, actor);
    fin.advanceAction(src, adv, 'approve', {}, boss);
    fin.advanceAction(src, adv, 'disburse', { method: 'cash' }, boss);
    fin.advanceAction(src, adv, 'repay', { amount: '10', method: 'cash' }, boss);
    fin.saveAsset(src, null, { code: 'A1', description: 'هاتف' }, boss);
    const file = await exportWorkbook(src);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, file);
    assert.equal(counts.hr_advances, 1);
    assert.equal(counts.hr_advance_repayments, 1);
    assert.equal(fin.getAdvance(dst, adv).outstanding, 50);
    assert.equal(fin.assets(dst).length, 1);
});

test('an advance shows its number of instalments and its schedule separately', () => {
    const db = openDatabase(':memory:');
    fin.ensureTables(db);
    const e = hr.create(db, { name_ar: 'سعاد' }, { id: null, name: 'المدير العام' });
    const id = fin.addAdvance(db, e, { amount: '30', installments: 3, first_month: '2027-01', agreement: 'اتفاق' }, { id: 1, name: 'موظفة' });
    const a = fin.getAdvance(db, id);
    assert.equal(a.installment_count, 3);
    assert.equal(a.installments.length, 3);
});

test('Codex #263: the asker is the account (not its name); balances from every record; no overlapping holders', async (t) => {
    // 1) The general manager renaming themselves (X-Staff-Name) is still the same identity
    const { call, emp, db } = await start(t);
    const own = (await call('POST', `/api/admin/hr/employees/${emp.id}/expenses`, { kind: 'claim', category: 'سفر', reason: 'r', amount: '1' })).body.id;
    assert.throws(() => fin.expenseAction(db, own, 'approve', {}, { id: null, name: 'اسم آخر', manager: true }), /حساب آخر/);
    const adv = fin.addAdvance(db, emp.id, { amount: '10', installments: 1, first_month: '2027-01', agreement: 'x' }, { id: 7, name: 'قديم' });
    assert.throws(() => fin.advanceAction(db, adv, 'approve', {}, { id: 7, name: 'اسم جديد', manager: true }), /حساب آخر/, 'a renamed account is still the asker');
    // 2) 501 approved claims of 1 OMR → 501 owed (not capped at 500)
    const ins = db.prepare("INSERT INTO hr_expenses (employee_id, kind, category, expense_date, amount_bz, reason, status) VALUES (?, 'claim', 'سفر', '2026-01-01', 1000, 'r', 'approved')");
    for (let i = 0; i < 501; i++) ins.run(emp.id);
    assert.equal(fin.ledger(db, emp.id).owed_to_employee.claims_approved_unpaid, 501);
    // 3) A handover dated before the last return is refused (transfer and a separate assignment)
    const boss = { id: null, name: 'المدير العام', manager: true };
    const other = hr.create(db, { name_ar: 'آخر' }, boss);
    const asset = fin.saveAsset(db, null, { code: 'X-1', description: 'سلم' }, boss);
    fin.assetAction(db, asset, 'assign', { employee_id: emp.id, assigned_on: '2026-12-01' }, boss);
    assert.throws(() => fin.assetAction(db, asset, 'transfer', { employee_id: other, returned_on: '2026-12-10', assigned_on: '2026-12-05' }, boss), /قبل آخر إرجاع/);
    fin.assetAction(db, asset, 'return', { returned_on: '2026-12-10' }, boss);
    assert.throws(() => fin.assetAction(db, asset, 'assign', { employee_id: other, assigned_on: '2026-12-05' }, boss), /قبل آخر إرجاع/);
    fin.assetAction(db, asset, 'assign', { employee_id: other, assigned_on: '2026-12-10' }, boss);
});
