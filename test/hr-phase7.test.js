/* الموارد البشرية — المرحلة 7 (3.81.0): dashboard, actual cost (accrual), reports with the same access as the
   screens, performance indicators reviewed by another account, the employee's portal and the payslip notice. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');
const pay = require('../src/hr-payroll');
const rep = require('../src/hr-reports');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };
const CLERK = { id: 5, name: 'الموارد', manager: false };
const MANAGER_USER = { role: 'manager', permissions: [] };
const HR_USER = { role: 'staff', permissions: ['hr'] };
const PAY_USER = { role: 'staff', permissions: ['payroll'] };

function base() {
    const db = openDatabase(':memory:');
    rep.ensureTables(db);
    const emp = hr.create(db, { name_ar: 'سالم', hire_date: '2026-01-01', department: 'التركيب', cost_center: 'CC-INST' }, BOSS);
    const structure = (empId, lines) => { const id = pay.addStructure(db, empId, { effective_from: '2026-01-01', lines }, BOSS); pay.approveStructure(db, id, OTHER); };
    return { db, emp, structure };
}

test('cost (accrual): wages + employer share + company expenses and claims once; an advance is not a cost; a month without payroll is incomplete', () => {
    const { db, emp, structure } = base();
    structure(emp, { BASIC: '300', HOUSING: '50' });
    // An advance of 100 with an instalment of 50 deducted this month: the wage cost stays 350
    const adv = fin.addAdvance(db, emp, { amount: '100', installments: 2, first_month: '2026-11', agreement: 'اتفاق' }, CLERK);
    fin.advanceAction(db, adv, 'approve', {}, BOSS);
    fin.advanceAction(db, adv, 'disburse', { method: 'cash' }, BOSS);
    const x1 = fin.addExpense(db, emp, { kind: 'company', category: 'تصاريح وتجديد وثائق', reason: 'تجديد تصريح', expense_date: '2026-11-05', amount: '20', cost_center: 'CC-ADMIN' }, CLERK);
    fin.expenseAction(db, x1, 'approve', {}, BOSS);
    const x2 = fin.addExpense(db, emp, { kind: 'claim', category: 'نقل ووقود', reason: 'وقود', expense_date: '2026-11-06', amount: '5' }, CLERK);
    fin.expenseAction(db, x2, 'approve', {}, BOSS);
    fin.expenseAction(db, x2, 'pay', { method: 'cash', paid_on: '2026-11-07' }, BOSS);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    let c = rep.cost(db, { month: '2026-11' }, MANAGER_USER);
    assert.equal(c.employees.find((e) => e.employee_id === emp).total, 25, 'no approved payroll yet: only the expenses');
    assert.equal(c.incomplete, true);
    pay.action(db, run, 'approve', {}, OTHER);
    // Someone added later, in service in November, outside the approved run
    const other = hr.create(db, { name_ar: 'أحمد', hire_date: '2026-01-01', department: 'المبيعات' }, BOSS);
    c = rep.cost(db, { month: '2026-11' }, MANAGER_USER);
    const s = c.employees.find((e) => e.employee_id === emp);
    assert.equal(s.wages, 350, 'the instalment deducted does not lower the wage cost');
    assert.equal(s.expenses, 20);
    assert.equal(s.claims, 5, 'the claim once, on its expense date (not again when paid)');
    assert.equal(s.total, 375);
    assert.equal(s.cash_paid, 5, 'cash apart: the claim paid; the salary not paid yet');
    assert.equal(s.incomplete, false);
    assert.equal(c.employees.find((e) => e.employee_id === other).incomplete, true, 'in service without payroll: incomplete, not a low cost');
    assert.deepEqual(c.by_cost_center.map((x) => [x.name, x.total]).sort(), [['CC-ADMIN', 20], ['CC-INST', 355]]);
    assert.throws(() => rep.cost(db, { month: '2026-11' }, HR_USER), /للإدارة وقسم «الرواتب»/);
    assert.equal(rep.cost(db, { month: '2026-11' }, PAY_USER).total, 375);
});

test('dashboard and reports: each account sees only its sections, the same rule for the file', () => {
    const { db, emp, structure } = base();
    structure(emp, { BASIC: '300' });
    const hrOnly = rep.dashboard(db, { month: '2026-11' }, HR_USER);
    assert.ok(hrOnly.people && !hrOnly.payroll && !hrOnly.incentives && !hrOnly.violations);
    assert.equal(hrOnly.people.active, 1);
    const payOnly = rep.dashboard(db, { month: '2026-11' }, PAY_USER);
    assert.ok(payOnly.payroll && !payOnly.people);
    const all = rep.dashboard(db, { month: '2026-11' }, MANAGER_USER);
    assert.ok(all.people && all.payroll && all.incentives && all.violations);
    assert.throws(() => rep.dashboard(db, {}, { role: 'staff', permissions: ['quotes'] }), /لا صلاحية/);
    const keys = (u) => rep.reportList(u).map((r) => r.key);
    assert.ok(!keys(HR_USER).includes('payroll') && !keys(HR_USER).includes('cost') && keys(HR_USER).includes('employees'));
    assert.ok(keys(PAY_USER).includes('payroll') && !keys(PAY_USER).includes('employees') && !keys(PAY_USER).includes('violations'));
    assert.throws(() => rep.report(db, 'payroll', {}, HR_USER), /لا صلاحية/);
    assert.throws(() => rep.report(db, 'violations', {}, PAY_USER), /لا صلاحية/);
    assert.throws(() => rep.report(db, 'audit', {}, PAY_USER), /لا صلاحية/);
    const r = rep.report(db, 'employees', {}, HR_USER);
    assert.ok(r.csv.startsWith('\ufeff'), 'UTF-8 with BOM (Arabic in Excel)');
    assert.match(r.csv, /سالم/);
    assert.ok(!/civil/i.test(r.csv));
});

test('reports: payroll summary masks the account; CSV cells cannot start a formula', () => {
    const { db, emp, structure } = base();
    structure(emp, { BASIC: '300' });
    hr.update(db, emp, { name_ar: '=HYPERLINK("x")' }, BOSS);
    hr.requestBank(db, emp, { bank_name: 'بنك', bank_holder: 'Salem', bank_account: 'OM610270368024675120017' }, CLERK);
    hr.reviewBank(db, emp, true, BOSS);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    const r = rep.report(db, 'payroll_summary', { from: '2026-11', to: '2026-11' }, PAY_USER);
    assert.equal(r.rows[0].bank, '••••0017');
    assert.equal(r.rows[0].status, 'محسوب', 'codes read as the screens show them');
    assert.equal(r.rows[0].kind, 'أساسي');
    assert.ok(!r.csv.includes('OM610270368024675120017'));
    assert.ok(r.csv.includes(`"'=HYPERLINK(""x"")"`), 'a formula is neutralised');
    assert.throws(() => rep.report(db, 'payroll', { from: '2026-12', to: '2026-01' }, PAY_USER), /قبل بدايتها/);
});

test('performance indicators: a source, a target and an actual; missing data is «insufficient», never a weak score; reviewed by another account', () => {
    const { db, emp } = base();
    const k = rep.saveKpi(db, { name: 'التركيبات المكتملة', source: 'installations', unit: 'أمر' }, CLERK);
    const m = rep.saveKpi(db, { name: 'رضا العملاء', source: 'manual', unit: '%' }, CLERK);
    // No account linked: no actual
    const r1 = rep.setResult(db, { kpi_id: k, employee_id: emp, period: '2026-11', target: 10, weight: 50 }, CLERK);
    let res = rep.kpiResults(db, { period: '2026-11' })[0];
    assert.equal(res.actual, null);
    assert.match(res.data_note, /بيانات غير كافية/);
    assert.throws(() => rep.reviewResult(db, r1, OTHER), /بيانات غير كافية/);
    // Linked: counted from the books (no work orders → 0, a real count)
    const acc = staff.create(db, { username: 'tech1', display_name: 'فني', password: 'pass-12345', permissions: ['quotes'] });
    hr.update(db, emp, { user_id: acc.id }, BOSS);
    rep.setResult(db, { kpi_id: k, employee_id: emp, period: '2026-11', target: 10 }, CLERK);
    res = rep.kpiResults(db, { period: '2026-11' }).find((x) => x.kpi_id === k);
    assert.equal(res.actual, 0);
    // Manual: needs its source
    assert.throws(() => rep.setResult(db, { kpi_id: m, employee_id: emp, period: '2026-11', target: 90, actual: 85 }, CLERK), /مصدر القيمة/);
    const r2 = rep.setResult(db, { kpi_id: m, employee_id: emp, period: '2026-11', target: 90, actual: 85, data_note: 'استبيان العملاء' }, CLERK);
    assert.throws(() => rep.reviewResult(db, r2, CLERK), /حساب غير الذي أدخلها/);
    assert.throws(() => rep.reviewResult(db, r2, { id: acc.id, name: 'فني', manager: false }), /لا يعتمد الموظف نتيجته/);
    rep.reviewResult(db, r2, OTHER);
    assert.equal(rep.kpiResults(db, { period: '2026-11' }).find((x) => x.id === r2).achievement, 94.4);
    assert.throws(() => rep.setResult(db, { kpi_id: m, employee_id: emp, period: '2026-11', actual: 99, data_note: 'x' }, CLERK), /معتمدة/);
});

test('HTTP: the portal (own only), requests for oneself, a defence on a notified violation, the payslip notice, an audited export', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const urlBase = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(urlBase + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, type, body: type.includes('json') ? await res.json() : await res.text() };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    const acc = staff.create(db, { username: 'worker', display_name: 'عامل', password: 'pass-12345', permissions: ['quotes'] });
    staff.create(db, { username: 'hrclerk', display_name: 'الموارد', password: 'pass-12345', permissions: ['hr'] });
    const mine = hr.create(db, { name_ar: 'العامل', user_id: acc.id, hire_date: '2025-01-01' }, BOSS);
    const other = hr.create(db, { name_ar: 'زميل', hire_date: '2025-01-01' }, BOSS);
    const worker = await login('worker');
    const clerk = await login('hrclerk');
    // Requests for themselves only, whatever id they send
    let r = await call('POST', '/api/admin/hr/me/advance', { amount: '50', installments: 2, first_month: '2027-01', reason: 'ظرف طارئ', employee_id: other }, worker);
    assert.equal(r.status, 201);
    assert.equal(fin.getAdvance(db, r.body.id).employee_id, mine);
    r = await call('POST', '/api/admin/hr/me/claim', { category: 'نقل ووقود', reason: 'وقود مهمة', amount: '4.500', expense_date: '2026-11-03' }, worker);
    assert.equal(r.status, 201);
    const portal = (await call('GET', '/api/admin/hr/me/portal', null, worker)).body;
    assert.equal(portal.advances.length, 1);
    assert.equal(portal.claims.length, 1);
    assert.equal(portal.claims[0].amount, 4.5);
    // The employee never reaches the reports
    assert.equal((await call('GET', '/api/admin/hr/reports', null, worker)).status, 403);
    assert.equal((await call('GET', '/api/admin/hr/reports/payroll.csv', null, clerk)).status, 403, 'the hr section has no payroll report');
    // A violation they were told of: their defence goes on its record; another's is out of reach
    const vio = require('../src/hr-violations');
    const v = vio.create(db, { type_id: vio.types(db)[0].id, nature: 'debt', employee_ids: [mine], occurred_on: '2026-11-01', description: 'دين' }, BOSS);
    const v2 = vio.create(db, { type_id: vio.types(db)[0].id, nature: 'debt', employee_ids: [other], occurred_on: '2026-11-01', description: 'دين' }, BOSS);
    assert.equal((await call('POST', `/api/admin/hr/me/violations/${v}/defence`, { text: 'لم أكن في الموقع' }, worker)).status, 404, 'not notified yet: not shown to them');
    vio.act(db, v, 'notify', { text: 'كتابياً' }, BOSS);
    vio.act(db, v2, 'notify', { text: 'كتابياً' }, BOSS);
    assert.equal((await call('POST', `/api/admin/hr/me/violations/${v}/defence`, { text: 'لم أكن في الموقع' }, worker)).status, 200);
    assert.match(vio.get(db, v).steps.find((s) => s.kind === 'defence').text, /قدّمه الموظف عبر البوابة/);
    assert.equal((await call('POST', `/api/admin/hr/me/violations/${v2}/defence`, { text: 'x' }, worker)).status, 404);
    // An export is written in the activity log, without the rows
    const csv = await call('GET', '/api/admin/hr/reports/employees.csv', null, clerk);
    assert.equal(csv.status, 200);
    assert.match(csv.type, /text\/csv/);
    const log = db.prepare("SELECT * FROM audit_log WHERE action LIKE 'تصدير تقرير%' ORDER BY id DESC").get();
    assert.ok(log && !/العامل/.test(log.details_json));
    // The payslip notice: sent with no amount (no device here: nothing reaches outside)
    const s = pay.addStructure(db, mine, { effective_from: '2025-01-01', lines: { BASIC: '200' } }, BOSS);
    pay.approveStructure(db, s, OTHER);
    const s2 = pay.addStructure(db, other, { effective_from: '2025-01-01', lines: { BASIC: '200' } }, BOSS);
    pay.approveStructure(db, s2, OTHER);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, OTHER);
    assert.equal((await call('POST', `/api/admin/hr/payroll/runs/${run}/approve`)).status, 200);
    const dash = (await call('GET', '/api/admin/hr/reports/dashboard?month=2026-11')).body;
    assert.equal(dash.payroll.net, 400);
    assert.equal(dash.payroll.unpaid, 400);
});

test('backup: the indicators go out and come back', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const { db, emp } = base();
    const k = rep.saveKpi(db, { name: 'مؤشر', source: 'manual' }, CLERK);
    rep.setResult(db, { kpi_id: k, employee_id: emp, period: '2026-11', target: 5, actual: 4, data_note: 'سجل' }, CLERK);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, await exportWorkbook(db));
    assert.equal(counts.hr_kpi_results, 1);
    assert.equal(rep.kpiResults(dst, { period: '2026-11' })[0].actual, 4);
});

test('Codex #274: sales and collection indicators read the real invoices and payments; report rows carry only their columns', () => {
    const { db, emp, structure } = base();
    const acc = staff.create(db, { username: 'seller', display_name: 'بائع', password: 'pass-12345', permissions: ['quotes'] });
    hr.update(db, emp, { user_id: acc.id }, BOSS);
    // An invoice of 110 (100 before VAT) issued in November by the seller, 55 paid in November
    db.exec(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date, status, created_by)
             VALUES ('INV-1', 'k1', 'عميل', '96891111111', '[]', 100, 100, 10, 10, 110, '2026-11-03', 'issued', 'بائع')`);
    db.exec("INSERT INTO payments (invoice_id, amount, method, paid_on) VALUES ((SELECT id FROM invoices WHERE number = 'INV-1'), 55, 'cash', '2026-11-10')");
    const sales = rep.saveKpi(db, { name: 'المبيعات', source: 'sales_net' }, CLERK);
    const coll = rep.saveKpi(db, { name: 'التحصيل', source: 'collection' }, CLERK);
    rep.setResult(db, { kpi_id: sales, employee_id: emp, period: '2026-11', target: 1000 }, CLERK);
    rep.setResult(db, { kpi_id: coll, employee_id: emp, period: '2026-11', target: 1000 }, CLERK);
    const res = rep.kpiResults(db, { period: '2026-11' });
    assert.equal(res.find((r) => r.kpi_id === sales).actual, 100);
    assert.equal(res.find((r) => r.kpi_id === coll).actual, 50, '55 paid × 100/110');
    // The full account never travels in a report row
    structure(emp, { BASIC: '300' });
    hr.requestBank(db, emp, { bank_name: 'بنك', bank_holder: 'S', bank_account: 'OM610270368024675120017' }, CLERK);
    hr.reviewBank(db, emp, true, BOSS);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    const r = rep.report(db, 'payroll_summary', { from: '2026-11', to: '2026-11' }, PAY_USER);
    assert.ok(!JSON.stringify(r.rows).includes('OM610270368024675120017'));
    assert.deepEqual(Object.keys(r.rows[0]).sort(), r.columns.map((c) => c[0]).sort());
});

test('Codex #277: a past month keeps its department and cost centre after a transfer; the cost report preview has its own route', async (t) => {
    const { db, emp, structure } = base();
    structure(emp, { BASIC: '300' });
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    pay.action(db, run, 'approve', {}, OTHER);
    hr.update(db, emp, { department: 'المبيعات', cost_center: 'CC-NEW', effective_date: '2026-12-01' }, BOSS);
    const c = rep.cost(db, { month: '2026-11' }, MANAGER_USER);
    assert.deepEqual(c.by_department.map((x) => x.name), ['التركيب'], 'November stays where it was');
    assert.deepEqual(c.by_cost_center.map((x) => x.name), ['CC-INST']);
    assert.equal(rep.report(db, 'cost', { from: '2026-11', to: '2026-11' }, MANAGER_USER).rows[0].cost_center, 'CC-INST');
    // HTTP: the summary and the report are two routes
    const http = require('node:http');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const get = async (u) => (await fetch(`http://127.0.0.1:${server.address().port}${u}`, { headers: { Authorization: 'Bearer ' + OWNER } })).json();
    const preview = await get('/api/admin/hr/reports/cost?from=2026-11&to=2026-11');
    assert.ok(Array.isArray(preview.rows) && preview.columns.length, 'the report preview');
    const summary = await get('/api/admin/hr/reports/cost-summary?month=2026-11');
    assert.equal(summary.total, 300);
});
