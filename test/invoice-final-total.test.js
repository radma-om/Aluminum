/* Issuing an invoice with its final total including VAT (3.71.0): «the quote is 560.600, make it 550.000».
   The discount is on the whole invoice; the amount before VAT is worked out so that, with VAT, the
   total is exactly what was typed. The employee's discount limit applies as with the amount before VAT. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const staff = require('../src/staff');
const invoices = require('../src/invoices');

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
    return { db, call, login };
}

// 533.900 + 5% VAT 26.700 = 560.600
const quote560 = (db, phone = '91234567', extra = {}) => saveQuote(db, {
    customer_name: 'خالد', customer_phone: phone, source: 'staff',
    priced: { items: [{ name: 'بوابة', unit: 'piece', quantity: 1, unit_price: 533.9, line_total: 533.9 }], subtotal: 533.9, vat_percent: 5, vat: 26.7, total: 560.6, ...extra },
    details: { staff_quote: true, created_by: 'سالم' }
});

test('the quote is 560.600 — the invoice is issued at exactly 550.000 with VAT', async (t) => {
    const { db, call } = await start(t);
    const q = quote560(db);
    const r = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 550 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.total, 550);
    assert.equal(r.body.subtotal, 523.8);
    assert.equal(r.body.vat, 26.2);
    assert.equal(r.body.adjustment, -10.1, 'the discount before VAT, on the whole invoice');
    // The same sums for other totals
    assert.equal(invoices.subtotalForTotal(560.6, 5), 533.9);
    assert.equal(invoices.subtotalForTotal(500, 5), 476.2);
});

test('refused: a total that cannot be reached, a total under 100 baisa, both fields at once', async (t) => {
    const { db, call } = await start(t);
    const q = quote560(db);
    // 3.100 cannot be reached with 5% VAT on the 100-baisa grid: the nearest are said
    assert.throws(() => invoices.subtotalForTotal(3.1, 5), /اكتب 3\.000 أو 3\.200/);
    let r = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 550.05 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /لأقرب 100 بيسة/);
    r = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 550, final_subtotal: 523.8 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /لا الاثنين/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n, 0, 'nothing issued');
});

test('the employee\'s discount limit counts the final total like the amount before VAT', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes', 'invoices'], max_discount_percent: 1 });
    const q = quote560(db);
    const salem = await login('salem');
    // 560.600 → 550.000 is 1.9% off: above Salem's 1%
    const r = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 550 }, salem);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /أكبر من الحد المسموح لك \(1%\)/);
    // Within it: 556.000 (0.8% off)
    const ok = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 556 }, salem);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.total, 556);
});

test('a quote priced as a range is invoiced with its final total', async (t) => {
    const { db, call } = await start(t);
    const q = quote560(db, '92345678');
    db.prepare('UPDATE quotes SET details_json = ? WHERE id = ?')
        .run(JSON.stringify({ staff_quote: true, created_by: 'سالم', range: { subtotal_to: 600, vat_to: 30, total_to: 630 } }), q.id);
    assert.equal((await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).status, 400, 'a range needs the final amount');
    const r = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 600 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.total, 600);
});

test('a deposit asked as a percentage counts from the final total', async (t) => {
    const { db, call } = await start(t);
    const q = quote560(db);
    const r = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { final_total: 550, deposit_required: { type: 'percent', value: 50 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.total, 550);
    assert.equal(r.body.deposit.amount, 275, '50% of 550.000, not of the quote\'s 560.600');
});
