/* =============================================================
   Invoices and payments.
   - An invoice is made from a quote: the customer, items and amounts are
     copied, so later changes to the quote or the prices never change an
     issued invoice. A regular invoice (the company is not VAT registered:
     no tax number); the VAT line follows the quote as it was priced.
   - The final amount before VAT can be set when issuing (a discount, or the
     final price of a quote given as a range); the difference shows as an
     adjustment line.
   - Numbers: INV-<year>-0001, sequential per year, never reused — a
     cancelled invoice keeps its number and stays in the list.
   - Payments (deposit, instalments) are recorded against the invoice; the
     paid amount, the balance and the state (unpaid / partial / paid) follow.
   - The deposit asked (المقدم المطلوب): a % of the total or an amount, set
     when issuing (and changeable later). The customer sees it on the
     invoice; any payment counts towards it first, whatever its size.
   ============================================================= */
const crypto = require('node:crypto');
const leads = require('./leads');

const METHODS = { cash: 'نقداً', bank: 'تحويل بنكي', card: 'بطاقة', cheque: 'شيك', other: 'أخرى' };
const PAY_STATES = { unpaid: 'غير مدفوعة', partial: 'مدفوعة جزئياً', paid: 'مدفوعة', cancelled: 'ملغاة' };
const EPS = 0.0005;
const DEPOSIT_TYPES = { percent: 'نسبة', amount: 'مبلغ' };

const err = (status, message) => Object.assign(new Error(message), { status });
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + (Number(n) >= 0 ? 1 : -1) * 1e-9) * 1000) / 1000;
const { roundMoney } = require('./pricing');
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const r = fn();
        db.exec('COMMIT');
        return r;
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
}

/* Invoice row → what the panel and the PDF use: amounts, payments, balance and state */
function withPayments(db, row) {
    if (!row) return null;
    const payments = db.prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY paid_on, id').all(row.id);
    const paid = r3(payments.reduce((s, p) => s + p.amount, 0));
    // 3.84.0: credit notes (returns / price corrections) lower what is owed; a refund gives cash back
    const creditNotes = db.prepare('SELECT * FROM credit_notes WHERE invoice_id = ? ORDER BY id').all(row.id).map((c) => ({ ...c, lines: JSON.parse(c.lines_json || '[]'), lines_json: undefined }));
    const refunds = db.prepare('SELECT * FROM invoice_refunds WHERE invoice_id = ? ORDER BY paid_on, id').all(row.id);
    const credited = r3(creditNotes.filter((c) => c.status === 'issued').reduce((s, c) => s + c.total, 0));
    const refunded = r3(refunds.reduce((s, r) => s + r.amount, 0));
    const owed = row.status === 'cancelled' ? 0 : r3(row.total - credited - paid + refunded);
    // A negative «owed»: the customer has a credit on this invoice (paid more than what is due after a return)
    const balance = Math.max(0, owed);
    const customerCredit = owed < -EPS ? r3(-owed) : 0;
    const state = row.status === 'cancelled' ? 'cancelled' : paid <= EPS && credited <= EPS ? 'unpaid' : owed <= EPS ? 'paid' : 'partial';
    const { items_json, details_json, deposit_type, deposit_value, deposit_amount, ...rest } = row;
    // The deposit asked: how much of it is paid, and what is left of it
    const deposit = deposit_amount > EPS ? {
        type: deposit_type, value: deposit_value, amount: round2(deposit_amount),
        label: deposit_type === 'percent' ? `المقدم المطلوب (${Number(deposit_value)}%)` : 'المقدم المطلوب',
        remaining: round2(Math.max(0, deposit_amount - paid)),
        paid: paid >= deposit_amount - EPS
    } : null;
    return {
        ...rest,
        items: JSON.parse(items_json || '[]'),
        details: details_json ? JSON.parse(details_json) : null,
        adjustment: round2(row.subtotal - row.quote_subtotal),
        payments, paid, balance, state, state_label: PAY_STATES[state],
        credit_notes: creditNotes, credited, refunds, refunded, net_total: r3(row.total - credited), customer_credit: customerCredit,
        deposit,
        revisions: revisions(db, row.id)
    };
}

const get = (db, id) => withPayments(db, db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(id)));
const byNumber = (db, number) => withPayments(db, db.prepare('SELECT * FROM invoices WHERE number = ?').get(String(number)));
const activeForQuote = (db, quoteId) => db.prepare("SELECT * FROM invoices WHERE quote_id = ? AND status = 'issued'").get(Number(quoteId)) || null;

function nextNumber(db, year) {
    const prefix = `INV-${year}-`;
    const last = db.prepare("SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS n FROM invoices WHERE number LIKE ?").get(prefix.length + 1, prefix + '%').n || 0;
    return prefix + String(last + 1).padStart(4, '0');
}

/* { type: 'percent' | 'amount', value } on the invoice total → what is stored (null = no deposit asked) */
function cleanDeposit(input, total) {
    if (!input || input.value === '' || input.value === null || input.value === undefined || !Number(input.value)) return null;
    const type = input.type === 'amount' ? 'amount' : 'percent';
    const value = round2(input.value);
    if (!Number.isFinite(value) || value <= 0) throw err(400, 'قيمة المقدم غير صالحة');
    if (type === 'percent' && value > 100) throw err(400, 'نسبة المقدم لا تتجاوز 100%');
    const amount = roundMoney(type === 'percent' ? total * value / 100 : value);
    if (amount > total + EPS) throw err(400, 'المقدم المطلوب أكبر من إجمالي الفاتورة');
    return { type, value, amount };
}

function cleanPayment(input) {
    // To the baisa (3 decimals), as the balances after a credit note (Codex #285)
    const amount = r3(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw err(400, 'اكتب مبلغ الدفعة (أكبر من صفر)');
    const method = METHODS[input.method] ? input.method : null;
    if (!method) throw err(400, 'اختر طريقة الدفع');
    const paidOn = String(input.paid_on || leads.localToday()).slice(0, 10);
    if (!isDate(paidOn)) throw err(400, 'تاريخ الدفعة غير صالح');
    return {
        amount, method, paid_on: paidOn,
        reference: String(input.reference || '').trim().slice(0, 80) || null,
        note: String(input.note || '').trim().slice(0, 300) || null
    };
}

/**
 * The amount before VAT that gives exactly `total` with VAT (3.71.0: «الإجمالي النهائي شامل الضريبة»).
 * Money is to the nearest 100 baisa, and VAT is worked out from the subtotal as on every invoice
 * (subtotal → VAT → total), so a few totals cannot be reached exactly: then it says the nearest ones.
 */
function subtotalForTotal(total, vatPercent) {
    const p = Number(vatPercent) || 0;
    const want = roundMoney(total);
    if (!Number.isFinite(want) || want <= 0) throw err(400, 'الإجمالي النهائي غير صالح');
    if (Math.abs(want - Number(total)) > 0.0001) throw err(400, `المبالغ لأقرب 100 بيسة — اكتب ${want.toFixed(3)} مثلاً`);
    const totalOf = (s) => roundMoney(s + roundMoney(s * p / 100));
    const guess = roundMoney(want / (1 + p / 100));
    for (const s of [guess, roundMoney(guess - 0.1), roundMoney(guess + 0.1), roundMoney(guess - 0.2), roundMoney(guess + 0.2)]) {
        if (s > 0 && totalOf(s) === want) return s;
    }
    // The nearest totals that can be reached, below and above
    const reach = [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3].map((d) => roundMoney(guess + d)).filter((x) => x > 0).map(totalOf);
    const below = Math.max(...reach.filter((x) => x < want));
    const above = Math.min(...reach.filter((x) => x > want));
    const near = [below, above].filter(Number.isFinite).map((x) => x.toFixed(3));
    throw err(400, `لا يمكن الوصول إلى ${want.toFixed(3)} بالضبط مع الضريبة ${p}% (تُحسب الضريبة من المبلغ قبلها وتُقرَّب لأقرب 100 بيسة) — اكتب ${near.join(' أو ')}`);
}

/**
 * Issue an invoice from a quote.
 * input: { issue_date?, due_date?, final_subtotal? | final_total? (with VAT), customer_address?, notes?, deposit?: { amount, method, ... } }
 */
function createFromQuote(db, quote, input = {}, author = null) {
    if (activeForQuote(db, quote.id)) throw err(400, 'لهذا العرض فاتورة سارية — ألغها أولاً إذا أردت إصدار فاتورة جديدة');
    // The final total with VAT (the discount is on the whole invoice): turned into the amount before VAT
    const given = (v) => v !== undefined && v !== null && v !== '';
    if (given(input.final_total)) {
        if (given(input.final_subtotal)) throw err(400, 'اكتب المبلغ النهائي قبل الضريبة أو الإجمالي شامل الضريبة — لا الاثنين');
        input = { ...input, final_subtotal: subtotalForTotal(input.final_total, quote.vat_percent) };
    }
    const details = quote.details || {};
    const range = details.range && details.range.total_to != null && details.range.total_to !== quote.total;
    const hasFinal = input.final_subtotal !== undefined && input.final_subtotal !== null && input.final_subtotal !== '';
    if (range && !hasFinal) {
        throw err(400, 'سعر هذا العرض نطاق (من – إلى): اكتب المبلغ النهائي قبل الضريبة بعد الاتفاق مع العميل');
    }
    const subtotal = hasFinal ? roundMoney(input.final_subtotal) : round2(quote.subtotal);
    if (!Number.isFinite(subtotal) || subtotal <= 0) throw err(400, 'المبلغ النهائي قبل الضريبة غير صالح');
    const vatPercent = Number(quote.vat_percent) || 0;
    const vat = hasFinal ? roundMoney(subtotal * vatPercent / 100) : round2(quote.vat);
    const total = hasFinal ? roundMoney(subtotal + vat) : round2(quote.total);

    const issueDate = String(input.issue_date || leads.localToday()).slice(0, 10);
    if (!isDate(issueDate)) throw err(400, 'تاريخ الفاتورة غير صالح');
    const dueDate = input.due_date ? String(input.due_date).slice(0, 10) : null;
    if (dueDate && (!isDate(dueDate) || dueDate < issueDate)) throw err(400, 'تاريخ الاستحقاق غير صالح (يجب ألا يسبق تاريخ الفاتورة)');
    const deposit = input.deposit && Number(input.deposit.amount) > 0 ? cleanPayment(input.deposit) : null;
    if (deposit && deposit.amount > total + EPS) throw err(400, 'العربون أكبر من إجمالي الفاتورة');
    const asked = cleanDeposit(input.deposit_required, total);

    const id = tx(db, () => {
        // Re-check while the write lock is held. The initial check above is
        // only a fast failure path; it cannot protect against two concurrent
        // requests issuing the same quote.
        if (activeForQuote(db, quote.id)) throw err(400, 'لهذا العرض فاتورة سارية — ألغها أولاً إذا أردت إصدار فاتورة جديدة');
        const number = nextNumber(db, issueDate.slice(0, 4));
        const info = db.prepare(`INSERT INTO invoices (number, quote_id, access_key, customer_name, customer_phone, customer_city, customer_address,
                                    items_json, details_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date, due_date, notes, created_by,
                                    deposit_type, deposit_value, deposit_amount)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(number, quote.id, crypto.randomBytes(16).toString('hex'), quote.customer_name, quote.customer_phone, quote.customer_city || null,
                String(input.customer_address || '').trim().slice(0, 200) || null,
                JSON.stringify(quote.items), quote.details ? JSON.stringify(quote.details) : null,
                round2(quote.subtotal), subtotal, vatPercent, vat, total, issueDate, dueDate,
                String(input.notes || '').trim().slice(0, 1000) || null, author,
                asked ? asked.type : null, asked ? asked.value : null, asked ? asked.amount : null);
        const invoiceId = Number(info.lastInsertRowid);
        if (deposit) {
            db.prepare('INSERT INTO payments (invoice_id, amount, method, paid_on, reference, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(invoiceId, deposit.amount, deposit.method, deposit.paid_on, deposit.reference, deposit.note || 'عربون', author);
        }
        // The quote is accepted; the customer is won
        if (['new', 'contacted'].includes(quote.status)) db.prepare("UPDATE quotes SET status = 'accepted' WHERE id = ?").run(quote.id);
        const lead = db.prepare('SELECT * FROM leads WHERE phone = ?').get(quote.customer_phone);
        if (lead) {
            leads.addMessage(db, lead, 'system', `🧾 فاتورة ${number} — ${total.toFixed(3)} ر.ع${author ? ` (${author})` : ''}`);
            if (leads.OPEN_STATUSES.includes(lead.status)) db.prepare("UPDATE leads SET status = 'won' WHERE id = ?").run(lead.id);
        }
        return invoiceId;
    });
    return get(db, id);
}

function addPayment(db, invoiceId, input, author = null) {
    const p = cleanPayment(input);
    // One key per payment request (the screen makes it): a resend or a double click records nothing new;
    // the same key with another amount is refused
    const key = String(input.idempotency_key || '').trim().slice(0, 80) || null;
    let replay = false;
    tx(db, () => {
        if (key) {
            const had = db.prepare('SELECT * FROM payments WHERE invoice_id = ? AND idempotency_key = ?').get(Number(invoiceId), key);
            if (had) {
                if (Math.abs(had.amount - p.amount) > EPS) throw err(409, 'نفس طلب الدفع أُرسل بمبلغ مختلف — حدّث الصفحة وتحقق من الدفعات المسجلة');
                replay = true;
                return;
            }
        }
        // Read the balance after acquiring the write lock. Otherwise two
        // simultaneous payments can both pass the stale balance check.
        const inv = get(db, invoiceId);
        if (!inv) throw err(404, 'الفاتورة غير موجودة');
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة — لا تُسجَّل عليها دفعات');
        if (p.amount > inv.balance + EPS) throw err(400, `المبلغ أكبر من المتبقي على الفاتورة (${inv.balance.toFixed(3)} ر.ع)`);
        db.prepare('INSERT INTO payments (invoice_id, amount, method, paid_on, reference, note, created_by, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(inv.id, p.amount, p.method, p.paid_on, p.reference, p.note, author, key);
    });
    const out = get(db, invoiceId);
    return replay ? { ...out, replayed: true } : out;
}

function deletePayment(db, invoiceId, paymentId) {
    tx(db, () => {
        const info = db.prepare('DELETE FROM payments WHERE id = ? AND invoice_id = ?').run(Number(paymentId), Number(invoiceId));
        if (!info.changes) throw err(404, 'الدفعة غير موجودة');
        // Cash given back can never be more than what was received
        const inv = get(db, invoiceId);
        if (inv.refunded > inv.paid + EPS) throw err(400, 'على الفاتورة استرداد نقدي من هذه الدفعة — لا تُحذف');
    });
    return get(db, invoiceId);
}

/* What is still owed on an invoice, in SQL (the same rule as withPayments): total − credit notes − payments + refunds */
const OWED_SQL = (a) => `(${a}.total - IFNULL((SELECT SUM(cn.total) FROM credit_notes cn WHERE cn.invoice_id = ${a}.id AND cn.status = 'issued'), 0)
    - IFNULL((SELECT SUM(py.amount) FROM payments py WHERE py.invoice_id = ${a}.id), 0) + IFNULL((SELECT SUM(rf.amount) FROM invoice_refunds rf WHERE rf.invoice_id = ${a}.id), 0))`;

/* Cancelling keeps the number (the sequence has no gaps); refused while payments remain */
function cancel(db, invoiceId, reason, author = null) {
    const why = String(reason || '').trim().slice(0, 300);
    if (!why) throw err(400, 'اكتب سبب الإلغاء');
    tx(db, () => {
        // Check payments and change status atomically so a payment cannot be
        // inserted after the check but before cancellation.
        const inv = get(db, invoiceId);
        if (!inv) throw err(404, 'الفاتورة غير موجودة');
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة من قبل');
        if (inv.payments.length) throw err(400, 'على الفاتورة دفعات مسجّلة — احذفها أولاً (أو سجّل استرداد المبلغ) ثم ألغِ الفاتورة');
        if (inv.credit_notes.some((c) => c.status === 'issued') || inv.refunds.length) throw err(400, 'على الفاتورة إشعار دائن أو استرداد — ألغِ الإشعار أولاً');
        db.prepare("UPDATE invoices SET status = 'cancelled', cancel_reason = ?, cancelled_at = datetime('now') WHERE id = ?")
            .run(why + (author ? ` (${author})` : ''), inv.id);
        reopenAfterCancel(db, inv, why, author);
    });
    return get(db, invoiceId);
}

/* Change the lines of an issued invoice (new sizes, lines added or removed), paid in part or not.
   The number, the dates and the payments stay; what it was before is kept in invoice_revisions.
   priced: the new lines and amounts (the same pricing as an employee quote); details: what the builder keeps. */
function revise(db, invoiceId, { priced, details, reason }, author = null) {
    const why = String(reason || '').trim().slice(0, 300);
    if (!why) throw err(400, 'اكتب سبب التعديل (مثلاً: تغيير المقاس بعد المعاينة)');
    const total = round2(priced.total);
    if (!Array.isArray(priced.items) || !priced.items.length || !(total > 0)) throw err(400, 'الفاتورة تحتاج بنداً واحداً على الأقل');
    return tx(db, () => {
        const inv = get(db, invoiceId);
        if (!inv) throw err(404, 'الفاتورة غير موجودة');
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة — لا تُعدَّل');
        if (inv.credited > EPS) throw err(400, 'على الفاتورة إشعار دائن — تعديل البنود بعد المرتجع يكون بإشعار دائن آخر، لا بتعديل الفاتورة');
        if (inv.paid > total + EPS) {
            throw err(400, `المدفوع على الفاتورة (${inv.paid.toFixed(3)} ر.ع) أكبر من الإجمالي الجديد (${total.toFixed(3)} ر.ع) — الدفعات لا تتغير: عدّل البنود، أو احذف دفعة / سجّل استرداداً أولاً`);
        }
        db.prepare(`INSERT INTO invoice_revisions (invoice_id, items_json, details_json, subtotal, vat, total, new_total, reason, edited_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(inv.id, JSON.stringify(inv.items), inv.details ? JSON.stringify(inv.details) : null, inv.subtotal, inv.vat, inv.total, total, why, author);
        // The deposit asked: a % follows the new total; an amount is kept (never above the total)
        const dep = inv.deposit ? cleanDeposit({ type: inv.deposit.type, value: inv.deposit.type === 'percent' ? inv.deposit.value : Math.min(inv.deposit.value, total) }, total) : null;
        db.prepare(`UPDATE invoices SET items_json = ?, details_json = ?, quote_subtotal = ?, subtotal = ?, vat_percent = ?, vat = ?, total = ?,
                           deposit_type = ?, deposit_value = ?, deposit_amount = ? WHERE id = ?`)
            .run(JSON.stringify(priced.items), details ? JSON.stringify(details) : null, round2(priced.subtotal), round2(priced.subtotal),
                Number(priced.vat_percent) || 0, round2(priced.vat), total, dep ? dep.type : null, dep ? dep.value : null, dep ? dep.amount : null, inv.id);
        const lead = db.prepare('SELECT * FROM leads WHERE phone = ?').get(inv.customer_phone);
        if (lead) leads.addMessage(db, lead, 'system', `✏️ عُدّلت الفاتورة ${inv.number}: الإجمالي ${inv.total.toFixed(3)} ← ${total.toFixed(3)} ر.ع — ${why}${author ? ` (${author})` : ''}`);
        return { ...get(db, inv.id), previous_total: inv.total };
    });
}

/* Lines added to an issued invoice (a service done on site): the totals grow by them and any agreed
   final amount below the lines stays as it was; kept in the edit history like any change */
function addLines(db, invoiceId, lines, reason, author = null) {
    return tx(db, () => {
        const inv = get(db, invoiceId);
        if (!inv) throw err(404, 'الفاتورة غير موجودة');
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة — لا تُضاف إليها بنود');
        const added = roundMoney(lines.reduce((s, l) => s + Number(l.line_total || 0), 0));
        const subtotal = roundMoney(inv.subtotal + added);
        const vat = roundMoney(subtotal * (Number(inv.vat_percent) || 0) / 100);
        const total = roundMoney(subtotal + vat);
        db.prepare(`INSERT INTO invoice_revisions (invoice_id, items_json, details_json, subtotal, vat, total, new_total, reason, edited_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(inv.id, JSON.stringify(inv.items), inv.details ? JSON.stringify(inv.details) : null, inv.subtotal, inv.vat, inv.total, total, String(reason || '').slice(0, 300), author);
        const dep = inv.deposit ? cleanDeposit({ type: inv.deposit.type, value: inv.deposit.type === 'percent' ? inv.deposit.value : Math.min(inv.deposit.value, total) }, total) : null;
        db.prepare(`UPDATE invoices SET items_json = ?, quote_subtotal = ?, subtotal = ?, vat = ?, total = ?,
                           deposit_type = ?, deposit_value = ?, deposit_amount = ? WHERE id = ?`)
            .run(JSON.stringify([...inv.items, ...lines]), round2(inv.quote_subtotal + added), subtotal, vat, total,
                dep ? dep.type : null, dep ? dep.value : null, dep ? dep.amount : null, inv.id);
        const lead = db.prepare('SELECT * FROM leads WHERE phone = ?').get(inv.customer_phone);
        if (lead) leads.addMessage(db, lead, 'system', `🧾 ${reason} — الفاتورة ${inv.number}: الإجمالي ${inv.total.toFixed(3)} ← ${total.toFixed(3)} ر.ع${author ? ` (${author})` : ''}`);
        return { ...get(db, inv.id), previous_total: inv.total };
    });
}

const revisions = (db, invoiceId) => db.prepare('SELECT id, subtotal, vat, total, new_total, reason, edited_by, created_at FROM invoice_revisions WHERE invoice_id = ? ORDER BY id DESC').all(Number(invoiceId));

/* Issuing an invoice made its quote «مقبول» and the customer «تم البيع». Cancelled with no other invoice
   standing, both go back (the statistics count accepted quotes and won customers); work already done stays. */
function reopenAfterCancel(db, inv, why = '', author = null) {
    if (inv.quote_id && !db.prepare("SELECT 1 FROM invoices WHERE quote_id = ? AND status = 'issued' AND id != ?").get(inv.quote_id, inv.id)) {
        db.prepare("UPDATE quotes SET status = 'contacted' WHERE id = ? AND status = 'accepted'").run(inv.quote_id);
    }
    const lead = db.prepare('SELECT * FROM leads WHERE phone = ?').get(inv.customer_phone);
    if (!lead) return;
    if (why !== null) leads.addMessage(db, lead, 'system', `❌ أُلغيت الفاتورة ${inv.number}${why ? ` — ${why}` : ''}${author ? ` (${author})` : ''}`);
    const stillSold = db.prepare("SELECT 1 FROM invoices WHERE customer_phone = ? AND status = 'issued' AND id != ?").get(inv.customer_phone, inv.id)
        || db.prepare("SELECT 1 FROM quotes WHERE customer_phone = ? AND status IN ('accepted', 'done')").get(inv.customer_phone);
    if (lead.status === 'won' && !stillSold) db.prepare("UPDATE leads SET status = 'following' WHERE id = ?").run(lead.id);
}

/* Invoices cancelled before the rule above: their quotes / customers still counted as sold (run at start; nothing once clean) */
function repairCancelled(db) {
    const rows = db.prepare(`SELECT i.* FROM invoices i JOIN quotes q ON q.id = i.quote_id
                             WHERE i.status = 'cancelled' AND q.status = 'accepted'
                             AND NOT EXISTS (SELECT 1 FROM invoices j WHERE j.quote_id = i.quote_id AND j.status = 'issued')`).all();
    for (const inv of rows) reopenAfterCancel(db, inv, null);
    return rows.length;
}

/* تاريخ الفاتورة = the day the invoice's work was completed: stamped when its last open work order is done
   (by the technician or the office). Never overwrites a date already there (set by hand or earlier). */
function stampWorkDone(db, invoiceId) {
    if (!invoiceId) return null;
    const open = db.prepare("SELECT COUNT(*) AS n FROM work_orders WHERE invoice_id = ? AND status IN ('new', 'scheduled', 'in_progress')").get(Number(invoiceId)).n;
    if (open) return null;
    const last = db.prepare("SELECT MAX(completed_at) AS t FROM work_orders WHERE invoice_id = ? AND status = 'done'").get(Number(invoiceId)).t;
    if (!last) return null;
    const day = new Date(Date.parse(String(last).replace(' ', 'T') + 'Z') + 4 * 3600_000).toISOString().slice(0, 10); // Muscat day
    const r = db.prepare("UPDATE invoices SET invoice_date = ? WHERE id = ? AND status = 'issued' AND invoice_date IS NULL").run(day, Number(invoiceId));
    return r.changes ? day : null;
}

function update(db, invoiceId, patch) {
    const inv = get(db, invoiceId);
    if (!inv) throw err(404, 'الفاتورة غير موجودة');
    const set = {};
    // تاريخ الفاتورة by hand (the office): a day not before the issue, or empty to clear it
    if (patch.invoice_date !== undefined) {
        const d = patch.invoice_date ? String(patch.invoice_date).slice(0, 10) : null;
        if (d && (!isDate(d) || d < inv.issue_date)) throw err(400, `تاريخ الفاتورة غير صالح (لا يسبق تاريخ الإصدار ${inv.issue_date})`);
        set.invoice_date = d;
    }
    if (patch.due_date !== undefined) {
        const d = patch.due_date ? String(patch.due_date).slice(0, 10) : null;
        if (d && (!isDate(d) || d < inv.issue_date)) throw err(400, 'تاريخ الاستحقاق غير صالح');
        set.due_date = d;
    }
    if (patch.notes !== undefined) set.notes = String(patch.notes || '').trim().slice(0, 1000) || null;
    if (patch.customer_address !== undefined) set.customer_address = String(patch.customer_address || '').trim().slice(0, 200) || null;
    if (patch.deposit_required !== undefined) {
        if (inv.status === 'cancelled') throw err(400, 'الفاتورة ملغاة');
        const d = cleanDeposit(patch.deposit_required, inv.total);
        Object.assign(set, { deposit_type: d ? d.type : null, deposit_value: d ? d.value : null, deposit_amount: d ? d.amount : null });
    }
    if (Object.keys(set).length) {
        db.prepare(`UPDATE invoices SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(set), inv.id);
    }
    return get(db, inv.id);
}

function list(db, { q = '', state = '', from = '', to = '' } = {}) {
    const where = [];
    const args = [];
    if (q) {
        where.push('(number LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ?)');
        const like = `%${String(q).slice(0, 60)}%`;
        args.push(like, like, `%${String(q).replace(/\D/g, '') || q}%`);
    }
    if (isDate(from)) { where.push('issue_date >= ?'); args.push(from); }
    if (isDate(to)) { where.push('issue_date <= ?'); args.push(to); }
    const rows = db.prepare(`SELECT * FROM invoices ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`).all(...args)
        .map((r) => withPayments(db, r));
    return state ? rows.filter((r) => r.state === state) : rows;
}

/* This month's figures for the panel (issued, collected, still owed overall).
   When mineOf is set, match the same customer scope as staff.seesPhones: an
   invoice is visible unless one of the customer's leads is assigned to another
   employee. */
function summary(db, { today = leads.localToday(), mineOf = null } = {}) {
    const month = today.slice(0, 7);
    const scope = mineOf
        ? ` AND NOT EXISTS (SELECT 1 FROM leads scope_lead
                           WHERE (
                             scope_lead.phone = i.customer_phone
                             OR (length(scope_lead.phone) = 8 AND '968' || scope_lead.phone = i.customer_phone)
                             OR (length(i.customer_phone) = 8 AND '968' || i.customer_phone = scope_lead.phone)
                             OR (length(scope_lead.phone) = 11 AND substr(scope_lead.phone, 1, 3) = '968' AND substr(scope_lead.phone, 4) = i.customer_phone)
                           )
                             AND scope_lead.assigned_to IS NOT NULL
                             AND TRIM(scope_lead.assigned_to) <> ''
                             AND scope_lead.assigned_to <> ?)`
        : '';
    const args = (values) => mineOf ? [...values, mineOf] : values;
    const issued = db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(i.total), 0) AS v FROM invoices i
                               WHERE i.status = 'issued' AND substr(i.issue_date, 1, 7) = ?${scope}`).get(...args([month]));
    const collected = db.prepare(`SELECT IFNULL(SUM(p.amount), 0) AS v FROM payments p JOIN invoices i ON i.id = p.invoice_id
                                  WHERE i.status = 'issued' AND substr(p.paid_on, 1, 7) = ?${scope}`).get(...args([month])).v;
    const owed = db.prepare(`SELECT IFNULL(SUM(MAX(0, ${OWED_SQL('i')})), 0) AS v
                             FROM invoices i WHERE i.status = 'issued'${scope}`).get(...args([])).v;
    const overdue = db.prepare(`SELECT COUNT(*) AS n FROM invoices i WHERE i.status = 'issued' AND i.due_date IS NOT NULL AND i.due_date < ?
                                AND ${OWED_SQL('i')} > ?${scope}`).get(...args([today, EPS])).n;
    return { month, issued_count: issued.n, issued_value: round2(issued.v), collected: round2(collected), outstanding: round2(owed), overdue };
}

module.exports = {
    OWED_SQL, r3, stampWorkDone, addLines, createFromQuote, addPayment, deletePayment, cancel, update, list, get, byNumber, activeForQuote, summary, METHODS, PAY_STATES, DEPOSIT_TYPES, repairCancelled, revise, revisions, subtotalForTotal };
