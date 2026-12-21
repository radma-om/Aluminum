/* 3.88.0 — ERP phase 6: project profitability (revenue − materials issued at their cost of the day − approved
   commissions) and the ERP summary. Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, getSettings } = require('../src/db');
const { createApp } = require('../src/server');
const I = require('../src/inventory');
const PR = require('../src/profitability');
const { unitCost } = require('../src/pricing');
const staff = require('../src/staff');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const M = { id: null, name: 'المدير', manager: true };
const SALES = { id: 7, name: 'المبيعات', manager: false };

function base() {
    const db = openDatabase(':memory:');
    require('../src/materials').ensureTables(db);
    require('../src/hr-incentives').ensureTables(db);
    const slat = Number(db.prepare(`INSERT INTO products (category, name, type, unit, thickness, weight_per_meter, painted, pricing_mode, purchase_price)
        VALUES ('slat', 'شريحة ألمنيوم', '1.1 ملم مصبوغة', 'meter', 1.1, 0.63, 1, 'lme', 0)`).run().lastInsertRowid);
    const starter = Number(db.prepare("INSERT INTO products (category, name, unit, purchase_price) VALUES ('accessory', 'Starter', 'piece', 1.5)").run().lastInsertRowid);
    const free = Number(db.prepare("INSERT INTO products (category, name, unit, purchase_price) VALUES ('accessory', 'قطعة بلا تكلفة', 'piece', 0)").run().lastInsertRowid);
    for (const p of [slat, starter, free]) I.saveItem(db, p, {}, M);
    const [main] = I.warehouses(db).map((w) => w.id);
    const st = I.openStocktake(db, { warehouse_id: main, product_ids: [slat, starter, free] }, M);
    for (const l of st.lines) I.count(db, st.id, { product_id: l.product_id, length_cm: l.length_cm, counted_qty: 100 }, M);
    I.approveStocktake(db, st.id, M);
    const invoice = (subtotal, date = '2026-12-10', items = []) => Number(db.prepare(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date)
        VALUES (?, 'k', 'عميل', '96890000001', ?, ?, ?, 5, ?, ?, ?)`).run(`INV-${subtotal}-${date}`, JSON.stringify(items), subtotal, subtotal, subtotal * 0.05, subtotal * 1.05, date).lastInsertRowid);
    const order = (invId) => Number(db.prepare("INSERT INTO work_orders (number, invoice_id, customer_name, customer_phone, description) VALUES (?, ?, 'عميل', '96890000001', 'بوابة')").run(`WO-${invId}`, invId).lastInsertRowid);
    const perMetre = unitCost(db.prepare('SELECT * FROM products WHERE id = ?').get(slat), getSettings(db));
    return { db, slat, starter, free, main, invoice, order, perMetre };
}
const commission = (db, key, amountBz, status) => {
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare("INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, amount_bz, status) VALUES (1, 1, ?, '2026-12', 7, ?, ?)").run(key, amountBz, status);
};

test('a project: revenue before VAT less credit notes − slats and accessories issued at their cost of the day − approved commissions', () => {
    const { db, slat, starter, main, invoice, order, perMetre } = base();
    const inv = invoice(300);
    const wo = order(inv);
    I.issue(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: slat, length_cm: 420, qty: 39 }, { product_id: starter, qty: 2 }] }, SALES);
    I.jobReturn(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: slat, length_cm: 160, qty: 1 }, { product_id: starter, qty: 1 }] }, SALES);
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare(`INSERT INTO credit_notes (number, invoice_id, customer_phone, issue_date, kind, lines_json, subtotal, vat, total, reason, status) VALUES ('CN-1', ?, '96890000001', '2026-12-12', 'adjustment', '[]', 20, 1, 21, 'خصم', 'issued')`).run(inv);
    commission(db, `inv:${inv}`, 12000, 'approved');
    commission(db, `wo:${wo}`, 5000, 'calculated');      // not approved: not counted
    const p = PR.project(db, inv);
    const slatBz = Math.round(perMetre * 4.2 * 1000) * 39 - Math.round(perMetre * 1.6 * 1000);
    const expected = (slatBz + 1500) / 1000;
    assert.equal(p.revenue, 280);
    assert.equal(p.materials, Math.round(expected * 1000) / 1000);
    assert.equal(p.commissions, 12);
    assert.equal(p.profit, Math.round((280 - expected - 12) * 1000) / 1000);
    assert.equal(p.materials_basis, 'issued');
    assert.ok(p.margin > 0 && p.margin < 100);
    // A later price change never rewrites a finished job: the cost was kept on the moves
    db.prepare('UPDATE products SET purchase_price = 9 WHERE id = ?').run(starter);
    assert.equal(PR.project(db, inv).materials, p.materials);
});

test('nothing issued yet: the invoice\'s estimated cost, marked; a line without a known cost is listed, never zero silently', () => {
    const { db, starter, free, main, invoice, order } = base();
    const inv = invoice(100, '2026-12-11', [{ product_id: starter, name: 'Starter', quantity: 4, unit: 'piece', unit_price: 5, line_total: 20 }]);
    order(inv);
    const p = PR.project(db, inv);
    assert.equal(p.materials_basis, 'estimated');
    assert.equal(p.materials, 6);
    const inv2 = invoice(50, '2026-12-12');
    const wo2 = order(inv2);
    I.issue(db, { warehouse_id: main, work_order_id: wo2, lines: [{ product_id: free, qty: 1 }] }, SALES);
    assert.deepEqual(PR.project(db, inv2).missing, ['قطعة بلا تكلفة']);
});

test('a reversed issue costs nothing; an issue from before 3.88.0 (no cost kept) is valued at today\'s cost and marked', () => {
    const { db, starter, main, invoice, order } = base();
    const inv = invoice(80);
    const wo = order(inv);
    const d = I.issue(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 3 }] }, SALES);
    I.reverse(db, d.id, 'خطأ', M);
    assert.equal(PR.project(db, inv).materials, 0);
    I.issue(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 2 }] }, SALES);
    db.prepare("UPDATE stock_moves SET cost_bz = NULL WHERE kind = 'issue' AND qty = -2").run();
    const p = PR.project(db, inv);
    assert.equal(p.materials, 3);
    assert.equal(p.materials_basis, 'issued_today_cost');
});

test('the period report: totals, the cancelled invoices out; the summary: sales, collected, owed, stock at today\'s cost', () => {
    const { db, starter, main, invoice, order } = base();
    const a = invoice(200, '2026-12-01');
    const b = invoice(100, '2026-12-15');
    invoice(999, '2026-11-20');
    const c = invoice(50, '2026-12-16');
    db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(c);
    I.issue(db, { warehouse_id: main, work_order_id: order(a), lines: [{ product_id: starter, qty: 10 }] }, SALES);
    order(b);
    db.prepare("INSERT INTO payments (invoice_id, amount, method, paid_on) VALUES (?, 105, 'cash', '2026-12-16')").run(b);
    const r = PR.report(db, { from: '2026-12-01', to: '2026-12-31' });
    assert.deepEqual(r.rows.map((x) => x.revenue).sort(), [100, 200]);
    assert.equal(r.totals.revenue, 300);
    assert.equal(r.totals.materials, 15);
    assert.equal(r.totals.estimated, 1);
    const s = PR.summary(db, { from: '2026-12-01', to: '2026-12-31' });
    assert.equal(s.sales.count, 2);
    assert.equal(s.sales.net, 300);
    assert.equal(s.collected, 105);
    assert.equal(s.owed_by_customers, Math.round((200 * 1.05 + 999 * 1.05) * 1000) / 1000);
    assert.ok(s.stock.value > 0);
    assert.equal(s.stock.lines_without_cost, 1, 'the item without a cost is counted, not valued at zero');
});

test('HTTP: managers only; the CSV', async (t) => {
    const { db, invoice, order } = base();
    order(invoice(120));
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}`;
    const call = async (path, token = OWNER) => fetch(url + path, { headers: { Authorization: 'Bearer ' + token } });
    staff.create(db, { username: 'sales', display_name: 'مبيعات', password: 'pass-12345', permissions: ['invoices', 'work_orders', 'inventory', 'purchases'] });
    const tok = (await (await fetch(url + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'sales', password: 'pass-12345' }) })).json()).token;
    assert.equal((await call('/api/admin/profitability', tok)).status, 403);
    const r = await (await call('/api/admin/profitability?from=2026-12-01')).json();
    assert.equal(r.rows.length, 1);
    assert.ok(r.summary.sales);
    const csv = await (await call('/api/admin/profitability?format=csv')).text();
    assert.match(csv, /الإيراد قبل الضريبة/);
    assert.equal((await call(`/api/admin/profitability/${r.rows[0].invoice_id}`)).status, 200);
});

test('Codex #295: a piece brought back is worth what it cost when issued — a price change in between makes no profit or loss', () => {
    const { db, slat, starter, main, invoice, order, perMetre } = base();
    const inv = invoice(100);
    const wo = order(inv);
    I.issue(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }, { product_id: slat, length_cm: 420, qty: 2 }] }, SALES);
    db.prepare('UPDATE products SET purchase_price = 9 WHERE id = ?').run(starter);
    I.jobReturn(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }, { product_id: slat, length_cm: 420, qty: 1 }, { product_id: slat, length_cm: 210, qty: 1 }] }, SALES);
    // Everything back but half a piece of 4.20 m: half of one piece's cost remains
    const piece = Math.round(perMetre * 4.2 * 1000);
    assert.equal(PR.project(db, inv).materials, (piece - Math.round((piece / 420) * 210)) / 1000);
});

test('Codex #295: the period totals and the CSV count every invoice (no 1,000 cap)', () => {
    const { db } = base();
    const ins = db.prepare(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date)
        VALUES (?, 'k', 'عميل', '96890000001', '[]', 1, 1, 5, 0.05, 1.05, '2026-12-05')`);
    db.exec('BEGIN');
    for (let i = 0; i < 1001; i++) ins.run(`B-${i}`);
    db.exec('COMMIT');
    const r = PR.report(db, { from: '2026-12-01', to: '2026-12-31' });
    assert.equal(r.totals.count, 1001);
    assert.equal(r.totals.revenue, 1001);
});

test('Codex #295: an approved collection commission stays in the project after its payment is deleted', () => {
    const { db, invoice } = base();
    const inv = invoice(100);
    const pay = Number(db.prepare("INSERT INTO payments (invoice_id, amount, method, paid_on) VALUES (?, 50, 'cash', '2026-12-11')").run(inv).lastInsertRowid);
    db.exec('PRAGMA foreign_keys = OFF');
    const number = db.prepare('SELECT number FROM invoices WHERE id = ?').get(inv).number;
    db.prepare("INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, amount_bz, status, detail_json) VALUES (1, 1, ?, '2026-12', 7, 1000, 'approved', ?)")
        .run(`pay:${pay}`, JSON.stringify({ invoice: number, paid_on: '2026-12-11', amount: 50 }));
    assert.equal(PR.project(db, inv).commissions, 1);
    require('../src/invoices').deletePayment(db, inv, pay);
    assert.equal(PR.project(db, inv).commissions, 1);
});

test('Codex #296: a later return is valued at what is still out on the order — earlier return cycles do not distort it', () => {
    const { db, starter, main, invoice, order } = base();
    const inv = invoice(100);
    const wo = order(inv);
    db.prepare('UPDATE products SET purchase_price = 1 WHERE id = ?').run(starter);
    I.issue(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }] }, SALES);
    I.jobReturn(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }] }, SALES);
    db.prepare('UPDATE products SET purchase_price = 9 WHERE id = ?').run(starter);
    I.issue(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }] }, SALES);
    I.jobReturn(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }] }, SALES);
    // Every piece came back: nothing remains on the project
    assert.equal(PR.project(db, inv).materials, 0);
    // A reversed return puts its piece back out at the cost it was returned at
    const last = db.prepare("SELECT id FROM stock_docs WHERE kind = 'job_return' ORDER BY id DESC LIMIT 1").get().id;
    I.reverse(db, last, 'خطأ', M);
    assert.equal(PR.project(db, inv).materials, 9);
    I.jobReturn(db, { warehouse_id: main, work_order_id: wo, lines: [{ product_id: starter, qty: 1 }] }, SALES);
    assert.equal(PR.project(db, inv).materials, 0);
});

test('Codex #296: the period summary\'s sales are net of the issued credit notes, as the project report', () => {
    const { db, invoice } = base();
    const a = invoice(100, '2026-12-05');
    invoice(40, '2026-12-06');
    db.exec('PRAGMA foreign_keys = OFF');
    const cn = db.prepare(`INSERT INTO credit_notes (number, invoice_id, customer_phone, issue_date, kind, lines_json, subtotal, vat, total, reason, status) VALUES (?, ?, '96890000001', '2026-12-07', 'adjustment', '[]', ?, ?, ?, 'مرتجع', ?)`);
    cn.run('CN-A', a, 100, 5, 105, 'issued');
    cn.run('CN-B', a, 10, 0.5, 10.5, 'cancelled');     // cancelled: not deducted
    const s = PR.summary(db, { from: '2026-12-01', to: '2026-12-31' });
    const r = PR.report(db, { from: '2026-12-01', to: '2026-12-31' });
    assert.equal(s.sales.count, 2);
    assert.equal(s.sales.net, 40);
    assert.equal(s.sales.total, 42);
    assert.equal(s.sales.net, r.totals.revenue);
});
