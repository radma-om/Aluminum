/* =============================================================
   Sales and collection (3.84.0, ERP phase 2 — docs/erp/2026-12-18-erp-analysis-plan.md):
   - Credit notes (إشعار دائن) on an issued invoice: a return of some of its lines (never more than
     was invoiced less what was already returned) or a price correction; each lowers what the
     customer owes once (a resend with the same key does nothing). The returned goods are recorded
     «awaiting inspection» for the stock ledger (phase 4); nothing moves in stock here.
   - A refund (استرداد نقدي) is separate from the return: cash given back, never more than the
     customer's credit on that invoice.
   - The customer's statement (كشف حساب) for a period: opening balance, invoices, payments,
     credit notes and refunds in date order with a running balance, the closing balance, and the
     ageing of what is still open. A customer imported from another system says that its balance
     there was not moved (it is not shown as a confirmed zero).
   - Ageing of receivables (أعمار الديون) for all customers.
   - The invoices list on the list template: server pages, sort, filters, totals of all results.
   Money: OMR to 3 decimals (baisa) on the new records; invoices keep their REAL amounts.
   ============================================================= */
const invoices = require('./invoices');
const leads = require('./leads');

const err = (status, message) => Object.assign(new Error(message), { status });
const { r3 } = invoices;
const EPS = 0.0005;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const KINDS = { return: 'مرتجع بضاعة', adjustment: 'تصحيح سعر / خصم لاحق' };

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function nextNumber(db, year) {
    const prefix = `CN-${year}-`;
    const last = db.prepare('SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS n FROM credit_notes WHERE number LIKE ?').get(prefix.length + 1, prefix + '%').n || 0;
    return prefix + String(last + 1).padStart(4, '0');
}

/* How much of each invoice line was already returned (issued credit notes only) */
function returnedByLine(inv) {
    const out = new Map();
    for (const c of inv.credit_notes.filter((x) => x.status === 'issued')) for (const l of c.lines) out.set(l.index, r3((out.get(l.index) || 0) + Number(l.quantity || 0)));
    return out;
}

/* input: { kind: 'return', lines: [{ index, quantity }] } or { kind: 'adjustment', amount (with VAT) }, reason, issue_date?, idempotency_key? */
function createCreditNote(db, invoiceId, input = {}, author = null) {
    const reason = clip(input.reason, 300);
    if (!reason) throw err(400, 'اكتب سبب الإشعار الدائن (مرتجع، عيب، خصم متفق عليه…)');
    const kind = input.kind === 'adjustment' ? 'adjustment' : 'return';
    const issueDate = String(input.issue_date || leads.localToday()).slice(0, 10);
    if (!isDate(issueDate)) throw err(400, 'تاريخ الإشعار غير صالح');
    const key = clip(input.idempotency_key, 80) || null;
    return tx(db, () => {
        if (key) {
            const had = db.prepare('SELECT * FROM credit_notes WHERE idempotency_key = ?').get(key);
            if (had) {
                if (had.invoice_id !== Number(invoiceId)) throw err(409, 'مفتاح الطلب مستخدم لفاتورة أخرى');
                return { ...invoices.get(db, had.invoice_id), credit_note: had, replayed: true };
            }
        }
        const inv = invoices.get(db, invoiceId);
        if (!inv) throw err(404, 'الفاتورة غير موجودة');
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة — لا يصدر عليها إشعار دائن');
        if (issueDate < inv.issue_date) throw err(400, `تاريخ الإشعار لا يسبق تاريخ الفاتورة (${inv.issue_date})`);
        let lines = [];
        let subtotal;
        if (kind === 'return') {
            const want = Array.isArray(input.lines) ? input.lines.filter((l) => Number(l.quantity) > 0) : [];
            if (!want.length) throw err(400, 'اختر البنود المرتجعة وكمياتها');
            // The invoice-level discount (final amount below the lines) applies to the returned lines in proportion
            const linesTotal = inv.items.reduce((s, i) => s + Number(i.line_total || 0), 0);
            const ratio = linesTotal > EPS ? inv.subtotal / linesTotal : 1;
            const done = returnedByLine(inv);
            const seen = new Set();
            lines = want.map((l) => {
                const index = Number(l.index);
                const item = inv.items[index];
                if (!item || seen.has(index)) throw err(400, 'بند غير موجود في الفاتورة');
                seen.add(index);
                const qty = r3(l.quantity);
                const invoiced = Number(item.quantity) || 1;
                const left = r3(invoiced - (done.get(index) || 0));
                if (qty > left + EPS) throw err(400, `«${item.name}»: المرتجع ${qty} أكبر من المتبقي ${left} (المفوتر ${invoiced} ناقص المرتجع سابقاً)`);
                const amount = r3((Number(item.line_total) / invoiced) * qty * ratio);
                return { index, name: item.name, unit: item.unit || null, quantity: qty, amount, goods: 'awaiting_inspection' };
            });
            subtotal = r3(lines.reduce((s, l) => s + l.amount, 0));
        } else {
            const total = r3(input.amount);
            if (!(total > 0)) throw err(400, 'اكتب مبلغ الإشعار (شامل الضريبة)');
            // The share of the invoice's own (rounded) VAT, not the rate again (Codex #285)
            subtotal = inv.total > EPS ? r3(total * inv.subtotal / inv.total) : total;
        }
        // VAT: the invoice's recorded VAT in proportion (it was rounded when issued); the rate is never applied again
        let vat = kind === 'adjustment' ? r3(r3(input.amount) - subtotal) : (inv.subtotal > EPS ? r3(subtotal * inv.vat / inv.subtotal) : 0);
        // The last return of every line: exactly what is left of the invoice, so a full return clears it
        if (kind === 'return') {
            const after = returnedByLine(inv);
            for (const l of lines) after.set(l.index, r3((after.get(l.index) || 0) + l.quantity));
            const all = inv.items.every((it, i) => (after.get(i) || 0) >= (Number(it.quantity) || 1) - EPS);
            if (all) {
                const issued = inv.credit_notes.filter((c) => c.status === 'issued');
                subtotal = r3(inv.subtotal - issued.reduce((s, c) => s + c.subtotal, 0));
                vat = r3(inv.vat - issued.reduce((s, c) => s + c.vat, 0));
            }
        }
        const total = r3(subtotal + vat);
        if (!(total > 0)) throw err(400, 'مبلغ الإشعار صفر');
        if (inv.credited + total > inv.total + EPS) throw err(400, `الإشعارات الدائنة لا تتجاوز إجمالي الفاتورة — المتاح ${r3(inv.total - inv.credited).toFixed(3)} ر.ع`);
        const number = nextNumber(db, issueDate.slice(0, 4));
        db.prepare(`INSERT INTO credit_notes (number, invoice_id, customer_phone, issue_date, kind, lines_json, subtotal, vat, total, reason, idempotency_key, created_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(number, inv.id, inv.customer_phone, issueDate, kind, JSON.stringify(lines), subtotal, vat, total, reason, key, author);
        const lead = db.prepare('SELECT * FROM leads WHERE phone = ?').get(inv.customer_phone);
        if (lead) leads.addMessage(db, lead, 'system', `↩️ إشعار دائن ${number} على ${inv.number}: ${total.toFixed(3)} ر.ع — ${reason}${author ? ` (${author})` : ''}`);
        const out = invoices.get(db, inv.id);
        return { ...out, credit_note: out.credit_notes.find((c) => c.number === number) };
    });
}

function cancelCreditNote(db, noteId, reason, author = null) {
    const why = clip(reason, 300);
    if (!why) throw err(400, 'اكتب سبب إلغاء الإشعار');
    return tx(db, () => {
        const c = db.prepare('SELECT * FROM credit_notes WHERE id = ?').get(Number(noteId));
        if (!c) throw err(404, 'الإشعار غير موجود');
        if (c.status === 'cancelled') throw err(400, 'الإشعار ملغى من قبل');
        if (db.prepare('SELECT 1 FROM invoice_refunds WHERE invoice_id = ?').get(c.invoice_id)) throw err(400, 'على الفاتورة استرداد نقدي — لا يُلغى الإشعار بعده');
        db.prepare("UPDATE credit_notes SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = datetime('now') WHERE id = ?").run(why, author, c.id);
        return invoices.get(db, c.invoice_id);
    });
}

/* Cash given back: only the customer's credit on this invoice (after a return or a correction) */
function refund(db, invoiceId, input = {}, author = null) {
    const amount = r3(input.amount);
    if (!(amount > 0)) throw err(400, 'اكتب مبلغ الاسترداد');
    if (!invoices.METHODS[input.method]) throw err(400, 'اختر طريقة الاسترداد');
    const paidOn = String(input.paid_on || leads.localToday()).slice(0, 10);
    if (!isDate(paidOn)) throw err(400, 'تاريخ الاسترداد غير صالح');
    const key = clip(input.idempotency_key, 80) || null;
    return tx(db, () => {
        if (key) {
            const had = db.prepare('SELECT * FROM invoice_refunds WHERE idempotency_key = ?').get(key);
            if (had) {
                if (had.invoice_id !== Number(invoiceId) || Math.abs(had.amount - amount) > EPS) throw err(409, 'نفس الطلب أُرسل ببيانات مختلفة');
                return { ...invoices.get(db, had.invoice_id), replayed: true };
            }
        }
        const inv = invoices.get(db, invoiceId);
        if (!inv) throw err(404, 'الفاتورة غير موجودة');
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة');
        if (amount > inv.customer_credit + EPS) throw err(400, `الاسترداد لا يتجاوز رصيد العميل على الفاتورة (${inv.customer_credit.toFixed(3)} ر.ع) — يصدر الإشعار الدائن أولاً`);
        db.prepare('INSERT INTO invoice_refunds (invoice_id, credit_note_id, amount, method, paid_on, reference, note, idempotency_key, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(inv.id, input.credit_note_id ? Number(input.credit_note_id) : null, amount, input.method, paidOn, clip(input.reference, 80) || null, clip(input.note, 300) || null, key, author);
        return invoices.get(db, inv.id);
    });
}

/* ------------------------------ Statement and ageing ------------------------------ */

const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const BUCKETS = [['not_due', 'غير مستحقة بعد'], ['d1_30', '1–30 يوماً'], ['d31_60', '31–60 يوماً'], ['d61_90', '61–90 يوماً'], ['d90p', 'أكثر من 90 يوماً']];
const bucketOf = (dueOrIssue, today) => { const d = daysBetween(dueOrIssue, today); return d <= 0 ? 'not_due' : d <= 30 ? 'd1_30' : d <= 60 ? 'd31_60' : d <= 90 ? 'd61_90' : 'd90p'; };
const emptyAging = () => Object.fromEntries([...BUCKETS.map(([k]) => [k, 0]), ['total', 0]]);

function statement(db, customer, { from = '', to = '', today = leads.localToday() } = {}) {
    const phones = [customer.phone, customer.phone2].filter(Boolean);
    const marks = phones.map(() => '?').join(', ');
    const end = isDate(to) ? to : today;
    const start = isDate(from) ? from : null;
    if (start && start > end) throw err(400, 'بداية الفترة بعد نهايتها');
    const invs = db.prepare(`SELECT id FROM invoices WHERE customer_phone IN (${marks}) AND status = 'issued' ORDER BY issue_date, id`).all(...phones).map((r) => invoices.get(db, r.id));
    const all = [];
    for (const i of invs) {
        all.push({ date: i.issue_date, kind: 'invoice', ref: i.number, description: 'فاتورة', debit: r3(i.total), credit: 0, order: 1, id: i.id });
        for (const p of i.payments) all.push({ date: p.paid_on, kind: 'payment', ref: i.number, description: `دفعة — ${invoices.METHODS[p.method] || p.method}${p.reference ? ` (${p.reference})` : ''}`, debit: 0, credit: r3(p.amount), order: 2 });
        for (const c of i.credit_notes.filter((x) => x.status === 'issued')) all.push({ date: c.issue_date, kind: 'credit_note', ref: c.number, description: `إشعار دائن على ${i.number} — ${c.reason}`, debit: 0, credit: r3(c.total), order: 3 });
        for (const f of i.refunds) all.push({ date: f.paid_on, kind: 'refund', ref: i.number, description: `استرداد للعميل — ${invoices.METHODS[f.method] || f.method}`, debit: r3(f.amount), credit: 0, order: 4 });
    }
    all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
    let opening = 0;
    const entries = [];
    let run = 0;
    for (const e of all) {
        if (e.date > end) continue;
        if (start && e.date < start) { opening = r3(opening + e.debit - e.credit); continue; }
        if (!entries.length) run = opening;
        run = r3(run + e.debit - e.credit);
        entries.push({ ...e, balance: run });
    }
    const closing = entries.length ? run : opening;
    // Ageing of what is open at the end of the period (by due date, or the issue date when none)
    // Each invoice as it stood on the period's last day (only what is dated up to then — Codex #285),
    // so a past statement's ageing and credit meet its closing balance
    const aging = emptyAging();
    const open = [];
    let credit = 0;
    const upTo = (list, date, amount) => list.filter((x) => x[date] <= end).reduce((s, x) => s + x[amount], 0);
    for (const i of invs.filter((x) => x.issue_date <= end)) {
        const owed = r3(i.total - upTo(i.credit_notes.filter((c) => c.status === 'issued'), 'issue_date', 'total') - upTo(i.payments, 'paid_on', 'amount') + upTo(i.refunds, 'paid_on', 'amount'));
        if (owed < -EPS) { credit = r3(credit - owed); continue; }
        if (owed <= EPS) continue;
        const b = bucketOf(i.due_date || i.issue_date, end);
        aging[b] = r3(aging[b] + owed);
        aging.total = r3(aging.total + owed);
        open.push({ id: i.id, number: i.number, issue_date: i.issue_date, due_date: i.due_date, balance: owed, bucket: b });
    }
    return {
        customer: { id: customer.id, number: `C-${String(customer.id).padStart(4, '0')}`, name: customer.name, phone: customer.phone, phone2: customer.phone2, city: customer.city },
        from: start, to: end, currency: 'OMR', opening, entries: entries.map(({ order, ...e }) => e), closing,
        totals: { debit: r3(entries.reduce((s, e) => s + e.debit, 0)), credit: r3(entries.reduce((s, e) => s + e.credit, 0)) },
        aging, buckets: Object.fromEntries(BUCKETS), open_invoices: open, unapplied_credit: credit,
        // A customer brought from another system: its balance there is not here (never a confirmed zero)
        note: customer.source ? 'رصيد هذا العميل في النظام السابق (دفترة) لم يُنقل — الكشف يشمل معاملات ردما فقط' : null
    };
}

/* All customers with something open: one row per customer, by ageing bucket (the scope rule of the invoices) */
function aging(db, { today = leads.localToday(), visible = () => true } = {}) {
    const rows = db.prepare(`SELECT i.id FROM invoices i WHERE i.status = 'issued' AND ${invoices.OWED_SQL('i')} > ?`).all(EPS);
    const per = new Map();
    const total = emptyAging();
    for (const { id } of rows) {
        const i = invoices.get(db, id);
        if (!visible(i)) continue;
        const c = db.prepare('SELECT id, name, phone FROM customers WHERE phone = ? OR phone2 = ?').get(i.customer_phone, i.customer_phone);
        const key = c ? `c${c.id}` : `p${i.customer_phone}`;
        const row = per.get(key) || { customer_id: c ? c.id : null, name: (c && c.name) || i.customer_name, phone: i.customer_phone, invoices: 0, oldest: i.issue_date, ...emptyAging() };
        const b = bucketOf(i.due_date || i.issue_date, today);
        row[b] = r3(row[b] + i.balance);
        row.total = r3(row.total + i.balance);
        row.invoices += 1;
        if (i.issue_date < row.oldest) row.oldest = i.issue_date;
        per.set(key, row);
        total[b] = r3(total[b] + i.balance);
        total.total = r3(total.total + i.balance);
    }
    return { today, currency: 'OMR', buckets: Object.fromEntries(BUCKETS), rows: [...per.values()].sort((a, b) => b.d90p - a.d90p || b.total - a.total), total };
}

/* ------------------------------ The invoices list (template) ------------------------------ */

const SORTS = { number: 'id', issue_date: 'issue_date', due_date: "IFNULL(due_date, '9999')", customer: 'customer_name', total: 'total', balance: 'owed' };

function listPage(db, { q = '', state = '', from = '', to = '', overdue = false, issuedOnly = false, page = 1, size = 20, sort = 'number', dir = 'desc', mineOf = null, today = leads.localToday() } = {}) {
    const where = [];
    const args = [];
    if (q) {
        const like = `%${clip(q, 60)}%`;
        where.push('(i.number LIKE ? OR i.customer_name LIKE ? OR i.customer_phone LIKE ? OR EXISTS (SELECT 1 FROM credit_notes cn WHERE cn.invoice_id = i.id AND cn.number LIKE ?))');
        args.push(like, like, `%${String(q).replace(/\D/g, '') || q}%`, like);
    }
    if (isDate(from)) { where.push('i.issue_date >= ?'); args.push(from); }
    if (isDate(to)) { where.push('i.issue_date <= ?'); args.push(to); }
    if (mineOf) {
        // Same rule as staff.seesQuote: hidden when one of the customer's chats belongs to another employee
        where.push(`NOT EXISTS (SELECT 1 FROM leads sl WHERE (sl.phone = i.customer_phone OR (length(sl.phone) = 8 AND '968' || sl.phone = i.customer_phone)
            OR (length(i.customer_phone) = 8 AND '968' || i.customer_phone = sl.phone)) AND IFNULL(TRIM(sl.assigned_to), '') NOT IN ('', ?))`);
        args.push(String(mineOf));
    }
    const stateSql = `CASE WHEN i.status = 'cancelled' THEN 'cancelled' WHEN paid <= ${EPS} AND credited <= ${EPS} THEN 'unpaid' WHEN owed <= ${EPS} THEN 'paid' ELSE 'partial' END`;
    const outer = [];
    const oargs = [];
    if (state && invoices.PAY_STATES[state]) { outer.push(`${stateSql} = ?`); oargs.push(state); }
    if (issuedOnly) outer.push("i.status = 'issued'"); // the dashboard's «أحدث الفواتير» (3.92.0): before the page is cut
    if (overdue) { outer.push(`i.status = 'issued' AND i.due_date IS NOT NULL AND i.due_date < ? AND owed > ${EPS}`); oargs.push(today); }
    const base = `WITH x AS (SELECT i.*,
            IFNULL((SELECT SUM(py.amount) FROM payments py WHERE py.invoice_id = i.id), 0) AS paid,
            IFNULL((SELECT SUM(cn.total) FROM credit_notes cn WHERE cn.invoice_id = i.id AND cn.status = 'issued'), 0) AS credited,
            IFNULL((SELECT SUM(rf.amount) FROM invoice_refunds rf WHERE rf.invoice_id = i.id), 0) AS refunded,
            CASE WHEN i.status = 'cancelled' THEN 0 ELSE ${invoices.OWED_SQL('i')} END AS owed
        FROM invoices i ${where.length ? 'WHERE ' + where.join(' AND ') : ''})
        SELECT * FROM x i ${outer.length ? 'WHERE ' + outer.join(' AND ') : ''}`;
    const n = [20, 50, 100].includes(Number(size)) ? Number(size) : 20;
    const p = Math.max(Math.floor(Number(page)) || 1, 1);
    const d = dir === 'asc' ? 'ASC' : 'DESC';
    const s = SORTS[sort] ? sort : 'number';
    const t = db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(CASE WHEN status = 'issued' THEN total - credited END), 0) AS net, IFNULL(SUM(CASE WHEN status = 'issued' THEN paid - refunded END), 0) AS paid,
        IFNULL(SUM(CASE WHEN status = 'issued' THEN MAX(0, owed) END), 0) AS owed FROM (${base})`).get(...args, ...oargs);
    const ids = db.prepare(`${base} ORDER BY ${SORTS[s]} ${d}, id ${d} LIMIT ? OFFSET ?`).all(...args, ...oargs, n, (p - 1) * n).map((r) => r.id);
    return {
        invoices: ids.map((id) => invoices.get(db, id)), total: t.n, page: p, size: n, sort: s, dir: d.toLowerCase(),
        totals: { net: r3(t.net), paid: r3(t.paid), balance: r3(t.owed), currency: 'OMR' }
    };
}

/* ------------------------------ PDF ------------------------------ */

const fmt = (n) => Number(n || 0).toFixed(3);

/* The statement as an A4 PDF: the header repeats on every page and the totals never sit apart from their titles */
function statementPdf(st, settings, out) {
    const { pdfDocument, RtlWriter, COLORS } = require('./pdf');
    const doc = pdfDocument({ size: 'A4', margin: 36, info: { Title: `Statement ${st.customer.number}` } });
    doc.pipe(out);
    doc.page.margins.bottom = 0;
    const w = new RtlWriter(doc);
    const left = 36, right = doc.page.width - 36, width = right - left, bottom = doc.page.height - 50;
    const cols = [['التاريخ', 70], ['المرجع', 90], ['البيان', 0], ['مدين', 70], ['دائن', 70], ['الرصيد', 75]];
    const fixed = cols.reduce((s, c) => s + c[1], 0);
    cols[2][1] = width - fixed;
    let y = 0;
    const header = (first) => {
        doc.rect(0, 0, doc.page.width, 70).fill(COLORS.primary);
        w.line(settings.company_name || '', left, 14, width, { size: 15, bold: true, color: '#ffffff' });
        w.line(`كشف حساب عميل — ${st.from ? `من ${st.from} ` : ''}إلى ${st.to}`, left, 42, width, { size: 11, color: '#ffffff' });
        y = 84;
        if (first) {
            for (const [l, v] of [['العميل', `${st.customer.name || '—'} (${st.customer.number})`], ['الجوال', `${st.customer.phone}${st.customer.phone2 ? ` / ${st.customer.phone2}` : ''}`], ['العملة', 'ريال عماني (ر.ع)']]) {
                w.line(`${l}:`, right - 90, y, 90, { size: 10, bold: true });
                w.line(String(v), left, y, width - 100, { size: 10, fit: true });
                y += 17;
            }
            if (st.note) { w.line(st.note, left, y, width, { size: 9, color: '#9a5b00', fit: true }); y += 16; }
            y += 6;
        }
        doc.rect(left, y, width, 20).fill(COLORS.band);
        let x = right;
        for (const [t, cw] of cols) { x -= cw; w.line(t, x + 4, y + 5, cw - 8, { size: 9, bold: true, color: COLORS.primary }); }
        y += 24;
    };
    const row = (cells, bold = false) => {
        if (y > bottom - 18) { doc.addPage(); header(false); }
        let x = right;
        cells.forEach((v, k) => {
            const cw = cols[k][1];
            x -= cw;
            if (k >= 3) doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(COLORS.text).text(v, x + 2, y + 1, { width: cw - 6, align: 'left', lineBreak: false });
            else w.line(String(v), x + 4, y, cw - 8, { size: 9, bold, fit: true });
        });
        y += 17;
    };
    header(true);
    row([st.from || '—', '', 'الرصيد الافتتاحي', '', '', fmt(st.opening)], true);
    for (const e of st.entries) row([e.date, e.ref, e.description, e.debit ? fmt(e.debit) : '', e.credit ? fmt(e.credit) : '', fmt(e.balance)]);
    // Totals and the ageing together (never split from their titles)
    if (y > bottom - 120) { doc.addPage(); header(false); }
    row(['', '', 'المجموع', fmt(st.totals.debit), fmt(st.totals.credit), ''], true);
    row([st.to, '', 'الرصيد الختامي', '', '', fmt(st.closing)], true);
    y += 10;
    w.line('أعمار المبالغ المفتوحة', left, y, width, { size: 10, bold: true, color: COLORS.primary });
    y += 18;
    const ages = Object.entries(st.buckets);
    const cw = width / (ages.length + 1);
    let x = right;
    for (const [k, label] of [...ages, ['total', 'الإجمالي']]) {
        x -= cw;
        w.line(label, x, y, cw - 4, { size: 8.5, bold: true, fit: true });
        doc.font('Helvetica').fontSize(9).fillColor(COLORS.text).text(fmt(st.aging[k]), x, y + 15, { width: cw - 6, align: 'left', lineBreak: false });
    }
    // The ageing counts what is owed; a credit the customer holds (after a return) is shown apart, so the two meet the closing balance
    if (st.unapplied_credit > EPS) {
        y += 36;
        w.line(`رصيد دائن للعميل (بعد مرتجع أو خصم): ${fmt(st.unapplied_credit)} — المفتوح ${fmt(st.aging.total)} ناقص الرصيد الدائن = الرصيد الختامي ${fmt(st.closing)}`, left, y, width, { size: 9, color: '#1e7b3c', fit: true });
    }
    doc.end();
}

module.exports = { KINDS, BUCKETS, createCreditNote, cancelCreditNote, refund, statement, aging, listPage, statementPdf, returnedByLine };
