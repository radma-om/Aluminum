/* Cancelling a customer quote (3.70.0): the employee who made it, or a manager, with a reason.
   The quote stays as «ملغى»; it can no longer be invoiced, edited, sent or accepted by the customer,
   and it leaves the statistics and «تتبع». An invoiced quote is not cancelled (cancel the invoice first). */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const staff = require('../src/staff');
const team = require('../src/team');
const orderNotify = require('../src/order-notify');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, {
            method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: body ? JSON.stringify(body) : undefined
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes', 'invoices'] });
    staff.create(db, { username: 'nawal', display_name: 'نوال', password: 'pass-12345', permissions: ['quotes', 'invoices'] });
    return { db, base, call, login };
}

const priced = (total) => ({ items: [{ name: 'بوابة', unit: 'piece', quantity: 1, unit_price: total, line_total: total }], subtotal: total, vat_percent: 5, vat: 0, total });
const staffQuote = (db, by, phone = '91234567') => saveQuote(db, { customer_name: 'خالد', customer_phone: phone, source: 'staff', priced: priced(400), details: { staff_quote: true, created_by: by } });

test('the employee who made the quote cancels it with a reason; another employee cannot; a manager can', async (t) => {
    const { db, call, login } = await start(t);
    const mine = staffQuote(db, 'سالم');
    const hers = staffQuote(db, 'نوال', '92345678');
    const web = saveQuote(db, { customer_name: 'زائر', customer_phone: '93456789', source: 'web', priced: priced(300) });
    const salem = await login('salem');

    assert.equal((await call('POST', `/api/admin/quotes/${mine.id}/cancel`, {}, salem)).status, 400, 'a reason is required');
    assert.equal((await call('POST', `/api/admin/quotes/${hers.id}/cancel`, { reason: 'مكرر' }, salem)).status, 403, 'not someone else\'s');
    assert.equal((await call('POST', `/api/admin/quotes/${web.id}/cancel`, { reason: 'مكرر' }, salem)).status, 403, 'a calculator quote: managers only');

    const r = await call('POST', `/api/admin/quotes/${mine.id}/cancel`, { reason: 'العميل طلب مقاساً آخر' }, salem);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.cancelled_by, 'سالم');
    assert.equal(r.body.cancel_reason, 'العميل طلب مقاساً آخر');
    assert.ok(r.body.cancelled_at);
    assert.equal(r.body.status, 'new', 'its status is kept as it was');
    assert.equal((await call('POST', `/api/admin/quotes/${mine.id}/cancel`, { reason: 'مرة ثانية' }, salem)).status, 400, 'once');

    // The manager (and the general manager) may cancel any quote
    assert.equal((await call('POST', `/api/admin/quotes/${web.id}/cancel`, { reason: 'طلب تجريبي' })).status, 200);
    assert.equal(db.prepare('SELECT cancelled_by FROM quotes WHERE id = ?').get(web.id).cancelled_by, 'المدير العام');
    // The activity log names it
    assert.ok((await call('GET', '/api/admin/audit')).body.entries.some((e) => e.action === 'إلغاء عرض سعر'));
});

test('a cancelled quote cannot be invoiced, edited, sent or accepted; an invoiced quote cannot be cancelled', async (t) => {
    const { db, base, call } = await start(t);
    const q = staffQuote(db, 'سالم');
    const key = db.prepare('SELECT access_key FROM quotes WHERE id = ?').get(q.id).access_key;
    assert.equal((await call('POST', `/api/admin/quotes/${q.id}/cancel`, { reason: 'عرض مكرر' })).status, 200);

    assert.equal((await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).status, 400);
    assert.equal((await call('PATCH', `/api/admin/quotes/${q.id}`, { status: 'accepted' })).status, 400);
    assert.equal((await call('PUT', `/api/admin/quotes/${q.id}`, { items: [] })).status, 400);
    assert.equal((await call('POST', `/api/admin/quotes/${q.id}/whatsapp`, {})).status, 400);
    // The customer's page: no longer available, «أوافق» does nothing
    const page = await (await fetch(`${base}/q/${key}`)).text();
    assert.match(page, /لم يعد متاحاً/);
    assert.doesNotMatch(page, /أوافق على العرض/);
    await fetch(`${base}/q/${key}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=1', redirect: 'manual' });
    assert.equal(db.prepare('SELECT status FROM quotes WHERE id = ?').get(q.id).status, 'new');

    // A quote with an invoice: cancel the invoice first
    const other = staffQuote(db, 'سالم', '95556666');
    assert.equal((await call('POST', `/api/admin/quotes/${other.id}/invoice`, {})).status, 201);
    const refused = await call('POST', `/api/admin/quotes/${other.id}/cancel`, { reason: 'خطأ' });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /ألغِ الفاتورة أولاً/);
});

test('a cancelled quote stays listed as «ملغى» but leaves the statistics and «تتبع»', async (t) => {
    const { db, call } = await start(t);
    const kept = staffQuote(db, 'سالم');
    const gone = staffQuote(db, 'سالم');
    const before = team.pulse(db).quotes.count;
    assert.equal((await call('POST', `/api/admin/quotes/${gone.id}/cancel`, { reason: 'عرض مكرر' })).status, 200);

    assert.equal(team.pulse(db).quotes.count, before - 1, 'not in today\'s figures');
    const all = (await call('GET', '/api/admin/quotes')).body;
    assert.equal(all.length, 2, 'still in the list');
    assert.deepEqual((await call('GET', '/api/admin/quotes?status=cancelled')).body.map((x) => x.id), [gone.id]);
    assert.deepEqual((await call('GET', '/api/admin/quotes?status=new')).body.map((x) => x.id), [kept.id], 'a status filter shows the quotes in force');
    const refs = orderNotify.trackingFor(db, '96891234567', 'https://x.example').join('\n');
    const goneRef = db.prepare('SELECT ref FROM quotes WHERE id = ?').get(gone.id).ref;
    const keptRef = db.prepare('SELECT ref FROM quotes WHERE id = ?').get(kept.id).ref;
    assert.ok(refs.includes(keptRef));
    assert.ok(!refs.includes(goneRef), '«تتبع» does not list it');
});

/* Review of #245: the maker is the account (not the name), and a cancelled quote leaves «وافق العميل» */
test('the maker is the account: a namesake cannot cancel, a renamed maker still can', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'salem2', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'] });
    const salem = await login('salem');
    const made = await call('POST', '/api/admin/quotes', { customer_phone: '91234567', customer_name: 'خالد', items: [{ cost_price: 0.1, name: 'تركيب', unit: 'service', quantity: 1, unit_price: 100 }] }, salem);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.id;
    const salemId = db.prepare("SELECT id FROM staff_users WHERE username = 'salem'").get().id;
    assert.equal(JSON.parse(db.prepare('SELECT details_json FROM quotes WHERE id = ?').get(id).details_json).created_by_id, salemId);

    // Another account with the same display name: refused
    assert.equal((await call('POST', `/api/admin/quotes/${id}/cancel`, { reason: 'مكرر' }, await login('salem2'))).status, 403);
    // The maker, renamed since: still theirs
    db.prepare("UPDATE staff_users SET display_name = 'سالم البلوشي' WHERE id = ?").run(salemId);
    assert.equal((await call('POST', `/api/admin/quotes/${id}/cancel`, { reason: 'العميل ألغى الطلب' }, salem)).status, 200);
});

test('a quote the customer accepted, then cancelled, leaves «وافق العميل»', async (t) => {
    const { db, base, call } = await start(t);
    const q = staffQuote(db, 'سالم');
    const key = db.prepare('SELECT access_key FROM quotes WHERE id = ?').get(q.id).access_key;
    await fetch(`${base}/q/${key}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=1', redirect: 'manual' });
    assert.deepEqual((await call('GET', '/api/admin/quotes/accepted')).body.map((x) => x.id), [q.id]);
    assert.equal((await call('POST', `/api/admin/quotes/${q.id}/cancel`, { reason: 'العميل تراجع' })).status, 200);
    assert.deepEqual((await call('GET', '/api/admin/quotes/accepted')).body, []);
});
