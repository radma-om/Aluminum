/* 3.89.1 — a quote accepted by the customer and then cancelled shows «ملغى» (cancelled) in the customer's file
   and the follow-up, not «مقبول». Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp } = require('../src/server');
const customers = require('../src/customers');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

test('a cancelled quote (accepted before) is «cancelled» in the customer\'s file and the follow-up; never «expired»', async (t) => {
    const db = openDatabase(':memory:');
    saveSettings(db, { vat_percent: 5 });
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OWNER }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const phone = '96891230077';
    const q = (await call('POST', '/api/admin/quotes', { customer_phone: phone, customer_name: 'عميل تجريبي', items: [{ name: 'بوابة', unit: 'piece', quantity: 1, unit_price: 300, unit_cost: 200 }] })).body;
    require('../src/quote-page').ensureColumns(db);
    db.prepare("UPDATE quotes SET status = 'accepted', accepted_via = 'customer_page', accepted_at = datetime('now'), valid_until = '2020-01-01' WHERE id = ?").run(q.id);
    assert.equal((await call('POST', `/api/admin/quotes/${q.id}/cancel`, { reason: 'العميل تراجع' })).status, 200);
    const c = customers.byPhone(db, phone) || customers.upsert(db, { phone, name: 'عميل تجريبي' });
    const profile = (await call('GET', `/api/admin/customers/${c.id}`)).body;
    const row = profile.quotes.find((x) => x.id === q.id);
    assert.ok(row.cancelled_at, 'the profile knows it is cancelled');
    assert.equal(row.cancel_reason, 'العميل تراجع');
    assert.equal(row.expired, false);
    // The follow-up's quote chips too
    let lead = db.prepare('SELECT id FROM leads WHERE phone = ?').get(phone);
    if (!lead) lead = { id: Number(db.prepare("INSERT INTO leads (phone, name, channel, status) VALUES (?, 'عميل تجريبي', 'whatsapp', 'new')").run(phone).lastInsertRowid) };
    const l = (await call('GET', `/api/admin/leads/${lead.id}`)).body;
    assert.ok(l.quotes.find((x) => x.id === q.id).cancelled_at, 'the follow-up knows it is cancelled');
    // «نسخ» from a list reads the quote with its lines
    const full = (await call('GET', `/api/admin/quotes/${q.id}`)).body;
    assert.equal(full.items.length, 1);
});
