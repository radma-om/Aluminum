/* الموارد البشرية — المرحلة 8 (3.82.0): the security tests of section 21.2 over HTTP, with real sign-ins:
   no colleague's payslip / document / file by changing an id; bank details masked for everyone but managers;
   no self-approval; two approvals at once give one; files never public; no secret in the activity log or in a
   notification; who did what is traceable. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const push = require('../src/push');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');
const pay = require('../src/hr-payroll');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };
const IBAN = 'OM610270368024675120017';
const CIVIL = '12345678';

async function setup(t) {
    // Every notification is captured here (nothing reaches a real device)
    const sent = [];
    const realSend = push.send;
    push.send = async (db, keys, message) => { sent.push({ keys, message }); return 0; };
    t.after(() => { push.send = realSend; });
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const urlBase = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER, raw = null) => {
        const headers = { Authorization: token ? 'Bearer ' + token : '' };
        if (!raw) headers['Content-Type'] = 'application/json'; else Object.assign(headers, raw.headers);
        const res = await fetch(urlBase + url, { method, headers, body: raw ? raw.body : body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    const a = staff.create(db, { username: 'worker1', display_name: 'عامل أ', password: 'pass-12345', permissions: ['quotes'] });
    const b = staff.create(db, { username: 'worker2', display_name: 'عامل ب', password: 'pass-12345', permissions: ['quotes'] });
    staff.create(db, { username: 'hrclerk', display_name: 'الموارد', password: 'pass-12345', permissions: ['hr'] });
    staff.create(db, { username: 'store', display_name: 'أمين المستودع', password: 'pass-12345', permissions: ['purchases'] });
    staff.create(db, { username: 'payclerk', display_name: 'محاسب الرواتب', password: 'pass-12345', permissions: ['payroll'] });
    const ea = hr.create(db, { name_ar: 'الموظف أ', user_id: a.id, hire_date: '2025-01-01', civil_id: CIVIL }, BOSS);
    const eb = hr.create(db, { name_ar: 'الموظف ب', user_id: b.id, hire_date: '2025-01-01' }, BOSS);
    for (const e of [ea, eb]) {
        const s = pay.addStructure(db, e, { effective_from: '2025-01-01', lines: { BASIC: '300' } }, BOSS);
        pay.approveStructure(db, s, OTHER);
    }
    hr.requestBank(db, eb, { bank_name: 'بنك', bank_holder: 'B', bank_account: IBAN }, { id: 5, name: 'x' });
    hr.reviewBank(db, eb, true, BOSS);
    const tokens = { a: await login('worker1'), b: await login('worker2'), hr: await login('hrclerk'), store: await login('store'), pay: await login('payclerk') };
    return { db, call, tokens, ea, eb, sent };
}

test('no colleague\'s payslip, file, document or record by changing an id', async (t) => {
    const { db, call, tokens, ea, eb } = await setup(t);
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, OTHER);
    pay.action(db, run, 'approve', {}, BOSS);
    assert.equal((await call('GET', `/api/admin/hr/me/payslips/${run}.pdf`, null, tokens.a)).status, 200, 'own payslip');
    assert.equal((await call('GET', `/api/admin/hr/payroll/runs/${run}/payslips/${eb}.pdf`, null, tokens.a)).status, 403, 'a colleague\'s by its id');
    assert.equal((await call('GET', `/api/admin/hr/me/payslips/${run + 1}.pdf`, null, tokens.a)).status, 404, 'a run they are not in');
    assert.equal((await call('GET', `/api/admin/hr/employees/${eb}`, null, tokens.a)).status, 403);
    assert.equal((await call('GET', `/api/admin/hr/employees/${eb}/ledger`, null, tokens.a)).status, 403);
    // A document file: through the signed-in panel with the section only — never public
    const typeId = hr.types(db)[0].id;
    const doc = hr.addDocument(db, eb, { type_id: typeId, doc_number: 'P-1', expiry_date: '2027-01-01' }, BOSS);
    const pdf = Buffer.from('%PDF-1.4\n%test\n');
    const up = await call('POST', `/api/admin/hr/documents/${doc}/files`, null, tokens.hr, { headers: { 'Content-Type': 'application/pdf', 'x-file-name': 'p.pdf' }, body: pdf });
    assert.equal(up.status, 201);
    const fileId = db.prepare('SELECT id FROM hr_document_files WHERE document_id = ?').get(doc).id;
    assert.equal((await call('GET', `/api/admin/hr/documents/${doc}/files/${fileId}`, null, '')).status, 401, 'no session: refused');
    assert.equal((await call('GET', `/api/admin/hr/documents/${doc}/files/${fileId}`, null, tokens.a)).status, 403, 'another employee');
    assert.equal((await call('GET', `/api/admin/hr/documents/${doc}/files/${fileId}`, null, tokens.store)).status, 403, 'the store keeper');
    assert.equal((await call('GET', `/api/admin/hr/documents/${doc}/files/${fileId}`, null, tokens.hr)).status, 200);
    // A file that is not what it says is refused
    const fake = await call('POST', `/api/admin/hr/documents/${doc}/files`, null, tokens.hr, { headers: { 'Content-Type': 'application/pdf', 'x-file-name': 'x.pdf' }, body: Buffer.from('<script>alert(1)</script>') });
    assert.equal(fake.status, 400);
    // The employee's own leave and portal never take another id
    const r = await call('POST', '/api/admin/hr/me/claim', { category: 'نقل', reason: 'وقود', amount: '1', employee_id: eb }, tokens.a);
    assert.equal(fin.expenses(db, { employeeId: ea }).length, 1);
    assert.equal(fin.expenses(db, { employeeId: eb }).length, 0, `the claim ${r.body.id} went to their own file`);
    void ea;
});

test('bank details: full for managers only — masked for HR, payroll and everyone else, in screens and exports', async (t) => {
    const { db, call, tokens, eb } = await setup(t);
    const asHr = (await call('GET', `/api/admin/hr/employees/${eb}`, null, tokens.hr)).body;
    assert.ok(!JSON.stringify(asHr).includes(IBAN), 'HR sees it masked');
    assert.match(JSON.stringify(asHr), /••••0017/);
    assert.equal((await call('GET', `/api/admin/hr/employees/${eb}`, null, tokens.store)).status, 403, 'the store keeper has no HR file');
    const asOwner = (await call('GET', `/api/admin/hr/employees/${eb}`)).body;
    assert.ok(JSON.stringify(asOwner).includes(IBAN));
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, BOSS);
    const asPay = (await call('GET', `/api/admin/hr/payroll/runs/${run}`, null, tokens.pay)).body;
    assert.ok(!JSON.stringify(asPay).includes(IBAN));
    const rep = (await call('GET', '/api/admin/hr/reports/payroll_summary?from=2026-11&to=2026-11', null, tokens.pay)).body;
    assert.ok(!JSON.stringify(rep).includes(IBAN));
    const csv = await call('GET', '/api/admin/hr/reports/payroll_summary.csv?from=2026-11&to=2026-11', null, tokens.pay);
    assert.ok(!csv.body.toString('utf8').includes(IBAN));
    assert.equal((await call('GET', `/api/admin/hr/payroll/runs/${run}/bank.csv`, null, tokens.pay)).status, 403, 'the bank file: managers only');
});

test('no self-approval anywhere; two approvals at the same moment give one', async (t) => {
    const { db, call, tokens, ea } = await setup(t);
    const me = { id: null, name: 'المدير العام', manager: true };
    // The general manager records, then tries to approve their own
    const x = fin.addExpense(db, ea, { kind: 'claim', category: 'نقل', reason: 'وقود', amount: '3' }, me);
    assert.throws(() => fin.expenseAction(db, x, 'approve', {}, me), /حساب آخر/);
    const adv = fin.addAdvance(db, ea, { amount: '10', installments: 1, first_month: '2026-12', agreement: 'اتفاق' }, me);
    assert.throws(() => fin.advanceAction(db, adv, 'approve', {}, me), /حساب آخر/);
    const s = pay.addStructure(db, ea, { effective_from: '2026-12-01', lines: { BASIC: '310' } }, me);
    assert.throws(() => pay.approveStructure(db, s, me), /غير الذي كتبه/);
    const run = pay.createRun(db, { period: '2026-11' }, me);
    pay.calculate(db, run, me);
    assert.equal((await call('POST', `/api/admin/hr/payroll/runs/${run}/approve`)).status, 403, 'the calculator never approves');
    // Calculated by another manager: two approvals sent at once — exactly one wins, the other is refused
    pay.calculate(db, run, OTHER);
    const [r1, r2] = await Promise.all([call('POST', `/api/admin/hr/payroll/runs/${run}/approve`), call('POST', `/api/admin/hr/payroll/runs/${run}/approve`)]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 400]);
    // Two payments of the whole run at once: the net is paid once
    const [p1, p2] = await Promise.all([call('POST', `/api/admin/hr/payroll/runs/${run}/pay`, { reference: 'T1' }), call('POST', `/api/admin/hr/payroll/runs/${run}/pay`, { reference: 'T2' })]);
    assert.ok([p1.status, p2.status].includes(200));
    assert.equal(db.prepare('SELECT SUM(amount_bz) AS s FROM hr_payroll_payments WHERE run_id = ?').get(run).s, 600000, 'never twice');
    void tokens;
});

test('no secret in the activity log or in a notification; who did what is kept', async (t) => {
    const { db, call, tokens, ea, eb, sent } = await setup(t);
    // A bank change requested over HTTP: the log keeps the action, never the number
    await call('POST', `/api/admin/hr/employees/${ea}/bank`, { bank_name: 'بنك', bank_holder: 'A', bank_account: 'OM999999999999999999999' }, tokens.hr);
    await call('PATCH', `/api/admin/hr/employees/${ea}`, { civil_id: '87654321' }, tokens.hr);
    const log = db.prepare("SELECT details_json, path FROM audit_log WHERE path LIKE '%/hr/%'").all();
    assert.ok(log.length >= 2);
    const text = JSON.stringify(log);
    assert.ok(!text.includes('OM999999999999999999999') && !text.includes('87654321') && !text.includes(CIVIL), 'masked in the log');
    for (const l of log) assert.ok(!/OM\d{6,}|\d{8}/.test(l.path), 'nothing secret in a URL');
    // The payslip notice and the leave notice: short, no amount, no account, a link that needs signing in
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    pay.calculate(db, run, OTHER);
    await call('POST', `/api/admin/hr/payroll/runs/${run}/approve`);
    const time = require('../src/hr-time');
    const t2 = time.leaveTypes(db).find((x) => x.pay_percent === 0);
    const l = (await call('POST', '/api/admin/hr/me/leave', { type_id: t2.id, from_date: '2026-12-01', to_date: '2026-12-01' }, tokens.b)).body.id;
    await call('POST', `/api/admin/hr/time/leaves/${l}/approve`, {}, tokens.hr);
    await new Promise((r) => setImmediate(r));
    const notes = sent.filter((s) => /hr-/.test(s.message.tag || ''));
    assert.ok(notes.some((s) => s.message.tag === 'hr-payslip') && notes.some((s) => s.message.tag === 'hr-leave'));
    for (const s of notes) {
        const m = JSON.stringify(s.message);
        assert.ok(!/\d+\.\d{3}|300|OM\d|ر\.ع/.test(m), `no amount or account in «${m}»`);
        assert.match(s.message.url, /^\/admin#/);
    }
    // Traceable: who calculated, approved, paid
    await call('POST', `/api/admin/hr/payroll/runs/${run}/pay`, { reference: 'TRX-9' });
    const r = db.prepare('SELECT calculated_by, approved_by FROM hr_payroll_runs WHERE id = ?').get(run);
    assert.deepEqual([r.calculated_by, r.approved_by], ['مدير ثانٍ', 'المدير العام']);
    assert.ok(db.prepare('SELECT recorded_by FROM hr_payroll_payments WHERE run_id = ?').all(run).every((p) => p.recorded_by === 'المدير العام'));
    void eb;
});
