/* 3.84.0 — ERP phase 2: payments without duplicates, credit notes (returns), refunds, the customer's
   statement, ageing, and the invoices list template (docs/tasks/2026-12-18-erp-sales-purchases-inventory.md S01, S02). */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const invoices = require('../src/invoices');
const sales = require('../src/sales');
const customers = require('../src/customers');
const staff = require('../src/staff');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

/* An invoice of 500 (no VAT): two lines — 4 pieces at 100 and one service at 100 */
function invoiceOf(db, { phone = '96891234567', vat = 0, date = '2026-11-01', due = null } = {}) {
    const items = [{ name: 'مفصلة', quantity: 4, unit: 'piece', unit_price: 100, line_total: 400 }, { name: 'تركيب', quantity: 1, unit: 'job', unit_price: 100, line_total: 100 }];
    const q = saveQuote(db, { customer_name: 'خالد', customer_phone: phone, source: 'web', priced: { items, subtotal: 500, vat_percent: vat, vat: 500 * vat / 100, total: 500 * (1 + vat / 100) } });
    return invoices.createFromQuote(db, q, { issue_date: date, due_date: due });
}

test('S01: invoice 500, deposit 100 then a payment of 150 → 250 left; the same payment request again changes nothing; another amount with the same key is refused', () => {
    const db = openDatabase(':memory:');
    const inv = invoiceOf(db);
    invoices.addPayment(db, inv.id, { amount: 100, method: 'cash', paid_on: '2026-11-01', note: 'عربون', idempotency_key: 'k-dep' });
    const once = invoices.addPayment(db, inv.id, { amount: 150, method: 'bank', paid_on: '2026-11-10', idempotency_key: 'k-150' });
    assert.equal(once.balance, 250);
    const again = invoices.addPayment(db, inv.id, { amount: 150, method: 'bank', paid_on: '2026-11-10', idempotency_key: 'k-150' });
    assert.equal(again.replayed, true);
    assert.equal(again.balance, 250);
    assert.equal(again.payments.length, 2);
    assert.throws(() => invoices.addPayment(db, inv.id, { amount: 160, method: 'bank', idempotency_key: 'k-150' }), /بمبلغ مختلف/);
    // Without a key: as before (each request is a payment)
    assert.equal(invoices.addPayment(db, inv.id, { amount: 10, method: 'cash' }).balance, 240);
});

test('S02: a return worth 50 within the example, without cash back → 200 left; the returned quantity counts once; never more than invoiced', () => {
    const db = openDatabase(':memory:');
    const inv = invoiceOf(db);
    invoices.addPayment(db, inv.id, { amount: 100, method: 'cash', idempotency_key: 'a' });
    invoices.addPayment(db, inv.id, { amount: 150, method: 'bank', idempotency_key: 'b' });
    // Half a hinge is not returned; one hinge at 100 is — so «worth 50» here is half of the service line
    const r = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 1, quantity: 0.5 }], reason: 'خدمة لم تُكمل', idempotency_key: 'cn-1' }, 'المدير');
    assert.equal(r.credit_note.total, 50);
    assert.match(r.credit_note.number, /^CN-2026-0001$/);
    assert.equal(r.balance, 200);
    assert.equal(r.credited, 50);
    assert.equal(r.net_total, 450);
    const replay = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 1, quantity: 0.5 }], reason: 'خدمة لم تُكمل', idempotency_key: 'cn-1' }, 'المدير');
    assert.equal(replay.replayed, true);
    assert.equal(replay.balance, 200, 'the same request again: no second credit');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM credit_notes').get().n, 1);
    // The returned quantity once: 0.5 of 1 left on the service; 4 hinges
    assert.throws(() => sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 1, quantity: 1 }], reason: 'x' }), /أكبر من المتبقي 0.5/);
    const goods = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 0, quantity: 1 }], reason: 'مفصلة معيبة' });
    assert.equal(goods.credit_note.lines[0].goods, 'awaiting_inspection', 'goods wait for inspection (stock comes in phase 4)');
    assert.equal(goods.balance, 100);
    assert.equal(sales.returnedByLine(goods).get(0), 1);
});

test('a credit note follows the invoice discount and VAT; never beyond the invoice; a correction by amount; cancelled with a reason', () => {
    const db = openDatabase(':memory:');
    const items = [{ name: 'بوابة', quantity: 2, unit: 'piece', unit_price: 500, line_total: 1000 }];
    const q = saveQuote(db, { customer_name: 'سالم', customer_phone: '96892222222', source: 'web', priced: { items, subtotal: 1000, vat_percent: 5, vat: 50, total: 1050 } });
    const inv = invoices.createFromQuote(db, q, { final_subtotal: 900 }); // 10% off the whole invoice
    const r = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 0, quantity: 1 }], reason: 'إرجاع بوابة' });
    assert.deepEqual([r.credit_note.subtotal, r.credit_note.vat, r.credit_note.total], [450, 22.5, 472.5]);
    assert.throws(() => sales.createCreditNote(db, inv.id, { kind: 'adjustment', amount: 600, reason: 'خصم' }), /لا تتجاوز إجمالي الفاتورة/);
    const adj = sales.createCreditNote(db, inv.id, { kind: 'adjustment', amount: 105, reason: 'خصم متفق عليه' });
    assert.deepEqual([adj.credit_note.subtotal, adj.credit_note.vat], [100, 5]);
    assert.throws(() => sales.createCreditNote(db, inv.id, { kind: 'adjustment', amount: 10 }), /سبب/);
    const back = sales.cancelCreditNote(db, adj.credit_note.id, 'أُدخل خطأ', 'المدير');
    assert.equal(back.credited, 472.5);
    assert.equal(back.credit_notes.find((c) => c.id === adj.credit_note.id).status, 'cancelled', 'kept, marked cancelled');
    // The invoice cannot be cancelled or have its lines edited while a credit note stands
    assert.throws(() => invoices.cancel(db, inv.id, 'x'), /إشعار دائن/);
    assert.throws(() => invoices.revise(db, inv.id, { priced: { items, subtotal: 1000, vat_percent: 5, vat: 50, total: 1050 }, reason: 'x' }), /إشعار دائن/);
});

test('a refund is separate from the return: only the customer\'s credit, once per key; the payment it came from stays', () => {
    const db = openDatabase(':memory:');
    const inv = invoiceOf(db);
    invoices.addPayment(db, inv.id, { amount: 500, method: 'cash' });
    assert.throws(() => sales.refund(db, inv.id, { amount: 50, method: 'cash' }), /لا يتجاوز رصيد العميل/);
    const cn = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 0, quantity: 1 }], reason: 'إرجاع' });
    assert.equal(cn.customer_credit, 100);
    assert.equal(cn.state, 'paid');
    const r = sales.refund(db, inv.id, { amount: 100, method: 'bank', reference: 'TR-9', idempotency_key: 'rf1' }, 'المدير');
    assert.equal(r.customer_credit, 0);
    assert.equal(r.balance, 0);
    assert.equal(sales.refund(db, inv.id, { amount: 100, method: 'bank', idempotency_key: 'rf1' }).replayed, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invoice_refunds').get().n, 1);
    assert.throws(() => invoices.deletePayment(db, inv.id, r.payments[0].id), /استرداد/);
    assert.throws(() => sales.cancelCreditNote(db, cn.credit_note.id, 'x'), /استرداد/);
});

test('the statement: opening balance, every movement in date order with a running balance, closing balance and ageing; the imported customer is told its old balance is not here', () => {
    const db = openDatabase(':memory:');
    const a = invoiceOf(db, { date: '2026-08-01', due: '2026-08-15' });
    const b = invoiceOf(db, { date: '2026-11-01' });
    invoices.addPayment(db, a.id, { amount: 200, method: 'cash', paid_on: '2026-08-20' });
    invoices.addPayment(db, b.id, { amount: 100, method: 'bank', paid_on: '2026-11-05' });
    sales.createCreditNote(db, b.id, { kind: 'adjustment', amount: 50, reason: 'خصم', issue_date: '2026-11-06' });
    db.prepare("UPDATE customers SET source = 'daftra:777'").run();
    const c = customers.byPhone(db, '96891234567');
    const st = sales.statement(db, c, { from: '2026-10-01', to: '2026-12-01' });
    assert.equal(st.opening, 300, '500 − 200 before the period');
    assert.deepEqual(st.entries.map((e) => [e.kind, e.debit, e.credit, e.balance]), [['invoice', 500, 0, 800], ['payment', 0, 100, 700], ['credit_note', 0, 50, 650]]);
    assert.equal(st.closing, 650);
    assert.equal(st.aging.d90p, 300, 'due 15 Aug: over 90 days on 1 Dec');
    assert.equal(st.aging.d1_30, 350, 'no due date: from the issue date (30 days)');
    assert.equal(st.aging.total, st.closing);
    assert.match(st.note, /لم يُنقل/);
    const all = sales.aging(db, { today: '2026-12-01' });
    assert.equal(all.total.total, 650);
    assert.equal(all.rows.length, 1);
    assert.equal(all.rows[0].invoices, 2);
});

test('the invoices list template: pages, sort, state and overdue filters, totals net of credit notes; the customers list counts invoices net', () => {
    const db = openDatabase(':memory:');
    for (let i = 0; i < 23; i += 1) invoiceOf(db, { phone: String(96892000000 + i), date: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}`, due: i < 3 ? '2026-11-20' : null });
    const first = invoices.list(db)[0];
    invoices.addPayment(db, first.id, { amount: 500, method: 'cash' });
    sales.createCreditNote(db, first.id, { kind: 'adjustment', amount: 100, reason: 'خصم' });
    const p1 = sales.listPage(db, { page: 1, size: 20 });
    assert.equal(p1.total, 23);
    assert.equal(p1.invoices.length, 20);
    assert.equal(sales.listPage(db, { page: 2, size: 20 }).invoices.length, 3);
    assert.deepEqual(p1.totals, { net: 23 * 500 - 100, paid: 500, balance: 22 * 500, currency: 'OMR' });
    assert.equal(sales.listPage(db, { state: 'paid' }).total, 1);
    assert.equal(sales.listPage(db, { overdue: true, today: '2026-12-01' }).total, 3);
    const byTotal = sales.listPage(db, { sort: 'balance', dir: 'asc' });
    assert.equal(byTotal.invoices[0].id, first.id);
    assert.equal(sales.listPage(db, { q: 'CN-2026' }).total, 1, 'a credit note number finds its invoice');
    const c = customers.listPage(db, { q: String(first.customer_phone) }).customers[0];
    assert.deepEqual([c.invoiced, c.paid, c.balance], [400, 500, -100], 'net of the credit note: the customer has 100 credit');
    assert.equal(invoices.summary(db).outstanding, 22 * 500);
});

test('HTTP: credit notes and refunds for managers only; the statement PDF and CSV; the invoices list keeps its old shape without «page»; backup keeps notes and refunds', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, body: type.includes('json') ? await res.json() : await res.text(), type };
    };
    const inv = invoiceOf(db);
    staff.create(db, { username: 'acc', display_name: 'محاسب', password: 'pass-12345', permissions: ['invoices', 'customers'] });
    const token = (await (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'acc', password: 'pass-12345' }) })).json()).token;
    const body = { kind: 'return', lines: [{ index: 0, quantity: 1 }], reason: 'إرجاع', idempotency_key: 'h1' };
    assert.equal((await call('POST', `/api/admin/invoices/${inv.id}/credit-notes`, body, token)).status, 403);
    const made = await call('POST', `/api/admin/invoices/${inv.id}/credit-notes`, body);
    assert.equal(made.status, 201);
    assert.equal(made.body.balance, 400);
    assert.equal((await call('POST', `/api/admin/invoices/${inv.id}/credit-notes`, body)).status, 200, 'the resend: nothing new');
    // A payment by the staff member (their section), twice with one key: one payment, one event
    const pay = { amount: 400, method: 'cash', idempotency_key: 'p1' };
    assert.equal((await call('POST', `/api/admin/invoices/${inv.id}/payments`, pay, token)).status, 201);
    assert.equal((await call('POST', `/api/admin/invoices/${inv.id}/payments`, pay, token)).status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n, 1);
    assert.equal((await call('POST', `/api/admin/invoices/${inv.id}/refunds`, { amount: 1, method: 'cash' }, token)).status, 403);
    const c = customers.byPhone(db, '96891234567');
    const st = await call('GET', `/api/admin/customers/${c.id}/statement`, null, token);
    assert.equal(st.status, 200);
    assert.equal(st.body.closing, 0);
    const pdf = await fetch(`${base}/api/admin/customers/${c.id}/statement.pdf`, { headers: { Authorization: 'Bearer ' + OWNER } });
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal((await pdf.arrayBuffer()).byteLength > 1000, true);
    const csvText = await (await fetch(`${base}/api/admin/customers/${c.id}/statement.csv`, { headers: { Authorization: 'Bearer ' + OWNER } })).text();
    assert.match(csvText, /الرصيد الختامي/);
    const old = await call('GET', '/api/admin/invoices');
    assert.ok(Array.isArray(old.body.invoices) && old.body.total === undefined);
    const paged = await call('GET', '/api/admin/invoices?page=1&size=20&sort=number&dir=desc');
    assert.equal(paged.body.total, 1);
    assert.equal((await call('GET', '/api/admin/invoices/aging')).status, 200);
    const backup = require('../src/backup');
    const dst = openDatabase(':memory:');
    const counts = await backup.restoreWorkbook(dst, await backup.exportWorkbook(db));
    assert.equal(counts.credit_notes, 1);
    assert.equal(invoices.get(dst, inv.id).balance, 0);
});

test('the statement PDF: 100 movements over several pages; the closing balance = what is open − the customer\'s credit', async () => {
    const db = openDatabase(':memory:');
    const inv = invoiceOf(db, { date: '2026-01-01' });
    for (let i = 0; i < 99; i += 1) invoices.addPayment(db, inv.id, { amount: 1, method: 'cash', paid_on: '2026-02-01' });
    const other = invoiceOf(db, { date: '2026-03-01' });
    invoices.addPayment(db, other.id, { amount: 500, method: 'cash', paid_on: '2026-03-02' });
    sales.createCreditNote(db, other.id, { kind: 'adjustment', amount: 40, reason: 'خصم', issue_date: '2026-03-03' });
    const st = sales.statement(db, customers.byPhone(db, '96891234567'), { to: '2026-12-01' });
    assert.equal(st.entries.length, 103);
    assert.equal(st.unapplied_credit, 40);
    assert.equal(r3(st.aging.total - st.unapplied_credit), st.closing);
    const { PassThrough } = require('node:stream');
    const out = new PassThrough();
    const chunks = [];
    out.on('data', (c) => chunks.push(c));
    const done = new Promise((r) => out.on('end', r));
    sales.statementPdf(st, { company_name: 'شركة تجريبية' }, out);
    await done;
    const pdf = Buffer.concat(chunks).toString('latin1');
    assert.ok((pdf.match(/\/Type \/Page\b/g) || []).length >= 3, 'several pages');
});
const r3 = (n) => Math.round(n * 1000) / 1000;

test('Codex #285: a past statement ages what was open on its last day, so ageing − credit = its closing balance', () => {
    const db = openDatabase(':memory:');
    const inv = invoiceOf(db, { date: '2026-01-10' });
    invoices.addPayment(db, inv.id, { amount: 500, method: 'cash', paid_on: '2026-03-05' });
    const st = sales.statement(db, customers.byPhone(db, '96891234567'), { to: '2026-02-28' });
    assert.equal(st.closing, 500);
    assert.equal(st.aging.total, 500, 'the March payment is after the statement');
    assert.equal(st.open_invoices[0].balance, 500);
    const now = sales.statement(db, customers.byPhone(db, '96891234567'), { to: '2026-03-31' });
    assert.equal(now.aging.total, 0);
});

test('Codex #285: payments to the baisa — a 0.001 correction leaves 99.999, and exactly 99.999 settles it', () => {
    const db = openDatabase(':memory:');
    const items = [{ name: 'خدمة', quantity: 1, unit: 'job', unit_price: 100, line_total: 100 }];
    const q = saveQuote(db, { customer_name: 'س', customer_phone: '96893333333', source: 'web', priced: { items, subtotal: 100, vat_percent: 0, vat: 0, total: 100 } });
    const inv = invoices.createFromQuote(db, q, {});
    const c = sales.createCreditNote(db, inv.id, { kind: 'adjustment', amount: 0.001, reason: 'تقريب' });
    assert.equal(c.balance, 99.999);
    const paid = invoices.addPayment(db, inv.id, { amount: 99.999, method: 'cash' });
    assert.equal(paid.balance, 0);
    assert.equal(paid.state, 'paid');
});

test('Codex #285: a return takes the invoice\'s recorded (rounded) VAT in proportion; a full return clears the invoice exactly', () => {
    const db = openDatabase(':memory:');
    const items = [{ name: 'قطعة', quantity: 2, unit: 'piece', unit_price: 50.45, line_total: 100.9 }];
    // VAT 5% of 100.900 is 5.045, invoiced rounded to 5.000 → total 105.900
    const q = saveQuote(db, { customer_name: 'ص', customer_phone: '96894444444', source: 'web', priced: { items, subtotal: 100.9, vat_percent: 5, vat: 5, total: 105.9 } });
    const inv = invoices.createFromQuote(db, q, {});
    assert.equal(inv.total, 105.9);
    const half = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 0, quantity: 1 }], reason: 'إرجاع' });
    assert.deepEqual([half.credit_note.subtotal, half.credit_note.vat], [50.45, 2.5], 'half of the invoiced VAT');
    const rest = sales.createCreditNote(db, inv.id, { kind: 'return', lines: [{ index: 0, quantity: 1 }], reason: 'إرجاع' });
    assert.equal(rest.credited, 105.9, 'the full return is exactly the invoice');
    assert.equal(rest.balance, 0);
    const adj = invoiceOf(db, { phone: '96895555555', vat: 5 });
    const a = sales.createCreditNote(db, adj.id, { kind: 'adjustment', amount: 52.5, reason: 'خصم' });
    assert.deepEqual([a.credit_note.subtotal, a.credit_note.vat], [50, 2.5]);
});
