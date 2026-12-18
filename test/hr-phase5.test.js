/* الموارد البشرية — المرحلة 5 (3.79.0): payroll. The task file's example (150 + 30 + 20 + 35 + 25 + 10 = 270, less an
   approved 15 → 255), proration by calendar days, a salary change never touching an approved month, blocking errors,
   only approved variable items, instalments / deductions / commissions settled only when paid, once per month,
   supplementary runs, payslips for their owner only, a plain CSV (not WPS). */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');
const pay = require('../src/hr-payroll');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };

function base() {
    const db = openDatabase(':memory:');
    pay.ensureTables(db);
    const emp = hr.create(db, { name_ar: 'سالم', hire_date: '2026-01-01' }, BOSS);
    const structure = (empId, from, lines, extra = {}) => {
        const id = pay.addStructure(db, empId, { effective_from: from, lines, ...extra }, BOSS);
        pay.approveStructure(db, id, OTHER);
        return id;
    };
    return { db, emp, structure };
}
const lines = (run, empId) => run.employees.find((e) => e.employee_id === empId).lines.map((l) => [l.component, l.amount]);

test('the example: 150 + 30 + 20 + 35 + 25 + 10 = 270, less an approved 15 → 255', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '150', HOUSING: '30', UTILITIES: '20' });
    // An approved commission of 25 (phase 4) for the employee's account
    const u = staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'] });
    hr.update(db, emp, { user_id: u.id }, BOSS);
    const pol = db.prepare("INSERT INTO hr_incentive_policies (name, kind) VALUES ('عمولة', 'sales')").run().lastInsertRowid;
    const ver = db.prepare("INSERT INTO hr_incentive_versions (policy_id, version, basis, effective_from, status) VALUES (?, 1, 'sales_net', '2026-01', 'approved')").run(pol).lastInsertRowid;
    db.prepare("INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, amount_bz, status) VALUES (?, ?, 'inv:1', '2026-11', ?, 25000, 'approved')").run(pol, ver, u.id);
    const run = pay.createRun(db, { period: '2026-11', pay_date: '2026-11-28' }, BOSS);
    pay.addManualLine(db, run, { employee_id: emp, component: 'BONUS', amount: '35', reason: 'مكافأة قرار الإدارة رقم 7' }, BOSS);
    pay.addManualLine(db, run, { employee_id: emp, component: 'OVERTIME', amount: '10', reason: '5 ساعات معتمدة' }, BOSS);
    // A manual deduction is structured (3.82.1, HR-F04): an approved rule in force and its document
    const vio = require('../src/hr-violations');
    const dr = vio.addRule(db, { nature: 'debt', title: 'استرداد مبالغ موثقة', legal_reference: 'مرجع (يُثبت)', effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, dr, 'approve', OTHER);
    assert.throws(() => pay.addManualLine(db, run, { employee_id: emp, component: 'OTHER_DED', amount: '15', reason: 'نص فقط' }, BOSS), /قاعدة استقطاع معتمدة/);
    pay.addManualLine(db, run, { employee_id: emp, component: 'OTHER_DED', amount: '15', reason: 'استقطاع معتمد بقرار موثق', rule_id: dr, document_ref: 'قرار 12' }, BOSS);
    assert.throws(() => pay.addManualLine(db, run, { employee_id: emp, component: 'BONUS', amount: '5' }, BOSS), /سبب/);
    assert.throws(() => pay.addManualLine(db, run, { employee_id: emp, component: 'BASIC', amount: '5', reason: 'x' }, BOSS), /غير مسموح/);
    const r = pay.getRun(db, run);
    const e = r.employees[0];
    assert.equal(e.gross, 270);
    assert.equal(e.deductions, 15);
    assert.equal(e.net, 255);
    assert.deepEqual(e.errors, []);
    // Approval: not by the one who calculated; the commission is posted to this run only
    assert.throws(() => pay.action(db, run, 'approve', {}, BOSS), /غير الذي احتسبه/);
    pay.action(db, run, 'approve', {}, OTHER);
    assert.equal(db.prepare('SELECT status, posted_run_id FROM hr_incentive_txns').get().status, 'posted');
    assert.throws(() => pay.calculate(db, run, BOSS), /مقفل/, 'locked');
    assert.throws(() => pay.addManualLine(db, run, { employee_id: emp, component: 'BONUS', amount: '1', reason: 'x' }, BOSS), /مقفل/);
    assert.throws(() => pay.createRun(db, { period: '2026-11' }, BOSS), /مسيراً تكميلياً/, 'one regular run per month');
    // A supplementary run does not pay the commission again
    const sup = pay.createRun(db, { period: '2026-11', kind: 'supplementary' }, BOSS);
    pay.calculate(db, sup, BOSS);
    assert.equal(pay.getRun(db, sup).employees.length, 0);
});

test('proration by calendar days: joining mid-month, a salary change mid-month; an approved month never changes', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-10-01', { BASIC: '310' });
    const oct = pay.createRun(db, { period: '2026-10' }, BOSS);
    pay.calculate(db, oct, BOSS);
    assert.equal(pay.getRun(db, oct).employees[0].net, 310);
    pay.action(db, oct, 'approve', {}, OTHER);
    // A structure dated back into the approved October is refused; from 16 November it splits November
    const back = pay.addStructure(db, emp, { effective_from: '2026-10-20', lines: { BASIC: '620' } }, BOSS);
    assert.throws(() => pay.approveStructure(db, back, OTHER), /معتمد لهذا الموظف/);
    structure(emp, '2026-11-16', { BASIC: '620' });
    const nov = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, nov, BOSS);
    const e = pay.getRun(db, nov).employees[0];
    assert.deepEqual(e.lines.map((l) => l.amount), [155, 310], '15/30 × 310 + 15/30 × 620');
    assert.equal(e.days_paid, 30);
    assert.equal(pay.getRun(db, oct).employees[0].net, 310, 'October as approved');
    // Someone who joined on the 16th: half the month
    const late = hr.create(db, { name_ar: 'جديد', hire_date: '2026-11-16' }, BOSS);
    structure(late, '2026-11-01', { BASIC: '300' });
    pay.calculate(db, nov, BOSS);
    const l = pay.getRun(db, nov).employees.find((x) => x.employee_id === late);
    assert.equal(l.net, 150);
    assert.equal(l.days_paid, 15);
});

test('blocking errors: a negative net; social protection without an approved rule (none by default)', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '200', HOUSING: '50' }, { social_protection: true });
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.match(pay.getRun(db, run).employees[0].errors.join(' '), /لا توجد قاعدة معتمدة/);
    assert.throws(() => pay.action(db, run, 'approve', {}, OTHER), /أخطاء مانعة/);
    assert.equal(pay.rules(db).length, 0, 'no rate is set by default');
    assert.throws(() => pay.addRule(db, { component: 'SPF_EMP', percent: 7, base_components: ['BASIC'], effective_from: '2026-01' }, BOSS), /المرجع الرسمي/);
    const r1 = pay.addRule(db, { component: 'SPF_EMP', percent: 7, base_components: ['BASIC', 'HOUSING'], legal_reference: 'قانون الحماية الاجتماعية — (يُثبت من الصندوق)', effective_from: '2026-01' }, BOSS);
    const r2 = pay.addRule(db, { component: 'SPF_ER', percent: 10.5, base_components: ['BASIC', 'HOUSING'], legal_reference: 'قانون الحماية الاجتماعية', effective_from: '2026-01' }, BOSS);
    assert.throws(() => pay.ruleAction(db, r1, 'approve', BOSS), /غير الذي كتبها/);
    pay.ruleAction(db, r1, 'approve', OTHER);
    pay.ruleAction(db, r2, 'approve', OTHER);
    pay.calculate(db, run, BOSS);
    const e = pay.getRun(db, run).employees[0];
    assert.deepEqual(e.errors, []);
    assert.equal(e.net, 250 - 17.5, '7% of 250 from the employee');
    assert.equal(e.employer_cost, 26.25, 'the company\'s share is not taken from the net');
    const vio = require('../src/hr-violations');
    const dr = vio.addRule(db, { nature: 'debt', title: 'استرداد', legal_reference: 'مرجع', effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, dr, 'approve', OTHER);
    pay.addManualLine(db, run, { employee_id: emp, component: 'OTHER_DED', amount: '300', reason: 'خطأ مقصود', rule_id: dr, document_ref: 'مستند' }, BOSS);
    assert.match(pay.getRun(db, run).employees[0].errors.join(' '), /سالب/);
    assert.throws(() => pay.action(db, run, 'approve', {}, OTHER), /أخطاء مانعة/);
});

test('an advance instalment and an authorized deduction are settled only when the net is paid; partial payments', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '400' });
    const clerk = { id: 5, name: 'موظفة', manager: false };
    const adv = fin.addAdvance(db, emp, { amount: '100', installments: 4, first_month: '2026-11', agreement: 'اتفاق' }, clerk);
    fin.advanceAction(db, adv, 'approve', {}, BOSS);
    fin.advanceAction(db, adv, 'disburse', { method: 'cash' }, BOSS);
    // A violation deduction authorized under an approved rule (phase 3)
    const vio = require('../src/hr-violations');
    const v = vio.create(db, { type_id: vio.types(db)[0].id, nature: 'debt', employee_ids: [emp], occurred_on: '2026-11-01', description: 'دين' }, clerk);
    vio.act(db, v, 'notify', { text: 'إخطار' }, clerk);
    vio.act(db, v, 'defence', { text: 'يقر' }, clerk);
    vio.act(db, v, 'decide', { liability: 'employee', amount: '30', reason: 'ثبت' }, clerk);
    vio.act(db, v, 'approve', {}, BOSS);
    const rule = vio.addRule(db, { nature: 'debt', title: 'استرداد الديون', legal_reference: 'مرجع', effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, rule, 'approve', OTHER);
    vio.settle(db, v, { employee_id: emp, amount: '30', method: 'payroll' }, clerk);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.deepEqual(lines(pay.getRun(db, run), emp), [['ADVANCE_DED', -25], ['VIOLATION_DED', -30], ['BASIC', 400]]);
    assert.equal(pay.getRun(db, run).employees[0].net, 345);
    pay.action(db, run, 'approve', {}, OTHER);
    // Approved and exported: still not repaid
    assert.equal(fin.getAdvance(db, adv).outstanding, 100, 'a draft or an approval repays nothing');
    assert.throws(() => pay.pay(db, run, { employee_id: emp, amount: '100' }, BOSS), /مرجع/);
    pay.pay(db, run, { employee_id: emp, amount: '100', reference: 'TRX-1' }, BOSS);
    assert.equal(pay.getRun(db, run).status, 'partially_paid');
    assert.equal(fin.getAdvance(db, adv).outstanding, 100, 'not before the whole net is paid');
    assert.throws(() => pay.action(db, run, 'close', {}, BOSS), /بعد دفع/);
    pay.pay(db, run, { employee_id: emp, reference: 'TRX-2' }, BOSS);
    assert.equal(pay.getRun(db, run).status, 'paid');
    assert.equal(fin.getAdvance(db, adv).outstanding, 75, '100 − 25 repaid through the payroll');
    assert.equal(fin.getAdvance(db, adv).repayments[0].method_label, 'استقطاع من الراتب');
    assert.equal(vio.get(db, v).status, 'settled');
    pay.action(db, run, 'close', {}, BOSS);
    // The next month takes the next instalment only
    const dec = pay.createRun(db, { period: '2026-12' }, BOSS);
    pay.calculate(db, dec, BOSS);
    assert.deepEqual(lines(pay.getRun(db, dec), emp), [['ADVANCE_DED', -25], ['BASIC', 400]]);
});

test('the payroll section, the bank CSV (managers, after approval, not WPS) and the payslip for its owner only', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const urlBase = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(urlBase + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, type, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    const acc = staff.create(db, { username: 'worker', display_name: 'عامل', password: 'pass-12345', permissions: ['quotes'] });
    staff.create(db, { username: 'payclerk', display_name: 'محاسب الرواتب', password: 'pass-12345', permissions: ['payroll'] });
    const mine = hr.create(db, { name_ar: 'العامل', user_id: acc.id }, BOSS);
    const other = hr.create(db, { name_ar: 'زميل' }, BOSS);
    for (const e of [mine, other]) { const s = pay.addStructure(db, e, { effective_from: '2026-01-01', lines: { BASIC: '300' } }, BOSS); pay.approveStructure(db, s, OTHER); }
    hr.requestBank(db, mine, { bank_name: 'بنك مسقط', bank_holder: 'Worker', bank_account: 'OM610270368024675120017' }, { id: 5, name: 'x' });
    hr.reviewBank(db, mine, true, BOSS);
    const worker = await login('worker');
    const clerk = await login('payclerk');
    assert.equal((await call('GET', '/api/admin/hr/payroll/runs', null, worker)).status, 403);
    const run = (await call('POST', '/api/admin/hr/payroll/runs', { period: '2026-11' }, clerk)).body.run;
    let r = await call('POST', `/api/admin/hr/payroll/runs/${run.id}/calculate`, null, clerk);
    assert.equal(r.body.run.employees.length, 2);
    assert.equal(r.body.run.employees.find((e) => e.employee_id === mine).bank.account, '••••0017', 'masked for the clerk');
    assert.equal((await call('POST', `/api/admin/hr/payroll/runs/${run.id}/approve`, null, clerk)).status, 403);
    assert.equal((await call('POST', `/api/admin/hr/payroll/runs/${run.id}/bank-batches`)).status, 400, 'not before approval');
    assert.equal((await call('GET', `/api/admin/hr/me/payslips/${run.id}.pdf`, null, worker)).status, 404, 'no payslip before approval');
    r = await call('POST', `/api/admin/hr/payroll/runs/${run.id}/approve`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await call('GET', `/api/admin/hr/payroll/runs/${run.id}/bank.csv`)).status, 404, 'downloading creates nothing');
    assert.equal((await call('POST', `/api/admin/hr/payroll/runs/${run.id}/bank-batches`, null, clerk)).status, 403, 'managers only');
    assert.equal((await call('POST', `/api/admin/hr/payroll/runs/${run.id}/bank-batches`)).status, 201);
    const csv = await call('GET', `/api/admin/hr/payroll/runs/${run.id}/bank.csv`);
    const text = csv.body.toString('utf8');
    assert.match(text, /OM610270368024675120017.*300\.000/);
    assert.ok(!/زميل|Colleague/.test(text), 'no account, not in the bank file');
    assert.ok(!/WPS|SIF/i.test(text));
    assert.equal((await call('GET', `/api/admin/hr/payroll/runs/${run.id}/bank.csv`, null, clerk)).status, 403, 'managers only');
    // The payslip: the owner's own; never another's
    const own = await call('GET', `/api/admin/hr/me/payslips/${run.id}.pdf`, null, worker);
    assert.equal(own.status, 200);
    assert.equal(own.body.subarray(0, 4).toString(), '%PDF');
    assert.equal((await call('GET', `/api/admin/hr/payroll/runs/${run.id}/payslips/${other}.pdf`, null, worker)).status, 403);
    assert.equal((await call('GET', '/api/admin/hr/me', null, worker)).body.file.payslips.length, 1);
    assert.equal((await call('GET', `/api/admin/hr/payroll/runs/${run.id}/payslips/${other}.pdf`, null, clerk)).status, 200, 'the payroll section');
});

test('backup: the payroll sheets go out and come back', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '150' });
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, await exportWorkbook(db));
    assert.equal(counts.hr_payroll_runs, 1);
    assert.equal(counts.hr_salary_structures, 1);
    assert.equal(pay.getRun(dst, run).employees[0].net, 150);
});

test('Codex #269: a termination stops the salary at its date; a terminated employee without a date is blocking', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '300' });
    hr.update(db, emp, { status: 'terminated', effective_date: '2026-11-10' }, BOSS);
    assert.equal(hr.get(db, emp).service_end_date, '2026-11-10', 'the effective date of the termination is kept');
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    const e = pay.getRun(db, run).employees[0];
    assert.equal(e.days_paid, 10);
    assert.equal(e.net, 100);
    const dec = pay.createRun(db, { period: '2026-12' }, BOSS);
    pay.calculate(db, dec, BOSS);
    assert.equal(pay.getRun(db, dec).employees.length, 0, 'no salary after leaving');
    // An employee terminated before this field existed: blocked until the date is written
    const old = hr.create(db, { name_ar: 'قديم', hire_date: '2026-01-01' }, BOSS);
    structure(old, '2026-01-01', { BASIC: '200' });
    db.prepare("UPDATE hr_employees SET status = 'terminated' WHERE id = ?").run(old);
    pay.calculate(db, dec, BOSS);
    assert.match(pay.getRun(db, dec).employees.find((x) => x.employee_id === old).errors.join(' '), /تاريخ انتهاء الخدمة/);
});

test('Codex #269: an instalment reserved by an approved run cannot also be repaid in cash; settlement never over-collects', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '400' });
    const adv = fin.addAdvance(db, emp, { amount: '100', installments: 1, first_month: '2026-11', agreement: 'اتفاق' }, { id: 5, name: 'x', manager: false });
    fin.advanceAction(db, adv, 'approve', {}, BOSS);
    fin.advanceAction(db, adv, 'disburse', { method: 'cash' }, BOSS);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    pay.action(db, run, 'approve', {}, OTHER);
    assert.throws(() => fin.advanceAction(db, adv, 'repay', { amount: '100', method: 'cash' }, BOSS), /محجوز|المتبقي/);
    pay.pay(db, run, { reference: 'TRX' }, BOSS);
    const a = fin.getAdvance(db, adv);
    assert.equal(a.outstanding, 0);
    assert.equal(a.repayments.reduce((s, r) => s + r.amount, 0), 100, 'never more than the principal');
});

test('Codex #269: a zero net is settled too (the instalment is repaid, not deducted again next month)', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '100' });
    const adv = fin.addAdvance(db, emp, { amount: '200', installments: 2, first_month: '2026-11', agreement: 'اتفاق' }, { id: 5, name: 'x', manager: false });
    fin.advanceAction(db, adv, 'approve', {}, BOSS);
    fin.advanceAction(db, adv, 'disburse', { method: 'cash' }, BOSS);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    assert.equal(pay.getRun(db, run).employees[0].net, 0);
    pay.action(db, run, 'approve', {}, OTHER);
    pay.pay(db, run, { reference: 'لا تحويل — صافٍ صفر' }, BOSS);
    assert.equal(pay.getRun(db, run).status, 'paid');
    assert.equal(fin.getAdvance(db, adv).outstanding, 100);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_payroll_payments').get().n, 0, 'no payment record for a zero net');
    assert.throws(() => pay.pay(db, run, { reference: 'again' }, BOSS), /مسير معتمد/);
    assert.equal(fin.getAdvance(db, adv).outstanding, 100, 'settled once');
});

test('Codex #270: an employee in service without an approved structure is a blocking error, not silently left out', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '300' });
    const none = hr.create(db, { name_ar: 'بلا هيكل', hire_date: '2026-01-01' }, BOSS);
    hr.create(db, { name_ar: 'يبدأ لاحقاً', hire_date: '2027-01-01' }, BOSS); // not in service in November: not listed
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    const r = pay.getRun(db, run);
    assert.equal(r.employees.length, 2);
    assert.match(r.employees.find((x) => x.employee_id === none).errors.join(' '), /لا يوجد هيكل راتب معتمد/);
    assert.throws(() => pay.action(db, run, 'approve', {}, OTHER), /أخطاء مانعة/);
});

test('Codex #270: a deduction reserved by an approved run cannot be reversed before the run is paid', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '400' });
    const vio = require('../src/hr-violations');
    const clerk = { id: 5, name: 'موظفة', manager: false };
    const v = vio.create(db, { type_id: vio.types(db)[0].id, nature: 'debt', employee_ids: [emp], occurred_on: '2026-11-01', description: 'دين' }, clerk);
    vio.act(db, v, 'notify', { text: 'إخطار' }, clerk);
    vio.act(db, v, 'defence', { text: 'يقر' }, clerk);
    vio.act(db, v, 'decide', { liability: 'employee', amount: '30', reason: 'ثبت' }, clerk);
    vio.act(db, v, 'approve', {}, BOSS);
    const rule = vio.addRule(db, { nature: 'debt', title: 'استرداد الديون', legal_reference: 'مرجع', effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, rule, 'approve', OTHER);
    vio.settle(db, v, { employee_id: emp, amount: '30', method: 'payroll' }, clerk);
    const sid = db.prepare('SELECT id FROM hr_violation_settlements').get().id;
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    pay.action(db, run, 'approve', {}, OTHER);
    assert.throws(() => vio.reverseSettlement(db, v, sid, 'خطأ', BOSS), /مسير/);
    pay.pay(db, run, { reference: 'TRX' }, BOSS);
    assert.equal(db.prepare('SELECT status FROM hr_violation_settlements WHERE id = ?').get(sid).status, 'paid');
});

test('Codex #270: an older run (outside the latest 60) keeps its id, period, status and totals', () => {
    const { db, emp, structure } = base();
    structure(emp, '2026-01-01', { BASIC: '100' });
    const first = pay.createRun(db, { period: '2026-01' }, BOSS);
    pay.calculate(db, first, BOSS);
    for (let i = 0; i < 61; i++) { const d = new Date(Date.UTC(2026, 1 + i, 1)).toISOString().slice(0, 7); pay.createRun(db, { period: d }, BOSS); }
    const r = pay.getRun(db, first);
    assert.equal(r.id, first);
    assert.equal(r.period, '2026-01');
    assert.equal(r.status, 'calculated');
    assert.equal(r.net, 100);
});
