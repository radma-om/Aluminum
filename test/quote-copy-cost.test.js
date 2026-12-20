/* 3.89.0 — a free line needs its cost (kept apart from the quote: never on its page, PDF or event), the cost
   counts in the margin and the project's estimated cost; «إلغاء» on the quotes the customer accepted. Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const webhooks = require('../src/webhooks');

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
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, null)).body.token;
    return { db, call, login };
}
const CUSTOMER = { customer_phone: '96891230000', customer_name: 'عميل تجريبي' };

test('a free line is refused without its cost; with it the quote is saved and the cost stays out of the quote, its event and its page', async (t) => {
    const { db, call } = await start(t);
    const events = [];
    const real = webhooks.emit;
    webhooks.emit = (d, name, payload) => { events.push([name, payload]); };
    t.after(() => { webhooks.emit = real; });
    const line = { name: 'قطعة خاصة', unit: 'piece', quantity: 2, unit_price: 40 };
    const refused = await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [line] });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /اكتب سعر التكلفة للبند الحر «قطعة خاصة»/);
    assert.equal((await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ ...line, unit_cost: '' }] })).status, 400, 'empty is not a cost');
    assert.equal((await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ ...line, unit_cost: -1 }] })).status, 400);
    // A service (خدمة) is not a free line here: its description is what it needs
    assert.equal((await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ name: 'صيانة', unit: 'service', part: 'service', quantity: 1, unit_price: 10, description: 'صيانة محرك' }] })).status, 201);
    const ok = await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ ...line, unit_cost: 25.5 }] });
    assert.equal(ok.status, 201);
    const row = db.prepare('SELECT items_json, details_json FROM quotes WHERE id = ?').get(ok.body.id);
    assert.equal(/unit_cost|25\.5/.test(row.items_json + row.details_json), false, 'never on the quote itself');
    const created = events.filter((e) => e[0] === 'quote.created').pop()[1];
    assert.equal(JSON.stringify(created).includes('unit_cost'), false, 'never in the event');
    assert.deepEqual((await call('GET', `/api/admin/quotes/${ok.body.id}/free-costs`)).body.costs, [{ idx: 0, name: 'قطعة خاصة', unit_price: 40, unit_cost: 25.5 }]);
    // The preview counts it in the cost and the profit
    const preview = (await call('POST', '/api/admin/quotes/preview', { items: [{ ...line, unit_cost: 25.5 }] })).body;
    assert.equal(preview.cost.total_cost, 51);
    assert.equal(preview.cost.complete, true);
    // Editing keeps the rule and replaces the costs
    assert.equal((await call('PUT', `/api/admin/quotes/${ok.body.id}`, { items: [line] })).status, 400);
    assert.equal((await call('PUT', `/api/admin/quotes/${ok.body.id}`, { items: [{ ...line, unit_cost: 30 }] })).status, 200);
    assert.equal((await call('GET', `/api/admin/quotes/${ok.body.id}/free-costs`)).body.costs[0].unit_cost, 30);
});

test('the invoice made from the quote: the free line\'s cost counts in the estimated cost of the project (not «unknown»)', async (t) => {
    const { db, call } = await start(t);
    const q = (await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ name: 'قطعة خاصة', unit: 'piece', quantity: 3, unit_price: 40, unit_cost: 10 }] })).body;
    const inv = (await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).body;
    const p = require('../src/profitability').project(db, inv.id);
    assert.equal(p.materials_basis, 'estimated');
    assert.equal(p.materials, 30);
    assert.deepEqual(p.missing, []);
    // An invoice without a quote has no typed costs: its free line stays «unknown», never zero silently
    const costs = require('../src/costs');
    assert.deepEqual(costs.recordCost(db, { number: 'X', quote_id: null, items: [{ name: 'قطعة خاصة', quantity: 1, unit_price: 40 }] }, {}).missing, ['قطعة خاصة']);
});

test('free lines switched off for staff: the «managers only» message comes first, not the cost', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'sara', display_name: 'سارة', password: 'pass-12345', permissions: ['quotes'] });
    saveSettings(db, { staff_free_lines: false });
    const r = await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ name: 'x', unit: 'piece', quantity: 1, unit_price: 5 }] }, await login('sara'));
    assert.match(r.body.error, /للمديرين فقط/);
});

test('«وافق العميل»: «إلغاء» for the maker or a manager, never once invoiced; the cancelled quote leaves the list', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'sara', display_name: 'سارة', password: 'pass-12345', permissions: ['quotes'] });
    staff.create(db, { username: 'ali', display_name: 'علي', password: 'pass-12345', permissions: ['quotes', 'invoices'] });
    const sara = await login('sara');
    const ali = await login('ali');
    const item = { name: 'بوابة', unit: 'piece', quantity: 1, unit_price: 300, unit_cost: 200 };
    const a = (await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [item] }, sara)).body;
    const b = (await call('POST', '/api/admin/quotes', { ...CUSTOMER, customer_phone: '96891230001', items: [item] }, sara)).body;
    require('../src/quote-page').ensureColumns(db);
    db.prepare("UPDATE quotes SET status = 'accepted', accepted_via = 'customer_page', accepted_at = datetime('now') WHERE id IN (?, ?)").run(a.id, b.id);
    await call('POST', `/api/admin/quotes/${b.id}/invoice`, {});
    const list = (await call('GET', '/api/admin/quotes/accepted', null, sara)).body;
    assert.equal(list.find((q) => q.id === a.id).can_cancel, true, 'its maker');
    assert.equal(list.find((q) => q.id === b.id).can_cancel, false, 'invoiced');
    assert.equal((await call('GET', '/api/admin/quotes/accepted', null, ali)).body.find((q) => q.id === a.id).can_cancel, false, 'another employee');
    assert.equal((await call('GET', '/api/admin/quotes/accepted')).body.find((q) => q.id === a.id).can_cancel, true, 'a manager');
    assert.equal((await call('POST', `/api/admin/quotes/${a.id}/cancel`, { reason: 'العميل تراجع' }, ali)).status, 403);
    assert.equal((await call('POST', `/api/admin/quotes/${a.id}/cancel`, { reason: 'العميل تراجع' }, sara)).status, 200);
    assert.equal((await call('GET', '/api/admin/quotes/accepted', null, sara)).body.some((q) => q.id === a.id), false);
    assert.equal((await call('POST', `/api/admin/quotes/${b.id}/cancel`, { reason: 'خطأ' })).status, 400, 'invoiced: the invoice first');
});

test('Codex #298: two free lines of the same name and price keep their own costs', async (t) => {
    const { db, call } = await start(t);
    const line = { name: 'قطعة', unit: 'piece', quantity: 1, unit_price: 100 };
    const q = (await call('POST', '/api/admin/quotes', { ...CUSTOMER, items: [{ ...line, unit_cost: 10 }, { ...line, unit_cost: 60 }] })).body;
    assert.deepEqual((await call('GET', `/api/admin/quotes/${q.id}/free-costs`)).body.costs.map((c) => [c.idx, c.unit_cost]), [[0, 10], [1, 60]]);
    const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(q.id);
    const rec = require('../src/costs').recordCost(db, { ...quote, items: JSON.parse(quote.items_json), details: JSON.parse(quote.details_json) }, {});
    assert.equal(rec.cost, 70);
    assert.deepEqual(rec.missing, []);
});
