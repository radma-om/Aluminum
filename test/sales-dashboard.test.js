/* 3.92.0 — «المبيعات» on the dashboard, as in Daftra: invoices per day (total, paid, unpaid, returned) and the
   paid / unpaid split, profit and loss over 12 months (accrual and cash, managers only), the latest invoices and
   the overdue ones with their count. Synthetic data only. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const SD = require('../src/sales-dashboard');
const { codeFor } = require('./two-step-helper');

process.env.ADMIN_TOKEN = 'test-token-long-enough-1234';
const MANAGER = { role: 'manager', display_name: 'المدير', permissions: [] };
const TODAY = '2026-12-21';

function seed() {
    const db = openDatabase(':memory:');
    require('../src/purchasing').ensureTables(db);
    let n = 0;
    const invoice = (total, date, { due = null, by = 'أحمد' } = {}) => Number(db.prepare(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, customer_city, items_json,
        quote_subtotal, subtotal, vat_percent, vat, total, issue_date, due_date, created_by) VALUES (?, 'k', ?, '96890000001', 'نزوى', '[]', ?, ?, 0, 0, ?, ?, ?, ?)`)
        .run(`INV-T-${++n}`, `عميل ${n}`, total, total, total, date, due, by).lastInsertRowid);
    const pay = (inv, amount, on) => db.prepare("INSERT INTO payments (invoice_id, amount, method, paid_on) VALUES (?, ?, 'cash', ?)").run(inv, amount, on);
    return { db, invoice, pay };
}

test('invoices per day: total, paid, unpaid and returned, and the paid / unpaid split of the period', () => {
    const { db, invoice, pay } = seed();
    const a = invoice(280, '2026-12-20', { due: '2026-12-20' });
    pay(a, 180, '2026-12-20');
    const b = invoice(25, '2026-12-19');
    pay(b, 25, '2026-12-19');
    const c = invoice(100, '2026-12-19');
    db.prepare(`INSERT INTO credit_notes (number, invoice_id, customer_phone, issue_date, kind, lines_json, subtotal, vat, total, reason, status)
        VALUES ('CN-1', ?, '96890000001', '2026-12-20', 'adjustment', '[]', 40, 0, 40, 'خصم', 'issued')`).run(c);
    invoice(500, '2026-10-01');                                   // outside a 30-day period
    const cancelled = invoice(70, '2026-12-19');
    db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(cancelled);

    const r = SD.build(db, { days: 30, user: MANAGER, today: TODAY });
    assert.equal(r.invoices.per_day.length, 30);
    assert.equal(r.invoices.from, '2026-11-22');
    const d20 = r.invoices.per_day.find((d) => d.date === '2026-12-20');
    assert.deepEqual({ ...d20 }, { date: '2026-12-20', count: 1, total: 280, paid: 180, unpaid: 100, returned: 0 });
    const d19 = r.invoices.per_day.find((d) => d.date === '2026-12-19');
    assert.deepEqual({ ...d19 }, { date: '2026-12-19', count: 2, total: 125, paid: 25, unpaid: 60, returned: 40 });
    assert.equal(r.invoices.totals.total, 405);
    assert.equal(r.invoices.totals.paid, 205);
    assert.equal(r.invoices.totals.unpaid, 160);
    assert.equal(r.invoices.totals.paid_pct, 56.2);
    assert.equal(r.invoices.totals.unpaid_pct, 43.8);

    // Latest: newest first, cancelled left out; overdue: past due with a balance (the invoices list's rule)
    assert.deepEqual(r.latest.map((i) => i.number), ['INV-T-4', 'INV-T-3', 'INV-T-2', 'INV-T-1']);
    assert.equal(r.latest[3].state, 'partial');
    assert.equal(r.latest[3].balance, 100);
    assert.equal(r.overdue.count, 1);
    assert.equal(r.overdue.items[0].number, 'INV-T-1');
    assert.ok(!('access_key' in r.latest[0]) && !('items' in r.latest[0]), 'no access key or lines on the dashboard');
});

test('profit and loss: 12 months on both bases; a manager sees it, an employee does not', () => {
    const { db, invoice, pay } = seed();
    const a = invoice(300, '2026-11-05');
    pay(a, 200, '2026-12-02');
    db.prepare("INSERT INTO suppliers (code, name) VALUES ('S-1', 'مورد')").run();
    db.prepare("INSERT INTO supplier_payments (number, supplier_id, amount_bz, paid_on, method) VALUES ('SP-1', 1, 50000, '2026-12-03', 'cash')").run();
    // A reversed supplier payment is no expense (Codex #309)
    db.prepare("INSERT INTO supplier_payments (number, supplier_id, amount_bz, paid_on, method, status) VALUES ('SP-2', 1, 70000, '2026-12-04', 'cash', 'reversed')").run();
    const pl = SD.build(db, { user: MANAGER, today: TODAY }).profit;
    assert.equal(pl.accrual.months.length, 12);
    assert.equal(pl.accrual.months[0].month, '2026-01');
    assert.equal(pl.accrual.months[11].month, '2026-12');
    const nov = pl.accrual.months.find((m) => m.month === '2026-11');
    assert.equal(nov.revenue, 300);
    assert.equal(nov.profit, 300 - nov.expenses);
    const dec = pl.cash.months.find((m) => m.month === '2026-12');
    assert.deepEqual({ ...dec }, { month: '2026-12', revenue: 200, expenses: 50, profit: 150 });
    assert.equal(pl.cash.totals.profit, 150);
    assert.equal(SD.build(db, { user: { role: 'staff', display_name: 'سالم', permissions: ['invoices'], leads_scope: 'all' }, today: TODAY }).profit, null);
});

test('GET /api/admin/dashboard/sales: whoever may open the invoices; the others are refused', async (t) => {
    const { db, invoice } = seed();
    invoice(50, '2026-12-01');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (url, token = process.env.ADMIN_TOKEN, method = 'GET', body) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json() };
    };
    const owner = await call('/api/admin/dashboard/sales?days=7');
    assert.equal(owner.status, 200);
    assert.equal(owner.body.invoices.per_day.length, 7);
    assert.ok(owner.body.profit && owner.body.profit.accrual);
    const login = async (username, permissions) => {
        assert.equal((await call('/api/admin/users', undefined, 'POST', { username, display_name: username, password: `${username}-pass-1`, permissions })).status, 201);
        const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: `${username}-pass-1`, code: codeFor(db, username) }) });
        return (await r.json()).token;
    };
    const seller = await call('/api/admin/dashboard/sales', await login('seller', ['dashboard', 'invoices']));
    assert.equal(seller.status, 200);
    assert.equal(seller.body.profit, null, 'profit and loss: managers only');
    assert.equal((await call('/api/admin/dashboard/sales', await login('follow', ['dashboard', 'leads']))).status, 403);
});

test('latest invoices: ten issued ones even when many newer ones were cancelled (Codex #309)', () => {
    const { db, invoice } = seed();
    for (let k = 0; k < 12; k++) invoice(10 + k, '2026-12-01');
    for (let k = 0; k < 25; k++) db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(invoice(5, '2026-12-02'));
    const r = SD.build(db, { user: MANAGER, today: TODAY });
    assert.equal(r.latest.length, 10);
    assert.ok(r.latest.every((i) => i.state !== 'cancelled'));
    assert.equal(r.latest[0].number, 'INV-T-12');
});
