/* =============================================================
   «الفواتير والمدفوعات»: issue an invoice from a quote, record the
   deposit and instalments, share the customer's PDF link, cancel
   (managers). Uses api(), $id(), esc(), setStatus(), ME, canSee() from admin.js.
   ============================================================= */

let invMeta = { methods: {}, states: {} };
let invCurrent = null;
let invQuote = null;
const money2 = (n) => Number(n || 0).toFixed(3);
const todayLocal = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10); // Muscat

function closeSheet(id) { $id(id).hidden = true; }

function fillMethods(selectId) {
    $id(selectId).innerHTML = Object.entries(invMeta.methods).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
}

async function ensureInvMeta() {
    if (Object.keys(invMeta.methods).length) return;
    const r = await api('GET', '/api/admin/invoices?state=none');
    invMeta = { methods: r.methods, states: r.states };
}

let invTimer = null;
function debouncedInvoices() { clearTimeout(invTimer); invTimer = setTimeout(loadInvoices, 250); }

async function loadInvoices() {
    if (!online) return;
    const p = new URLSearchParams();
    if ($id('invSearch').value.trim()) p.set('q', $id('invSearch').value.trim());
    if ($id('invState').value) p.set('state', $id('invState').value);
    try {
        const r = await api('GET', '/api/admin/invoices?' + p);
        invMeta = { methods: r.methods, states: r.states };
        const s = r.summary;
        $id('invSummary').innerHTML = `
            <div><small>فواتير هذا الشهر</small><strong>${esc(s.issued_count)}</strong> — ${money2(s.issued_value)} ر.ع</div>
            <div><small>المحصّل هذا الشهر</small><strong>${money2(s.collected)}</strong> ر.ع</div>
            <div><small>المتبقي على العملاء</small><strong>${money2(s.outstanding)}</strong> ر.ع</div>
            <div><small>متأخرة السداد</small><strong style="color:${s.overdue ? '#a93226' : 'inherit'}">${esc(s.overdue)}</strong></div>`;
        $id('invBody').innerHTML = r.invoices.map((i) => `
            <tr class="${i.state === 'cancelled' ? 'muted-row' : ''}">
                <td data-label="الرقم"><strong>${esc(i.number)}</strong></td>
                <td data-label="الإصدار"><small>${esc(i.issue_date)}${i.due_date ? `<br>يستحق ${esc(i.due_date)}` : ''}</small></td>
                <td data-label="تاريخ الفاتورة"><small>${i.invoice_date ? esc(i.invoice_date) : i.state === 'cancelled' ? '—' : '<span class="status-text">بانتظار اكتمال العمل</span>'}</small></td>
                <td data-label="العميل">${esc(i.customer_name)}<br><small dir="ltr">${esc(i.customer_phone)}</small></td>
                <td data-label="الإجمالي">${money2(i.total)}</td>
                <td data-label="المدفوع">${money2(i.paid)}</td>
                <td data-label="المتبقي"><strong>${money2(i.balance)}</strong></td>
                <td data-label="الحالة"><span class="badge st-${esc(i.state)}">${esc(i.state_label)}</span>${i.deposit && !i.deposit.paid && i.state !== 'cancelled' ? `<br><small style="color:#8a5a00">بانتظار المقدم ${money2(i.deposit.remaining)}</small>` : ''}</td>
                <td data-label=""><button class="btn btn-outline btn-sm" onclick="openInvoice(${i.id})">عرض</button></td>
            </tr>`).join('') || '<tr><td colspan="9">لا توجد فواتير بعد — أصدر أول فاتورة من «طلبات العروض».</td></tr>';
        setStatus('invStatus', '');
    } catch (err) {
        setStatus('invStatus', err.message, 'err');
    }
}

/* ---- Issue from a quote ---- */

async function newInvoice(quoteId) {
    try { await ensureInvMeta(); } catch (err) { return alert(err.message); }
    invQuote = (typeof quotesCache !== 'undefined' ? quotesCache : []).find((q) => q.id === quoteId);
    if (!invQuote) return;
    const range = invQuote.details && invQuote.details.range && invQuote.details.range.total_to != null;
    $id('invNewQuote').innerHTML = `عرض <strong>${esc(invQuote.ref)}</strong> — ${esc(invQuote.customer_name)} — `
        + `الإجمالي ${money2(invQuote.total)}${range ? ' – ' + money2(invQuote.details.range.total_to) : ''} ر.ع `
        + `(قبل الضريبة ${money2(invQuote.subtotal)}${range ? ' – ' + money2(invQuote.details.range.subtotal_to) : ''})`
        + (invQuote.expired ? '<br><span style="color:#a93226">⚠️ صلاحية هذا العرض انتهت — تأكد أن السعر ما زال صحيحاً.</span>' : '');
    $id('invFinalLabel').innerHTML = range
        ? 'أو المبلغ النهائي قبل الضريبة <span class="unit" style="color:#a93226">(مطلوب أحدهما: سعر العرض نطاق)</span>'
        : 'أو المبلغ النهائي قبل الضريبة <span class="unit">(اختياري — للخصم)</span>';
    $id('invFinalTotalLabel').innerHTML = range
        ? 'الإجمالي النهائي شامل الضريبة <span class="unit" style="color:#a93226">(مطلوب أحدهما: سعر العرض نطاق)</span>'
        : 'الإجمالي النهائي شامل الضريبة <span class="unit">(اختياري — للخصم على إجمالي الفاتورة)</span>';
    $id('invIssue').value = todayLocal();
    for (const id of ['invDue', 'invFinal', 'invFinalTotal', 'invAddress', 'invNotes', 'invDeposit', 'invAskValue']) $id(id).value = '';
    $id('invFinalPreview').textContent = '';
    $id('invAskType').value = '';
    $id('invAskValue').disabled = true;
    invAskPreview();
    fillMethods('invDepositMethod');
    setStatus('invNewStatus', '');
    $id('invNewSheet').hidden = false;
}

/* The final amount: with VAT (the discount on the invoice's total) or before it — one or the other.
   The preview does the server's sums: money to the nearest 100 baisa, VAT from the amount before it. */
function invFinalChanged(which) {
    if (which === 'total' && $id('invFinalTotal').value !== '') $id('invFinal').value = '';
    if (which === 'subtotal' && $id('invFinal').value !== '') $id('invFinalTotal').value = '';
    invAskPreview(); // the deposit asked follows the final total
    const out = $id('invFinalPreview');
    out.style.color = '';
    if (!invQuote) return;
    const r = (n) => Math.round((Number(n) + (Number(n) >= 0 ? 1 : -1) * 1e-9) * 10) / 10;
    const p = Number(invQuote.vat_percent) || 0;
    const totalOf = (s) => r(s + r(s * p / 100));
    let sub = null;
    if ($id('invFinalTotal').value !== '') {
        const want = Number($id('invFinalTotal').value);
        const guess = r(want / (1 + p / 100));
        sub = [guess, r(guess - 0.1), r(guess + 0.1), r(guess - 0.2), r(guess + 0.2)].find((s) => s > 0 && totalOf(s) === r(want)) ?? null;
        if (sub === null || r(want) !== want) {
            out.style.color = '#a93226';
            out.textContent = `⚠️ ${money2(want)} لا يُوصل إليه بالضبط مع الضريبة ${p}% (المبالغ لأقرب 100 بيسة) — جرّب ${money2(totalOf(r(guess - 0.1)))} أو ${money2(totalOf(r(guess + 0.1)))}`;
            return;
        }
    } else if ($id('invFinal').value !== '') {
        sub = r(Number($id('invFinal').value));
    }
    if (sub === null) { out.textContent = ''; return; }
    const total = totalOf(sub);
    const before = Number(invQuote.total);
    const off = Math.round((before - total) * 1000) / 1000;
    out.textContent = `الفاتورة: ${money2(sub)} قبل الضريبة + ${money2(r(sub * p / 100))} ضريبة = ${money2(total)} ر.ع`
        + (off > 0.0005 ? ` — خصم ${money2(off)} ر.ع (${(off / before * 100).toFixed(2)}%) من ${money2(before)}` : off < -0.0005 ? ` — أعلى من العرض بـ ${money2(-off)} ر.ع` : '');
}

async function submitNewInvoice() {
    const body = {
        issue_date: $id('invIssue').value, due_date: $id('invDue').value || null,
        customer_address: $id('invAddress').value.trim(), notes: $id('invNotes').value.trim()
    };
    if ($id('invFinalTotal').value !== '') body.final_total = Number($id('invFinalTotal').value);
    else if ($id('invFinal').value !== '') body.final_subtotal = Number($id('invFinal').value);
    const range = invQuote.details && invQuote.details.range && invQuote.details.range.total_to != null;
    if (range && body.final_total === undefined && body.final_subtotal === undefined) return setStatus('invNewStatus', 'سعر العرض نطاق: اكتب الإجمالي النهائي أو المبلغ قبل الضريبة', 'err');
    if (Number($id('invDeposit').value) > 0) body.deposit = { amount: Number($id('invDeposit').value), method: $id('invDepositMethod').value, note: 'دفعة عند الإصدار' };
    if ($id('invAskType').value && Number($id('invAskValue').value) > 0) body.deposit_required = { type: $id('invAskType').value, value: Number($id('invAskValue').value) };
    try {
        const inv = await api('POST', `/api/admin/quotes/${invQuote.id}/invoice`, body);
        closeSheet('invNewSheet');
        loadQuotes().catch(() => {});
        const full = await api('GET', `/api/admin/invoices/${inv.id}`);
        showInvoice(full);
        // Right after it is issued: send it to the customer from the company's number?
        if (full.wa && full.wa.login && await askYes(`إرسال الفاتورة ${full.number} للعميل على واتساب الآن؟ (من رقم الشركة، مع الإجمالي والمدفوع والمتبقي ورابط الفاتورة)`)) invWhatsapp('invoice');
    } catch (err) {
        setStatus('invNewStatus', err.message, 'err');
    }
}

/* The invoice total as it will be issued (the final amount if typed, with the quote's VAT) */
/* The invoice's total as it will be issued: the final total with VAT, or from the amount before VAT
   with the server's sums (100 baisa, VAT from the subtotal), or the quote's own */
function invTotalPreview() {
    if (!invQuote) return 0;
    const r = (n) => Math.round((Number(n) + (Number(n) >= 0 ? 1 : -1) * 1e-9) * 10) / 10;
    const p = Number(invQuote.vat_percent) || 0;
    if ($id('invFinalTotal').value !== '') return r(Number($id('invFinalTotal').value));
    const final = $id('invFinal').value;
    if (final === '') return Number(invQuote.total) || 0;
    const sub = r(Number(final));
    return r(sub + r(sub * p / 100));
}

/* The deposit asked, in rials, while it is typed */
function invAskPreview() {
    const type = $id('invAskType').value;
    const value = Number($id('invAskValue').value);
    $id('invAskValue').disabled = !type;
    if (!type) { $id('invAskValue').value = ''; $id('invAskAmount').textContent = '—'; return; }
    $id('invAskValue').placeholder = type === 'percent' ? 'مثلاً 50' : 'مثلاً 200';
    const total = invTotalPreview();
    const amount = type === 'percent' ? total * value / 100 : value;
    $id('invAskAmount').textContent = value > 0 ? `${money2(amount)} ر.ع من ${money2(total)}` : '—';
    $id('invAskAmount').style.color = amount > total + 0.0005 ? '#a93226' : '';
}
for (const id of ['invAskType', 'invAskValue', 'invFinal', 'invFinalTotal']) {
    $id(id).addEventListener('input', invAskPreview);
    $id(id).addEventListener('change', invAskPreview);
}

/* Change or remove the deposit asked of an issued invoice */
async function editInvoiceDeposit() {
    const d = invCurrent.deposit;
    const v = await askText('المقدم المطلوب: اكتب نسبة مثل 50% أو مبلغاً مثل 200 — اتركه فارغاً لإلغائه:', d ? (d.type === 'percent' ? d.value + '%' : money2(d.value)) : '');
    if (v === null) return;
    const t = v.trim().replace('٪', '%');
    const body = !t ? { deposit_required: null } : { deposit_required: { type: t.endsWith('%') ? 'percent' : 'amount', value: Number(t.replace('%', '')) } };
    try {
        showInvoice(await api('PATCH', `/api/admin/invoices/${invCurrent.id}`, body));
        loadInvoices().catch(() => {});
    } catch (err) { alert(err.message); }
}

/* ---- One invoice ---- */

async function openInvoice(id) {
    try {
        await ensureInvMeta();
        showInvoice(await api('GET', `/api/admin/invoices/${id}`));
    } catch (err) { alert(err.message); }
}

function showInvoice(inv) {
    invCurrent = inv;
    const manager = ME && ME.role === 'manager';
    // The customer's page «تتبع طلبي» (the steps, amounts, appointment and the PDF)
    const link = location.origin + (inv.track_url || inv.pdf_url);
    const dep = inv.deposit;
    const waText = `فاتورة رقم ${inv.number} — الإجمالي ${money2(inv.total)} ر.ع`
        + (dep && dep.remaining > 0.004 ? `\n${dep.label}: ${money2(dep.amount)} ر.ع${inv.paid > 0.004 ? ` (المتبقي منه ${money2(dep.remaining)} ر.ع)` : ''}` : '')
        + `\nالمتبقي على الفاتورة: ${money2(inv.balance)} ر.ع\nتتبع طلبك والفاتورة: ${link}`;
    const wa = `https://wa.me/${encodeURIComponent(String(inv.customer_phone).replace(/\D/g, ''))}?text=${encodeURIComponent(waText)}`;
    $id('invDetail').innerHTML = `
        <h3><i class="fas fa-receipt"></i> ${esc(inv.number)} <span class="badge st-${esc(inv.state)}">${esc(inv.state_label)}</span></h3>
        <p class="status-text" style="margin:0">${esc(inv.customer_name)} — <span dir="ltr">${esc(inv.customer_phone)}</span>
            ${inv.customer_city ? ' — ' + esc(inv.customer_city) : ''}${inv.customer_address ? '<br>' + esc(inv.customer_address) : ''}<br>
            تاريخ الإصدار ${esc(inv.issue_date)}${inv.due_date ? ` — يستحق ${esc(inv.due_date)}` : ''}${inv.created_by ? ` — أصدرها ${esc(inv.created_by)}` : ''}<br>
            تاريخ الفاتورة: ${inv.invoice_date ? `<b>${esc(inv.invoice_date)}</b>` : inv.state === 'cancelled' ? '—' : 'بانتظار اكتمال العمل (يُسجَّل تلقائياً عند إنهاء أمر العمل)'}
            ${inv.state !== 'cancelled' ? ' — <button class="link-btn" style="margin:0" onclick="editInvoiceDate()">تعديل</button>' : ''}</p>
        ${inv.state === 'cancelled' ? `<p style="color:#a93226;font-weight:700">ملغاة: ${esc(inv.cancel_reason || '')}</p>` : ''}
        <div class="money-grid">
            <div><small>الإجمالي</small><strong>${money2(inv.total)}</strong></div>
            <div><small>المدفوع</small><strong>${money2(inv.paid)}</strong></div>
            <div><small>المتبقي</small><strong>${money2(inv.balance)}</strong></div>
        </div>
        ${dep ? `<div class="deposit-box ${dep.paid ? 'ok' : ''}">
            <span><i class="fas ${dep.paid ? 'fa-circle-check' : 'fa-hourglass-half'}"></i> ${esc(dep.label)}: <b>${money2(dep.amount)} ر.ع</b></span>
            <span>${dep.paid ? 'تم دفع المقدم ✓' : inv.paid > 0.004 ? `المتبقي من المقدم: <b>${money2(dep.remaining)} ر.ع</b>` : 'لم يُدفع بعد'}</span>
            ${inv.state !== 'cancelled' ? '<button class="link-btn" onclick="editInvoiceDeposit()">تعديل</button>' : ''}
        </div>` : inv.state !== 'cancelled' ? '<p class="status-text" style="margin:0 0 8px">لا مقدم مطلوب — <button class="link-btn" onclick="editInvoiceDeposit()">تحديد المقدم</button></p>' : ''}
        ${Math.abs(inv.adjustment) >= 0.005 ? `<p class="status-text" style="margin:0 0 8px">مجموع البنود ${money2(inv.quote_subtotal)} — ${inv.adjustment < 0 ? 'خصم' : 'تعديل'} ${money2(inv.adjustment)} — قبل الضريبة ${money2(inv.subtotal)}</p>` : ''}
        ${(inv.items || []).length ? `<details class="inv-items"><summary>البنود (${inv.items.length})</summary><ol>
            ${inv.items.map((i) => `<li><b>${esc(i.name)}</b>${i.type ? ' — ' + esc(i.type) : ''}
                <span class="status-text">${esc(i.quantity)} × ${money2(i.unit_price)} = ${money2(i.line_total)}${i.gift ? ' (هدية)' : ''}</span>
                ${itemSizeText(i, inv.details) ? `<span class="item-desc">${esc(itemSizeText(i, inv.details))}</span>` : ''}
                ${i.description ? `<span class="item-desc">${esc(i.description)}</span>` : ''}</li>`).join('')}
        </ol></details>` : ''}
        ${(inv.revisions || []).length ? `<details class="inv-items"><summary>سجل التعديلات (${inv.revisions.length})</summary><ol>
            ${inv.revisions.map((r) => `<li><b>${money2(r.total)} ← ${money2(r.new_total)}</b> ر.ع — ${esc(r.reason || '')}
                <span class="status-text">${esc(r.edited_by || '')} — ${esc(String(r.created_at).slice(0, 16))}</span></li>`).join('')}
        </ol></details>` : ''}
        <p class="sub-heading">الدفعات</p>
        ${inv.payments.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>التاريخ</th><th>المبلغ</th><th>الطريقة</th><th>المرجع / ملاحظة</th><th></th></tr></thead><tbody>
            ${inv.payments.map((p) => `<tr>
                <td data-label="التاريخ">${esc(p.paid_on)}</td>
                <td data-label="المبلغ"><strong>${money2(p.amount)}</strong></td>
                <td data-label="الطريقة">${esc(invMeta.methods[p.method] || p.method)}</td>
                <td data-label="المرجع / ملاحظة"><small>${esc([p.reference, p.note].filter(Boolean).join(' — ') || '—')}${p.created_by ? `<br>سجّلها ${esc(p.created_by)}` : ''}</small></td>
                <td data-label="">${inv.state !== 'cancelled' && inv.wa && inv.wa.login ? `<button class="btn btn-outline btn-sm" onclick="invWhatsapp('payment', ${p.id})" title="تأكيد الدفعة للعميل على واتساب"><i class="fab fa-whatsapp"></i> تأكيد للعميل${sentFor(inv, 'payment', p.id)}</button> ` : ''}${manager ? `<button class="btn btn-outline btn-sm" onclick="deletePayment(${p.id})">حذف</button>` : ''}</td>
            </tr>`).join('')}</tbody></table></div>` : '<p class="status-text">لا توجد دفعات بعد.</p>'}
        ${invWhatsappBox(inv)}
        <div class="form-buttons">
            <button class="btn btn-outline btn-sm" onclick="downloadInvoicePdf(${inv.id}, '${esc(inv.number)}')">PDF</button>
            <a class="btn btn-outline btn-sm" href="${esc(link)}" target="_blank" rel="noopener"><i class="fas fa-route"></i> صفحة التتبع</a>
            <button class="btn btn-outline btn-sm" onclick="copyInvoiceLink()">نسخ رابط التتبع</button>
            <a class="btn btn-outline btn-sm" href="${esc(wa)}" target="_blank" rel="noopener" title="يفتح واتساب على جهازك برسالة جاهزة">واتساب من جوالي</a>
            ${inv.state !== 'cancelled' ? `<button class="btn btn-outline btn-sm" onclick="closeSheet('invSheet'); openQuoteBuilder({ invoice: invCurrent })"><i class="fas fa-pen-ruler"></i> تعديل البنود / المقاسات</button>` : ''}
            ${inv.state !== 'cancelled' ? `<button class="btn btn-outline btn-sm" onclick="editInvoice()">تعديل الاستحقاق / الملاحظات</button>` : ''}
            ${canSee('work_orders') && inv.state !== 'cancelled' ? `<button class="btn btn-primary btn-sm" onclick="closeSheet('invSheet'); newWorkOrder({ invoice: invCurrent })"><i class="fas fa-screwdriver-wrench"></i> إنشاء أمر عمل</button>` : ''}
            ${manager && inv.state !== 'cancelled' ? `<button class="btn btn-outline btn-sm" style="color:#a93226" onclick="cancelInvoice()">إلغاء الفاتورة</button>` : ''}
        </div>`;
    $id('invPayForm').hidden = inv.state === 'cancelled' || inv.balance <= 0.0005;
    fillMethods('payMethod');
    // Suggested amount: what is left of the deposit, otherwise the balance — the employee types what was actually paid
    $id('payAmount').value = dep && dep.remaining > 0.004 ? money2(Math.min(dep.remaining, inv.balance)) : inv.balance > 0 ? money2(inv.balance) : '';
    $id('payDate').value = todayLocal();
    $id('payRef').value = '';
    setStatus('payStatus', '');
    $id('invSheet').hidden = false;
}

async function submitPayment() {
    try {
        const saved = await api('POST', `/api/admin/invoices/${invCurrent.id}/payments`, {
            amount: Number($id('payAmount').value), method: $id('payMethod').value, paid_on: $id('payDate').value, reference: $id('payRef').value.trim()
        });
        const inv = await api('GET', `/api/admin/invoices/${saved.id}`);
        showInvoice(inv);
        setStatus('payStatus', 'سُجّلت الدفعة ✓', 'ok');
        loadInvoices().catch(() => {});
        const last = inv.payments.reduce((a, p) => (!a || p.id > a.id ? p : a), null);
        if (last && inv.wa && inv.wa.login && await askYes(`إرسال تأكيد الدفعة (${money2(last.amount)} ر.ع) للعميل على واتساب؟ (مع مجموع المدفوع والمتبقي ${money2(inv.balance)} ر.ع)`)) invWhatsapp('payment', last.id);
    } catch (err) {
        setStatus('payStatus', err.message, 'err');
    }
}

/* ---- WhatsApp to the customer from the company's number (MazBot) ---- */
const WA_SENT = { invoice: 'أُرسلت الفاتورة', payment: 'أُرسل تأكيد الدفعة', balance: 'أُرسل التذكير بالمتبقي' };
const sentFor = (inv, kind, paymentId = null) => ((inv.messages || []).some((m) => m.ok && m.kind === kind && (paymentId == null || m.payment_id === paymentId)) ? ' ✓' : '');
function invWhatsappBox(inv) {
    if (inv.state === 'cancelled') return '';
    const wa = inv.wa || {};
    if (!wa.login) return '<p class="status-text" style="margin:8px 0">واتساب الشركة (MazBot) غير مضبوط على الخادم — استخدم «واتساب من جوالي».</p>';
    const noTpl = (k) => (wa[k] ? '' : ' <small class="wa-warn" title="لا يوجد قالب معتمد: تصل الرسالة فقط إذا راسلكم العميل خلال آخر 24 ساعة">(بلا قالب)</small>');
    const log = (inv.messages || []).slice(0, 6).map((m) => `<li class="${m.ok ? 'ok' : 'err'}">${m.ok ? '✓' : '✗'} ${esc(m.kind_label)} — ${esc(String(m.created_at).slice(0, 16))}${m.sent_by ? ` — ${esc(m.sent_by)}` : ''}${m.ok ? '' : `<br><small>${esc(m.error || '')}</small>`}</li>`).join('');
    return `<div class="inv-wa">
        <p class="sub-heading" style="margin:0 0 6px"><i class="fab fa-whatsapp"></i> واتساب للعميل من رقم الشركة</p>
        <div class="form-buttons" style="margin:0">
            <button class="btn btn-primary btn-sm" onclick="invWhatsapp('invoice')">إرسال الفاتورة${sentFor(inv, 'invoice')}${noTpl('invoice')}</button>
            ${inv.balance > 0.004 && inv.paid > 0.004 ? `<button class="btn btn-outline btn-sm" onclick="invWhatsapp('balance')">تذكير بالمتبقي ${money2(inv.balance)}${noTpl('balance')}</button>` : ''}
        </div>
        ${log ? `<ul class="inv-wa-log">${log}</ul>` : ''}
    </div>`;
}
async function invWhatsapp(kind, paymentId = null) {
    try {
        const r = await api('POST', `/api/admin/invoices/${invCurrent.id}/whatsapp`, { kind, payment_id: paymentId });
        invCurrent = { ...invCurrent, messages: r.messages };
        showInvoice(invCurrent);
        await tell(r.ok ? `${WA_SENT[kind]} للعميل على واتساب ✓` : `لم تُرسل: ${r.error}\n\nيمكنك الإرسال من جوالك بزر «واتساب من جوالي».`);
    } catch (err) { tell(err.message); }
}

async function deletePayment(paymentId) {
    if (!await askYes('حذف هذه الدفعة؟ يُسجَّل الحذف في سجل النشاط.')) return;
    try {
        showInvoice(await api('DELETE', `/api/admin/invoices/${invCurrent.id}/payments/${paymentId}`));
        loadInvoices().catch(() => {});
    } catch (err) { alert(err.message); }
}

async function cancelInvoice() {
    const reason = await askText(`سبب إلغاء الفاتورة ${invCurrent.number}؟ (تبقى برقمها في القائمة، ويمكن إصدار فاتورة جديدة للعرض)\nأوامر العمل المفتوحة لهذه الفاتورة تُلغى معها ويُبلَّغ الفني.`);
    if (!reason || !reason.trim()) return;
    try {
        const r = await api('POST', `/api/admin/invoices/${invCurrent.id}/cancel`, { reason: reason.trim() });
        showInvoice(r);
        if (r.cancelled_work_orders && r.cancelled_work_orders.length) alert(`أُلغيت معها أوامر العمل: ${r.cancelled_work_orders.join('، ')} — وأُبلغ الفني.`);
        loadInvoices().catch(() => {});
        loadQuotes().catch(() => {});
    } catch (err) { alert(err.message); }
}

/* تاريخ الفاتورة by hand (e.g. work done without a work order in the system) */
async function editInvoiceDate() {
    const v = await askText(`تاريخ الفاتورة (YYYY-MM-DD) — يوم اكتمال العمل، لا يسبق تاريخ الإصدار ${invCurrent.issue_date}. اتركه فارغاً لإلغائه:`, invCurrent.invoice_date || invToday());
    if (v === null) return;
    try {
        showInvoice(await api('PATCH', `/api/admin/invoices/${invCurrent.id}`, { invoice_date: v.trim() || null }));
        loadInvoices().catch(() => {});
    } catch (err) { alert(err.message); }
}
const invToday = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);

async function editInvoice() {
    const due = await askText('تاريخ الاستحقاق (YYYY-MM-DD) — اتركه فارغاً لإلغائه:', invCurrent.due_date || '');
    if (due === null) return;
    const notes = await askText('ملاحظات على الفاتورة:', invCurrent.notes || '');
    if (notes === null) return;
    try {
        showInvoice(await api('PATCH', `/api/admin/invoices/${invCurrent.id}`, { due_date: due.trim() || null, notes }));
        loadInvoices().catch(() => {});
    } catch (err) { alert(err.message); }
}

async function copyInvoiceLink() {
    const link = location.origin + (invCurrent.track_url || invCurrent.pdf_url);
    try { await navigator.clipboard.writeText(link); alert('نُسخ الرابط ✓ — يفتح به العميل صفحة «تتبع طلبي» (المراحل والمبالغ والفاتورة PDF) دون دخول'); } catch { await askText('انسخ الرابط:', link); }
}

async function downloadInvoicePdf(id, number) {
    try { await saveBlob(await authFetch('GET', `/api/admin/invoices/${id}/pdf`), `invoice-${number}.pdf`); } catch (err) { alert(err.message); }
}

const switchTabBeforeInvoices = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeInvoices(tabId);
    if (online && tabId === 'invoices') loadInvoices();
};
