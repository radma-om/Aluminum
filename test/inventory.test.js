/* 3.86.0 — ERP phase 4: inventory and warehouses (docs/tasks/2026-12-18-erp-sales-purchases-inventory.md I01–I04).
   The owner's way (2026-12-19): slats kept as pieces by length; the sales officer issues by hand from the work
   order (item, length, count); an offcut brought back is a piece of its own length. Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const I = require('../src/inventory');
const P = require('../src/purchasing');
const staff = require('../src/staff');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const M = { id: null, name: 'المدير', manager: true };
const SALES = { id: 7, name: 'المبيعات', manager: false };

function base() {
    const db = openDatabase(':memory:');
    I.ensureTables(db);
    const product = (name, extra = {}) => Number(db.prepare('INSERT INTO products (category, name, type, unit, thickness, purchase_price) VALUES (?, ?, ?, ?, ?, 0)')
        .run(extra.category || 'accessory', name, extra.type || null, extra.unit || 'piece', extra.thickness ?? null).lastInsertRowid);
    const slat = product('شريحة نابكو', { category: 'slat', type: '1.1 ملم', unit: 'meter', thickness: 1.1 });
    const starter = product('Starter', { unit: 'piece' });
    const end = product('End Slot', { unit: 'piece' });
    I.saveItem(db, slat, {}, M);                 // by length, the usual 1.1 mm lengths
    I.saveItem(db, starter, {}, M);
    I.saveItem(db, end, {}, M);
    const [main, ws] = I.warehouses(db).map((w) => w.id);
    return { db, slat, starter, end, main, ws, product };
}
const open = (db, wh, lines) => {
    const s = I.openStocktake(db, { warehouse_id: wh }, M);
    for (const l of lines) I.count(db, s.id, l, M);
    for (const l of I.stocktake(db, s.id).lines) if (l.counted_qty == null) I.count(db, s.id, { product_id: l.product_id, length_cm: l.length_cm, counted_qty: 0 }, M);
    return I.approveStocktake(db, s.id, M);
};
const avail = (db, slat, wh, len) => I.physical(db, slat, wh, len) - I.reserved(db, slat, wh, len);

test('painted or not is shown wherever pieces are issued (two separate items, each with its own balance)', () => {
    const { db, main, product } = base();
    const painted = product('شريحة ألمنيوم', { category: 'slat', type: '1.1 ملم مصبوغة', unit: 'meter', thickness: 1.1 });
    const raw = product('شريحة ألمنيوم', { category: 'slat', type: '1.1 ملم بدون صبغ', unit: 'meter', thickness: 1.1 });
    for (const p of [painted, raw]) I.saveItem(db, p, {}, M);
    open(db, main, [{ product_id: painted, length_cm: 420, counted_qty: 10 }, { product_id: raw, length_cm: 420, counted_qty: 10 }]);
    I.issue(db, { warehouse_id: main, work_order_id: 5, lines: [{ product_id: raw, length_cm: 420, qty: 4 }] }, SALES);
    assert.deepEqual(I.forWorkOrder(db, 5).net.map((n) => n.finish), ['unpainted']);
    assert.equal(I.physical(db, painted, main, 420), 10);
    assert.deepEqual(I.options(db).items.filter((i) => i.category === 'slat').map((i) => i.finish).sort(), [null, 'painted', 'unpainted']);
});

test('the two places and the usual slat lengths are there; a slat is followed by piece length', () => {
    const { db, slat, starter } = base();
    assert.deepEqual(I.warehouses(db).map((w) => w.name), ['المستودع الرئيسي', 'الورشة']);
    const it = I.item(db, slat);
    assert.equal(it.by_length, true);
    assert.deepEqual(it.lengths, [370, 420, 470, 520, 570]);
    assert.equal(I.item(db, starter).by_length, false);
    assert.throws(() => I.saveItem(db, slat, {}, SALES), /للمديرين/);
});

test('the owner\'s example: 377 × 4.2 m received; gate 390×250 → the sales officer issues 39 × 4.2 m + Starter + End; the technician sees it', () => {
    const { db, slat, starter, end, main } = base();
    const s = P.createSupplier(db, { name: 'المصنع' }, M);
    // Received by count (the weight is information only); without the place or the pieces per length: refused
    assert.throws(() => P.receive(db, { supplier_id: s.id, lines: [{ product_id: slat, quantity: 1000, pieces: [{ length_cm: 420, qty: 377 }] }] }, M), /اختر المستودع/);
    assert.throws(() => P.receive(db, { supplier_id: s.id, warehouse_id: main, lines: [{ product_id: slat, quantity: 1000 }] }, M), /عدد الشرائح لكل طول/);
    const r = P.receive(db, { supplier_id: s.id, warehouse_id: main, lines: [
        { product_id: slat, quantity: 1000, pieces: [{ length_cm: 420, qty: 377 }] }, { product_id: starter, quantity: 20 }, { product_id: end, quantity: 20 }] }, M);
    assert.ok(r.stock_doc);
    assert.equal(I.physical(db, slat, main, 420), 377);
    const b = I.balances(db, { warehouse_id: main }).lines.find((l) => l.product_id === slat);
    assert.equal(b.metres, 1583.4);
    assert.equal(b.piece, 'standard');

    const d = I.issue(db, { warehouse_id: main, work_order_id: 11, lines: [{ product_id: slat, length_cm: 420, qty: 39 }, { product_id: starter, qty: 1 }, { product_id: end, qty: 1 }] }, SALES);
    assert.equal(d.number.startsWith('SI-'), true);
    assert.equal(I.physical(db, slat, main, 420), 338);
    assert.equal(I.physical(db, starter, main), 19);
    const wo = I.forWorkOrder(db, 11);
    assert.deepEqual(wo.net.map((n) => [n.name, n.length_cm, n.qty]), [['شريحة نابكو', 420, 39], ['Starter', null, 1], ['End Slot', null, 1]]);
    // A slat needs its length, and a whole number of pieces
    assert.throws(() => I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, qty: 3 }] }, SALES), /اختر طول الشريحة/);
    assert.throws(() => I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, length_cm: 420, qty: 2.5 }] }, SALES), /عدد صحيح/);
});

test('a wholesaler sells the gate by the square metre: 385×250 → ordered 415×330 (13.695 m²); 39 × 4.15 m typed by hand, the Starter and End Slots come with it; the channel too', () => {
    const { db, slat, starter, end, main, product } = base();
    const channel = product('المسارات الجانبية', { type: 'Class A', unit: 'meter' });
    I.saveItem(db, channel, {}, M);                                    // by unit (metres)
    I.saveItem(db, slat, { lengths: [315, 355, 365, 415, 465, 370, 420] }, M);
    const s = P.createSupplier(db, { name: 'شركة جملة' }, M);
    const o = P.createOrder(db, { supplier_id: s.id, lines: [{ product_id: slat, quantity: 13.695, unit_price: 9 }] }, M);
    P.approveOrder(db, o.id, M);
    const r = P.receive(db, { po_id: o.id, warehouse_id: main, lines: [{ po_line_id: o.lines[0].id, quantity: 13.695, pieces: [{ length_cm: 415, qty: 39 }] }],
        extras: [{ product_id: starter, qty: 1 }, { product_id: end, qty: 1 }, { product_id: channel, qty: 6.6 }] }, M);
    assert.equal(P.order(db, o.id).status, 'received');
    assert.equal(r.stock_doc.status, 'posted');
    assert.deepEqual([I.physical(db, slat, main, 415), I.physical(db, starter, main), I.physical(db, end, main), I.physical(db, channel, main)], [39, 1, 1, 6.6]);
    // Issued to the work order the same way
    I.issue(db, { warehouse_id: main, work_order_id: 9, lines: [{ product_id: slat, length_cm: 415, qty: 39 }, { product_id: starter, qty: 1 }, { product_id: end, qty: 1 }, { product_id: channel, qty: 6.6 }] }, SALES);
    assert.equal(I.forWorkOrder(db, 9).net.length, 4);
    assert.equal(I.physical(db, channel, main), 0);
    // An extra that is not followed in stock is refused (nothing is received)
    const o2 = P.createOrder(db, { supplier_id: s.id, lines: [{ product_id: slat, quantity: 1, unit_price: 9 }] }, M);
    P.approveOrder(db, o2.id, M);
    const lock = product('قفل');
    assert.throws(() => P.receive(db, { po_id: o2.id, warehouse_id: main, lines: [{ po_line_id: o2.lines[0].id, quantity: 1, pieces: [{ length_cm: 365, qty: 3 }] }], extras: [{ product_id: lock, qty: 1 }] }, M), /غير مُفعَّل/);
    assert.equal(P.order(db, o2.id).status, 'approved');
});

test('an opening stocktake lists every tracked item, also one by unit that never moved', () => {
    const { db, slat, starter, end, main } = base();
    const s = I.openStocktake(db, { warehouse_id: main, product_ids: [slat, starter, end] }, M);
    assert.deepEqual(s.lines.filter((l) => l.length_cm == null).map((l) => l.name).sort(), ['End Slot', 'Starter']);
    assert.equal(s.lines.filter((l) => l.product_id === slat).length, 5);
});

test('I04: never below zero — more than is there, or a length not in stock, is refused and nothing moves', () => {
    const { db, slat, starter, main } = base();
    open(db, main, [{ product_id: slat, length_cm: 420, counted_qty: 10 }, { product_id: starter, counted_qty: 2 }]);
    assert.throws(() => I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, length_cm: 420, qty: 5 }, { product_id: starter, qty: 3 }] }, SALES), /المتاح 2 والمطلوب 3/);
    assert.equal(I.physical(db, slat, main, 420), 10, 'the whole document is refused');
    assert.throws(() => I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, length_cm: 520, qty: 1 }] }, SALES), /بطول 5.20 م: المتاح 0/);
    // The same item and length twice in one document: one line
    assert.throws(() => I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, length_cm: 420, qty: 6 }, { product_id: slat, length_cm: 420, qty: 6 }] }, SALES), /مكرر/);
});

test('a resend with the same key issues once', () => {
    const { db, starter, main } = base();
    open(db, main, [{ product_id: starter, counted_qty: 5 }]);
    const a = I.issue(db, { warehouse_id: main, idempotency_key: 'k1', lines: [{ product_id: starter, qty: 2 }] }, SALES);
    const b = I.issue(db, { warehouse_id: main, idempotency_key: 'k1', lines: [{ product_id: starter, qty: 2 }] }, SALES);
    assert.equal(b.replayed, true);
    assert.equal(a.id, b.id);
    assert.equal(I.physical(db, starter, main), 3);
});

test('an offcut brought back from the site is a piece of its own length, issued later to a small gate', () => {
    const { db, slat, main } = base();
    open(db, main, [{ product_id: slat, length_cm: 420, counted_qty: 5 }]);
    I.issue(db, { warehouse_id: main, work_order_id: 3, lines: [{ product_id: slat, length_cm: 420, qty: 2 }] }, SALES);
    I.jobReturn(db, { warehouse_id: main, work_order_id: 3, lines: [{ product_id: slat, length_cm: 160, qty: 2 }] }, SALES);
    const off = I.balances(db, { warehouse_id: main }).lines.find((l) => l.length_cm === 160);
    assert.deepEqual([off.qty, off.piece], [2, 'offcut']);
    I.issue(db, { warehouse_id: main, work_order_id: 4, lines: [{ product_id: slat, length_cm: 160, qty: 2 }] }, SALES);
    assert.equal(I.physical(db, slat, main, 160), 0);
    assert.deepEqual(I.forWorkOrder(db, 3).net.map((n) => [n.length_cm, n.qty]), [[420, 2], [160, -2]]);
});

test('I01: a reservation for a work order lowers what others can take; that work order issues it and closes it', () => {
    const { db, slat, main } = base();
    open(db, main, [{ product_id: slat, length_cm: 420, counted_qty: 40 }]);
    const r = I.reserve(db, { warehouse_id: main, product_id: slat, length_cm: 420, qty: 39, work_order_id: 21 }, SALES);
    assert.equal(avail(db, slat, main, 420), 1);
    assert.throws(() => I.issue(db, { warehouse_id: main, work_order_id: 22, lines: [{ product_id: slat, length_cm: 420, qty: 2 }] }, SALES), /المتاح 1/);
    assert.throws(() => I.reserve(db, { warehouse_id: main, product_id: slat, length_cm: 420, qty: 2 }, SALES), /المتاح 1/);
    I.issue(db, { warehouse_id: main, work_order_id: 21, lines: [{ product_id: slat, length_cm: 420, qty: 39 }] }, SALES);
    assert.equal(db.prepare('SELECT status FROM stock_reservations WHERE id = ?').get(r.id).status, 'closed');
    assert.equal(avail(db, slat, main, 420), 1);
});

test('I02: a transfer moves out and in under one number; the total never changes; a transfer of what is not there is refused', () => {
    const { db, slat, main, ws } = base();
    open(db, main, [{ product_id: slat, length_cm: 470, counted_qty: 30 }]);
    const t = I.transfer(db, { from_warehouse_id: main, to_warehouse_id: ws, lines: [{ product_id: slat, length_cm: 470, qty: 12 }] }, SALES);
    assert.equal(t.moves.length, 2);
    assert.deepEqual([I.physical(db, slat, main, 470), I.physical(db, slat, ws, 470)], [18, 12]);
    assert.throws(() => I.transfer(db, { from_warehouse_id: ws, to_warehouse_id: main, lines: [{ product_id: slat, length_cm: 470, qty: 13 }] }, SALES), /المتاح 12/);
    assert.throws(() => I.transfer(db, { from_warehouse_id: ws, to_warehouse_id: ws, lines: [{ product_id: slat, length_cm: 470, qty: 1 }] }, SALES), /متطابقان/);
});

test('I03: a stocktake at a cut-off — moves after it are kept; approval posts only the differences; managers only', () => {
    const { db, slat, starter, main } = base();
    open(db, main, [{ product_id: slat, length_cm: 420, counted_qty: 50 }, { product_id: starter, counted_qty: 10 }]);
    assert.throws(() => I.openStocktake(db, { warehouse_id: main }, SALES), /للمديرين/);
    const s = I.openStocktake(db, { warehouse_id: main }, M);
    assert.throws(() => I.openStocktake(db, { warehouse_id: main }, M), /جرد مفتوح/);
    // Issued while counting: not lost
    I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, length_cm: 420, qty: 5 }] }, SALES);
    I.count(db, s.id, { product_id: slat, length_cm: 420, counted_qty: 48 }, M);   // 2 missing at the cut-off
    I.count(db, s.id, { product_id: starter, counted_qty: 10 }, M);
    I.count(db, s.id, { product_id: slat, length_cm: 230, counted_qty: 3 }, M);   // an offcut found
    assert.throws(() => I.approveStocktake(db, s.id, M), /لم يُعدّ/);
    for (const l of I.stocktake(db, s.id).lines) if (l.counted_qty == null) I.count(db, s.id, { product_id: l.product_id, length_cm: l.length_cm, counted_qty: 0 }, M);
    assert.throws(() => I.approveStocktake(db, s.id, SALES), /للمديرين/);
    const done = I.approveStocktake(db, s.id, M);
    assert.equal(done.status, 'approved');
    assert.equal(done.differences, 2);
    assert.equal(I.physical(db, slat, main, 420), 43, '50 − 5 issued − 2 short');
    assert.equal(I.physical(db, slat, main, 230), 3);
    assert.equal(I.physical(db, starter, main), 10);
});

test('a reversal is the opposite document with its reason; what came in and already left cannot be taken back; a cancelled receipt takes its stock out', () => {
    const { db, slat, starter, main } = base();
    const s = P.createSupplier(db, { name: 'المصنع' }, M);
    const r = P.receive(db, { supplier_id: s.id, warehouse_id: main, lines: [{ product_id: slat, quantity: 500, pieces: [{ length_cm: 520, qty: 10 }] }, { product_id: starter, quantity: 4 }] }, M);
    assert.throws(() => I.reverse(db, r.stock_doc.id, 'خطأ', M), /ألغِ الاستلام نفسه/);
    const d = I.issue(db, { warehouse_id: main, lines: [{ product_id: slat, length_cm: 520, qty: 8 }] }, SALES);
    assert.throws(() => P.cancelReceipt(db, r.id, 'خطأ في الكمية', M), /المتاح 2 والمطلوب 10/);
    assert.equal(P.receipt(db, r.id).status, 'posted', 'nothing changed');
    assert.throws(() => I.reverse(db, d.id, '', M), /سبب/);
    assert.throws(() => I.reverse(db, d.id, 'صرف بالخطأ', SALES), /للمديرين/);
    I.reverse(db, d.id, 'صرف بالخطأ', M);
    assert.throws(() => I.reverse(db, d.id, 'مرة ثانية', M), /معكوس/);
    P.cancelReceipt(db, r.id, 'خطأ في الكمية', M);
    assert.equal(I.physical(db, slat, main, 520), 0);
    assert.equal(I.physical(db, starter, main), 0);
    assert.equal(P.receipt(db, r.id).stock_doc.status, 'reversed');
});

test('low stock: below the reorder level of an item in a place (slats in metres)', () => {
    const { db, slat, starter, main } = base();
    I.saveItem(db, slat, { reorder: { [main]: 500 } }, M);
    I.saveItem(db, starter, { reorder: { [main]: 5 } }, M);
    open(db, main, [{ product_id: slat, length_cm: 420, counted_qty: 100 }, { product_id: starter, counted_qty: 10 }]);
    const low = I.balances(db, {}).low;
    assert.deepEqual(low.map((l) => [l.name, l.available, l.level]), [['شريحة نابكو', 420, 500]]);
});

test('customer return: the credit note goods awaiting inspection enter stock once after inspection', () => {
    const { db, starter, main } = base();
    db.exec('PRAGMA foreign_keys = OFF');   // the invoice itself is not what this test is about
    db.prepare(`INSERT INTO credit_notes (number, invoice_id, customer_phone, issue_date, kind, lines_json, subtotal, vat, total, reason, status) VALUES ('CN-1', 1, '96890000001', '2026-12-02', 'return', ?, 5, 0, 5, 'مرتجع', 'issued')`)
        .run(JSON.stringify([{ index: 0, name: 'Starter', unit: 'piece', quantity: 2, amount: 5, goods: 'awaiting_inspection' }]));
    assert.equal(I.pendingReturns(db).length, 1);
    I.receiveReturn(db, { credit_note_id: 1, index: 0, qty: 1, product_id: starter, warehouse_id: main }, M);
    assert.equal(I.physical(db, starter, main), 1);
    assert.throws(() => I.receiveReturn(db, { credit_note_id: 1, index: 0, qty: 1, product_id: starter, warehouse_id: main }, M), /من قبل/);
    assert.equal(I.pendingReturns(db).length, 0);
});

test('HTTP: the sales officer issues from the work order and sees the balances; the technician sees what was issued; the «inventory» section; backup', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const tech = staff.create(db, { username: 'tech', display_name: 'فني', password: 'pass-12345', role: 'technician' });
    staff.create(db, { username: 'sales', display_name: 'مبيعات', password: 'pass-12345', permissions: ['work_orders', 'quotes'] });
    staff.create(db, { username: 'other', display_name: 'آخر', password: 'pass-12345', permissions: ['quotes'] });
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, null)).body.token;
    const sales = await login('sales');
    const other = await login('other');
    const techT = await login('tech');
    const slat = Number(db.prepare("INSERT INTO products (category, name, type, unit, thickness, purchase_price) VALUES ('slat', 'شريحة', '1.1 ملم', 'meter', 1.1, 0)").run().lastInsertRowid);
    assert.equal((await call('PUT', `/api/admin/stock/items/${slat}`, {})).status, 200);
    const wh = (await call('GET', '/api/admin/stock/balances')).body.warehouses[0].id;
    const st = (await call('POST', '/api/admin/stock/stocktakes', { warehouse_id: wh, product_ids: [slat] })).body;
    await call('POST', `/api/admin/stock/stocktakes/${st.id}/count`, { product_id: slat, length_cm: 420, counted_qty: 100 });
    for (const l of st.lines.filter((x) => x.length_cm !== 420)) await call('POST', `/api/admin/stock/stocktakes/${st.id}/count`, { product_id: slat, length_cm: l.length_cm, counted_qty: 0 });
    assert.equal((await call('POST', `/api/admin/stock/stocktakes/${st.id}/approve`, {})).status, 200);

    const o = (await call('POST', '/api/admin/work-orders', { customer_name: 'عميل', customer_phone: '96890000002', location: 'مسقط', description: 'بوابة 390×250', technician_id: tech.id })).body;
    // The sales officer: the balances and the issue form, but not the inventory screens
    assert.equal((await call('GET', '/api/admin/stock/options', null, sales)).status, 200);
    assert.equal((await call('GET', '/api/admin/stock/balances', null, sales)).status, 200);
    assert.equal((await call('GET', '/api/admin/stock/docs', null, sales)).status, 403);
    assert.equal((await call('GET', '/api/admin/stock/balances', null, other)).status, 403);
    assert.equal((await call('GET', '/api/admin/stock/balances', null, techT)).status, 403);
    const d = await call('POST', `/api/admin/work-orders/${o.id}/stock`, { warehouse_id: wh, idempotency_key: 'wo1', lines: [{ product_id: slat, length_cm: 420, qty: 39 }] }, sales);
    assert.equal(d.status, 201);
    assert.equal((await call('POST', `/api/admin/work-orders/${o.id}/stock`, { warehouse_id: wh, idempotency_key: 'wo1', lines: [{ product_id: slat, length_cm: 420, qty: 39 }] }, sales)).status, 200);
    assert.equal((await call('POST', `/api/admin/work-orders/${o.id}/stock`, { warehouse_id: wh, lines: [{ product_id: slat, length_cm: 420, qty: 1 }] }, techT)).status, 403);
    const seen = await call('GET', `/api/admin/work-orders/${o.id}/stock`, null, techT);
    assert.deepEqual(seen.body.net.map((n) => [n.length_cm, n.qty]), [[420, 39]]);
    assert.equal(JSON.stringify(seen.body).includes('cost'), false, 'no costs for the technician');
    const ev = db.prepare('SELECT text FROM work_order_events WHERE order_id = ? ORDER BY id DESC').get(o.id).text;
    assert.match(ev, /صُرف من المخزون .*39 × 4.20 م شريحة/);
    const bal = (await call('GET', '/api/admin/stock/balances', null, sales)).body.lines.find((l) => l.length_cm === 420);
    assert.equal(bal.qty, 61);

    const backup = require('../src/backup');
    const dst = openDatabase(':memory:');
    const counts = await backup.restoreWorkbook(dst, await backup.exportWorkbook(db));
    assert.equal(counts.stock_moves, db.prepare('SELECT COUNT(*) AS n FROM stock_moves').get().n);
    assert.equal(I.physical(dst, slat, wh, 420), 61);
});

test('Codex #291: cancelling a receipt with two lines of the same item and length is checked on their sum — never below zero', () => {
    const { db, starter, main } = base();
    const s = P.createSupplier(db, { name: 'مورد' }, M);
    const r = P.receive(db, { supplier_id: s.id, warehouse_id: main, lines: [{ product_id: starter, quantity: 5 }, { product_id: starter, quantity: 5 }] }, M);
    assert.equal(I.physical(db, starter, main), 10);
    I.issue(db, { warehouse_id: main, lines: [{ product_id: starter, qty: 4 }] }, SALES);
    assert.throws(() => P.cancelReceipt(db, r.id, 'خطأ', M), /المتاح 6 والمطلوب 10/);
    assert.equal(I.physical(db, starter, main), 6);
    // The same for a transfer with the same item twice
    assert.throws(() => I.transfer(db, { from_warehouse_id: main, to_warehouse_id: main + 1, lines: [{ product_id: starter, qty: 4 }, { product_id: starter, qty: 4 }] }, SALES), /المتاح 6 والمطلوب 8/);
    assert.equal(I.physical(db, starter, main), 6);
});

test('Codex #291: a reversed issue leaves the work order\'s materials at zero, not negative', () => {
    const { db, starter, slat, main } = base();
    open(db, main, [{ product_id: starter, counted_qty: 10 }, { product_id: slat, length_cm: 420, counted_qty: 10 }]);
    const d = I.issue(db, { warehouse_id: main, work_order_id: 30, lines: [{ product_id: starter, qty: 4 }, { product_id: slat, length_cm: 420, qty: 2 }] }, SALES);
    I.reverse(db, d.id, 'صرف بالخطأ', M);
    assert.deepEqual(I.forWorkOrder(db, 30).net, []);
    const r = I.jobReturn(db, { warehouse_id: main, work_order_id: 30, lines: [{ product_id: slat, length_cm: 160, qty: 1 }] }, SALES);
    I.reverse(db, r.id, 'خطأ', M);
    assert.deepEqual(I.forWorkOrder(db, 30).net, []);
    assert.equal(I.physical(db, starter, main), 10);
});
