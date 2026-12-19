/* =============================================================
   «الموردون والمشتريات» (3.85.0): suppliers, purchase orders and receipts, supplier bills with landed
   cost and matching, supplier payments. The server decides everything (src/purchasing.js); this screen
   shows it. Uses api(), $id(), esc(), askYes(), askText(), tell(), setStatus(), closeSheet(), listView(), ME, canSee().
   ============================================================= */

let purViewName = 'suppliers';
let purMeta = { methods: {}, allocation: {} };
let purProducts = null;
const pm = (n) => Number(n || 0).toFixed(3);
const purKey = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);
const purManager = () => typeof ME !== 'undefined' && ME && (ME.owner || ME.role === 'manager');
const purToday = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
const PAY_STATE = { paid: ['مسددة', 'ok'], partial: ['مسددة جزئياً', 'warn'], unpaid: ['غير مسددة', 'bad'], draft: ['مسودة', ''], cancelled: ['ملغاة', ''] };

const supList = listView({
    key: 'supList', url: '/api/admin/suppliers', defaults: { sort: 'name', dir: 'asc' },
    filters: () => ({ q: $id('supSearch').value.trim(), active: $id('supActive').value }),
    chips: () => [
        $id('supSearch').value.trim() && { label: `بحث: ${$id('supSearch').value.trim()}`, remove: () => { $id('supSearch').value = ''; } },
        $id('supActive').value && { label: $id('supActive').selectedOptions[0].textContent, remove: () => { $id('supActive').value = ''; } }
    ].filter(Boolean),
    onClear: () => { $id('supSearch').value = ''; $id('supActive').value = ''; },
    render: (r) => {
        purMeta = { methods: r.methods, allocation: r.allocation };
        $id('supBody').innerHTML = r.suppliers.map((s) => `<tr class="${s.active ? '' : 'muted-row'}">
            <td data-label="الكود"><bdi dir="ltr">${esc(s.code)}</bdi></td>
            <td data-label="المورد"><strong class="no-i18n">${esc(s.name)}</strong>${s.active ? '' : ' <span class="pill">موقوف</span>'}</td>
            <td data-label="الاتصال"><small>${esc(s.contact_person || '')}${s.phone ? ` <bdi dir="ltr">${esc(s.phone)}</bdi>` : ''}</small></td>
            <td data-label="العملة">${esc(s.currency)}</td>
            <td data-label="المستحق" class="money">${s.due > 0.0005 ? `<b>${pm(s.due)}</b>` : '—'}</td>
            <td data-label="آخر توريد"><small>${esc(s.last_supply || '—')}</small></td>
            <td data-label=""><button class="btn btn-outline btn-sm" onclick="purSupplier(${s.id})">الملف</button></td></tr>`).join('') || '<tr><td colspan="7">لا يوجد موردون بعد — أضف المورد الأول.</td></tr>';
        $id('supTotals').innerHTML = r.total ? `<span>المستحق للموردين (${esc(r.total)}) بالريال العماني: <b>${pm(r.totals.due)}</b></span>` : '';
    }
});

const pbList = listView({
    key: 'pbList', url: '/api/admin/supplier-bills', defaults: { sort: 'number', dir: 'desc' },
    filters: () => ({ q: $id('pbSearch').value.trim(), status: $id('pbStatus').value, open: $id('pbOpen').checked, overdue: $id('pbOverdue').checked }),
    chips: () => [
        $id('pbSearch').value.trim() && { label: `بحث: ${$id('pbSearch').value.trim()}`, remove: () => { $id('pbSearch').value = ''; } },
        $id('pbStatus').value && { label: $id('pbStatus').selectedOptions[0].textContent, remove: () => { $id('pbStatus').value = ''; } },
        $id('pbOpen').checked && { label: 'غير مسددة', remove: () => { $id('pbOpen').checked = false; } },
        $id('pbOverdue').checked && { label: 'متأخرة', remove: () => { $id('pbOverdue').checked = false; } }
    ].filter(Boolean),
    onClear: () => { $id('pbSearch').value = ''; $id('pbStatus').value = ''; $id('pbOpen').checked = false; $id('pbOverdue').checked = false; },
    render: (r) => {
        purMeta = { methods: r.methods, allocation: r.allocation };
        $id('pbBody').innerHTML = r.bills.map((b) => `<tr class="${b.status === 'cancelled' ? 'muted-row' : ''}">
            <td data-label="الرقم"><strong>${esc(b.number)}</strong>${b.supplier_ref ? `<br><small>رقم المورد <bdi dir="ltr">${esc(b.supplier_ref)}</bdi></small>` : ''}</td>
            <td data-label="المورد" class="no-i18n">${esc(b.supplier_name)}</td>
            <td data-label="التاريخ"><small>${esc(b.bill_date)}</small></td>
            <td data-label="الاستحقاق"><small>${esc(b.due_date || '—')}</small></td>
            <td data-label="الإجمالي (ر.ع)" class="money">${pm(b.total)}</td>
            <td data-label="المفتوح" class="money">${b.open > 0.0005 ? `<b>${pm(b.open)}</b>` : '—'}</td>
            <td data-label="الحالة"><span class="pill ${b.status === 'posted' ? 'ok' : b.status === 'draft' ? 'warn' : ''}">${esc(b.status_label)}</span></td>
            <td data-label=""><button class="btn btn-outline btn-sm" onclick="purBill(${b.id})">عرض</button></td></tr>`).join('') || '<tr><td colspan="8">لا توجد فواتير موردين بهذا البحث.</td></tr>';
        $id('pbTotals').innerHTML = r.total ? `<span>لكل النتائج (${esc(r.total)}) بالريال العماني:</span><span>المرحّل <b>${pm(r.totals.total)}</b></span><span>غير المسدد <b>${pm(r.totals.open)}</b></span>` : '';
    }
});

let purRestored = false;
function purView(view) {
    purViewName = view;
    document.querySelectorAll('#purViews .chip').forEach((c) => c.classList.toggle('on', c.dataset.view === view));
    $id('purSuppliersView').hidden = view !== 'suppliers';
    $id('purBillsView').hidden = view !== 'bills';
    $id('purOrdersView').hidden = view !== 'orders';
    $id('purNewLabel').textContent = { suppliers: 'مورد جديد', bills: 'فاتورة مورد جديدة', orders: 'أمر شراء جديد' }[view];
    if (!purRestored) {
        purRestored = true;
        const f = supList.restore();
        if (f.q) $id('supSearch').value = f.q;
        if (f.active) $id('supActive').value = f.active;
        const g = pbList.restore();
        if (g.q) $id('pbSearch').value = g.q;
        if (g.status) $id('pbStatus').value = g.status;
        if (g.open) $id('pbOpen').checked = true;
        if (g.overdue) $id('pbOverdue').checked = true;
    }
    if (view === 'suppliers') { supList.load(); purLegacy(); }
    if (view === 'bills') pbList.load();
    if (view === 'orders') purOrders();
}

function purNew() {
    if (purViewName === 'suppliers') return purSupplierForm(null);
    if (purViewName === 'bills') return purBillForm({});
    return purOrderForm({});
}

const purOpen = (html) => { $id('purDetail').innerHTML = html; setStatus('purSheetStatus', ''); $id('purSheet').hidden = false; };
const purErr = (e) => setStatus('purSheetStatus', e.message, 'err');

/* Supplier names already typed on «أسعار الشراء»: linked on request */
async function purLegacy() {
    if (!purManager()) { $id('purLegacy').innerHTML = ''; return; }
    try {
        const r = await api('GET', '/api/admin/suppliers/legacy-names');
        $id('purLegacy').innerHTML = r.names.length ? `<div class="card" style="margin:0 0 10px;padding:10px">في «أسعار الشراء» ${r.names.length} اسم مورد غير مربوط بسجل مورد (${r.names.slice(0, 5).map((n) => esc(n.name)).join('، ')}${r.names.length > 5 ? '…' : ''}).
            <button class="btn btn-outline btn-sm" onclick="purLinkLegacy(${r.names.length})">إنشاء الموردين وربط الأسطر</button></div>` : '';
    } catch { $id('purLegacy').innerHTML = ''; }
}
async function purLinkLegacy(n) {
    if (!await askYes(`إنشاء سجل مورد لكل اسم من ${n} أسماء (أو ربطه بالمورد الموجود بنفس الاسم) وربط أسطر الأسعار السابقة به؟ لا تتغير أي تكلفة.`, { okLabel: 'ربط' })) return;
    try { const r = await api('POST', '/api/admin/suppliers/legacy-names/link'); tell(`أُنشئ ${r.created} مورداً وربط ${r.linked} سطراً.`); purLegacy(); supList.load(); } catch (e) { tell(e.message); }
}

/* ---- Supplier ---- */
function purSupplierForm(s) {
    const v = (k) => esc(s && s[k] != null ? s[k] : '');
    purOpen(`<h3><i class="fas fa-truck-field"></i> ${s ? `تعديل: ${esc(s.name)}` : 'مورد جديد'}</h3>
        <div class="form-grid">
            <div class="form-group"><label>الاسم</label><input id="sfName" maxlength="120" value="${v('name')}"></div>
            <div class="form-group"><label>الكود <span class="unit">(فارغ = تلقائي)</span></label><input id="sfCode" maxlength="20" dir="ltr" value="${v('code')}" ${s ? 'disabled' : ''}></div>
            <div class="form-group"><label>جهة الاتصال</label><input id="sfContact" maxlength="120" value="${v('contact_person')}"></div>
            <div class="form-group"><label>الهاتف</label><input id="sfPhone" dir="ltr" maxlength="30" value="${v('phone')}"></div>
            <div class="form-group"><label>البريد</label><input id="sfEmail" dir="ltr" maxlength="120" value="${v('email')}"></div>
            <div class="form-group"><label>العملة</label><input id="sfCurrency" dir="ltr" maxlength="3" value="${v('currency') || 'OMR'}"></div>
            <div class="form-group"><label>مدة السداد (أيام)</label><input id="sfTerms" type="number" min="0" max="365" value="${v('payment_terms_days')}"></div>
            <div class="form-group"><label>الرقم الضريبي</label><input id="sfTax" dir="ltr" maxlength="40" value="${v('tax_number')}"></div>
            <div class="form-group" style="grid-column:1/-1"><label>العنوان</label><input id="sfAddress" maxlength="200" value="${v('address')}"></div>
            <div class="form-group" style="grid-column:1/-1"><label>ملاحظات</label><input id="sfNotes" maxlength="1000" value="${v('notes')}"></div>
            ${s ? `<label class="status-text"><input type="checkbox" id="sfActive" ${s.active ? 'checked' : ''}> فعّال</label>` : ''}
        </div>
        <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="purSaveSupplier(${s ? s.id : 'null'})">حفظ</button></div>`);
}
async function purSaveSupplier(id) {
    const body = { name: $id('sfName').value, contact_person: $id('sfContact').value, phone: $id('sfPhone').value, email: $id('sfEmail').value, currency: $id('sfCurrency').value,
        payment_terms_days: $id('sfTerms').value, tax_number: $id('sfTax').value, address: $id('sfAddress').value, notes: $id('sfNotes').value };
    if (!id) body.code = $id('sfCode').value;
    if (id && $id('sfActive')) body.active = $id('sfActive').checked;
    try { const s = await api(id ? 'PATCH' : 'POST', id ? `/api/admin/suppliers/${id}` : '/api/admin/suppliers', body); supList.load(); purSupplier(s.id); } catch (e) { purErr(e); }
}

async function purSupplier(id) {
    try {
        const [r, st] = await Promise.all([api('GET', `/api/admin/suppliers/${id}`), api('GET', `/api/admin/suppliers/${id}/statement`)]);
        const s = r.supplier;
        purOpen(`<h3><i class="fas fa-truck-field"></i> <span class="no-i18n">${esc(s.name)}</span> <small class="status-text" dir="ltr">${esc(s.code)}</small></h3>
            <p class="status-text">${esc([s.contact_person, s.phone, s.email].filter(Boolean).join(' — ') || '—')} — العملة ${esc(s.currency)}${s.payment_terms_days != null ? ` — السداد خلال ${esc(s.payment_terms_days)} يوماً` : ''}</p>
            <div class="money-grid"><div><small>المستحق له</small><strong>${pm(s.due)}</strong></div><div><small>فواتير مفتوحة</small><strong>${esc(s.open_bills)}</strong></div>
                <div><small>دفعات مقدمة غير موزعة</small><strong>${pm(s.unapplied)}</strong></div><div><small>آخر توريد</small><strong>${esc(s.last_supply || '—')}</strong></div></div>
            <div class="form-buttons" style="margin-top:0">
                <button class="btn btn-outline btn-sm" onclick='purSupplierForm(${JSON.stringify(s).replace(/'/g, '&#39;')})'>تعديل</button>
                <button class="btn btn-outline btn-sm" onclick="purOrderForm({ supplier_id: ${s.id} })">أمر شراء</button>
                <button class="btn btn-primary btn-sm" onclick="purBillForm({ supplier_id: ${s.id} })">فاتورة مورد</button>
                ${purManager() && s.due > 0.0005 ? `<button class="btn btn-outline btn-sm" onclick="purPayForm(${s.id})">دفعة للمورد</button>` : ''}
            </div>
            <p class="sub-heading">كشف الحساب</p>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>التاريخ</th><th>المرجع</th><th>البيان</th><th class="money">له</th><th class="money">دفعنا</th><th class="money">الرصيد</th></tr></thead><tbody>
                ${st.entries.map((e) => `<tr><td data-label="التاريخ">${esc(e.date)}</td><td data-label="المرجع">${esc(e.ref)}</td><td data-label="البيان">${esc(e.description)}</td>
                    <td data-label="له" class="money">${e.credit ? pm(e.credit) : ''}</td><td data-label="دفعنا" class="money">${e.debit ? pm(e.debit) : ''}</td><td data-label="الرصيد" class="money">${pm(e.balance)}</td></tr>`).join('') || '<tr><td colspan="6">لا حركات بعد.</td></tr>'}
            </tbody></table></div>
            ${r.orders.length ? `<p class="sub-heading">أوامر الشراء</p><ul class="status-text">${r.orders.map((o) => `<li><button class="link-btn" onclick="purOrder(${o.id})">${esc(o.number)}</button> — ${esc(o.order_date)} — ${esc(o.status_label)}</li>`).join('')}</ul>` : ''}`);
    } catch (e) { tell(e.message); }
}

/* ---- Lines editor (orders and bills) ---- */
async function purLoadProducts() {
    if (!purProducts) purProducts = await api('GET', '/api/admin/products');
    return purProducts;
}
function purLineRow(l = {}) {
    const opts = (purProducts || []).map((p) => `<option value="${p.id}" ${Number(l.product_id) === p.id ? 'selected' : ''}>${esc(p.name)}${p.type ? ` — ${esc(p.type)}` : ''}</option>`).join('');
    return `<div class="pur-line" data-po-line="${l.po_line_id || ''}">
        <div class="form-group"><label>الصنف</label><select class="plProduct"><option value="">— خدمة / بند بلا صنف —</option>${opts}</select></div>
        <div class="form-group"><label>الوصف</label><input class="plDesc" maxlength="200" value="${esc(l.description || '')}"></div>
        <div class="form-group"><label>الكمية</label><input class="plQty" type="number" min="0" step="any" value="${esc(l.quantity ?? '')}"></div>
        <div class="form-group"><label>سعر الوحدة</label><input class="plPrice" type="number" min="0" step="any" value="${esc(l.unit_price ?? '')}"></div>
        <div class="form-group"><label>الوزن (كجم)</label><input class="plWeight" type="number" min="0" step="any" value="${esc(l.weight ?? '')}"></div>
        <button type="button" class="btn btn-outline btn-sm" onclick="this.closest('.pur-line').remove()" aria-label="حذف البند">×</button></div>`;
}
const purLines = () => [...document.querySelectorAll('#purDetail .pur-line')].map((r) => ({
    po_line_id: r.dataset.poLine || null, product_id: r.querySelector('.plProduct').value || null, description: r.querySelector('.plDesc').value,
    quantity: r.querySelector('.plQty').value, unit_price: r.querySelector('.plPrice').value, weight: r.querySelector('.plWeight').value, is_service: !r.querySelector('.plProduct').value
})).filter((l) => Number(l.quantity) > 0);
/* The chosen supplier's currency; OMR is always rate 1, another currency asks for its rate of the day */
function purCurrencyOf(selectId, currencyId, rateId) {
    const opt = $id(selectId).selectedOptions[0];
    const c = opt ? opt.dataset.currency || 'OMR' : 'OMR';
    $id(currencyId).value = c;
    if (c === 'OMR') $id(rateId).value = 1;
    else if (Number($id(rateId).value) === 1) $id(rateId).value = '';
}
async function purSuppliersOptions(selected) {
    const r = await api('GET', '/api/admin/suppliers?page=1&size=100&active=1&sort=name&dir=asc');
    return r.suppliers.map((s) => `<option value="${s.id}" data-currency="${esc(s.currency)}" ${Number(selected) === s.id ? 'selected' : ''}>${esc(s.name)} (${esc(s.code)})</option>`).join('');
}

/* ---- Purchase orders ---- */
async function purOrders() {
    try {
        const r = await api('GET', '/api/admin/purchase-orders');
        $id('poBody').innerHTML = r.orders.map((o) => `<tr class="${o.status === 'cancelled' ? 'muted-row' : ''}"><td data-label="الرقم"><strong>${esc(o.number)}</strong></td>
            <td data-label="المورد" class="no-i18n">${esc(o.supplier_name)}</td><td data-label="التاريخ"><small>${esc(o.order_date)}</small></td>
            <td data-label="الإجمالي" class="money">${pm(o.total)} ${esc(o.currency)}</td><td data-label="الحالة"><span class="pill">${esc(o.status_label)}</span></td>
            <td data-label=""><button class="btn btn-outline btn-sm" onclick="purOrder(${o.id})">عرض</button></td></tr>`).join('') || '<tr><td colspan="6">لا أوامر شراء بعد.</td></tr>';
    } catch (e) { setStatus('purStatus', e.message, 'err'); }
}

async function purOrderForm({ supplier_id = null }) {
    try {
        await purLoadProducts();
        purOpen(`<h3><i class="fas fa-file-signature"></i> أمر شراء جديد</h3>
            <div class="form-grid"><div class="form-group"><label>المورد</label><select id="ofSupplier" onchange="purCurrencyOf('ofSupplier', 'ofCurrency', 'ofRate')">${await purSuppliersOptions(supplier_id)}</select></div>
                <div class="form-group"><label>التاريخ</label><input type="date" id="ofDate" value="${purToday()}"></div>
                <div class="form-group"><label>التسليم المتوقع</label><input type="date" id="ofExpected"></div>
                <div class="form-group"><label>العملة / سعر الصرف <span class="unit">(ر.ع للوحدة)</span></label><div style="display:flex;gap:6px"><input id="ofCurrency" dir="ltr" maxlength="3" style="width:70px" value="OMR"><input id="ofRate" type="number" step="any" value="1"></div></div></div>
            <div id="ofLines">${purLineRow()}</div>
            <button type="button" class="btn btn-outline btn-sm" onclick="$id('ofLines').insertAdjacentHTML('beforeend', purLineRow())">+ بند</button>
            <div class="form-group"><label>ملاحظات</label><input id="ofNotes" maxlength="1000"></div>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="purSaveOrder()">حفظ كمسودة</button></div>`);
        purCurrencyOf('ofSupplier', 'ofCurrency', 'ofRate');
    } catch (e) { tell(e.message); }
}
async function purSaveOrder() {
    try {
        const o = await api('POST', '/api/admin/purchase-orders', { supplier_id: $id('ofSupplier').value, order_date: $id('ofDate').value, expected_date: $id('ofExpected').value,
            currency: $id('ofCurrency').value, exchange_rate: $id('ofRate').value, notes: $id('ofNotes').value, lines: purLines() });
        purOrder(o.id); if (purViewName === 'orders') purOrders();
    } catch (e) { purErr(e); }
}

async function purOrder(id) {
    try {
        const o = await api('GET', `/api/admin/purchase-orders/${id}`);
        const canReceive = ['approved', 'partial'].includes(o.status);
        // 3.86.0: the items followed in the inventory enter a place; a slat by its pieces per length
        const stock = canReceive ? await api('GET', '/api/admin/stock/options').catch(() => null) : null;
        const tracked = (pid) => stock && stock.items.find((i) => i.product_id === pid);
        const pieces = (l) => { const it = tracked(l.product_id); return it && it.by_length && !l.is_service && l.to_receive > 0
            ? `<div class="rcvPieces" data-line="${l.id}">${it.lengths.map((L) => `<label class="status-text" style="display:inline-flex;gap:4px;align-items:center;margin:2px 6px 2px 0">${(L / 100).toFixed(2)} م <input type="number" min="0" step="1" data-len="${L}" style="width:70px" aria-label="عدد الشرائح"></label>`).join('')}
                <label class="status-text" style="display:inline-flex;gap:4px;align-items:center;margin:2px 0">طول آخر (سم) <input type="number" min="1" step="1" class="rcvOtherLen" style="width:70px" aria-label="طول آخر"> × <input type="number" min="0" step="1" class="rcvOtherQty" style="width:60px" aria-label="عدد الشرائح"></label></div>` : ''; };
        if (stock) stkOpts = stock;
        purOpen(`<h3><i class="fas fa-file-signature"></i> ${esc(o.number)} <span class="pill">${esc(o.status_label)}</span></h3>
            <p class="status-text"><span class="no-i18n">${esc(o.supplier_name)}</span> — ${esc(o.order_date)}${o.expected_date ? ` — متوقع ${esc(o.expected_date)}` : ''} — ${pm(o.total)} ${esc(o.currency)}${o.currency !== 'OMR' ? ` (≈ ${pm(o.total_omr)} ر.ع)` : ''}${o.approved_by ? ` — اعتمده ${esc(o.approved_by)}` : ''}</p>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>البند</th><th>المطلوب</th><th>المستلم</th><th>المفوتر</th><th>السعر</th>${canReceive ? '<th>استلام الآن</th>' : ''}</tr></thead><tbody>
                ${o.lines.map((l) => `<tr><td data-label="البند">${esc(l.description)}${l.is_service ? ' <span class="pill">خدمة</span>' : ''}</td><td data-label="المطلوب">${esc(l.quantity)}</td>
                    <td data-label="المستلم">${esc(l.received)}</td><td data-label="المفوتر">${esc(l.billed)}</td><td data-label="السعر">${esc(l.unit_price)}</td>
                    ${canReceive ? `<td data-label="استلام الآن">${l.is_service || l.to_receive <= 0 ? '—' : `<input type="number" class="rcvQty" data-line="${l.id}" min="0" max="${l.to_receive}" step="any" value="${l.to_receive}" style="width:90px" aria-label="الكمية المستلمة">${pieces(l) ? `<br><small>عدد الشرائح لكل طول:</small>${pieces(l)}` : ''}`}</td>` : ''}</tr>`).join('')}
            </tbody></table></div>
            ${canReceive && stock && stock.items.length ? `<div class="form-group" style="max-width:280px"><label>يدخل المخزون في</label><select id="rcvWh">${stock.warehouses.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('')}</select></div>
                <p class="status-text">وصل مع الطلب بلا سعر مستقل (مثل Starter وEnd Slots مع بوابة الجملة):</p>
                <div id="rcvExtras"></div><button type="button" class="btn btn-outline btn-sm" onclick="$id('rcvExtras').insertAdjacentHTML('beforeend', stkLineRow(false))">+ صنف مرافق</button>` : ''}
            ${o.receipts.length ? `<p class="status-text">الاستلامات: ${o.receipts.map((r) => `${esc(r.number)} (${esc(r.receipt_date)}${r.status === 'cancelled' ? '، ملغى' : ''})`).join('، ')}</p>` : ''}
            ${o.bills.length ? `<p class="status-text">الفواتير: ${o.bills.map((b) => `<button class="link-btn" onclick="purBill(${b.id})">${esc(b.number)}</button>`).join('، ')}</p>` : ''}
            <div class="form-buttons">
                ${o.status === 'draft' && purManager() ? `<button class="btn btn-primary btn-sm" onclick="purOrderAction(${o.id}, 'approve')">اعتماد الأمر</button>` : ''}
                ${canReceive ? `<button class="btn btn-primary btn-sm" onclick="purReceive(${o.id})">تسجيل الاستلام</button>` : ''}
                ${!['draft', 'cancelled'].includes(o.status) ? `<button class="btn btn-outline btn-sm" onclick="purBillForm({ po_id: ${o.id} })">فاتورة المورد لهذا الأمر</button>` : ''}
                ${['draft', 'approved'].includes(o.status) ? `<button class="btn btn-outline btn-sm" style="color:#a93226" onclick="purOrderAction(${o.id}, 'cancel')">إلغاء</button>` : ''}
            </div>`);
        window.purReceiveKey = purKey();
    } catch (e) { tell(e.message); }
}
async function purOrderAction(id, action) {
    const body = {};
    if (action === 'cancel') { body.reason = await askText('سبب إلغاء أمر الشراء:', ''); if (!body.reason) return; }
    try { await api('POST', `/api/admin/purchase-orders/${id}/${action}`, body); purOrder(id); if (purViewName === 'orders') purOrders(); } catch (e) { purErr(e); }
}
async function purReceive(poId) {
    const piecesOf = (id) => {
        const box = document.querySelector(`.rcvPieces[data-line="${id}"]`);
        if (!box) return [];
        const list = [...box.querySelectorAll('input[data-len]')].map((x) => ({ length_cm: Number(x.dataset.len), qty: Number(x.value) }));
        list.push({ length_cm: Number(box.querySelector('.rcvOtherLen').value), qty: Number(box.querySelector('.rcvOtherQty').value) });
        return list.filter((p) => p.qty > 0 && p.length_cm > 0);
    };
    const extras = [...document.querySelectorAll('#rcvExtras .inv-line')].map((r) => {
        const it = stkItemOf(r.querySelector('.ilItem').value);
        return it && { product_id: it.product_id, length_cm: it.by_length ? Number(r.querySelector('.ilLen').value) || null : null, qty: Number(r.querySelector('.ilQty').value) };
    }).filter((x) => x && x.qty > 0);
    const lines = [...document.querySelectorAll('.rcvQty')].map((x) => ({ po_line_id: Number(x.dataset.line), quantity: Number(x.value), pieces: piecesOf(x.dataset.line) })).filter((l) => l.quantity > 0);
    if (!lines.length) return setStatus('purSheetStatus', 'اكتب الكميات المستلمة', 'err');
    try { const r = await api('POST', '/api/admin/goods-receipts', { po_id: poId, lines, extras, warehouse_id: $id('rcvWh') ? $id('rcvWh').value : null, idempotency_key: window.purReceiveKey }); tell(`سُجّل الاستلام ${r.number}.`); purOrder(poId); } catch (e) { purErr(e); }
}

/* ---- Supplier bills ---- */
async function purBillForm({ supplier_id = null, po_id = null }) {
    try {
        await purLoadProducts();
        const o = po_id ? await api('GET', `/api/admin/purchase-orders/${po_id}`) : null;
        const lines = o ? o.lines.filter((l) => l.to_bill > 0).map((l) => ({ po_line_id: l.id, product_id: l.product_id, description: l.description, quantity: l.to_bill, unit_price: l.unit_price })) : [{}];
        window.purBillKey = purKey();
        purOpen(`<h3><i class="fas fa-file-invoice"></i> فاتورة مورد${o ? ` — ${esc(o.number)}` : ''}</h3>
            <div class="form-grid">
                ${o ? `<input type="hidden" id="bfPo" value="${o.id}">` : `<div class="form-group"><label>المورد</label><select id="bfSupplier" onchange="purCurrencyOf('bfSupplier', 'bfCurrency', 'bfRate')">${await purSuppliersOptions(supplier_id)}</select></div>`}
                <div class="form-group"><label>رقم فاتورة المورد</label><input id="bfRef" dir="ltr" maxlength="60"></div>
                <div class="form-group"><label>تاريخ الفاتورة</label><input type="date" id="bfDate" value="${purToday()}"></div>
                <div class="form-group"><label>الاستحقاق <span class="unit">(فارغ = حسب مدة السداد)</span></label><input type="date" id="bfDue"></div>
                <div class="form-group"><label>العملة / سعر الصرف <span class="unit">(ر.ع للوحدة)</span></label><div style="display:flex;gap:6px"><input id="bfCurrency" dir="ltr" maxlength="3" style="width:70px" value="${esc(o ? o.currency : 'OMR')}"><input id="bfRate" type="number" step="any" value="${esc(o ? o.exchange_rate : 1)}"></div></div>
                <div class="form-group"><label>الضريبة (بعملة الفاتورة)</label><input id="bfVat" type="number" min="0" step="any" value="0"></div>
            </div>
            <div id="bfLines">${lines.map(purLineRow).join('')}</div>
            ${o ? '' : `<button type="button" class="btn btn-outline btn-sm" onclick="$id('bfLines').insertAdjacentHTML('beforeend', purLineRow())">+ بند</button>`}
            <div class="form-grid" style="margin-top:8px">
                <div class="form-group"><label>شحن / جمارك / مصروفات (ر.ع)</label><input id="bfExtra" type="number" min="0" step="any" value="0"></div>
                <div class="form-group"><label>وصفها</label><input id="bfExtraLabel" maxlength="120" placeholder="شحن، تخليص جمركي…"></div>
                <div class="form-group"><label>توزيعها على الأصناف</label><select id="bfAlloc">${Object.entries(purMeta.allocation || { value: 'حسب القيمة', quantity: 'حسب الكمية', weight: 'حسب الوزن' }).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
            </div>
            <p class="status-text">تُحفظ مسودة، ثم «ترحيل» (للمديرين) يجعلها مستحقة ويسجّل تكلفة الأصناف مرة واحدة. الضريبة لا تدخل في التكلفة.</p>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="purSaveBill()">حفظ كمسودة</button></div>`);
        if (!o) purCurrencyOf('bfSupplier', 'bfCurrency', 'bfRate');
    } catch (e) { tell(e.message); }
}
async function purSaveBill() {
    const body = { supplier_ref: $id('bfRef').value, bill_date: $id('bfDate').value, due_date: $id('bfDue').value, currency: $id('bfCurrency').value, exchange_rate: $id('bfRate').value,
        vat: $id('bfVat').value, extra_cost: $id('bfExtra').value, extra_label: $id('bfExtraLabel').value, allocation: $id('bfAlloc').value, lines: purLines(), idempotency_key: window.purBillKey };
    if ($id('bfPo')) body.po_id = $id('bfPo').value; else body.supplier_id = $id('bfSupplier').value;
    try { const b = await api('POST', '/api/admin/supplier-bills', body); purBill(b.id); pbList.load(); } catch (e) { purErr(e); }
}

async function purBill(id) {
    try {
        const b = await api('GET', `/api/admin/supplier-bills/${id}`);
        const [st, cls] = PAY_STATE[b.pay_state] || ['', ''];
        const m = b.match;
        purOpen(`<h3><i class="fas fa-file-invoice"></i> ${esc(b.number)} <span class="pill ${b.status === 'posted' ? 'ok' : b.status === 'draft' ? 'warn' : ''}">${esc(b.status_label)}</span> ${b.status === 'posted' ? `<span class="pill ${cls}">${esc(st)}</span>` : ''}</h3>
            <p class="status-text"><span class="no-i18n">${esc(b.supplier_name)}</span>${b.supplier_ref ? ` — رقم المورد <bdi dir="ltr">${esc(b.supplier_ref)}</bdi>` : ''} — ${esc(b.bill_date)}${b.due_date ? ` — يستحق ${esc(b.due_date)}` : ''}
                — ${esc(b.currency)}${b.currency !== 'OMR' ? ` بسعر ${esc(b.exchange_rate)}` : ''}${b.posted_by ? ` — رحّلها ${esc(b.posted_by)}` : ''}</p>
            ${b.exception_reason ? `<p class="status-text" style="color:#9a5b00">استثناء مقبول: ${esc(b.exception_reason)}</p>` : ''}
            <div class="money-grid"><div><small>الإجمالي (ر.ع)</small><strong>${pm(b.total)}</strong></div><div><small>المدفوع</small><strong>${pm(b.paid)}</strong></div><div><small>المفتوح</small><strong>${pm(b.open)}</strong></div>
                ${b.extra ? `<div><small>${esc(b.extra_label || 'مصروفات')} (${esc(b.allocation_label)})</small><strong>${pm(b.extra)}</strong></div>` : ''}</div>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>البند</th><th>الكمية</th><th>السعر (${esc(b.currency)})</th><th class="money">المصروفات الموزعة</th><th class="money">تكلفة الوحدة (ر.ع)</th></tr></thead><tbody>
                ${b.lines.map((l) => `<tr><td data-label="البند">${esc(l.description)}${l.is_service ? ' <span class="pill">خدمة</span>' : ''}</td><td data-label="الكمية">${esc(l.quantity)} ${esc(l.unit || '')}</td><td data-label="السعر">${esc(l.unit_price)}</td>
                    <td data-label="المصروفات الموزعة" class="money">${l.landed ? pm(l.landed) : '—'}</td><td data-label="تكلفة الوحدة (ر.ع)" class="money">${l.product_id && !l.is_service ? pm(l.unit_cost) : '—'}</td></tr>`).join('')}
            </tbody></table></div>
            <p class="sub-heading">المطابقة: <span class="pill ${m.status === 'matched' || m.status === 'direct' ? 'ok' : 'warn'}">${esc(m.label)}</span></p>
            ${m.lines.length ? `<ul class="status-text">${m.lines.map((x) => `<li>${esc(x.description)}: مطلوب ${esc(x.ordered)}، مستلم ${esc(x.received)}، مفوتر ${esc(x.billed)}${x.issues.length ? ` — <b style="color:#9a5b00">${esc(x.issues.join('؛ '))}</b>` : ' ✓'}</li>`).join('')}</ul>` : ''}
            ${b.payments.length ? `<p class="sub-heading">المدفوعات</p><ul class="status-text">${b.payments.map((p) => `<li>${p.status === 'reversed' ? '<s>' : ''}${esc(p.number)} — ${esc(p.paid_on)} — ${pm(p.amount)}${p.status === 'reversed' ? '</s> (معكوسة)' : ''}</li>`).join('')}</ul>` : ''}
            <div class="form-buttons">
                ${b.status === 'draft' && purManager() ? `<button class="btn btn-primary btn-sm" onclick="purPostBill(${b.id}, '${esc(m.status)}')">ترحيل الفاتورة</button>` : ''}
                ${b.status === 'posted' && b.open > 0.0005 && purManager() ? `<button class="btn btn-outline btn-sm" onclick="purPayForm(${b.supplier_id}, ${b.id})">دفعة</button>` : ''}
                ${b.status !== 'cancelled' && purManager() ? `<button class="btn btn-outline btn-sm" style="color:#a93226" onclick="purCancelBill(${b.id})">إلغاء</button>` : ''}
                <button class="btn btn-outline btn-sm" onclick="purSupplier(${b.supplier_id})">ملف المورد</button>
            </div>`);
    } catch (e) { tell(e.message); }
}
async function purPostBill(id, match) {
    const body = {};
    if (!['matched', 'direct'].includes(match)) {
        body.exception_reason = await askText('الفاتورة لا تطابق أمر الشراء أو الاستلام. اكتب سبب قبول الاستثناء (يُحفظ مع اسمك):', '');
        if (!body.exception_reason) return;
    } else if (!await askYes('ترحيل الفاتورة؟ تصبح مستحقة للمورد، وتُسجَّل تكلفة الأصناف في «أسعار الشراء».', { okLabel: 'ترحيل' })) return;
    try { await api('POST', `/api/admin/supplier-bills/${id}/post`, body); purBill(id); pbList.load(); } catch (e) { purErr(e); }
}
async function purCancelBill(id) {
    const reason = await askText('سبب إلغاء فاتورة المورد (تبقى برقمها):', '');
    if (!reason) return;
    try { await api('POST', `/api/admin/supplier-bills/${id}/cancel`, { reason }); purBill(id); pbList.load(); } catch (e) { purErr(e); }
}

/* ---- Supplier payment: allocated to the open bills, the oldest first ---- */
async function purPayForm(supplierId, billId = null) {
    try {
        const r = await api('GET', `/api/admin/supplier-bills?page=1&size=100&open=1&supplier_id=${supplierId}&sort=bill_date&dir=asc`);
        const open = r.bills.filter((b) => b.open > 0.0005);
        const methods = r.methods || purMeta.methods;
        window.purPayKey = purKey();
        purOpen(`<h3><i class="fas fa-money-bill-transfer"></i> دفعة للمورد</h3>
            <div class="form-grid">
                <div class="form-group"><label>المبلغ (ر.ع)</label><input id="spAmount" type="number" min="0" step="0.001" oninput="purAutoAllocate()" value="${pm(billId ? (open.find((b) => b.id === billId) || {}).open : open.reduce((s, b) => s + b.open, 0))}"></div>
                <div class="form-group"><label>الطريقة</label><select id="spMethod">${Object.entries(methods).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
                <div class="form-group"><label>التاريخ</label><input type="date" id="spDate" value="${purToday()}"></div>
                <div class="form-group"><label>المرجع</label><input id="spRef" maxlength="80"></div>
            </div>
            <p class="sub-heading">التوزيع على الفواتير المفتوحة</p>
            ${open.map((b) => `<div class="form-group" style="display:flex;gap:8px;align-items:center"><label style="flex:1">${esc(b.number)}${b.supplier_ref ? ` (${esc(b.supplier_ref)})` : ''} — ${esc(b.bill_date)} — المفتوح ${pm(b.open)}</label>
                <input type="number" class="spAlloc" data-bill="${b.id}" data-open="${b.open}" min="0" max="${b.open}" step="0.001" style="width:110px" aria-label="المبلغ الموزع"></div>`).join('') || '<p class="status-text">لا فواتير مفتوحة — تُسجَّل الدفعة مقدمة.</p>'}
            <p class="status-text" id="spLeft"></p>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="purPay(${supplierId})">تسجيل الدفعة</button></div>`);
        purAutoAllocate(billId);
    } catch (e) { tell(e.message); }
}
function purAutoAllocate(first = null) {
    let left = Math.round(Number($id('spAmount').value || 0) * 1000);
    const rows = [...document.querySelectorAll('.spAlloc')].sort((a, b) => (Number(a.dataset.bill) === first ? -1 : Number(b.dataset.bill) === first ? 1 : 0));
    for (const x of rows) { const open = Math.round(Number(x.dataset.open) * 1000); const take = Math.min(open, Math.max(0, left)); x.value = take ? (take / 1000).toFixed(3) : ''; left -= take; }
    $id('spLeft').textContent = left > 0 ? `يبقى ${(left / 1000).toFixed(3)} ر.ع دفعة مقدمة غير موزعة.` : '';
}
async function purPay(supplierId) {
    const allocations = [...document.querySelectorAll('.spAlloc')].map((x) => ({ bill_id: Number(x.dataset.bill), amount: Number(x.value || 0) })).filter((a) => a.amount > 0);
    const body = { supplier_id: supplierId, amount: $id('spAmount').value, method: $id('spMethod').value, paid_on: $id('spDate').value, reference: $id('spRef').value, allocations, idempotency_key: window.purPayKey };
    if (!await askYes(`تسجيل دفعة ${pm(body.amount)} ر.ع للمورد؟ سجّلها بعد الدفع فعلاً.`, { okLabel: 'تسجيل' })) return;
    try { await api('POST', '/api/admin/supplier-payments', body); purSupplier(supplierId); pbList.load(); supList.load(); } catch (e) { purErr(e); }
}

const switchTabBeforePurchasing = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforePurchasing(tabId);
    if (online && tabId === 'suppliers') purView(purViewName);
};
