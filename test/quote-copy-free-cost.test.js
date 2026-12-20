/* 3.89.0 — «نسخ العرض» (a new quote from an existing one) and the required «سعر التكلفة» of a free line */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const costs = require('../src/costs');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    saveSettings(db, { vat_percent: 5 });
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, null)).body.token;
    return { db, call, login, base };
}

const customer = { customer_phone: '91234567', customer_name: 'خالد', customer_city: 'السيب' };
const free = (extra = {}) => ({ name: 'قطعة خاصة', unit: 'piece', quantity: 2, unit_price: 50, ...extra });

test('a free line needs its cost price to be saved; services and the preview do not', async (t) => {
    const { call } = await start(t);
    const none = await call('POST', '/api/admin/quotes', { ...customer, items: [free()] });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /سعر التكلفة للبند الحر «قطعة خاصة»/);
    assert.equal((await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 0 })] })).status, 400, 'zero is not a cost');
    assert.equal((await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: -3 })] })).status, 400);
    assert.equal((await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 'abc' })] })).status, 400);
    // A service (with its description) is not a «بند حر»
    const service = await call('POST', '/api/admin/quotes', { ...customer, items: [{ name: 'صيانة', unit: 'service', part: 'service', quantity: 1, unit_price: 30, description: 'تزييت' }] });
    assert.equal(service.status, 201, JSON.stringify(service.body));
    // The live preview still prices a line whose cost is not typed yet: its cost shows as missing
    const preview = (await call('POST', '/api/admin/quotes/preview', { items: [free()] })).body;
    assert.equal(preview.total, 105);
    assert.deepEqual(preview.cost.missing, ['قطعة خاصة']);

    const ok = await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 30.1234 })] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.items[0].cost_price, 30.123, 'kept per unit, to the baisa');
});

test('the cost price counts in the profit and the minimum margin', async (t) => {
    const { call } = await start(t);
    const preview = (await call('POST', '/api/admin/quotes/preview', { items: [free({ cost_price: 30 })] })).body;
    assert.equal(preview.cost.total_cost, 60);
    assert.equal(preview.cost.profit, 40);
    assert.equal(preview.cost.complete, true);
    // A discount that sells under cost + the minimum margin is refused (as for catalog products)
    const low = await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 30 })], discount: { type: 'amount', value: 40 } });
    assert.equal(low.status, 400);
    assert.match(low.body.error, /هامش ربح/);
});

test('the cost price is hidden from whoever may not see purchase prices, from customers and from webhooks', async (t) => {
    const { db, call, login, base } = await start(t);
    staff.create(db, { username: 'sales', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes', 'customers'] });
    staff.create(db, { username: 'buyer', display_name: 'مشتريات', password: 'pass-12345', permissions: ['quotes', 'purchases'] });
    const sales = await login('sales');
    const buyer = await login('buyer');
    const made = await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 30 })] }, sales);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.items[0].cost_price, undefined, 'not even in the reply to its maker');
    assert.equal(made.body.items[0].cost_price_set, true);
    const seen = (await call('GET', `/api/admin/quotes/${made.body.id}`, null, sales)).body;
    assert.equal(seen.items[0].cost_price, undefined);
    assert.equal(seen.items[0].cost_price_set, true);
    assert.equal((await call('GET', `/api/admin/quotes/${made.body.id}`, null, buyer)).body.items[0].cost_price, 30, '«أسعار الشراء» sees it');
    assert.equal((await call('GET', `/api/admin/quotes/${made.body.id}`)).body.items[0].cost_price, 30, 'the manager sees it');
    const stored = JSON.parse(db.prepare('SELECT items_json FROM quotes WHERE id = ?').get(made.body.id).items_json);
    assert.equal(stored[0].cost_price, 30);

    // The employee edits the quote without seeing the cost: the line keeps it
    const edited = await call('PUT', `/api/admin/quotes/${made.body.id}`, { items: [free({ quantity: 3 })] }, sales);
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(JSON.parse(db.prepare('SELECT items_json FROM quotes WHERE id = ?').get(made.body.id).items_json)[0].cost_price, 30);
    // A new free line on the same quote still needs its own
    assert.equal((await call('PUT', `/api/admin/quotes/${made.body.id}`, { items: [free(), free({ name: 'جديد' })] }, sales)).status, 400);

    // The customer's page and the webhooks never carry it
    const page = await fetch(base + seen.customer_url);
    assert.doesNotMatch(await page.text(), /cost_price|30\.000/);
    const hook = JSON.stringify({ data: { items: [{ name: 'x', cost_price: 30 }], nested: { items: [{ cost_price: 1 }] } } }, costs.costReplacer(false));
    assert.doesNotMatch(hook, /cost_price/);
    assert.match(require('node:fs').readFileSync(require.resolve('../src/webhooks'), 'utf8'), /costReplacer\(false\)/, 'webhooks.emit drops it');
});

test('«نسخ العرض»: a new quote from an existing one; the original is not changed; free lines keep their cost', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'sales', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes', 'customers'] });
    const sales = await login('sales');
    const original = (await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 30 })], notes: 'الأصل' }, sales)).body;

    // What the builder sends for a copy by an employee who may not see costs: the line without its cost
    const copy = await call('POST', '/api/admin/quotes', {
        customer_phone: '92345678', customer_name: 'سعيد', copy_of: original.id, notes: 'نسخة معدلة',
        items: [free({ quantity: 5 })]
    }, sales);
    assert.equal(copy.status, 201, JSON.stringify(copy.body));
    assert.notEqual(copy.body.id, original.id);
    assert.notEqual(copy.body.ref, original.ref);
    assert.equal(copy.body.customer_name, 'سعيد');
    assert.equal(copy.body.details.copied_from, original.ref);
    assert.equal(copy.body.subtotal, 250);
    assert.equal(JSON.parse(db.prepare('SELECT items_json FROM quotes WHERE id = ?').get(copy.body.id).items_json)[0].cost_price, 30, 'cost kept from the original');
    const still = (await call('GET', `/api/admin/quotes/${original.id}`)).body;
    assert.equal(still.subtotal, 100);
    assert.equal(still.notes, 'الأصل');
    assert.equal(still.customer_name, 'خالد');

    // A quote the employee may not see cannot be copied from
    assert.equal((await call('POST', '/api/admin/quotes', { ...customer, copy_of: 999999, items: [free({ cost_price: 1 })] }, sales)).status, 404);
});

test('an invoice keeps the free line cost: its estimated cost and its edits use it', async (t) => {
    const { db, call } = await start(t);
    const q = (await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 30 })] })).body;
    const inv = await call('POST', `/api/admin/quotes/${q.id}/invoice`, {});
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const row = db.prepare('SELECT items_json FROM invoices WHERE id = ?').get(inv.body.id);
    const items = JSON.parse(row.items_json);
    assert.equal(items[0].cost_price, 30);
    assert.deepEqual(costs.recordCost(db, { items, details: {} }, {}), { cost: 60, missing: [] });
    // Edited without the cost (hidden or not retyped): kept by its name; a new free line needs one
    const edit = await call('PUT', `/api/admin/invoices/${inv.body.id}/items`, { reason: 'تعديل', items: [free({ quantity: 3 })] });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal(JSON.parse(db.prepare('SELECT items_json FROM invoices WHERE id = ?').get(inv.body.id).items_json)[0].cost_price, 30);
    assert.equal((await call('PUT', `/api/admin/invoices/${inv.body.id}/items`, { reason: 'x', items: [free({ name: 'آخر' })] })).status, 400);
});

test('two free lines of the same name keep their own hidden costs (by their place on the saved quote)', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'sales', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes', 'customers'] });
    const sales = await login('sales');
    const q = (await call('POST', '/api/admin/quotes', { ...customer, items: [free({ cost_price: 10 }), free({ cost_price: 40 })] })).body;
    const stored = (id) => JSON.parse(db.prepare('SELECT items_json FROM quotes WHERE id = ?').get(id).items_json).map((i) => i.cost_price);
    // Saved back unchanged, then in the other order, by an employee who cannot see the costs
    assert.equal((await call('PUT', `/api/admin/quotes/${q.id}`, { items: [free({ src_index: 0 }), free({ src_index: 1 })] }, sales)).status, 200);
    assert.deepEqual(stored(q.id), [10, 40]);
    assert.equal((await call('PUT', `/api/admin/quotes/${q.id}`, { items: [free({ src_index: 1 }), free({ src_index: 0 })] }, sales)).status, 200);
    assert.deepEqual(stored(q.id), [40, 10]);
    // A copy keeps them the same way
    const copy = (await call('POST', '/api/admin/quotes', { ...customer, copy_of: q.id, items: [free({ src_index: 0 }), free({ src_index: 1 })] }, sales)).body;
    assert.deepEqual(stored(copy.id), [40, 10]);
});
