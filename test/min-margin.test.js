/* «أقل هامش ربح» (3.73.0): a discount may not sell at a loss or under the minimum margin (10% of the price
   before VAT by default) — on a quote, its edit, its invoice's final amount and an invoice's lines. Whoever may
   not see purchase prices is refused without being told the cost. 0 switches it off. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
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
    // A catalog part bought at 100.000 and sold at 200.000 before VAT
    const product = db.prepare("SELECT id FROM products WHERE active = 1 AND COALESCE(pricing_mode, '') <> 'lme' LIMIT 1").get();
    db.prepare('UPDATE products SET purchase_price = 100, sell_price = 200 WHERE id = ?').run(product.id);
    const quote = (discount, extra = {}) => ({
        customer_phone: '91234567', customer_name: 'خالد', items: [{ product_id: product.id, quantity: 1 }],
        ...(discount ? { discount } : {}), ...extra
    });
    return { db, call, login, quote, product };
}

test('a discount to a loss is refused; the manager is told the lowest total allowed', async (t) => {
    const { db, call, quote } = await start(t);
    const preview = (await call('POST', '/api/admin/quotes/preview', quote({ type: 'total', value: 100 }))).body;
    assert.equal(preview.below_margin.min, 10);
    assert.equal(preview.below_margin.min_total, 116.8, '100 ÷ 0.9 = 111.2 before VAT → 116.800 with VAT');
    let r = await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 100 }));
    assert.equal(r.status, 400);
    assert.match(r.body.error, /هامش ربح -?\d+(\.\d+)?% — أقل من الحد الأدنى 10%\. أقل إجمالي مسموح: 116\.800/);
    // Just under the margin (115.000 → 109.5 before VAT = 8.68%) is refused too; the lowest total is accepted
    assert.equal((await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 115 }))).status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n, 0);
    r = await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 116.8 }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await call('POST', '/api/admin/quotes/preview', quote({ type: 'total', value: 116.8 }))).body.below_margin, null);
    // A percent discount is checked the same way (60% off 200 = 80 before VAT)
    assert.equal((await call('POST', '/api/admin/quotes', quote({ type: 'percent', value: 60 }))).status, 400);
});

test('an employee who may not see costs is refused without the cost or the lowest price', async (t) => {
    const { db, call, login, quote } = await start(t);
    staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'], max_discount_percent: 100 });
    const salem = await login('salem');
    const preview = (await call('POST', '/api/admin/quotes/preview', quote({ type: 'amount', value: 150 }), salem)).body;
    assert.ok(preview.below_margin);
    assert.equal(preview.below_margin.min_total, undefined);
    assert.doesNotMatch(preview.below_margin.message, /\d+\.\d{3}/);
    const r = await call('POST', '/api/admin/quotes', quote({ type: 'amount', value: 150 }), salem);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /تحت الحد الأدنى للربح \(10%\)/);
    assert.doesNotMatch(r.body.error, /116|111|100\./);
});

test('the edit of a quote and its invoice\'s final amount keep the margin', async (t) => {
    const { call, quote } = await start(t);
    const made = (await call('POST', '/api/admin/quotes', quote())).body;
    assert.equal(made.total, 210);
    assert.equal((await call('PUT', `/api/admin/quotes/${made.id}`, quote({ type: 'total', value: 100 }))).status, 400);
    let inv = await call('POST', `/api/admin/quotes/${made.id}/invoice`, { final_total: 100 });
    assert.equal(inv.status, 400);
    assert.match(inv.body.error, /أقل إجمالي مسموح: 116\.800/);
    inv = await call('POST', `/api/admin/quotes/${made.id}/invoice`, { final_total: 150 });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    // The invoice's lines changed with a discount under the margin
    const items = await call('PUT', `/api/admin/invoices/${inv.body.id}/items`, quote({ type: 'amount', value: 150 }, { reason: 'تجربة' }));
    assert.equal(items.status, 400);
    assert.match(items.body.error, /الحد الأدنى 10%/);
});

test('no discount: the catalog price is not checked; 0 switches the minimum off; the setting is checked', async (t) => {
    const { db, call, quote, product } = await start(t);
    db.prepare('UPDATE products SET sell_price = 105 WHERE id = ?').run(product.id);
    assert.equal((await call('POST', '/api/admin/quotes', quote())).status, 201, 'a 4.8% margin from the price list itself');
    db.prepare('UPDATE products SET sell_price = 200 WHERE id = ?').run(product.id);
    saveSettings(db, { min_margin_percent: 0 });
    assert.equal((await call('POST', '/api/admin/quotes', quote({ type: 'total', value: 100 }))).status, 201);
    assert.equal((await call('PUT', '/api/admin/settings', { min_margin_percent: 95 })).status, 400);
    const ok = await call('PUT', '/api/admin/settings', { min_margin_percent: 15 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.min_margin_percent, 15);
    assert.equal((await call('GET', '/api/admin/users')).body.min_margin, 15);
});

test('an invoice\'s lines reopened at their invoiced price keep their product\'s cost (Codex #252)', async (t) => {
    const { db, call, quote, product } = await start(t);
    const made = (await call('POST', '/api/admin/quotes', quote())).body;
    const inv = (await call('POST', `/api/admin/quotes/${made.id}/invoice`, {})).body;
    const name = db.prepare('SELECT name FROM products WHERE id = ?').get(product.id).name;
    const free = (extra) => ({ customer_phone: '91234567', customer_name: 'خالد', reason: 'تجربة',
        items: [{ name, unit: inv.items[0].unit, unit_price: 200, quantity: 1, ...extra }] });
    // As the builder sends it: a free line with its product as cost_product_id, and a discount of 150
    let r = await call('PUT', `/api/admin/invoices/${inv.id}/items`, { ...free({ cost_product_id: product.id }), discount: { type: 'amount', value: 150 } });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, /الحد الأدنى 10%/);
    // Without the id, by the invoiced line's name; and a lower price with no «discount» at all
    r = await call('PUT', `/api/admin/invoices/${inv.id}/items`, { ...free({}), discount: { type: 'amount', value: 150 } });
    assert.equal(r.status, 400);
    r = await call('PUT', `/api/admin/invoices/${inv.id}/items`, { ...free({ unit_price: 50 }) });
    assert.equal(r.status, 400);
    // A small change that keeps the margin is saved
    r = await call('PUT', `/api/admin/invoices/${inv.id}/items`, { ...free({ cost_product_id: product.id }), discount: { type: 'amount', value: 20 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('a customer calculator\'s overhead quote: its final invoice amount keeps the margin over the gate\'s cost (Codex #252)', async (t) => {
    const { db, call } = await start(t);
    const conf = (await call('GET', '/api/public/overhead', null, '')).body;
    const region = conf.locations.flatMap((g) => g.wilayat)[0];
    const q = await call('POST', '/api/public/overhead-quotes', {
        gate_type: 'Type B', width_cm: 440, height_cm: 250, motor_id: conf.motors[2].id, region_id: region.id,
        customer_name: 'عميل', customer_phone: '91234567'
    }, '');
    assert.equal(q.status, 201, JSON.stringify(q.body));
    db.prepare("UPDATE overhead_sizes SET cost = 400 WHERE gate_type = 'Type B' AND width_cm = 440 AND height_cm = 250").run();
    db.prepare('UPDATE overhead_motors SET cost = 50 WHERE id = ?').run(conf.motors[2].id);
    // Cost 450 → at least 500.000 before VAT = 525.000 with VAT
    let inv = await call('POST', `/api/admin/quotes/${q.body.id}/invoice`, { final_total: 450 });
    assert.equal(inv.status, 400, JSON.stringify(inv.body));
    assert.match(inv.body.error, /أقل إجمالي مسموح: 525\.000/);
    inv = await call('POST', `/api/admin/quotes/${q.body.id}/invoice`, { final_total: 525 });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
});
