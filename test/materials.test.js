/* 3.87.0 — ERP phase 5: a work order's materials list from the gate in its invoice / quote, frozen once,
   compared with what was issued and brought back. The owner's examples (2026-12-19). Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const I = require('../src/inventory');
const MAT = require('../src/materials');
const staff = require('../src/staff');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const M = { id: null, name: 'المدير', manager: true };
const SALES = { id: 7, name: 'المبيعات', manager: false };

function base() {
    const db = openDatabase(':memory:');
    MAT.ensureTables(db);
    const product = (name, extra = {}) => Number(db.prepare('INSERT INTO products (category, name, type, unit, thickness, purchase_price) VALUES (?, ?, ?, ?, ?, 0)')
        .run(extra.category || 'accessory', name, extra.type || null, extra.unit || 'piece', extra.thickness ?? null).lastInsertRowid);
    const slat = product('شريحة ألمنيوم', { category: 'slat', type: '1.1 ملم مصبوغة', unit: 'meter', thickness: 1.1 });
    const starter = product('Starter');
    const end = product('End Slot');
    const channel = product('المسارات الجانبية', { type: 'Class A', unit: 'meter' });
    const motor = product('محرك', { category: 'machine' });               // not followed in stock
    for (const p of [slat, starter, end, channel]) I.saveItem(db, p, {}, M);
    MAT.saveSettings(db, { per_gate: [{ product_id: starter, qty: 1 }, { product_id: end, qty: 1 }] }, M);
    const [main] = I.warehouses(db).map((w) => w.id);
    let n = 0;
    const order = (items, details = null) => {
        n += 1;
        const inv = Number(db.prepare(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, details_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date)
            VALUES (?, 'k', 'عميل', '96890000001', ?, ?, 0, 0, 5, 0, 0, '2026-12-19')`).run(`INV-${n}`, JSON.stringify(items), details ? JSON.stringify(details) : null).lastInsertRowid);
        const id = Number(db.prepare("INSERT INTO work_orders (number, invoice_id, customer_name, customer_phone, description) VALUES (?, ?, 'عميل', '96890000001', 'بوابة')").run(`WO-${n}`, inv).lastInsertRowid);
        return db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
    };
    const gate = (w, h, count = 1) => ({ product_id: slat, part: 'slats', name: 'شرائح بوابة', size: { width_cm: w, height_cm: h, count }, quantity: 10, unit: 'm2' });
    return { db, slat, starter, end, channel, motor, main, order, gate, product };
}

test('the owner\'s rule: 400×260 → 40 slats; 390×250 → 39 × 4.20 m with one Starter and one End slot', () => {
    const { db, order, gate, slat, starter, end } = base();
    const a = MAT.suggest(db, order([gate(400, 260)]));
    assert.deepEqual(a.lines.find((l) => l.product_id === slat) && [a.lines[0].length_cm, a.lines[0].qty], [420, 40]);
    const b = MAT.suggest(db, order([gate(390, 250)]));
    assert.deepEqual(b.lines.map((l) => [l.product_id, l.length_cm, l.qty]), [[slat, 420, 39], [starter, null, 1], [end, null, 1]]);
    assert.match(b.lines[0].why, /39 شريحة، قص 410 سم/);
    assert.equal(b.lines[0].finish, 'painted');
    assert.equal(b.source, 'الفاتورة INV-2');
});

test('the shortest usual length long enough: 370 → cut 390 from 4.20; 340 → cut 360 from 3.70; too wide → chosen by hand', () => {
    const { db, order, gate } = base();
    assert.equal(MAT.suggest(db, order([gate(370, 200)])).lines[0].length_cm, 420);
    assert.equal(MAT.suggest(db, order([gate(340, 200)])).lines[0].length_cm, 370);
    const wide = MAT.suggest(db, order([gate(600, 200)]));
    assert.equal(wide.lines.length, 0);
    assert.match(wide.notes[0], /لا طول قياسي ≥ 620 سم/);
});

test('a wholesaler\'s lengths: 385×250 → 39 × 4.15 m; two gates double everything; the side channel by its priced quantity', () => {
    const { db, order, gate, slat, starter, channel, motor } = base();
    I.saveItem(db, slat, { lengths: [315, 355, 365, 415, 465] }, M);
    const s = MAT.suggest(db, order([gate(385, 250, 2), { product_id: channel, part: 'accessories', name: 'المسارات الجانبية', quantity: 6.6, unit: 'meter' },
        { product_id: motor, part: 'motor', name: 'محرك', quantity: 2 }, { name: 'التركيب', part: 'installation', quantity: 2 }]));
    assert.deepEqual(s.lines.map((l) => [l.product_id, l.length_cm, l.qty]), [[slat, 415, 78], [starter, null, 2], [s.lines[2].product_id, null, 2], [channel, null, 6.6]]);
    assert.equal(s.lines.some((l) => l.product_id === motor), false, 'not followed in stock: not listed');
    assert.equal(s.gates[0].pieces, 39);
});

test('the settings change the rule (managers only)', () => {
    const { db, order, gate } = base();
    assert.throws(() => MAT.saveSettings(db, { slat_pitch_cm: 10 }, SALES), /للمديرين/);
    MAT.saveSettings(db, { slat_pitch_cm: 10, height_add_cm: 0, width_add_cm: 0 }, M);
    const s = MAT.suggest(db, order([gate(370, 250)]));
    assert.deepEqual([s.lines[0].qty, s.lines[0].length_cm], [25, 370]);
    assert.throws(() => MAT.saveSettings(db, { slat_pitch_cm: 0 }, M), /بين 1 و50/);
});

test('an older quote without the size on its line: the size from its details', () => {
    const { db, order, slat } = base();
    const s = MAT.suggest(db, order([{ product_id: slat, part: 'slats', name: 'شرائح', quantity: 9, unit: 'm2' }], { width_cm: 390, height_cm: 250, count: 1 }));
    assert.deepEqual([s.lines[0].length_cm, s.lines[0].qty], [420, 39]);
});

test('frozen once: issuing against it, the comparison (planned, issued, back, used, difference) and the metres left over', () => {
    const { db, order, gate, slat, starter, end, main } = base();
    const o = order([gate(390, 250)]);
    const t = I.openStocktake(db, { warehouse_id: main, product_ids: [slat, starter, end] }, M);
    for (const l of t.lines) I.count(db, t.id, { product_id: l.product_id, length_cm: l.length_cm, counted_qty: l.length_cm === 420 ? 100 : l.length_cm ? 0 : 10 }, M);
    I.approveStocktake(db, t.id, M);
    const p = MAT.freeze(db, o, {}, SALES);
    assert.equal(p.frozen, true);
    // A change before anything was issued: allowed
    MAT.freeze(db, o, { lines: [...p.lines.map((l) => (l.product_id === slat ? { ...l, qty: 40 } : l))] }, SALES);
    assert.equal(MAT.plan(db, o).lines[0].qty, 40);
    assert.equal(MAT.plan(db, o).source, 'معدّلة يدوياً');
    // Issued as the list says (by hand), an offcut brought back
    I.issue(db, { warehouse_id: main, work_order_id: o.id, lines: [{ product_id: slat, length_cm: 420, qty: 40 }, { product_id: starter, qty: 1 }, { product_id: end, qty: 1 }] }, SALES);
    I.jobReturn(db, { warehouse_id: main, work_order_id: o.id, lines: [{ product_id: slat, length_cm: 160, qty: 1 }] }, SALES);
    assert.throws(() => MAT.freeze(db, o, {}, SALES), /للمديرين/);
    const c = MAT.compare(db, o);
    const s420 = c.lines.find((l) => l.length_cm === 420);
    assert.deepEqual([s420.planned, s420.issued, s420.returned, s420.used, s420.diff], [40, 40, 0, 40, 0]);
    const off = c.lines.find((l) => l.length_cm === 160);
    assert.deepEqual([off.planned, off.returned, off.used], [0, 1, -1]);
    // 39 slats × 4.10 m needed = 159.9 m; used 40 × 4.20 − 1.60 = 166.4 m → 6.5 m left over (offcuts not brought back, waste)
    assert.deepEqual(c.metres, { needed: 159.9, used: 166.4, left_over: 6.5 });
    // A reversed issue nets out in the comparison too
    const d = I.docs(db, { kind: 'issue', work_order_id: o.id })[0];
    I.reverse(db, d.id, 'خطأ', M);
    assert.equal(MAT.compare(db, o).lines.find((l) => l.length_cm === 420).issued, 0);
});

test('a work order without an invoice or quote: an empty list with a note', () => {
    const { db } = base();
    const id = Number(db.prepare("INSERT INTO work_orders (number, customer_name, customer_phone, description) VALUES ('WO-X', 'عميل', '96890000002', 'صيانة')").run().lastInsertRowid);
    const s = MAT.suggest(db, db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id));
    assert.deepEqual(s.lines, []);
    assert.match(s.notes[0], /بلا فاتورة أو عرض/);
});

test('HTTP: the sales officer reads and freezes the list; the technician reads it; the settings for the inventory section; backup', async (t) => {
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
    staff.create(db, { username: 'sales', display_name: 'مبيعات', password: 'pass-12345', permissions: ['work_orders', 'quotes', 'invoices'] });
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, null)).body.token;
    const sales = await login('sales');
    const techT = await login('tech');
    const slat = Number(db.prepare("INSERT INTO products (category, name, type, unit, thickness, purchase_price) VALUES ('slat', 'شريحة', '1.1 ملم بدون صبغ', 'meter', 1.1, 0)").run().lastInsertRowid);
    assert.equal((await call('PUT', `/api/admin/stock/items/${slat}`, {})).status, 200);
    assert.equal((await call('PUT', '/api/admin/stock/materials-settings', { slat_pitch_cm: 8 }, sales)).status, 403);
    assert.equal((await call('GET', '/api/admin/stock/materials-settings')).body.height_add_cm, 60);
    const inv = Number(db.prepare(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date)
        VALUES ('INV-9', 'k', 'عميل', '96890000003', ?, 0, 0, 5, 0, 0, '2026-12-19')`).run(JSON.stringify([{ product_id: slat, part: 'slats', name: 'شرائح', size: { width_cm: 390, height_cm: 250, count: 1 }, quantity: 9 }])).lastInsertRowid);
    const o = (await call('POST', '/api/admin/work-orders', { invoice_id: inv, technician_id: tech.id })).body;
    const m = await call('GET', `/api/admin/work-orders/${o.id}/materials`, null, sales);
    assert.equal(m.status, 200);
    assert.deepEqual(m.body.plan.lines.map((l) => [l.length_cm, l.qty, l.finish]), [[420, 39, 'unpainted']]);
    assert.equal((await call('POST', `/api/admin/work-orders/${o.id}/materials/freeze`, {}, techT)).status, 403);
    const f = await call('POST', `/api/admin/work-orders/${o.id}/materials/freeze`, {}, sales);
    assert.equal(f.body.plan.frozen, true);
    assert.equal((await call('GET', `/api/admin/work-orders/${o.id}/materials`, null, techT)).status, 200);
    assert.match(db.prepare('SELECT text FROM work_order_events WHERE order_id = ? ORDER BY id DESC').get(o.id).text, /ثُبّتت قائمة المواد/);
    // The first issue freezes the list of an order that had none frozen
    const inv2 = Number(db.prepare(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date)
        VALUES ('INV-10', 'k', 'عميل', '96890000003', ?, 0, 0, 5, 0, 0, '2026-12-19')`).run(JSON.stringify([{ product_id: slat, part: 'slats', name: 'شرائح', size: { width_cm: 340, height_cm: 200, count: 1 }, quantity: 7 }])).lastInsertRowid);
    const o2 = (await call('POST', '/api/admin/work-orders', { invoice_id: inv2 })).body;
    const wh = I.warehouses(db)[0].id;
    const st = I.openStocktake(db, { warehouse_id: wh, product_ids: [slat] }, M);
    for (const l of st.lines) I.count(db, st.id, { product_id: l.product_id, length_cm: l.length_cm, counted_qty: 50 }, M);
    I.approveStocktake(db, st.id, M);
    assert.equal((await call('POST', `/api/admin/work-orders/${o2.id}/stock`, { warehouse_id: wh, lines: [{ product_id: slat, length_cm: 370, qty: 33 }] }, sales)).status, 201);
    const after = (await call('GET', `/api/admin/work-orders/${o2.id}/materials`, null, sales)).body;
    assert.equal(after.plan.frozen, true);
    assert.deepEqual(after.lines.map((l) => [l.length_cm, l.planned, l.issued, l.diff]), [[370, 33, 33, 0]]);
    const backup = require('../src/backup');
    const dst = openDatabase(':memory:');
    const counts = await backup.restoreWorkbook(dst, await backup.exportWorkbook(db));
    assert.equal(counts.work_order_materials, 2);
});

test('Codex #293: a frozen list keeps its gates — changing the rule or the invoice does not move the metres comparison', () => {
    const { db, order, gate } = base();
    const o = order([gate(390, 250)]);
    MAT.freeze(db, o, {}, SALES);
    assert.equal(MAT.compare(db, o).metres.needed, 159.9);
    MAT.saveSettings(db, { slat_pitch_cm: 10 }, M);
    db.prepare('UPDATE invoices SET items_json = ? WHERE id = ?').run(JSON.stringify([gate(500, 300)]), o.invoice_id);
    const c = MAT.compare(db, o);
    assert.equal(c.metres.needed, 159.9);
    assert.equal(c.plan.lines[0].qty, 39);
});

test('Codex #293: restoring an older file (products, no materials rule) forgets the items «with every gate»; the numbers stay', async () => {
    const { db } = base();
    MAT.saveSettings(db, { slat_pitch_cm: 9 }, M);
    const backup = require('../src/backup');
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await backup.exportWorkbook(db));
    for (const name of ['إعدادات قائمة المواد', 'materials_settings']) { const ws = wb.getWorksheet(name); if (ws) wb.removeWorksheet(ws.id); }
    const older = Buffer.from(await wb.xlsx.writeBuffer());
    const dst = openDatabase(':memory:');
    MAT.ensureTables(dst);
    MAT.saveSettings(dst, { slat_pitch_cm: 9, per_gate: [] }, M);
    dst.prepare("INSERT INTO materials_settings (key, value) VALUES ('per_gate', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify([{ product_id: 2, qty: 1 }]));
    await backup.restoreWorkbook(dst, older);
    const st = MAT.settings(dst);
    assert.deepEqual(st.per_gate, []);
    assert.equal(st.slat_pitch_cm, 9);
});
