/* 3.85.0 — ERP phase 3: suppliers, purchase orders, receipts, supplier bills, landed cost and payments
   (docs/tasks/2026-12-18-erp-sales-purchases-inventory.md P01–P03). Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const P = require('../src/purchasing');
const staff = require('../src/staff');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const M = { id: null, name: 'المدير', manager: true };
const CLERK = { id: 5, name: 'المشتريات', manager: false };

function base() {
    const db = openDatabase(':memory:');
    P.ensureTables(db);
    const product = (name, extra = {}) => Number(db.prepare("INSERT INTO products (category, name, unit, purchase_price, pricing_mode) VALUES (?, ?, 'piece', ?, ?)")
        .run(extra.category || 'machine', name, extra.price ?? 0, extra.mode || 'manual').lastInsertRowid);
    const s = P.createSupplier(db, { name: 'مورد المحركات', payment_terms_days: 30 }, M);
    return { db, s, product };
}
const priceOf = (db, id) => db.prepare('SELECT purchase_price FROM products WHERE id = ?').get(id).purchase_price;

test('P01: order 10 motors, receive 6, bill 10 → 6 received, 4 still due, the difference shown; posting needs a reason', () => {
    const { db, s, product } = base();
    const motor = product('محرك 600');
    const o = P.createOrder(db, { supplier_id: s.id, lines: [{ product_id: motor, quantity: 10, unit_price: 50 }] }, CLERK);
    assert.throws(() => P.receive(db, { po_id: o.id, lines: [{ po_line_id: o.lines[0].id, quantity: 6 }] }, CLERK), /يُعتمد أمر الشراء/);
    assert.throws(() => P.approveOrder(db, o.id, CLERK), /للمديرين/);
    P.approveOrder(db, o.id, M);
    P.receive(db, { po_id: o.id, lines: [{ po_line_id: o.lines[0].id, quantity: 6 }] }, CLERK);
    assert.throws(() => P.receive(db, { po_id: o.id, lines: [{ po_line_id: o.lines[0].id, quantity: 5 }] }, CLERK), /أكبر من المتبقي 4/);
    const b = P.createBill(db, { po_id: o.id, supplier_ref: 'INV-77', lines: [{ po_line_id: o.lines[0].id, product_id: motor, quantity: 10, unit_price: 50 }] }, CLERK);
    assert.equal(b.match.status, 'awaiting_receipt');
    assert.deepEqual(b.match.lines[0].issues, ['مفوتر 10 والمستلم 6']);
    assert.throws(() => P.postBill(db, b.id, {}, CLERK), /للمديرين/);
    assert.throws(() => P.postBill(db, b.id, {}, M), /سبب قبول الاستثناء/);
    const posted = P.postBill(db, b.id, { exception_reason: 'الباقي يصل الأسبوع القادم' }, M);
    assert.equal(posted.status, 'posted');
    assert.equal(posted.total, 500);
    assert.equal(posted.exception_reason, 'الباقي يصل الأسبوع القادم');
    const after = P.order(db, o.id);
    assert.equal(after.status, 'partial');
    assert.deepEqual([after.lines[0].received, after.lines[0].to_receive, after.lines[0].billed], [6, 4, 10]);
    assert.equal(priceOf(db, motor), 50, 'the cost goes through the purchase-price log');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM purchases WHERE bill_id = ?').get(b.id).n, 1);
});

test('P02: the same supplier bill number twice, or a resent receipt / bill / posting — nothing doubled', () => {
    const { db, s, product } = base();
    const motor = product('محرك');
    const line = [{ product_id: motor, quantity: 2, unit_price: 40 }];
    P.createBill(db, { supplier_id: s.id, supplier_ref: 'A-100', lines: line }, CLERK);
    assert.throws(() => P.createBill(db, { supplier_id: s.id, supplier_ref: 'A-100', lines: line }, CLERK), /مسجّل من قبل/);
    // Another supplier may use the same number
    const other = P.createSupplier(db, { name: 'مورد آخر' }, M);
    P.createBill(db, { supplier_id: other.id, supplier_ref: 'A-100', lines: line }, CLERK);
    const k1 = P.createBill(db, { supplier_id: s.id, supplier_ref: 'A-101', lines: line, idempotency_key: 'b1' }, CLERK);
    assert.equal(P.createBill(db, { supplier_id: s.id, supplier_ref: 'A-101', lines: line, idempotency_key: 'b1' }, CLERK).replayed, true);
    P.postBill(db, k1.id, {}, M);
    assert.equal(P.postBill(db, k1.id, {}, M).replayed, true, 'posting twice: one cost line');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM purchases WHERE bill_id = ?').get(k1.id).n, 1);
    const r = P.receive(db, { supplier_id: s.id, lines: [{ product_id: motor, quantity: 2 }], idempotency_key: 'r1' }, CLERK);
    assert.equal(P.receive(db, { supplier_id: s.id, lines: [{ product_id: motor, quantity: 2 }], idempotency_key: 'r1' }, CLERK).replayed, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM goods_receipt_lines').get().n, 1);
    // A cancelled bill frees its number
    P.cancelBill(db, k1.id, 'خطأ', M);
    assert.doesNotThrow(() => P.createBill(db, { supplier_id: s.id, supplier_ref: 'A-101', lines: line }, CLERK));
    assert.ok(r.number.startsWith('GR-'));
});

test('P03: 10 pieces worth 100 OMR with 20 OMR shipping spread → unit cost 12.000, shipping counted once; VAT never in the cost', () => {
    const { db, s, product } = base();
    const part = product('مفصلة', { category: 'accessory' });
    const b = P.createBill(db, { supplier_id: s.id, lines: [{ product_id: part, quantity: 10, unit_price: 10 }], vat: 5, extra_cost: 20, extra_label: 'شحن', allocation: 'value' }, CLERK);
    assert.equal(b.lines[0].landed, 20);
    assert.equal(b.lines[0].unit_cost, 12);
    assert.equal(b.total, 125, '100 + VAT 5 + shipping 20 payable');
    P.postBill(db, b.id, {}, M);
    const row = db.prepare('SELECT * FROM purchases WHERE bill_id = ?').get(b.id);
    assert.deepEqual([row.unit_price, row.extra_cost, row.unit_cost_omr], [10, 2, 12], 'extra_cost per unit once; not added again');
    assert.equal(priceOf(db, part), 12);
});

test('landed cost to the baisa: by value, quantity and weight; the rounding baisa to the largest remainders; services take none', () => {
    const lines = [{ quantity: 1, unit_price: 10 }, { quantity: 1, unit_price: 10 }, { quantity: 1, unit_price: 10 }, { quantity: 1, unit_price: 5, is_service: 1 }];
    const v = P.allocate(lines, 1000, 'value', 1);
    assert.deepEqual(v, [334, 333, 333, 0]);
    assert.equal(v.reduce((a, b) => a + b, 0), 1000);
    assert.deepEqual(P.allocate([{ quantity: 3, unit_price: 1 }, { quantity: 1, unit_price: 100 }], 400, 'quantity', 1), [300, 100]);
    assert.deepEqual(P.allocate([{ quantity: 1, unit_price: 1, weight: 63 }, { quantity: 1, unit_price: 1, weight: 37 }], 1000, 'weight', 1), [630, 370]);
    assert.throws(() => P.allocate([{ quantity: 1, unit_price: 1 }], 100, 'weight', 1), /وزن/);
});

test('a foreign-currency bill: the rate of the day, the cost in OMR; an older bill entered late and an LME slat never change the price', () => {
    const { db, s, product } = base();
    const usd = P.createSupplier(db, { name: 'Supplier USD', currency: 'USD' }, M);
    const m = product('محرك مستورد');
    const b = P.createBill(db, { supplier_id: usd.id, exchange_rate: 0.385, bill_date: '2026-12-10', lines: [{ product_id: m, quantity: 2, unit_price: 100 }] }, CLERK);
    assert.equal(b.currency, 'USD');
    assert.equal(b.total, 77);
    P.postBill(db, b.id, {}, M);
    assert.equal(priceOf(db, m), 38.5);
    const older = P.createBill(db, { supplier_id: usd.id, exchange_rate: 0.385, bill_date: '2026-11-01', lines: [{ product_id: m, quantity: 1, unit_price: 90 }] }, CLERK);
    const r = P.postBill(db, older.id, {}, M);
    assert.equal(r.costs[0].applied, false);
    assert.equal(priceOf(db, m), 38.5, 'the newer cost stays');
    const slat = product('شريحة', { category: 'slat', mode: 'lme', price: 1.234 });
    const sb = P.createBill(db, { supplier_id: s.id, lines: [{ product_id: slat, quantity: 100, unit_price: 2 }] }, CLERK);
    P.postBill(db, sb.id, {}, M);
    assert.equal(priceOf(db, slat), 1.234, 'the calculators keep their LME pricing');
});

test('payments: one payment over several bills, never beyond what is open; the rest is an advance; reversal; the statement', () => {
    const { db, s, product } = base();
    const x = product('صنف');
    const b1 = P.postBill(db, P.createBill(db, { supplier_id: s.id, bill_date: '2026-12-01', lines: [{ product_id: x, quantity: 1, unit_price: 100 }] }, CLERK).id, {}, M);
    const b2 = P.postBill(db, P.createBill(db, { supplier_id: s.id, bill_date: '2026-12-05', lines: [{ product_id: x, quantity: 1, unit_price: 60 }] }, CLERK).id, {}, M);
    const draft = P.createBill(db, { supplier_id: s.id, lines: [{ product_id: x, quantity: 1, unit_price: 10 }] }, CLERK);
    assert.throws(() => P.pay(db, { supplier_id: s.id, amount: 10, method: 'bank', allocations: [{ bill_id: draft.id, amount: 10 }] }, M), /بعد ترحيلها/);
    assert.throws(() => P.pay(db, { supplier_id: s.id, amount: 200, method: 'bank', allocations: [{ bill_id: b2.id, amount: 70 }] }, M), /أكبر من المفتوح/);
    assert.throws(() => P.pay(db, { supplier_id: s.id, amount: 100, method: 'bank', allocations: [{ bill_id: b1.id, amount: 100 }, { bill_id: b2.id, amount: 10 }] }, M), /أكبر من مبلغ الدفعة/);
    assert.throws(() => P.pay(db, { supplier_id: s.id, amount: 1, method: 'bank' }, CLERK), /للمديرين/);
    const p = P.pay(db, { supplier_id: s.id, amount: 180, method: 'bank', paid_on: '2026-12-10', reference: 'TR-1', allocations: [{ bill_id: b1.id, amount: 100 }, { bill_id: b2.id, amount: 60 }], idempotency_key: 'sp1' }, M);
    assert.equal(p.unapplied, 20);
    assert.equal(P.pay(db, { supplier_id: s.id, amount: 180, method: 'bank', idempotency_key: 'sp1' }, M).replayed, true);
    assert.equal(P.bill(db, b1.id).pay_state, 'paid');
    assert.equal(P.supplier(db, s.id).due, 0);
    assert.equal(P.supplier(db, s.id).unapplied, 20);
    assert.throws(() => P.cancelBill(db, b1.id, 'x', M), /مدفوعات/);
    const st = P.statement(db, s.id, { from: '2026-12-03', to: '2026-12-31' });
    assert.equal(st.opening, 100);
    assert.deepEqual(st.entries.map((e) => [e.kind, e.credit, e.debit, e.balance]), [['bill', 60, 0, 160], ['payment', 0, 180, -20]]);
    P.reversePayment(db, p.id, 'رُدّ الشيك', M);
    assert.equal(P.supplier(db, s.id).due, 160);
});

test('the supplier names typed on the purchase-price log are linked on request: one supplier per name, case-insensitive', () => {
    const { db, product } = base();
    const x = product('صنف');
    for (const name of ['شركة الخليج', 'شركة الخليج ', 'مورد المحركات', '']) db.prepare("INSERT INTO purchases (product_id, supplier, quantity, unit_price, unit_cost_omr) VALUES (?, ?, 1, 1, 1)").run(x, name);
    assert.deepEqual(P.legacyNames(db).map((n) => [n.name, n.lines]).sort(), [['شركة الخليج', 2], ['مورد المحركات', 1]]);
    const r = P.linkLegacyNames(db, M);
    assert.deepEqual(r, { created: 1, linked: 3 }, 'the existing supplier is reused');
    assert.equal(P.legacyNames(db).length, 0);
    assert.throws(() => P.createSupplier(db, { name: 'شركة الخليج' }, M), /بهذا الاسم/);
});

test('HTTP: the «purchases» section works with suppliers and bills; posting and paying for managers; the same cost event as before; backup', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    staff.create(db, { username: 'buyer', display_name: 'مشتريات', password: 'pass-12345', permissions: ['purchases'] });
    staff.create(db, { username: 'sales', display_name: 'مبيعات', password: 'pass-12345', permissions: ['quotes'] });
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, null)).body.token;
    const buyer = await login('buyer');
    const sales = await login('sales');
    assert.equal((await call('GET', '/api/admin/suppliers?page=1', null, sales)).status, 403);
    const s = await call('POST', '/api/admin/suppliers', { name: 'مورد' }, buyer);
    assert.equal(s.status, 201);
    const prod = Number(db.prepare("INSERT INTO products (category, name, unit, purchase_price) VALUES ('accessory', 'قفل', 'piece', 0)").run().lastInsertRowid);
    const b = await call('POST', '/api/admin/supplier-bills', { supplier_id: s.body.id, supplier_ref: 'X1', lines: [{ product_id: prod, quantity: 4, unit_price: 2.5 }] }, buyer);
    assert.equal(b.status, 201);
    assert.equal((await call('POST', `/api/admin/supplier-bills/${b.body.id}/post`, {}, buyer)).status, 403);
    // The same event as a purchase-price line entered by hand: { purchase, product }
    const webhooks = require('../src/webhooks');
    const realEmit = webhooks.emit;
    const events = [];
    webhooks.emit = (d, name, payload) => { events.push([name, payload]); };
    t.after(() => { webhooks.emit = realEmit; });
    const posted = await call('POST', `/api/admin/supplier-bills/${b.body.id}/post`, {});
    assert.equal(posted.status, 200);
    assert.deepEqual(events.map((e) => e[0]), ['purchase.created']);
    assert.deepEqual(Object.keys(events[0][1]).sort(), ['product', 'purchase']);
    assert.equal(events[0][1].purchase.unit_cost_omr, 2.5);
    assert.equal((await call('POST', `/api/admin/supplier-bills/${b.body.id}/post`, {})).status, 200);
    assert.equal(events.length, 1, 'posting again: no second event');
    assert.equal((await call('POST', '/api/admin/supplier-payments', { supplier_id: s.body.id, amount: 10, method: 'cash', allocations: [{ bill_id: b.body.id, amount: 10 }] }, buyer)).status, 403);
    assert.equal((await call('POST', '/api/admin/supplier-payments', { supplier_id: s.body.id, amount: 10, method: 'cash', allocations: [{ bill_id: b.body.id, amount: 10 }] })).status, 201);
    const list = await call('GET', '/api/admin/supplier-bills?page=1&size=20', null, buyer);
    assert.equal(list.body.total, 1);
    assert.equal(list.body.bills[0].open, 0);
    const backup = require('../src/backup');
    const dst = openDatabase(':memory:');
    const counts = await backup.restoreWorkbook(dst, await backup.exportWorkbook(db));
    assert.equal(counts.supplier_bills, 1);
    assert.equal(counts.supplier_payment_allocations, 1);
    assert.equal(P.supplier(dst, s.body.id).due, 0);
});

test('Codex #289: a cancelled bill gives the product back its newest valid cost and never blocks a later valid bill', () => {
    const { db, s, product } = base();
    const m = product('محرك', { price: 15 });
    const wrong = P.postBill(db, P.createBill(db, { supplier_id: s.id, bill_date: '2026-12-19', lines: [{ product_id: m, quantity: 1, unit_price: 99 }] }, CLERK).id, {}, M);
    assert.equal(priceOf(db, m), 99);
    P.cancelBill(db, wrong.id, 'سعر خاطئ', M);
    assert.equal(priceOf(db, m), 15, 'back to the price before the cancelled bill');
    assert.equal(db.prepare('SELECT voided FROM purchases WHERE bill_id = ?').get(wrong.id).voided, 1, 'kept as history');
    P.postBill(db, P.createBill(db, { supplier_id: s.id, bill_date: '2026-12-18', lines: [{ product_id: m, quantity: 1, unit_price: 20 }] }, CLERK).id, {}, M);
    assert.equal(priceOf(db, m), 20, 'the cancelled later bill does not block it');
    const later = P.postBill(db, P.createBill(db, { supplier_id: s.id, bill_date: '2026-12-20', lines: [{ product_id: m, quantity: 1, unit_price: 30 }] }, CLERK).id, {}, M);
    P.cancelBill(db, later.id, 'خطأ', M);
    assert.equal(priceOf(db, m), 20, 'the newest valid cost');
});

test('Codex #289: one order line twice in a receipt or a bill is refused, so the limits and the matching see the whole quantity', () => {
    const { db, s, product } = base();
    const m = product('محرك');
    const o = P.createOrder(db, { supplier_id: s.id, lines: [{ product_id: m, quantity: 10, unit_price: 5 }] }, CLERK);
    P.approveOrder(db, o.id, M);
    const id = o.lines[0].id;
    assert.throws(() => P.receive(db, { po_id: o.id, lines: [{ po_line_id: id, quantity: 6 }, { po_line_id: id, quantity: 6 }] }, CLERK), /مكرر في الاستلام/);
    P.receive(db, { po_id: o.id, lines: [{ po_line_id: id, quantity: 10 }] }, CLERK);
    assert.throws(() => P.createBill(db, { po_id: o.id, lines: [{ po_line_id: id, product_id: m, quantity: 6, unit_price: 5 }, { po_line_id: id, product_id: m, quantity: 6, unit_price: 5 }] }, CLERK), /مكرر في الفاتورة/);
    const b = P.createBill(db, { po_id: o.id, lines: [{ po_line_id: id, product_id: m, quantity: 12, unit_price: 5 }] }, CLERK);
    assert.notEqual(b.match.status, 'matched', '12 billed of 10 ordered is never «matched»');
    assert.ok(b.match.lines[0].issues.some((i) => /أكثر من المطلوب 10/.test(i)));
});
