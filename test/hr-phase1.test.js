/* الموارد البشرية — المرحلة 1 (3.75.0): the employee file, service history, contracts as versions, documents,
   renewals, files, expiry alerts (once per stage), the «hr» section, the employee's own file, the bank review,
   masking in the activity log, and the backup. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER, headers = {}) => {
        const raw = Buffer.isBuffer(body);
        const res = await fetch(base + url, {
            method, headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), Authorization: 'Bearer ' + token, ...headers },
            body: raw ? body : body ? JSON.stringify(body) : undefined
        });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), type };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    return { db, call, login };
}

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(100, 32)]);

test('employees: number, account link, service history with its date, no deletion, the «hr» section', async (t) => {
    const { db, call, login } = await start(t);
    const sales = staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'] });
    staff.create(db, { username: 'hrclerk', display_name: 'موظفة الموارد', password: 'pass-12345', permissions: ['hr'] });

    let r = await call('POST', '/api/admin/hr/employees', { name_ar: 'سالم الحارثي', department: 'المبيعات', job_title: 'مندوب', hire_date: '2026-01-05', user_id: sales.id, civil_id: '12345678' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const emp = r.body.employee;
    assert.equal(emp.emp_no, 'E-0001');
    assert.equal(emp.user.display_name, 'سالم');
    assert.equal((await call('POST', '/api/admin/hr/employees', { name_ar: 'آخر', user_id: sales.id })).status, 400, 'one employee per account');
    assert.equal((await call('POST', '/api/admin/hr/employees', { name_ar: 'خطأ', hire_date: '2026-13-40' })).status, 400);
    assert.equal((await call('POST', '/api/admin/hr/employees', { name_ar: '' })).status, 400);
    const second = (await call('POST', '/api/admin/hr/employees', { name_ar: 'فني', department: 'التركيب' })).body.employee;
    assert.equal(second.emp_no, 'E-0002');

    // A move with its effective date, kept in the history; the status change too
    r = await call('PATCH', `/api/admin/hr/employees/${emp.id}`, { department: 'الإدارة', effective_date: '2026-06-01', manager_employee_id: second.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const dep = r.body.history.find((h) => h.field === 'department');
    assert.deepEqual([dep.old_value, dep.new_value, dep.effective_date], ['المبيعات', 'الإدارة', '2026-06-01']);
    assert.equal(r.body.employee.manager.id, second.id);
    assert.equal((await call('PATCH', `/api/admin/hr/employees/${emp.id}`, { manager_employee_id: emp.id })).status, 400, 'not their own manager');
    assert.equal((await call('PATCH', `/api/admin/hr/employees/${emp.id}`, { status: 'gone' })).status, 400);
    r = await call('PATCH', `/api/admin/hr/employees/${emp.id}`, { status: 'archived' });
    assert.ok(r.body.history.some((h) => h.field === 'status' && h.new_label === 'مؤرشف'));
    assert.equal((await call('GET', '/api/admin/hr/employees')).body.employees.length, 1, 'archived ones are left out of the list');
    assert.equal((await call('GET', '/api/admin/hr/employees?status=archived')).body.employees.length, 1);
    assert.equal((await call('DELETE', `/api/admin/hr/employees/${emp.id}`)).status, 404, 'never deleted (no such route)');

    // The section: an employee without it cannot read HR; one with it can, without the bank in full
    const salem = await login('salem');
    assert.equal((await call('GET', '/api/admin/hr/employees', null, salem)).status, 403);
    assert.equal((await call('GET', `/api/admin/hr/employees/${second.id}`, null, salem)).status, 403);
    const clerk = await login('hrclerk');
    assert.equal((await call('GET', '/api/admin/hr/employees', null, clerk)).status, 200);
    assert.equal((await call('GET', '/api/admin/hr/meta', null, clerk)).body.full_bank, false);
});

test('the bank account: a change waits for another account\'s review; shown in full to managers only', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'hrclerk', display_name: 'موظفة الموارد', password: 'pass-12345', permissions: ['hr'] });
    staff.create(db, { username: 'boss', display_name: 'مدير ثانٍ', password: 'pass-12345', role: 'manager' });
    const clerk = await login('hrclerk');
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'علي' }, clerk)).body.employee;
    let r = await call('POST', `/api/admin/hr/employees/${emp.id}/bank`, { bank_name: 'بنك مسقط', bank_holder: 'Ali', bank_account: 'om61 0270 3680 2467 5120 017' }, clerk);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.employee.bank_account, null, 'not used before the review');
    assert.equal(r.body.employee.bank_pending.bank_account, '••••0017', 'masked for the clerk');
    assert.equal((await call('POST', `/api/admin/hr/employees/${emp.id}/bank/review`, { approve: true }, clerk)).status, 403, 'not a manager');
    // The general manager approves the clerk's request
    r = await call('POST', `/api/admin/hr/employees/${emp.id}/bank/review`, { approve: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.employee.bank_account, 'OM610270368024675120017', 'in full for a manager');
    assert.equal(r.body.employee.bank_reviewed_by, 'المدير العام');
    assert.ok(r.body.history.some((h) => h.field === 'bank_account' && h.new_value === '••••0017'), 'the history keeps it masked');
    assert.equal((await call('GET', `/api/admin/hr/employees/${emp.id}`, null, clerk)).body.employee.bank_account, '••••0017');
    // A manager's own request is reviewed by another manager, not by themselves
    await call('POST', `/api/admin/hr/employees/${emp.id}/bank`, { bank_account: 'OM000000000000000000099' });
    assert.equal((await call('POST', `/api/admin/hr/employees/${emp.id}/bank/review`, { approve: true })).status, 403);
    // Another manager declines it (a manager signs in with two-step codes: the review itself is tested here)
    const boss = db.prepare("SELECT id FROM staff_users WHERE username = 'boss'").get();
    hr.reviewBank(db, emp.id, false, { id: boss.id, name: 'مدير ثانٍ' });
    r = await call('GET', `/api/admin/hr/employees/${emp.id}`);
    assert.equal(r.body.employee.bank_pending, null);
    assert.equal(r.body.employee.bank_account, 'OM610270368024675120017', 'declined: the reviewed account stays');
    assert.equal((await call('POST', `/api/admin/hr/employees/${emp.id}/bank`, { bank_account: 'IBAN!!' })).status, 400);
    // The activity log never holds the numbers
    const log = JSON.stringify((await call('GET', '/api/admin/audit')).body);
    assert.ok(!log.includes('0270368024675120017') && !log.includes('0000000000000099'), 'bank numbers masked in the log');
});

test('contracts are versions: added, never rewritten into the past', async (t) => {
    const { call } = await start(t);
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'خالد' })).body.employee;
    const u = `/api/admin/hr/employees/${emp.id}/contracts`;
    assert.equal((await call('POST', u, { contract_type: 'limited', start_date: '2026-01-01' })).status, 400, 'a limited contract needs its end');
    assert.equal((await call('POST', u, { contract_type: 'x', start_date: '2026-01-01' })).status, 400);
    assert.equal((await call('POST', u, { contract_type: 'limited', start_date: '2026-01-01', end_date: '2025-12-01' })).status, 400);
    let r = await call('POST', u, { contract_type: 'limited', start_date: '2026-01-01', end_date: '2026-12-31', probation_end: '2026-03-31' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await call('POST', u, { contract_type: 'unlimited', start_date: '2025-06-01' })).status, 400, 'not before the last one');
    r = await call('POST', u, { contract_type: 'unlimited', start_date: '2027-01-01' });
    assert.deepEqual(r.body.contracts.map((c) => [c.version, c.type_label]), [[2, 'غير محدد المدة'], [1, 'محدد المدة']]);
});

test('documents: states, files checked and opened through the panel only, renewal as a new version', async (t) => {
    const { db, call } = await start(t);
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'سعيد' })).body.employee;
    const passport = hr.types(db).find((x) => x.name === 'جواز السفر');
    const soon = new Date(Date.now() + 4 * 3600_000 + 20 * 86400000).toISOString().slice(0, 10);
    let r = await call('POST', `/api/admin/hr/employees/${emp.id}/documents`, { type_id: passport.id, doc_number: 'P123456', issue_date: '2021-01-01', expiry_date: soon, renewal_cost: 25 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const docId = r.body.document_id;
    let d = r.body.documents.find((x) => x.id === docId);
    assert.equal(d.state, 'expiring');
    assert.equal(d.days_left, 20);
    assert.equal((await call('POST', `/api/admin/hr/employees/${emp.id}/documents`, { type_id: 9999 })).status, 400);
    assert.equal((await call('POST', `/api/admin/hr/employees/${emp.id}/documents`, { type_id: passport.id, issue_date: '2026-05-01', expiry_date: '2026-01-01' })).status, 400);

    // Files: the content must be what the type says; opened only signed in, and the opening is logged
    const fake = await call('POST', `/api/admin/hr/documents/${docId}/files`, Buffer.from('not a pdf at all'), OWNER, { 'Content-Type': 'application/pdf', 'X-File-Name': 'x.pdf' });
    assert.equal(fake.status, 400);
    r = await call('POST', `/api/admin/hr/documents/${docId}/files`, PDF, OWNER, { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('جواز.pdf') });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const f = r.body.documents.find((x) => x.id === docId).files[0];
    assert.equal(f.name, 'جواز.pdf');
    const got = await call('GET', `/api/admin/hr/documents/${docId}/files/${f.id}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.subarray(0, 4).toString(), '%PDF');
    assert.equal((await call('GET', `/api/admin/hr/documents/${docId}/files/${f.id}`, null, '')).status, 401);
    assert.ok((await call('GET', '/api/admin/audit')).body.entries.some((e) => e.action === 'فتح ملف وثيقة موظف'));

    // Attention list, then renewal: a new version; the old one is kept as «مجددة»
    assert.ok((await call('GET', '/api/admin/hr/documents/attention')).body.documents.some((x) => x.id === docId));
    assert.equal((await call('POST', `/api/admin/hr/documents/${docId}/renew`, { expiry_date: '2020-01-01' })).status, 400, 'after the old expiry');
    r = await call('POST', `/api/admin/hr/documents/${docId}/renew`, { issue_date: soon, expiry_date: '2036-01-01', renewal_cost: 30 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const renewed = r.body.documents.find((x) => x.id === r.body.document_id);
    assert.equal(renewed.previous_id, docId);
    assert.equal(renewed.doc_number, 'P123456', 'kept unless a new one is given');
    assert.equal(renewed.state, 'valid');
    assert.equal(r.body.documents.find((x) => x.id === docId).state, 'renewed');
    assert.equal((await call('POST', `/api/admin/hr/documents/${docId}/renew`, { expiry_date: '2040-01-01' })).status, 400, 'renewed once');
    assert.ok(!(await call('GET', '/api/admin/hr/documents/attention')).body.documents.some((x) => x.id === docId));
    // Verification and follow-up details may change; a renewed version may not
    assert.equal((await call('PATCH', `/api/admin/hr/documents/${renewed.id}`, { verified: true })).body.documents.find((x) => x.id === renewed.id).verified, true);
    assert.equal((await call('PATCH', `/api/admin/hr/documents/${docId}`, { notes: 'x' })).status, 400);
    // The document number is not written into the activity log
    assert.ok(!JSON.stringify((await call('GET', '/api/admin/audit')).body).includes('P123456'));
    d = null;
});

test('expiry alerts: the stage due now, once; past stages skipped; a failure retried', async (t) => {
    const db = openDatabase(':memory:');
    hr.ensureTables(db);
    const actor = { id: null, name: 'المدير العام' };
    const empId = hr.create(db, { name_ar: 'ناصر' }, actor);
    const type = hr.types(db)[0];
    const docId = hr.addDocument(db, empId, { type_id: type.id, expiry_date: '2027-01-20' }, actor);
    const sent = [];
    const ok = async (m) => { sent.push(m); };
    // 20 days left: the 30-day stage only (not 90 and 60 at once)
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2026-12-31' }), { sent: 1, failed: 0 });
    assert.match(sent[0].body, /خلال 20 يوماً/);
    assert.ok(!/\d{6}/.test(JSON.stringify(sent[0])), 'no ID numbers in the message');
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2027-01-01' }), { sent: 0, failed: 0 }, 'not again for the same stage');
    // The 7-day stage fails, then is retried
    const fail = async () => { throw new Error('offline'); };
    assert.deepEqual(await hr.sendAlerts(db, fail, { now: '2027-01-14' }), { sent: 0, failed: 1 });
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2027-01-15' }), { sent: 1, failed: 0 });
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2027-01-20' }), { sent: 1, failed: 0 }, 'the expiry day');
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2027-02-20' }), { sent: 0, failed: 0 }, 'not every day after');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_document_alerts WHERE document_id = ? AND ok = 1').get(docId).n, 5);
    // A renewed document is not alerted; nor an archived employee's
    hr.renewDocument(db, docId, { expiry_date: '2030-01-01' }, actor);
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2029-12-25' }), { sent: 1, failed: 0 }, 'the new version has its own stages');
    hr.update(db, empId, { status: 'archived' }, actor);
    assert.deepEqual(await hr.sendAlerts(db, ok, { now: '2029-12-31' }), { sent: 0, failed: 0 });
    assert.equal(hr.dueStage(100, [90, 60, 30, 7, 0]), null);
    assert.equal(hr.dueStage(45, [90, 60, 30, 7, 0]), 60);
    assert.equal(hr.dueStage(-3, [30]), null);
});

test('«ملفي»: each account its own file only, without the office notes or the bank number', async (t) => {
    const { db, call, login } = await start(t);
    const u = staff.create(db, { username: 'tech', display_name: 'فني', password: 'pass-12345', role: 'technician' });
    const mine = (await call('POST', '/api/admin/hr/employees', { name_ar: 'الفني', user_id: u.id, notes: 'ملاحظة داخلية' })).body.employee;
    await call('POST', `/api/admin/hr/employees/${mine.id}/bank`, { bank_account: 'OM610270368024675120017' });
    const other = (await call('POST', '/api/admin/hr/employees', { name_ar: 'زميل' })).body.employee;
    const tok = await login('tech');
    const r = await call('GET', '/api/admin/hr/me', null, tok);
    assert.equal(r.status, 200);
    assert.equal(r.body.file.employee.id, mine.id);
    assert.equal(r.body.file.employee.notes, undefined);
    assert.ok(!JSON.stringify(r.body).includes('0270368024675120017'));
    assert.equal((await call('GET', `/api/admin/hr/employees/${other.id}`, null, tok)).status, 403, 'no one else\'s file');
    const none = await login('tech');
    assert.equal((await call('GET', '/api/admin/hr/me', null, none)).status, 200);
});

test('backup: the HR sheets go out and come back (files and alerts stay only for documents that exist)', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const src = openDatabase(':memory:');
    hr.ensureTables(src);
    const actor = { id: null, name: 'المدير العام' };
    const e = hr.create(src, { name_ar: 'منى', department: 'المحاسبة' }, actor);
    hr.addContract(src, e, { contract_type: 'unlimited', start_date: '2026-01-01' }, actor);
    hr.addDocument(src, e, { type_id: hr.types(src)[0].id, expiry_date: '2030-01-01' }, actor);
    const file = await exportWorkbook(src);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, file);
    assert.equal(counts.hr_employees, 1);
    assert.equal(counts.hr_contracts, 1);
    assert.equal(counts.hr_documents, 1);
    assert.equal(hr.list(dst).employees[0].department, 'المحاسبة');
});

test('restore: a document from another database that reuses an ID never keeps this one\'s files or alerts (Codex #261)', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const actor = { id: null, name: 'المدير العام' };
    // The other database: document 1 is Huda's passport
    const other = openDatabase(':memory:');
    hr.ensureTables(other);
    const huda = hr.create(other, { name_ar: 'هدى' }, actor);
    hr.addDocument(other, huda, { type_id: hr.types(other)[1].id, doc_number: 'H1', expiry_date: '2031-01-01' }, actor);
    const file = await exportWorkbook(other);
    // This database: document 1 is Saeed's ID card, with a file and a sent alert
    const db = openDatabase(':memory:');
    hr.ensureTables(db);
    const saeed = hr.create(db, { name_ar: 'سعيد' }, actor);
    const doc = hr.addDocument(db, saeed, { type_id: hr.types(db)[0].id, doc_number: 'S1', expiry_date: '2027-01-01' }, actor);
    hr.addFile(db, doc, { name: 'id.pdf', mime: 'application/pdf', data: Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(20)]) }, actor);
    db.prepare('INSERT INTO hr_document_alerts (document_id, stage, ok, attempts) VALUES (?, 30, 1, 1)').run(doc);
    await restoreWorkbook(db, file);
    assert.equal(hr.getDocument(db, doc).doc_number, 'H1', 'the ID now holds the other database\'s document');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_document_files').get().n, 0, 'Saeed\'s file is not shown on Huda\'s passport');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_document_alerts').get().n, 0);
    // The same database restored onto itself keeps its files
    const self = await exportWorkbook(db);
    hr.addFile(db, doc, { name: 'p.pdf', mime: 'application/pdf', data: Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(20)]) }, actor);
    await restoreWorkbook(db, self);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_document_files').get().n, 1);
});

test('deleting a sign-in account linked to an employee keeps the employee, unlinked (Codex #261)', async (t) => {
    const { db, call } = await start(t);
    const u = staff.create(db, { username: 'gone', display_name: 'سيغادر', password: 'pass-12345', permissions: ['quotes'] });
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'موظف مرتبط', user_id: u.id })).body.employee;
    const r = await call('DELETE', `/api/admin/users/${u.id}`);
    assert.ok(r.status === 204 || r.status === 200, String(r.status));
    assert.ok(!db.prepare('SELECT 1 FROM staff_users WHERE id = ?').get(u.id));
    const after = (await call('GET', `/api/admin/hr/employees/${emp.id}`)).body.employee;
    assert.equal(after.user_id, null);
    assert.equal(after.name_ar, 'موظف مرتبط');
});
