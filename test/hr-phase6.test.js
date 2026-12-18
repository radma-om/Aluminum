/* الموارد البشرية — المرحلة 6 (3.80.0): attendance, leave and balances, overtime, end of service.
   No legal number is assumed: rest days, entitlements, overtime multipliers and the gratuity come only from
   what the management writes and another manager approves; until then nothing is computed by guess. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');
const pay = require('../src/hr-payroll');
const time = require('../src/hr-time');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };
const CLERK = { id: 5, name: 'موظفة الموارد', manager: false };

function base(hire = '2026-01-01') {
    const db = openDatabase(':memory:');
    time.ensureTables(db);
    const emp = hr.create(db, { name_ar: 'سالم', hire_date: hire }, BOSS);
    const structure = (empId, from, lines) => { const id = pay.addStructure(db, empId, { effective_from: from, lines }, BOSS); pay.approveStructure(db, id, OTHER); return id; };
    return { db, emp, structure };
}
const annual = (db) => time.leaveTypes(db).find((t) => t.name === 'إجازة سنوية');
const unpaid = (db) => time.leaveTypes(db).find((t) => t.name === 'إجازة بدون راتب');

test('the working calendar: no rest day by default; working days skip the rest days and holidays', () => {
    const { db } = base();
    assert.deepEqual(time.settings(db).rest_days, [], 'nothing assumed');
    assert.equal(time.workingDays(db, '2026-12-01', '2026-12-07'), 7);
    assert.throws(() => time.saveSettings(db, { rest_days: [5, 6] }, CLERK), /للإدارة/);
    time.saveSettings(db, { rest_days: [5, 6], add_holiday: { date: '2026-12-03', name: 'عطلة رسمية (مثال)' } }, BOSS);
    assert.equal(time.workingDays(db, '2026-12-01', '2026-12-07'), 4, 'Tue 1, Wed 2, Sun 6, Mon 7 (Thu 3 holiday, Fri 4 / Sat 5 rest)');
});

test('leave: types need a reference, balances come from allocations, review by another account, never the employee', async () => {
    const { db, emp } = base();
    assert.equal(time.leaveTypes(db).length, 2, 'only annual and unpaid are seeded, with no days');
    assert.throws(() => time.saveLeaveType(db, { name: 'إجازة مرضية', pay_percent: 100 }, BOSS), /المرجع/);
    time.saveLeaveType(db, { name: 'إجازة مرضية', pay_percent: 100, legal_reference: 'قانون العمل — مادة (يُثبت)' }, BOSS);
    const acc = staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes', 'hr'] });
    hr.update(db, emp, { user_id: acc.id }, BOSS);
    const me = { id: acc.id, name: 'سالم', manager: false, hr: true };
    // No balance yet: refused at approval, not guessed
    const r1 = time.requestLeave(db, { employee_id: emp, type_id: annual(db).id, from_date: '2026-12-06', to_date: '2026-12-08' }, me);
    assert.throws(() => time.leaveAction(db, r1, 'approve', {}, me), /حساب غير الذي سجّله/);
    assert.throws(() => time.leaveAction(db, r1, 'approve', {}, CLERK), /الرصيد لا يكفي/);
    assert.throws(() => time.allocate(db, { employee_id: emp, type_id: annual(db).id, year: 2026, days: 30 }, CLERK), /سبب/);
    time.allocate(db, { employee_id: emp, type_id: annual(db).id, year: 2026, days: 30, reason: 'الاستحقاق السنوي حسب العقد' }, CLERK);
    // The employee cannot approve their own, even through another's record
    const r2 = time.requestLeave(db, { employee_id: emp, type_id: annual(db).id, from_date: '2026-12-20', to_date: '2026-12-21' }, CLERK);
    assert.throws(() => time.leaveAction(db, r2, 'approve', {}, me), /لا يعتمد الموظف إجازته/);
    const done = time.leaveAction(db, r1, 'approve', {}, CLERK);
    assert.equal(done.notify.user_id, acc.id, 'the employee is told (app notification)');
    assert.throws(() => time.requestLeave(db, { employee_id: emp, type_id: annual(db).id, from_date: '2026-12-08', to_date: '2026-12-09' }, me), /تتداخل/);
    const b = time.balances(db, emp, 2026)[0];
    assert.deepEqual([b.allocated, b.taken, b.pending, b.left], [30, 3, 2, 27]);
    assert.throws(() => time.leaveAction(db, r2, 'reject', {}, OTHER), /سبب الرفض/);
    time.leaveAction(db, r2, 'reject', { note: 'ضغط عمل' }, OTHER);
});

test('payroll: an approved unpaid leave deducts its calendar days; attendance alone never deducts', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '250', HOUSING: '50' });
    const l = time.requestLeave(db, { employee_id: emp, type_id: unpaid(db).id, from_date: '2026-11-10', to_date: '2026-11-14', reason: 'ظرف عائلي' }, CLERK);
    time.saveAttendance(db, { employee_id: emp, work_date: '2026-11-20', status: 'absent' }, CLERK);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.equal(pay.getRun(db, run).employees[0].net, 300, 'a request still under review deducts nothing; nor does the absence');
    time.leaveAction(db, l, 'approve', {}, OTHER);
    pay.calculate(db, run, BOSS);
    const e = pay.getRun(db, run).employees[0];
    assert.equal(e.net, 250, '300 × 5/30 = 50');
    assert.match(e.lines.find((x) => x.component === 'UNPAID_LEAVE').note, /5 يوماً × 100%/);
    pay.action(db, run, 'approve', {}, OTHER);
    // An approved month is never changed behind it
    const late = time.requestLeave(db, { employee_id: emp, type_id: unpaid(db).id, from_date: '2026-11-25', to_date: '2026-11-26' }, CLERK);
    assert.throws(() => time.leaveAction(db, late, 'approve', {}, OTHER), /مسير 2026-11 معتمد/);
    assert.throws(() => time.leaveAction(db, l, 'cancel', {}, OTHER), /مسير معتمد/);
});

test('attendance: a correction keeps the old values and its reason; the CSV import reports errors and never doubles a day', () => {
    const { db, emp } = base();
    hr.update(db, emp, { emp_no: 'E-0100' }, BOSS);
    time.saveAttendance(db, { employee_id: emp, work_date: '2026-11-02', check_in: '07:30', check_out: '16:00' }, CLERK);
    assert.throws(() => time.saveAttendance(db, { employee_id: emp, work_date: '2026-11-02', check_in: '08:10', status: 'late' }, CLERK), /سبباً موثقاً/);
    time.saveAttendance(db, { employee_id: emp, work_date: '2026-11-02', check_in: '08:10', check_out: '16:00', status: 'late', reason: 'خطأ في الإدخال — بحسب السجل الورقي' }, CLERK);
    const csv = 'emp_no,date,check_in,check_out\nE-0100,2026-11-02,07:00,15:00\nE-0100,2026-11-03,07:30,16:00\nE-0100,2026-11-03,07:30,16:00\nX-9,2026-11-04,07:30,16:00\nE-0100,2026-11-05,25:00,16:00\nE-0100,2026-11-06,,,absent';
    const dry = time.importAttendance(db, csv, CLERK, { dryRun: true });
    assert.equal(dry.added, 2);
    assert.equal(time.attendance(db, { month: '2026-11' }).rows.length, 1, 'a dry run writes nothing');
    const r = time.importAttendance(db, csv, CLERK);
    assert.deepEqual([r.added, r.duplicates, r.errors.length], [2, 1, 3]);
    assert.deepEqual(r.errors.map((x) => x.line), [4, 5, 6]);
    const m = time.attendance(db, { month: '2026-11' });
    const day = m.rows.find((x) => x.work_date === '2026-11-02');
    assert.equal(day.check_in, '08:10', 'the import never overwrote the corrected day');
    assert.equal(day.changes.length, 1);
    assert.equal(JSON.parse(day.changes[0].old_json).check_in, '07:30');
    assert.deepEqual(m.summary[0].uncovered_absences, ['2026-11-06'], 'to review, not to deduct');
});

test('overtime: approved by another manager, valued only by an approved rule, posted to one run, paid with it', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '260', HOUSING: '40' });
    assert.throws(() => time.addOvertime(db, { employee_id: emp, work_date: '2026-11-04', hours: 4 }, CLERK), /سبب/);
    const o = time.addOvertime(db, { employee_id: emp, work_date: '2026-11-04', hours: 4, reason: 'تركيب عاجل — كلّفه المشرف' }, CLERK);
    assert.throws(() => time.overtimeAction(db, o, 'approve', CLERK), /للإدارة/);
    time.overtimeAction(db, o, 'approve', BOSS);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.match(pay.getRun(db, run).employees[0].errors.join(' '), /بلا قاعدة معتمدة/, 'no multiplier is guessed');
    assert.throws(() => time.addOvertimeRule(db, { kind: 'normal', multiplier: 1.25, base_components: ['BASIC'], hours_per_month: 208, effective_from: '2026-01' }, BOSS), /المرجع/);
    const rule = time.addOvertimeRule(db, { kind: 'normal', multiplier: 1.25, base_components: ['BASIC'], hours_per_month: 208, legal_reference: 'قانون العمل — (يُثبت)', effective_from: '2026-01' }, BOSS);
    assert.throws(() => time.overtimeRuleAction(db, rule, 'approve', BOSS), /غير الذي كتبها/);
    time.overtimeRuleAction(db, rule, 'approve', OTHER);
    pay.calculate(db, run, BOSS);
    const e = pay.getRun(db, run).employees[0];
    assert.deepEqual(e.errors, []);
    assert.equal(e.lines.find((x) => x.component === 'OVERTIME').amount, 6.25, '260 / 208 × 1.25 × 4');
    assert.equal(e.net, 306.25);
    pay.action(db, run, 'approve', {}, OTHER);
    assert.equal(time.overtime(db, {})[0].status, 'posted');
    const dec = pay.createRun(db, { period: '2026-12' }, BOSS);
    pay.calculate(db, dec, BOSS);
    assert.ok(!pay.getRun(db, dec).employees[0].lines.some((x) => x.component === 'OVERTIME'), 'never twice');
    pay.pay(db, run, { reference: 'TRX' }, BOSS);
    assert.equal(time.overtime(db, {})[0].status, 'paid');
});

test('end of service: the checklist from the books, a gratuity only by an approved rule, approval by another manager', () => {
    const { db, emp, structure } = base('2021-01-01');
    structure(emp, '2021-01-01', { BASIC: '300', HOUSING: '50' });
    const acc = staff.create(db, { username: 'leaver', display_name: 'مغادر', password: 'pass-12345', permissions: ['quotes'] });
    hr.update(db, emp, { user_id: acc.id, nationality: 'هندي' }, BOSS);
    db.prepare("INSERT INTO staff_sessions (token_hash, user_id, expires_at) VALUES ('x', ?, datetime('now', '+1 day'))").run(acc.id);
    const adv = fin.addAdvance(db, emp, { amount: '100', installments: 2, first_month: '2026-11', agreement: 'اتفاق' }, CLERK);
    fin.advanceAction(db, adv, 'approve', {}, BOSS);
    fin.advanceAction(db, adv, 'disburse', { method: 'cash' }, BOSS);
    const asset = fin.saveAsset(db, null, { code: 'T1', category: 'عدد كهربائية', description: 'مثقاب' }, BOSS);
    fin.assetAction(db, asset, 'assign', { employee_id: emp, condition: 'جيد' }, CLERK);
    const s = time.prepareSettlement(db, { employee_id: emp, end_date: '2025-12-31', reason: 'resignation', disable_login: true }, CLERK);
    let st = time.getSettlement(db, s);
    assert.equal(st.category, 'non_omani');
    assert.equal(st.gratuity, null, 'no rule → not computed');
    assert.match(st.snapshot.review.join(' '), /لا توجد قاعدة نهاية خدمة معتمدة/);
    assert.match(st.snapshot.review.join(' '), /عهد لم تُسترجع — لا يوقف ذلك صرف المستحقات/);
    assert.equal(st.snapshot.advances[0].outstanding, 100);
    assert.throws(() => time.prepareSettlement(db, { employee_id: emp, end_date: '2025-12-31', reason: 'resignation' }, CLERK), /تسوية قائمة/);
    // A rule written and approved by two managers (numbers here are only for the test)
    assert.throws(() => time.addEosRule(db, { category: 'non_omani', tiers: [{ from_year: 0, days_per_year: 15 }], base_components: ['BASIC'], days_per_month: 30, effective_from: '2020-01-01' }, BOSS), /المرجع/);
    const rule = time.addEosRule(db, { category: 'non_omani', tiers: [{ from_year: 0, days_per_year: 15 }, { from_year: 3, days_per_year: 30 }], base_components: ['BASIC'], days_per_month: 30,
        legal_reference: 'قانون العمل — (يُثبت من المختص)', effective_from: '2020-01-01' }, BOSS);
    time.eosRuleAction(db, rule, 'approve', OTHER);
    time.settlementAction(db, s, 'refresh', {}, CLERK);
    st = time.getSettlement(db, s);
    const years = 1826 / 365;
    assert.equal(st.gratuity, Math.round(300000 / 30 * (3 * 15 + (years - 3) * 30)) / 1000);
    assert.throws(() => time.settlementAction(db, s, 'approve', {}, CLERK), /للإدارة/);
    time.settlementAction(db, s, 'approve', {}, BOSS);
    const e = hr.get(db, emp);
    assert.equal(e.status, 'terminated');
    assert.equal(e.service_end_date, '2025-12-31');
    assert.equal(db.prepare('SELECT active FROM staff_users WHERE id = ?').get(acc.id).active, 0, 'login disabled as asked');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM staff_sessions WHERE user_id = ?').get(acc.id).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM hr_advances WHERE id = ?").get(adv).n, 1, 'records are kept');
    assert.throws(() => time.settlementAction(db, s, 'pay', {}, BOSS), /مرجع/);
    time.settlementAction(db, s, 'pay', { reference: 'TRX-EOS' }, BOSS);
    assert.equal(time.getSettlement(db, s).status, 'paid');
});

test('HTTP: the «hr» section for the work, the employee asks for their own leave only; PDFs after approval', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const urlBase = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(urlBase + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    const acc = staff.create(db, { username: 'worker', display_name: 'عامل', password: 'pass-12345', permissions: ['quotes'] });
    staff.create(db, { username: 'hrclerk', display_name: 'الموارد', password: 'pass-12345', permissions: ['hr'] });
    const mine = hr.create(db, { name_ar: 'العامل', user_id: acc.id, hire_date: '2025-01-01' }, BOSS);
    const other = hr.create(db, { name_ar: 'زميل', hire_date: '2025-01-01' }, BOSS);
    const worker = await login('worker');
    const clerk = await login('hrclerk');
    assert.equal((await call('GET', '/api/admin/hr/time/meta', null, worker)).status, 403);
    const meta = (await call('GET', '/api/admin/hr/time/meta', null, clerk)).body;
    const unpaidType = meta.leave_types.find((x) => x.pay_percent === 0);
    // The employee: their own file only, whatever employee_id they send
    let r = await call('POST', '/api/admin/hr/me/leave', { type_id: unpaidType.id, from_date: '2026-12-01', to_date: '2026-12-02', reason: 'سفر', employee_id: other }, worker);
    assert.equal(r.status, 201);
    const mineNow = (await call('GET', '/api/admin/hr/me/leave', null, worker)).body;
    assert.equal(mineNow.leaves.length, 1);
    assert.equal(mineNow.leaves[0].employee_id, mine);
    assert.equal((await call('GET', '/api/admin/hr/time/leaves', null, worker)).status, 403);
    // Reviewed by the HR clerk; the employee is notified (app notification, nothing external)
    assert.equal((await call('POST', `/api/admin/hr/time/leaves/${r.body.id}/approve`, {}, clerk)).status, 200);
    assert.equal((await call('POST', `/api/admin/hr/me/leave/${r.body.id}/cancel`, {}, worker)).status, 400, 'approved: not cancelled by the employee');
    // A settlement: the statement PDF only after approval
    const s = (await call('POST', '/api/admin/hr/time/settlements', { employee_id: other, end_date: '2026-11-30', reason: 'end_of_contract' }, clerk)).body.settlement;
    assert.equal((await call('GET', `/api/admin/hr/time/settlements/${s.id}/statement.pdf`, null, clerk)).status, 400);
    assert.equal((await call('POST', `/api/admin/hr/time/settlements/${s.id}/approve`, {}, clerk)).status, 403);
    assert.equal((await call('POST', `/api/admin/hr/time/settlements/${s.id}/approve`)).status, 200);
    for (const kind of ['statement', 'certificate']) {
        const pdf = await call('GET', `/api/admin/hr/time/settlements/${s.id}/${kind}.pdf`, null, clerk);
        assert.equal(pdf.status, 200);
        assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
    }
});

test('backup: the phase 6 sheets go out and come back', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const { db, emp } = base();
    time.saveSettings(db, { rest_days: [5] }, BOSS);
    time.allocate(db, { employee_id: emp, type_id: annual(db).id, year: 2026, days: 21, reason: 'العقد' }, CLERK);
    time.requestLeave(db, { employee_id: emp, type_id: annual(db).id, from_date: '2026-12-01', to_date: '2026-12-02' }, CLERK);
    time.saveAttendance(db, { employee_id: emp, work_date: '2026-11-02', check_in: '07:30' }, CLERK);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, await exportWorkbook(db));
    assert.equal(counts.hr_leave_requests, 1);
    assert.equal(counts.hr_attendance, 1);
    assert.deepEqual(time.settings(dst).rest_days, [5]);
    assert.equal(time.balances(dst, emp, 2026)[0].pending, 2);
});

test('Codex #272: a leave across two years is refused (one request per year, each against its own balance)', () => {
    const { db, emp } = base();
    assert.throws(() => time.requestLeave(db, { employee_id: emp, type_id: annual(db).id, from_date: '2026-12-31', to_date: '2027-01-05' }, CLERK), /سنتين/);
});

test('Codex #272: approving or cancelling a less-than-full-pay leave sends a calculated run back to be calculated again', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '300' });
    const l = time.requestLeave(db, { employee_id: emp, type_id: unpaid(db).id, from_date: '2026-11-10', to_date: '2026-11-14' }, CLERK);
    time.leaveAction(db, l, 'approve', {}, OTHER);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.equal(pay.getRun(db, run).employees[0].net, 250);
    time.leaveAction(db, l, 'cancel', {}, OTHER);
    assert.equal(pay.getRun(db, run).status, 'draft', 'the stale deduction cannot be approved');
    assert.throws(() => pay.action(db, run, 'approve', {}, OTHER), /المحسوب/);
    pay.calculate(db, run, BOSS);
    assert.equal(pay.getRun(db, run).employees[0].net, 300);
    // The other way: a leave approved after the calculation
    const l2 = time.requestLeave(db, { employee_id: emp, type_id: unpaid(db).id, from_date: '2026-11-20', to_date: '2026-11-21' }, CLERK);
    time.leaveAction(db, l2, 'approve', {}, OTHER);
    assert.equal(pay.getRun(db, run).status, 'draft');
});

test('Codex #273: approving a final settlement (or changing service dates) sends a calculated run back to be calculated again', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '300' });
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.equal(pay.getRun(db, run).employees[0].net, 300);
    const s = time.prepareSettlement(db, { employee_id: emp, end_date: '2026-11-15', reason: 'resignation' }, CLERK);
    time.settlementAction(db, s, 'approve', {}, BOSS);
    assert.equal(pay.getRun(db, run).status, 'draft', 'a stale full month cannot be approved');
    assert.throws(() => pay.action(db, run, 'approve', {}, OTHER), /المحسوب/);
    pay.calculate(db, run, BOSS);
    assert.equal(pay.getRun(db, run).employees[0].net, 150);
    // A service date edited in the file: the same
    const e2 = hr.create(db, { name_ar: 'ثانٍ', hire_date: '2026-01-01' }, BOSS);
    structure(e2, '2026-01-01', { BASIC: '300' });
    pay.calculate(db, run, BOSS);
    hr.update(db, e2, { hire_date: '2026-11-16' }, BOSS);
    assert.equal(pay.getRun(db, run).status, 'draft');
});
