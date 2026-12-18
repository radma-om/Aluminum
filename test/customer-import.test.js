/* 3.83.0 — customer import from Daftra (docs/tasks/2026-12-18-erp-sales-purchases-inventory.md, C01–C08)
   and the customers list template. Synthetic customers only: names and numbers are invented. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const JSZip = require('jszip');
const { openDatabase } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const customers = require('../src/customers');
const imp = require('../src/customer-import');
const staff = require('../src/staff');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const M = { id: null, name: 'المدير', manager: true };
const HEAD = 'ClientNumber,BusinessName,FirstName,LastName,Email,Address1,Address2,City,State,PostalCode,Phone1,Phone2,CountryCode,LastLogin,StaffID,FollowUpStatus,Category,BusinessNumber1,BusinessNumber2,BirthDate,Gender,MapLocation,CreditLimitAmount,CreditLimitPeriod,NationalID';
const CHEAD = 'BusinessName,ClientNumber,Email,FirstName,LastName,HomePhone,mobile';
const row = ({ id = '', name = '', email = '', city = '', state = '', phone1 = '', phone2 = '', map = '', staffId = '1' }) =>
    [id, name, '', '', email, '', '', city, state, '', phone1, phone2, 'OM', '', staffId, '', '', '', '', '0000-00-00', '', map, '0', '0', ''].map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');
const csvOf = (rows) => '\ufeff' + [HEAD, ...rows.map(row)].join('\r\n') + '\r\n';
async function zipOf(rows, contacts = null) {
    const z = new JSZip();
    z.file('Clients.csv', csvOf(rows));
    if (contacts) z.file('Client_contacts.csv', '\ufeff' + [CHEAD, ...contacts].join('\r\n'));
    return z.generateAsync({ type: 'nodebuffer' });
}
const db0 = () => { const db = openDatabase(':memory:'); imp.ensureTables(db); return db; };
const run = async (db, rows, contacts, opts = {}) => imp.preview(db, { buffer: await zipOf(rows, contacts), fileName: 'Backup_backup_777_20261218.zip', ...opts }, M);
const decisions = (db, id) => db.prepare('SELECT row_no, decision FROM import_rows WHERE batch_id = ? ORDER BY row_no').all(id).map((r) => r.decision);

test('reads the Daftra ZIP: BOM, quotes, a comma and a line break inside a name, codes as text; rows read = the seven decisions', async () => {
    const db = db0();
    const b = await run(db, [
        { id: '17', name: 'شركة "النخبة", للتجارة\nفرع نزوى', phone2: '91234567', city: 'حي التراث|نزوى', state: 'الداخلية' },
        { id: '18', name: 'سالم', phone2: '92345678⁩', city: 'نزوي' },
        { id: '19', name: 'بلا رقم' }
    ]);
    assert.equal(b.source_account, '777', 'the account from the file name');
    assert.equal(b.counts.read, 3);
    assert.equal(b.balanced, true);
    const r = imp.rows(db, b.id).rows;
    assert.equal(r[0].data.name, 'شركة "النخبة", للتجارة\nفرع نزوى');
    assert.deepEqual([r[0].data.city, r[0].data.governorate, r[0].data.address], ['نزوى', 'الداخلية', 'حي التراث']);
    assert.equal(r[1].data.city, 'نزوى', 'نزوي → نزوى');
    assert.equal(r[1].data.phones[0].value, '96892345678', 'the hidden direction mark is dropped');
    assert.deepEqual(decisions(db, b.id), ['new', 'new', 'incomplete']);
});

test('C01: the same Omani number written locally, with +968, 00968 or Arabic digits — one candidate, never a duplicate', async () => {
    const db = db0();
    customers.create(db, { phone: '96891234567', name: 'خالد الحارثي' });
    for (const p of ['91234567', '+968 9123 4567', '0096891234567', '٩١٢٣٤٥٦٧']) {
        const b = await run(db, [{ id: '100', name: 'خالد الحارثي', phone2: p }]);
        assert.deepEqual(decisions(db, b.id), ['link'], p);
        imp.discard(db, b.id, M);
    }
    // A foreign number is never given 968 by its length
    const b = await run(db, [{ id: '101', name: 'زائر', phone2: '912345678' }, { id: '102', name: 'زائر 2', phone2: '+447700900123' }]);
    assert.deepEqual(decisions(db, b.id), ['incomplete', 'new']);
    assert.equal(imp.rows(db, b.id).rows[1].data.phones[0].value, '447700900123');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
});

test('C02: first number of one customer and second of another, or one number on two rows — a conflict, nothing merged or shown to the other', async () => {
    const db = db0();
    const a = customers.create(db, { phone: '96891111111', name: 'أحمد', email: 'a@x.om' });
    const c = customers.create(db, { phone: '96892222222', name: 'محمد' });
    const b = await run(db, [
        { id: '1', name: 'أحمد', phone1: '91111111', phone2: '92222222' },
        { id: '2', name: 'عائلة 1', phone2: '93333333' },
        { id: '3', name: 'عائلة 2', phone2: '93333333' }
    ]);
    assert.deepEqual(decisions(db, b.id), ['conflict', 'conflict', 'conflict']);
    const r = imp.rows(db, b.id, { decision: 'conflict' }).rows[0];
    assert.deepEqual(r.candidates.map((x) => x.id).sort(), [a.id, c.id].sort());
    imp.apply(db, b.id, M);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 2, 'no customer created');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_external_refs').get().n, 0, 'nothing linked');
    assert.equal(customers.byPhone(db, '96891111111').phone2, null, 'no number moved to another customer');
});

test('C02: a same number with a different name is a conflict; the reviewer links it to one candidate, one by one', async () => {
    const db = db0();
    const a = customers.create(db, { phone: '96891111111', name: 'Ahmed' });
    const b = await run(db, [{ id: '1', name: 'شركة البناء', phone2: '91111111', city: 'صحار' }]);
    assert.deepEqual(decisions(db, b.id), ['conflict']);
    const r = imp.rows(db, b.id).rows[0];
    assert.throws(() => imp.resolve(db, r.id, { action: 'link', customer_id: 999 }, M), /المرشحين/);
    assert.throws(() => imp.resolve(db, r.id, { action: 'link', customer_id: a.id }, { id: 5, name: 'موظف', manager: false }), /للمديرين/);
    imp.resolve(db, r.id, { action: 'link', customer_id: a.id }, M);
    assert.deepEqual(decisions(db, b.id), ['link']);
    imp.apply(db, b.id, M);
    const after = customers.byPhone(db, '96891111111');
    assert.equal(after.name, 'Ahmed', 'the name in Radma is never replaced');
    assert.equal(after.city, 'صحار', 'an empty field is filled');
});

test('C03: no phone and the code 00017 — the code stays text, the record stays for review, no invented number; completed later', async () => {
    const db = db0();
    const b = await run(db, [{ id: '00017', name: 'مؤسسة الأمل' }, { id: '00018', name: 'رقم ناقص', phone2: '9123456' }]);
    const r = imp.rows(db, b.id).rows;
    assert.equal(r[0].external_id, '00017');
    assert.deepEqual(decisions(db, b.id), ['incomplete', 'incomplete']);
    assert.ok(r[1].flags.some((f) => f.key === 'phone_short'));
    assert.match(imp.reportCsv(db, b.id), /00017/);
    imp.resolve(db, r[0].id, { action: 'phone', phone: '95556666' }, M);
    assert.deepEqual(decisions(db, b.id), ['new', 'incomplete']);
    imp.apply(db, b.id, M);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
    assert.equal(db.prepare("SELECT ref FROM customer_external_refs WHERE system = 'daftra:777'").get().ref, '00017');
});

test('C04: a second file without the e-mail column never erases the e-mail kept in Radma', async () => {
    const db = db0();
    const b1 = await run(db, [{ id: '5', name: 'سعيد', phone2: '94444444', email: 'saeed@example.om' }]);
    imp.apply(db, b1.id, M);
    const noEmail = Buffer.from('\ufeffClientNumber,BusinessName,Phone2,City\r\n5,سعيد,94444444,بركاء\r\n');
    const b2 = await imp.preview(db, { buffer: noEmail, fileName: 'customers.csv', account: '777' }, M);
    assert.equal(b2.mapping.columns.email, null, 'the missing column is shown');
    assert.deepEqual(decisions(db, b2.id), ['update']);
    imp.apply(db, b2.id, M);
    const c = customers.byPhone(db, '94444444');
    assert.equal(c.email, 'saeed@example.om');
    assert.equal(c.city, 'بركاء');
});

test('C05: a company with three contacts — one customer and three contacts; a contacts row copying the customer adds nothing', async () => {
    const db = db0();
    const b = await run(db, [{ id: '50', name: 'شركة الأفق', phone2: '95050505' }, { id: '51', name: 'فرد', phone2: '95151515' }], [
        'شركة الأفق,50,,علي,الهنائي,,95000001', 'شركة الأفق,50,,منى,,,95000002', 'شركة الأفق,50,hr@ofoq.example,قسم,المشتريات,,',
        'فرد,51,,,,,95151515', 'غير موجود,999,,س,,,95000009'
    ]);
    assert.deepEqual(b.contacts, { read: 5, same_as_customer: 1, attached: 3, unlinked: 1 });
    imp.apply(db, b.id, M);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 2, 'no customer per person');
    const c = customers.byPhone(db, '95050505');
    assert.deepEqual(db.prepare('SELECT name, phone FROM customer_contacts WHERE customer_id = ? ORDER BY id').all(c.id).map((x) => [x.name, x.phone]),
        [['علي الهنائي', '96895000001'], ['منى', '96895000002'], ['قسم المشتريات', null]]);
});

test('C06: the same file again in another order — zero new, zero updates; an interrupted apply resumes without doing a row twice', async () => {
    const db = db0();
    const many = Array.from({ length: 450 }, (_, i) => ({ id: String(1000 + i), name: `عميل ${i}`, phone2: String(91000000 + i) }));
    const b = await run(db, many);
    // A failure in the second chunk: the first chunk stays applied, the batch stays «applying»
    const exec = db.exec.bind(db);
    let commits = 0;
    db.exec = (sql) => { if (sql === 'COMMIT' && ++commits === 2) throw new Error('انقطاع'); return exec(sql); };
    assert.throws(() => imp.apply(db, b.id, M), /انقطاع/);
    db.exec = exec;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 200);
    assert.equal(db.prepare('SELECT status FROM import_batches WHERE id = ?').get(b.id).status, 'applying');
    const done = imp.apply(db, b.id, M);
    assert.equal(done.counts.results.applied, 450);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 450);
    const again = await run(db, [...many].reverse());
    assert.equal(again.counts.new, 0);
    assert.equal(again.counts.update, 0);
    assert.equal(again.counts.same, 450);
    assert.equal(again.previously_applied, null, 'another file (other order): not the same fingerprint');
    assert.throws(() => imp.apply(db, b.id, M), /مطبّقة/);
});

test('C06: what changed between the preview and the apply is not applied («stale»)', async () => {
    const db = db0();
    const b = await run(db, [{ id: '7', name: 'ناصر', phone2: '97777777' }]);
    customers.create(db, { phone: '97777777', name: 'ناصر' });
    const out = imp.apply(db, b.id, M);
    assert.equal(out.counts.results.stale, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1);
});

test('C07: rollback keeps a customer edited by hand or given an invoice, and a value changed since; removes the rest', async () => {
    const db = db0();
    const old = customers.create(db, { phone: '96890000001', name: 'قائم' });
    const b = await run(db, [
        { id: '1', name: 'يُحذف', phone2: '91000001' }, { id: '2', name: 'عُدّل', phone2: '91000002' }, { id: '3', name: 'له فاتورة', phone2: '91000003' },
        { id: '4', name: 'قائم', phone2: '90000001', city: 'صور', email: 'q@example.om' }
    ]);
    imp.apply(db, b.id, M);
    db.prepare("UPDATE customers SET notes = 'اتصل', updated_at = datetime('now', '+1 minute') WHERE phone = '96891000002'").run();
    saveQuote(db, { customer_name: 'له فاتورة', customer_phone: '96891000003', source: 'web', priced: { items: [], subtotal: 1, vat_percent: 0, vat: 0, total: 1 } });
    db.prepare("UPDATE customers SET email = 'new@example.om' WHERE id = ?").run(old.id);
    const r = imp.rollback(db, b.id, M);
    assert.equal(r.removed, 1);
    assert.equal(r.kept.length, 3);
    const left = db.prepare('SELECT name, city, email FROM customers ORDER BY id').all().map((x) => ({ ...x }));
    assert.deepEqual(left.map((x) => x.name), ['قائم', 'عُدّل', 'له فاتورة']);
    assert.equal(left[0].city, null, 'the filled city is put back');
    assert.equal(left[0].email, 'new@example.om', 'a value changed after the import stays');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_external_refs').get().n, 0, 'the batch links are gone');
    assert.throws(() => imp.rollback(db, b.id, M), /مطبّقة فقط/);
});

test('C08: an import sends nothing — no WhatsApp, no webhook, no lead, no commission, nobody becomes the seller', async (t) => {
    const db = db0();
    const realFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => { calls += 1; throw new Error('no network in an import'); };
    t.after(() => { global.fetch = realFetch; });
    const b = await run(db, [{ id: '1', name: 'عميل', phone2: '91234500' }, { id: '2', name: 'عميل 2', phone2: '91234501' }]);
    imp.apply(db, b.id, M);
    assert.equal(calls, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lead_assignments').get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE source = 'daftra:777'").get().n, 2);
});

test('the scope: rows of another category or source employee are «excluded», and counted', async () => {
    const db = db0();
    const b = await run(db, [{ id: '1', name: 'أ', phone2: '91234511', staffId: '1' }, { id: '2', name: 'ب', phone2: '91234512', staffId: '6' }], null, { scope: { staff: ['1'] } });
    assert.deepEqual(decisions(db, b.id), ['new', 'excluded']);
    assert.deepEqual(b.facets.staff, { 1: 1, 6: 1 });
});

test('the customers list template: server pages, a stable sort, filters and the totals of everything filtered', () => {
    const db = db0();
    for (let i = 0; i < 25; i += 1) customers.create(db, { phone: String(92000000 + i), name: `عميل ${String(i).padStart(2, '0')}` });
    db.prepare("UPDATE customers SET governorate = 'مسقط' WHERE id <= 5").run();
    db.prepare("UPDATE customers SET source = 'daftra:777' WHERE id > 20").run();
    const p1 = customers.listPage(db, { page: 1, size: 20, sort: 'name', dir: 'asc' });
    assert.equal(p1.total, 25);
    assert.equal(p1.customers.length, 20);
    assert.equal(p1.customers[0].name, 'عميل 00');
    const p2 = customers.listPage(db, { page: 2, size: 20, sort: 'name', dir: 'asc' });
    assert.deepEqual(p2.customers.map((c) => c.name), ['عميل 20', 'عميل 21', 'عميل 22', 'عميل 23', 'عميل 24']);
    assert.equal(customers.listPage(db, { governorate: 'مسقط' }).total, 5);
    assert.equal(customers.listPage(db, { source: 'imported' }).total, 5);
    assert.equal(customers.listPage(db, { source: 'manual' }).total, 20);
    assert.equal(customers.listPage(db, { size: 999 }).size, 20, 'only 20, 50 or 100');
    // Totals: each invoice once, whatever page
    db.exec(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date, status)
             VALUES ('INV-1', 'k', 'x', '96892000001', '[]', 100, 100, 0, 0, 100, '2026-12-01', 'issued')`);
    db.exec("INSERT INTO payments (invoice_id, amount, method, paid_on) VALUES (1, 40, 'cash', '2026-12-02')");
    const owes = customers.listPage(db, { owes: true });
    assert.equal(owes.total, 1);
    assert.deepEqual(owes.totals, { invoiced: 100, paid: 40, balance: 60, currency: 'OMR' });
});

test('HTTP: only a manager imports; a staff member with «customers» cannot; the list keeps its old shape without «page»', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const zip = await zipOf([{ id: '1', name: 'عميل', phone2: '91234599' }]);
    const send = (token, path = '/api/admin/customers/import/preview?account=777', body = zip) => fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/zip', 'X-File-Name': 'x.zip' }, body });
    staff.create(db, { username: 'clerk', display_name: 'موظف', password: 'pass-12345', permissions: ['customers'] });
    const login = await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'clerk', password: 'pass-12345' }) })).json();
    assert.equal((await send(login.token)).status, 403);
    const res = await send(OWNER);
    assert.equal(res.status, 201);
    const { batch } = await res.json();
    assert.equal(batch.counts.new, 1);
    const ap = await fetch(`${base}/api/admin/customers/import/batches/${batch.id}/apply`, { method: 'POST', headers: { Authorization: 'Bearer ' + OWNER } });
    assert.equal(ap.status, 200);
    const old = await (await fetch(base + '/api/admin/customers', { headers: { Authorization: 'Bearer ' + OWNER } })).json();
    assert.ok(Array.isArray(old.customers) && old.total === undefined);
    const paged = await (await fetch(base + '/api/admin/customers?page=1&size=20&sort=name&dir=asc', { headers: { Authorization: 'Bearer ' + OWNER } })).json();
    assert.equal(paged.total, 1);
    const rep = await fetch(`${base}/api/admin/customers/import/batches/${batch.id}/report.csv?decision=new`, { headers: { Authorization: 'Bearer ' + OWNER } });
    assert.match(await rep.text(), /عميل/);
    const log = db.prepare("SELECT details_json FROM audit_log WHERE action LIKE '%استيراد%'").all().map((r) => r.details_json).join(' ');
    assert.ok(!log.includes('91234599') && !log.includes('عميل"'), 'the audit keeps counts, not the customers');
});

test('backup: contacts, links and import batches go out and come back (R01)', async () => {
    const backup = require('../src/backup');
    const db = db0();
    const b = await run(db, [{ id: '50', name: 'شركة الأفق', phone2: '95050505', city: 'نزوى' }], ['شركة الأفق,50,,علي,,,95000001']);
    imp.apply(db, b.id, M);
    const dst = openDatabase(':memory:');
    const counts = await backup.restoreWorkbook(dst, await backup.exportWorkbook(db));
    assert.equal(counts.customer_contacts, 1);
    assert.equal(counts.import_rows, 1);
    const c = customers.byPhone(dst, '95050505');
    assert.equal(c.governorate, 'الداخلية');
    assert.equal(dst.prepare('SELECT import_batch_id FROM customer_external_refs').get().import_batch_id, b.id);
    assert.equal(imp.rollback(dst, b.id, M).removed, 1, 'the restored batch can still be rolled back');
});
