/* The quote builder's «خصم على الإجمالي» → «الإجمالي المطلوب شامل الضريبة» (3.72.0): the employee types
   what the customer pays (560.600 → 550.000) and the discount on the whole quote is worked out with the
   invoice's sums. The employee's discount limit applies; the quote, its PDF and its invoice follow. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');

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
    return { db, base, call, login };
}

// One line of 533.900 → 560.600 with 5% VAT
const quote = (discount, extra = {}) => ({
    customer_phone: '91234567', customer_name: 'خالد',
    items: [{ cost_price: 0.1, name: 'بوابة رول شتر', unit: 'piece', quantity: 1, unit_price: 533.9 }],
    ...(discount ? { discount } : {}), ...extra
});

test('the quote is 560.600 — «الإجمالي المطلوب» 550.000 gives exactly 550.000 with VAT', async (t) => {
    const { call } = await start(t);
    const preview = (await call('POST', '/api/admin/quotes/preview', quote({ type: 'total', value: 550 }))).body;
    assert.equal(preview.total, 550);
    assert.equal(preview.subtotal, 523.8);
    assert.equal(preview.vat, 26.2);
    assert.deepEqual(preview.pricing.quote_discount, { type: 'total', value: 550, amount: 10.1 });
    assert.equal(preview.pricing.discount_percent, 1.89);

    const made = await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 550 }));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.total, 550);
    // Its invoice, as the quote: 550.000
    const inv = await call('POST', `/api/admin/quotes/${made.body.id}/invoice`, {});
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal(inv.body.total, 550);
});

test('refused: above the quote\'s price, a total that cannot be reached, nothing saved', async (t) => {
    const { db, call } = await start(t);
    let r = await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 600 }));
    assert.equal(r.status, 400);
    assert.match(r.body.error, /أعلى من سعر العرض 560\.600/);
    r = await call('POST', '/api/admin/quotes/preview', { ...quote({ type: 'total', value: 3.1 }), items: [{ cost_price: 0.1, name: 'قطعة', unit: 'piece', quantity: 1, unit_price: 10 }] });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /اكتب 3\.000 أو 3\.200/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n, 0);
});

test('the employee\'s discount limit applies to the required total', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'], max_discount_percent: 1 });
    const salem = await login('salem');
    const over = (await call('POST', '/api/admin/quotes/preview', quote({ type: 'total', value: 550 }), salem)).body;
    assert.equal(over.over_limit, true, '1.89% is above Salem\'s 1%');
    assert.equal((await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 550 }), salem)).status, 400);
    const ok = await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 556 }), salem);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.total, 556);
});

test('«تعديل البنود» keeps the required total: the discount follows the new lines', async (t) => {
    const { call } = await start(t);
    const made = (await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 550 }))).body;
    // A second line is added; the customer still pays 550.000
    const edited = await call('PUT', `/api/admin/quotes/${made.id}`, quote({ type: 'total', value: 550 }, {
        items: [{ cost_price: 0.1, name: 'بوابة رول شتر', unit: 'piece', quantity: 1, unit_price: 533.9 }, { cost_price: 0.1, name: 'ريموت إضافي', unit: 'piece', quantity: 1, unit_price: 10 }]
    }));
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.total, 550);
    assert.equal(edited.body.details.quote_discount.type, 'total');
    assert.equal(edited.body.details.quote_discount.amount, 20.1);
});

test('a required total equal to the price (no discount yet) is kept, and a later edit still aims at it', async (t) => {
    const { call } = await start(t);
    const made = (await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 560.6 }))).body;
    assert.equal(made.total, 560.6);
    assert.deepEqual(made.details.quote_discount, { type: 'total', value: 560.6, amount: 0 });
    const edited = await call('PUT', `/api/admin/quotes/${made.id}`, quote(made.details.quote_discount, {
        items: [{ cost_price: 0.1, name: 'بوابة رول شتر', unit: 'piece', quantity: 1, unit_price: 533.9 }, { cost_price: 0.1, name: 'ريموت إضافي', unit: 'piece', quantity: 1, unit_price: 10 }]
    }));
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.total, 560.6);
});
