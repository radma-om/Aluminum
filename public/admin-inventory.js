/* =============================================================
   «المخزون» (3.86.0, ERP phase 4): balances per place and piece length, the issue from a work order
   (by hand: item, length, count — the owner's way), returns from the site (an offcut is a piece of its
   own length), transfers, stocktakes, item set-up and customer returns. The server decides everything
   (src/inventory.js). Uses api(), $id(), esc(), askText(), tell(), setStatus(), closeSheet(), ME, canSee().
   ============================================================= */

let stkViewName = 'balances';
let stkOpts = null;            // { warehouses, items } — the issue form
const stkKey = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);
const stkManager = () => typeof ME === 'undefined' || !ME || ME.owner || ME.role === 'manager';
const stkFull = () => typeof ME === 'undefined' || !ME || stkManager() || (ME.permissions || []).includes('inventory');
const stkM = (cm) => (cm == null ? '' : `${(cm / 100).toFixed(2)} م`);
const stkName = (x) => `${x.name}${x.type ? ` ${x.type}` : ''}`;
/* Painted or not: a label the workers cannot miss */
const STK_UNITS = { piece: 'قطعة', meter: 'متر', m2: 'م²', kg: 'كجم', set: 'طقم' };
const stkUnit = (u) => STK_UNITS[u] || u || '';
const STK_FINISH = { painted: ['مصبوغة', 'ok'], unpainted: ['بدون صبغ', 'warn'] };
const stkFinish = (x) => (x && STK_FINISH[x.finish] ? ` <span class="pill ${STK_FINISH[x.finish][1]}">${STK_FINISH[x.finish][0]}</span>` : '');
const stkOpen = (html) => { $id('stkDetail').innerHTML = html; setStatus('stkSheetStatus', ''); $id('stkSheet').hidden = false; };
const stkErr = (e) => setStatus('stkSheetStatus', e.message, 'err');
const stkWhOptions = (list, sel) => list.map((w) => `<option value="${w.id}" ${Number(sel) === w.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('');

async function stkLoadOptions() { stkOpts = await api('GET', '/api/admin/stock/options'); return stkOpts; }

/* ---- Views ---- */
function stkView(name) {
    stkViewName = name;
    document.querySelectorAll('#stkViews .chip').forEach((c) => c.classList.toggle('on', c.dataset.view === name));
    for (const v of ['balances', 'docs', 'stocktakes', 'items', 'returns']) { const el = $id(`stk_${v}`); if (el) el.hidden = v !== name; }
    ({ balances: stkBalances, docs: stkDocs, stocktakes: stkStocktakes, items: stkItems, returns: stkReturns })[name]();
}

async function stkBalances() {
    try {
        const qs = new URLSearchParams({ warehouse_id: $id('stkWh').value || '', q: $id('stkQ').value.trim(), low: $id('stkLow').checked ? '1' : '' });
        const r = await api('GET', `/api/admin/stock/balances?${qs}`);
        if ($id('stkWh').options.length <= 1) $id('stkWh').insertAdjacentHTML('beforeend', stkWhOptions(r.warehouses));
        $id('stkLowBox').innerHTML = r.low.length ? `<div class="inv-low"><i class="fas fa-triangle-exclamation"></i> <b>تحت حد إعادة الطلب:</b> ${r.low.map((l) =>
            `<span class="no-i18n">${esc(stkName(l))}</span> — ${esc(l.warehouse)}: ${esc(l.available)} من ${esc(l.level)}`).join('، ')}</div>` : '';
        $id('stkBody').innerHTML = r.lines.map((l) => `<tr>
            <td data-label="الصنف"><strong class="no-i18n">${esc(stkName(l))}</strong>${stkFinish(l)}</td>
            <td data-label="المكان">${esc(l.warehouse)}</td>
            <td data-label="الطول">${l.length_cm == null ? '—' : `<b>${stkM(l.length_cm)}</b>${l.piece === 'offcut' ? ' <span class="pill warn">بقايا</span>' : ''}`}</td>
            <td data-label="الرصيد">${esc(l.qty)} ${l.length_cm == null ? esc(stkUnit(l.unit)) : 'قطعة'}</td>
            <td data-label="محجوز">${l.reserved ? esc(l.reserved) : '—'}</td>
            <td data-label="المتاح"><b>${esc(l.available)}</b></td>
            <td data-label="متر طولي">${l.metres == null ? '—' : esc(l.metres)}</td>
            <td data-label="">${stkFull() ? `<button class="btn btn-outline btn-sm" onclick="stkMoves(${l.product_id})">الحركات</button>` : ''}</td></tr>`).join('')
            || `<tr><td colspan="8">لا يوجد رصيد${$id('stkQ').value || $id('stkLow').checked ? ' بهذا البحث' : ' بعد — ابدأ بجرد افتتاحي أو استلام من المورد'}.</td></tr>`;
        const metres = r.lines.filter((l) => l.metres != null).reduce((s, l) => s + l.metres, 0);
        $id('stkTotals').innerHTML = r.lines.length ? `<span>بنود الرصيد: <b>${r.lines.length}</b></span>${metres ? `<span>الشرائح بالمتر الطولي: <b>${metres.toFixed(2)}</b></span>` : ''}` : '';
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}

async function stkMoves(productId) {
    try {
        const r = await api('GET', `/api/admin/stock/items/${productId}/moves`);
        stkOpen(`<h3><i class="fas fa-list"></i> حركات <span class="no-i18n">${esc(stkName(r.item.product))}</span></h3>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>التاريخ</th><th>المستند</th><th>الحركة</th><th>المكان</th><th>الطول</th><th>الكمية</th><th>بواسطة</th></tr></thead><tbody>
            ${r.moves.map((m) => `<tr><td data-label="التاريخ"><small>${esc(m.created_at)}</small></td><td data-label="المستند">${esc(m.number)}${m.work_order_id ? ` <small>(أمر عمل)</small>` : ''}</td>
                <td data-label="الحركة">${esc(m.kind_label)}</td><td data-label="المكان">${esc(m.warehouse)}</td><td data-label="الطول">${stkM(m.length_cm) || '—'}</td>
                <td data-label="الكمية" dir="ltr"><b>${m.qty > 0 ? '+' : ''}${esc(m.qty)}</b></td><td data-label="بواسطة"><small>${esc(m.created_by || '')}</small></td></tr>`).join('') || '<tr><td colspan="7">لا حركات.</td></tr>'}
            </tbody></table></div>`);
    } catch (e) { tell(e.message); }
}

async function stkDocs() {
    try {
        const r = await api('GET', `/api/admin/stock/docs?kind=${encodeURIComponent($id('stkDocKind').value)}`);
        $id('stkDocsBody').innerHTML = r.docs.map((d) => `<tr class="${d.status === 'reversed' ? 'muted-row' : ''}">
            <td data-label="الرقم"><strong>${esc(d.number)}</strong></td><td data-label="النوع">${esc(d.kind_label)}${d.status === 'reversed' ? ' <span class="pill">معكوس</span>' : ''}</td>
            <td data-label="المكان">${esc(d.warehouse || '')}${d.to_warehouse ? ` ← ${esc(d.to_warehouse)}` : ''}</td>
            <td data-label="التاريخ"><small>${esc(d.created_at)}</small></td><td data-label="بواسطة"><small>${esc(d.created_by || '')}</small></td>
            <td data-label=""><button class="btn btn-outline btn-sm" onclick="stkDoc(${d.id})">عرض</button></td></tr>`).join('') || '<tr><td colspan="6">لا مستندات.</td></tr>';
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}
async function stkDoc(id) {
    try {
        const d = await api('GET', `/api/admin/stock/docs/${id}`);
        stkOpen(`<h3><i class="fas fa-file-lines"></i> ${esc(d.number)} — ${esc(d.kind_label)} ${d.status === 'reversed' ? '<span class="pill">معكوس</span>' : ''}</h3>
            <p class="status-text">${esc(d.created_at)} — ${esc(d.created_by || '')}${d.note ? ` — ${esc(d.note)}` : ''}${d.reverse_reason ? ` — سبب العكس: ${esc(d.reverse_reason)}` : ''}</p>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>الصنف</th><th>المكان</th><th>الطول</th><th>الكمية</th></tr></thead><tbody>
            ${d.moves.map((m) => `<tr><td data-label="الصنف" class="no-i18n">${esc(stkName(m))}</td><td data-label="المكان">${esc(m.warehouse)}</td><td data-label="الطول">${stkM(m.length_cm) || '—'}</td>
                <td data-label="الكمية" dir="ltr"><b>${m.qty > 0 ? '+' : ''}${esc(m.qty)}</b></td></tr>`).join('')}</tbody></table></div>
            ${d.status === 'posted' && stkManager() && !['adjustment'].includes(d.kind) && d.ref_type !== 'goods_receipt'
                ? `<div class="form-buttons"><button class="btn btn-outline btn-sm" style="color:#a93226" onclick="stkReverse(${d.id})">عكس المستند</button></div>` : ''}`);
    } catch (e) { tell(e.message); }
}
async function stkReverse(id) {
    const reason = await askText('سبب عكس المستند:', '');
    if (!reason) return;
    try { await api('POST', `/api/admin/stock/docs/${id}/reverse`, { reason }); stkDoc(id); if (stkViewName === 'docs') stkDocs(); } catch (e) { stkErr(e); }
}

/* ---- Lines: item, length (slats), count — the issue, the return, the transfer ---- */
function stkLineRow(withAvail = true) {
    const items = (stkOpts && stkOpts.items) || [];
    return `<div class="inv-line">
        <div class="form-group"><label>الصنف</label><select class="ilItem" onchange="stkLineItem(this)"><option value="">— اختر —</option>
            ${items.map((i) => `<option value="${i.product_id}">${esc(stkName(i))}${i.finish ? ` — ${STK_FINISH[i.finish][0]}` : ''}</option>`).join('')}</select><span class="ilFinish"></span></div>
        <div class="form-group"><label>الطول</label><select class="ilLen" onchange="stkLineAvail(this)" disabled><option value="">—</option></select></div>
        <div class="form-group"><label>العدد</label><input type="number" class="ilQty" min="0" step="1"></div>
        ${withAvail ? '<div class="ilAvail status-text"></div>' : ''}
        <button type="button" class="btn btn-outline btn-sm" onclick="this.closest('.inv-line').remove()" aria-label="حذف البند">×</button>
    </div>`;
}
const stkItemOf = (id) => ((stkOpts && stkOpts.items) || []).find((i) => i.product_id === Number(id));
const stkFormWh = () => Number(($id('ifWh') || {}).value);
function stkLineItem(sel) {
    const row = sel.closest('.inv-line');
    const it = stkItemOf(sel.value);
    const len = row.querySelector('.ilLen');
    const tag = row.querySelector('.ilFinish');
    if (tag) tag.innerHTML = stkFinish(it);
    if (!it || !it.by_length) { len.innerHTML = '<option value="">—</option>'; len.disabled = true; stkLineAvail(sel); return; }
    // The usual lengths and every length in stock here (offcuts too), the longest first
    const here = it.stock.filter((s) => s.warehouse_id === stkFormWh() && s.length_cm != null);
    const all = [...new Set([...it.lengths, ...here.map((s) => s.length_cm)])].sort((a, b) => b - a);
    const freeOf = (L) => (here.find((s) => s.length_cm === L) || { available: 0 }).available;
    len.innerHTML = all.map((L) => `<option value="${L}">${stkM(L)} (${freeOf(L)})${it.lengths.includes(L) ? '' : ' — بقايا'}</option>`).join('');
    len.disabled = false;
    stkLineAvail(sel);
}
function stkLineAvail(el) {
    const row = el.closest('.inv-line');
    const box = row.querySelector('.ilAvail');
    if (!box) return;
    const it = stkItemOf(row.querySelector('.ilItem').value);
    if (!it) { box.textContent = ''; return; }
    const L = it.by_length ? Number(row.querySelector('.ilLen').value) : null;
    const s = it.stock.find((x) => x.warehouse_id === stkFormWh() && (L ? x.length_cm === L : x.length_cm == null));
    box.textContent = `المتاح: ${s ? s.available : 0}${it.by_length ? ' قطعة' : ''}`;
}
const stkRefreshLines = () => document.querySelectorAll('#ifLines .ilItem').forEach((s) => { if (s.value) stkLineItem(s); });
function stkLines() {
    return [...document.querySelectorAll('#ifLines .inv-line')].map((r) => {
        const it = stkItemOf(r.querySelector('.ilItem').value);
        return it && { product_id: it.product_id, length_cm: it.by_length ? Number(r.querySelector('.ilLen').value) || null : null, qty: Number(r.querySelector('.ilQty').value) };
    }).filter((l) => l && l.qty > 0);
}

/* The issue from a work order (or the return to stock): exactly what the sales officer picks */
async function woStockForm(orderId, number, mode = 'issue') {
    try {
        await stkLoadOptions();
        if (!stkOpts.items.length) return tell('لم تُفعَّل أصناف في المخزون بعد — يفعّلها المدير من «المخزون ← الأصناف».');
        const ret = mode === 'return';
        stkOpen(`<h3><i class="fas fa-${ret ? 'rotate-left' : 'dolly'}"></i> ${ret ? 'إرجاع إلى المخزون' : 'صرف من المخزون'} — ${esc(number)}</h3>
            <p class="status-text">${ret ? 'ما لم يُستخدم، أو قطعة متبقية من القص بطولها (تصبح قطعة في المخزون تُصرف لبوابة صغيرة).'
                : 'اختر الصنف والطول والعدد كما يستلمها الفني — مثال: شرائح 4.20 م العدد 39، مع Starter وEnd Slot. ينقص المخزون بالعدد نفسه.'}</p>
            <div class="form-group" style="max-width:280px"><label>المستودع</label><select id="ifWh" onchange="stkRefreshLines()">${stkWhOptions(stkOpts.warehouses)}</select></div>
            ${ret ? '<div class="form-group" style="max-width:280px"><label>طول قطعة البقايا <span class="unit">(سم، إن لم تكن في القائمة)</span></label><input type="number" id="ifCustomLen" min="1" step="1" placeholder="مثال: 160"></div>' : ''}
            ${ret ? '' : `<button type="button" class="btn btn-outline btn-sm" onclick="woFillFromList(${orderId})"><i class="fas fa-list-check"></i> تعبئة من قائمة المواد</button> <span id="ifListNote" class="status-text"></span>`}
            <div id="ifLines">${stkLineRow(!ret)}</div>
            <button type="button" class="btn btn-outline btn-sm" onclick="$id('ifLines').insertAdjacentHTML('beforeend', stkLineRow(${!ret}))">+ بند</button>
            <div class="form-group"><label>ملاحظة</label><input id="ifNote" maxlength="500"></div>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="woStockSave(${orderId}, '${ret ? 'return' : 'issue'}')">${ret ? 'تسجيل الإرجاع' : 'تسجيل الصرف'}</button></div>`);
        window.stkSaveKey = stkKey();
    } catch (e) { tell(e.message); }
}
async function woStockSave(orderId, mode) {
    let lines = stkLines();
    const custom = $id('ifCustomLen') && Number($id('ifCustomLen').value);
    if (custom) lines = lines.map((l) => (stkItemOf(l.product_id).by_length ? { ...l, length_cm: custom } : l));
    if (!lines.length) return setStatus('stkSheetStatus', 'اختر الصنف واكتب العدد', 'err');
    try {
        const d = await api('POST', `/api/admin/work-orders/${orderId}/stock${mode === 'return' ? '/return' : ''}`, { warehouse_id: $id('ifWh').value, note: $id('ifNote').value, lines, idempotency_key: window.stkSaveKey });
        closeSheet('stkSheet');
        tell(`${mode === 'return' ? 'سُجّل الإرجاع' : 'سُجّل الصرف'} ${d.number}.`);
        woMaterials(orderId, null, true);
    } catch (e) { stkErr(e); }
}

/* What the work order took (the technician sees it too) */
async function woMaterials(orderId, btn, forceOpen = false) {
    const box = $id(`woStock${orderId}`);
    if (!box) return;
    if (!box.hidden && !forceOpen) { box.hidden = true; return; }
    try {
        const r = await api('GET', `/api/admin/work-orders/${orderId}/materials`);
        const p = r.plan;
        const office = typeof isTech !== 'function' || !isTech();
        const qty = (n) => (n ? esc(n) : '—');
        box.innerHTML = `<b><i class="fas fa-boxes-stacked"></i> قائمة المواد</b>
            <small class="status-text"> — ${p.frozen ? `مثبّتة (${esc(p.source || '')}) بواسطة ${esc(p.frozen_by || '')}` : `مقترحة من ${esc(p.source || '—')}، غير مثبّتة`}</small>
            ${(p.notes || []).map((n) => `<div class="status-text" style="color:#8a5a00">⚠ ${esc(n)}</div>`).join('')}
            ${r.lines.length ? `<div class="table-wrapper"><table class="stack-table stk-compare"><thead><tr><th>الصنف</th><th>الطول</th><th>المخطط</th><th>المصروف</th><th>المُرجع</th><th>الفرق</th></tr></thead><tbody>
                ${r.lines.map((l) => `<tr><td data-label="الصنف"><span class="no-i18n">${esc(stkName(l))}</span>${stkFinish(l)}</td><td data-label="الطول">${stkM(l.length_cm) || '—'}</td>
                    <td data-label="المخطط">${qty(l.planned)}</td><td data-label="المصروف"><b>${qty(l.issued)}</b></td><td data-label="المُرجع">${qty(l.returned)}</td>
                    <td data-label="الفرق" dir="ltr">${Math.abs(l.diff) < 0.00005 ? '✓' : `<b style="color:${l.diff > 0 ? '#a93226' : '#8a5a00'}">${l.diff > 0 ? '+' : ''}${esc(l.diff)}</b>`}</td></tr>`).join('')}
            </tbody></table></div>` : '<div class="status-text">لا مواد مقترحة ولا مصروفة بعد.</div>'}
            ${r.metres ? `<div class="status-text">الشرائح: تحتاجها البوابات ${esc(r.metres.needed)} م طولي، والمستخدم ${esc(r.metres.used)} م — المتبقي (بقايا لم تُرجع وهدر) <b>${esc(r.metres.left_over)}</b> م</div>` : ''}
            ${office && p.lines.length ? `<button class="btn btn-outline btn-sm" onclick="woFreezeList(${orderId})">${p.frozen ? 'إعادة التثبيت من الفاتورة' : 'تثبيت القائمة'}</button>` : ''}`;
        box.hidden = false;
    } catch (e) { tell(e.message); }
}
async function woFreezeList(orderId) {
    try { await api('POST', `/api/admin/work-orders/${orderId}/materials/freeze`, {}); woMaterials(orderId, null, true); } catch (e) { tell(e.message); }
}

/* The issue form filled from the list (what is left to issue); the sales officer changes it and confirms */
async function woFillFromList(orderId) {
    try {
        const r = await api('GET', `/api/admin/work-orders/${orderId}/materials`);
        const left = r.lines.map((l) => ({ ...l, qty: Math.max(0, Math.round((l.planned - l.used) * 10000) / 10000) })).filter((l) => l.qty > 0 && l.planned > 0);
        if (!left.length) { setStatus('ifListNote', r.lines.length ? 'صُرف كل ما في القائمة' : 'لا قائمة لهذا الأمر — اكتب المواد يدوياً', 'err'); return; }
        $id('ifLines').innerHTML = left.map(() => stkLineRow(true)).join('');
        const rows = [...document.querySelectorAll('#ifLines .inv-line')];
        left.forEach((l, i) => {
            const sel = rows[i].querySelector('.ilItem');
            sel.value = String(l.product_id);
            stkLineItem(sel);
            const len = rows[i].querySelector('.ilLen');
            if (l.length_cm) { if (![...len.options].some((o) => Number(o.value) === l.length_cm)) len.insertAdjacentHTML('beforeend', `<option value="${l.length_cm}">${stkM(l.length_cm)}</option>`); len.value = String(l.length_cm); stkLineAvail(len); }
            rows[i].querySelector('.ilQty').value = l.qty;
        });
        setStatus('ifListNote', `من ${r.plan.source || 'القائمة'} — راجع العدد ثم سجّل الصرف`, 'ok');
    } catch (e) { setStatus('ifListNote', e.message, 'err'); }
}

/* ---- Transfer between the two places ---- */
async function stkTransferForm() {
    try {
        await stkLoadOptions();
        stkOpen(`<h3><i class="fas fa-right-left"></i> تحويل بين المستودعات</h3>
            <div class="form-grid"><div class="form-group"><label>من</label><select id="ifWh" onchange="stkRefreshLines()">${stkWhOptions(stkOpts.warehouses)}</select></div>
                <div class="form-group"><label>إلى</label><select id="ifTo">${stkWhOptions(stkOpts.warehouses, stkOpts.warehouses[1] && stkOpts.warehouses[1].id)}</select></div></div>
            <div id="ifLines">${stkLineRow()}</div>
            <button type="button" class="btn btn-outline btn-sm" onclick="$id('ifLines').insertAdjacentHTML('beforeend', stkLineRow())">+ بند</button>
            <div class="form-group"><label>ملاحظة</label><input id="ifNote" maxlength="500"></div>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="stkTransferSave()">تسجيل التحويل</button></div>`);
        window.stkSaveKey = stkKey();
    } catch (e) { tell(e.message); }
}
async function stkTransferSave() {
    const lines = stkLines();
    if (!lines.length) return setStatus('stkSheetStatus', 'اختر الصنف واكتب العدد', 'err');
    try {
        const d = await api('POST', '/api/admin/stock/transfer', { from_warehouse_id: $id('ifWh').value, to_warehouse_id: $id('ifTo').value, note: $id('ifNote').value, lines, idempotency_key: window.stkSaveKey });
        closeSheet('stkSheet'); tell(`سُجّل التحويل ${d.number}.`); stkView(stkViewName);
    } catch (e) { stkErr(e); }
}

/* ---- Stocktakes (also the opening balance) ---- */
async function stkStocktakes() {
    try {
        const r = await api('GET', '/api/admin/stock/stocktakes');
        $id('stkStBody').innerHTML = r.stocktakes.map((s) => `<tr><td data-label="الرقم"><strong>${esc(s.number)}</strong></td><td data-label="المكان">${esc(s.warehouse)}</td>
            <td data-label="الحالة"><span class="pill ${s.status === 'approved' ? 'ok' : s.status === 'counting' ? 'warn' : ''}">${s.status === 'approved' ? 'معتمد' : s.status === 'counting' ? 'قيد العد' : 'ملغى'}</span></td>
            <td data-label="التاريخ"><small>${esc(s.created_at)}</small></td><td data-label=""><button class="btn btn-outline btn-sm" onclick="stkStocktake(${s.id})">فتح</button></td></tr>`).join('')
            || '<tr><td colspan="5">لا جرد بعد. الجرد الأول هو الرصيد الافتتاحي: عُدّ القطع لكل طول واعتمده.</td></tr>';
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}
async function stkNewStocktake() {
    try {
        await stkLoadOptions();
        stkOpen(`<h3><i class="fas fa-clipboard-check"></i> جرد جديد</h3>
            <p class="status-text">يُثبَّت الرصيد الدفتري لحظة البدء؛ ما يُصرف أو يُستلم أثناء العد لا يضيع. عند الاعتماد تُسجَّل الفروق فقط.</p>
            <div class="form-group" style="max-width:280px"><label>المستودع</label><select id="stWh">${stkWhOptions(stkOpts.warehouses)}</select></div>
            <p class="status-text">الأصناف المفعّلة كلها تدخل الجرد بأطوالها القياسية.</p>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="stkOpenStocktake()">بدء الجرد</button></div>`);
    } catch (e) { tell(e.message); }
}
async function stkOpenStocktake() {
    try { const s = await api('POST', '/api/admin/stock/stocktakes', { warehouse_id: $id('stWh').value, product_ids: stkOpts.items.map((i) => i.product_id) }); stkStocktake(s.id); stkStocktakes(); } catch (e) { stkErr(e); }
}
async function stkStocktake(id) {
    try {
        const s = await api('GET', `/api/admin/stock/stocktakes/${id}`);
        const counting = s.status === 'counting';
        stkOpen(`<h3><i class="fas fa-clipboard-check"></i> ${esc(s.number)} — ${esc(s.warehouse)}</h3>
            <p class="status-text">المعدود ${s.counted} من ${s.lines.length} — فروق ${s.differences}</p>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>الصنف</th><th>الطول</th><th>الدفتري</th><th>المعدود</th><th>الفرق</th></tr></thead><tbody>
            ${s.lines.map((l) => `<tr><td data-label="الصنف" class="no-i18n">${esc(stkName(l))}</td><td data-label="الطول">${stkM(l.length_cm) || '—'}</td><td data-label="الدفتري">${esc(l.book_qty)}</td>
                <td data-label="المعدود">${counting ? `<input type="number" min="0" step="any" style="width:90px" value="${l.counted_qty ?? ''}" aria-label="العدد" onchange="stkCount(${s.id}, ${l.product_id}, ${l.length_cm ?? 'null'}, this.value)">` : esc(l.counted_qty ?? '—')}</td>
                <td data-label="الفرق" dir="ltr">${l.diff == null ? '—' : `<b>${l.diff > 0 ? '+' : ''}${esc(l.diff)}</b>`}</td></tr>`).join('')}</tbody></table></div>
            ${counting ? `<div class="inv-line" style="grid-template-columns:2fr 1fr 1fr auto"><div class="form-group"><label>قطعة غير موجودة في القائمة (بقايا)</label><select id="stxItem">${(stkOpts ? stkOpts.items : []).filter((i) => i.by_length).map((i) => `<option value="${i.product_id}">${esc(stkName(i))}</option>`).join('')}</select></div>
                <div class="form-group"><label>الطول (سم)</label><input type="number" id="stxLen" min="1"></div><div class="form-group"><label>العدد</label><input type="number" id="stxQty" min="0"></div>
                <button class="btn btn-outline btn-sm" onclick="stkCount(${s.id}, Number($id('stxItem').value), Number($id('stxLen').value), $id('stxQty').value, true)">إضافة</button></div>
            <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="stkStAction(${s.id}, 'approve')">اعتماد الجرد</button>
                <button class="btn btn-outline btn-sm" style="color:#a93226" onclick="stkStAction(${s.id}, 'cancel')">إلغاء الجرد</button></div>` : ''}`);
    } catch (e) { tell(e.message); }
}
async function stkCount(id, productId, length, value, reload = false) {
    if (value === '' || value == null) return;
    try { await api('POST', `/api/admin/stock/stocktakes/${id}/count`, { product_id: productId, length_cm: length, counted_qty: Number(value) }); setStatus('stkSheetStatus', 'حُفظ العدد', 'ok'); if (reload) stkStocktake(id); } catch (e) { stkErr(e); }
}
async function stkStAction(id, action) {
    try { await api('POST', `/api/admin/stock/stocktakes/${id}/${action}`, {}); stkStocktake(id); stkStocktakes(); } catch (e) { stkErr(e); }
}

/* ---- Items: which products are followed, by length or by unit, the usual lengths, the reorder level ---- */
async function stkMatSettings(items) {
    const box = $id('stkMatSettings');
    if (!box) return;
    try {
        const st = await api('GET', '/api/admin/stock/materials-settings');
        const tracked = items.filter((it) => it.tracked && !it.by_length);
        const has = (id) => (st.per_gate.find((g) => g.product_id === id) || {}).qty || '';
        const dis = stkManager() ? '' : 'disabled';
        box.innerHTML = `<h4 style="margin:6px 0"><i class="fas fa-list-check"></i> قاعدة قائمة المواد لكل بوابة</h4>
            <p class="status-text">عدد الشرائح = (الارتفاع + الإضافة) ÷ ارتفاع الشريحة، مقرّباً للأعلى؛ والقص = العرض + إضافة العرض، من أقصر طول قياسي يكفي.</p>
            <div class="form-grid">
                <div class="form-group"><label>ارتفاع الشريحة (سم)</label><input type="number" id="msPitch" step="any" value="${esc(st.slat_pitch_cm)}" ${dis}></div>
                <div class="form-group"><label>إضافة الارتفاع (سم)</label><input type="number" id="msH" value="${esc(st.height_add_cm)}" ${dis}></div>
                <div class="form-group"><label>إضافة العرض للقص (سم)</label><input type="number" id="msW" value="${esc(st.width_add_cm)}" ${dis}></div></div>
            <p class="status-text">مع كل بوابة (مثل Starter وEnd Slot):</p>
            <div class="chips">${tracked.map((it) => `<label class="status-text" style="display:inline-flex;gap:4px;align-items:center;margin:2px 8px 2px 0"><span class="no-i18n">${esc(stkName(it.product))}</span>
                <input type="number" min="0" step="any" class="msPer" data-id="${it.product.id}" value="${has(it.product.id)}" style="width:60px" ${dis} aria-label="العدد لكل بوابة"></label>`).join('') || '<span class="status-text">فعّل Starter وEnd Slot في الجدول أدناه أولاً.</span>'}</div>
            ${stkManager() ? '<div class="form-buttons" style="justify-content:flex-start"><button class="btn btn-outline btn-sm" onclick="stkSaveMat()">حفظ القاعدة</button></div>' : ''}`;
    } catch (e) { box.innerHTML = ''; }
}
async function stkSaveMat() {
    try {
        await api('PUT', '/api/admin/stock/materials-settings', { slat_pitch_cm: Number($id('msPitch').value), height_add_cm: Number($id('msH').value), width_add_cm: Number($id('msW').value),
            per_gate: [...document.querySelectorAll('.msPer')].map((x) => ({ product_id: Number(x.dataset.id), qty: Number(x.value) })).filter((x) => x.qty > 0) });
        setStatus('stkStatus', 'حُفظت القاعدة', 'ok');
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}
async function stkItems() {
    try {
        const r = await api('GET', '/api/admin/stock/items');
        stkMatSettings(r.items);
        const wh = r.warehouses;
        $id('stkItemsBody').innerHTML = r.items.map((it) => `<tr class="${it.tracked ? '' : 'muted-row'}">
            <td data-label="الصنف"><strong class="no-i18n">${esc(stkName(it.product))}</strong></td>
            <td data-label="مُفعّل"><input type="checkbox" class="itTracked" ${it.tracked ? 'checked' : ''} ${stkManager() ? '' : 'disabled'} aria-label="مُفعّل في المخزون"></td>
            <td data-label="بالطول"><input type="checkbox" class="itByLen" ${it.by_length ? 'checked' : ''} ${stkManager() ? '' : 'disabled'} aria-label="بالطول"></td>
            <td data-label="الأطوال القياسية (سم)"><input class="itLens" dir="ltr" value="${esc(it.lengths.join(', '))}" ${stkManager() ? '' : 'disabled'} style="width:170px" aria-label="الأطوال القياسية"></td>
            ${wh.map((w) => `<td data-label="حد الطلب — ${esc(w.name)}"><input type="number" min="0" class="itRe" data-wh="${w.id}" value="${it.reorder[w.id] ?? ''}" ${stkManager() ? '' : 'disabled'} style="width:80px" aria-label="حد إعادة الطلب"></td>`).join('')}
            <td data-label="">${stkManager() ? `<button class="btn btn-outline btn-sm" onclick="stkSaveItem(${it.product.id}, this)">حفظ</button>` : ''}</td></tr>`).join('');
        $id('stkItemsHead').innerHTML = `<tr><th>الصنف</th><th>مُفعّل</th><th>بالطول</th><th>الأطوال القياسية (سم)</th>${wh.map((w) => `<th>حد الطلب — ${esc(w.name)}</th>`).join('')}<th></th></tr>`;
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}
async function stkSaveItem(id, btn) {
    const row = btn.closest('tr');
    const reorder = {};
    row.querySelectorAll('.itRe').forEach((x) => { if (x.value) reorder[x.dataset.wh] = Number(x.value); });
    try {
        await api('PUT', `/api/admin/stock/items/${id}`, { tracked: row.querySelector('.itTracked').checked, by_length: row.querySelector('.itByLen').checked,
            lengths: row.querySelector('.itLens').value.split(/[,\s،]+/).map(Number).filter((x) => x > 0), reorder });
        setStatus('stkStatus', 'حُفظ الصنف', 'ok'); stkItems();
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}

/* ---- Customer returns awaiting inspection (credit notes) ---- */
async function stkReturns() {
    try {
        const [r] = await Promise.all([api('GET', '/api/admin/stock/returns'), stkLoadOptions()]);
        $id('stkRetBody').innerHTML = r.returns.map((x) => `<tr><td data-label="الإشعار"><strong>${esc(x.number)}</strong> <small>${esc(x.issue_date)}</small></td>
            <td data-label="البند" class="no-i18n">${esc(x.name)}</td><td data-label="الكمية">${esc(x.quantity)} ${esc(x.unit || '')}</td>
            <td data-label=""><button class="btn btn-outline btn-sm" onclick="stkReturnForm(${x.credit_note_id}, ${x.index}, ${x.quantity})">فحص واستلام</button></td></tr>`).join('') || '<tr><td colspan="4">لا مرتجعات بانتظار الفحص.</td></tr>';
    } catch (e) { setStatus('stkStatus', e.message, 'err'); }
}
function stkReturnForm(cn, index, qty) {
    stkOpen(`<h3><i class="fas fa-box-open"></i> فحص مرتجع</h3>
        <p class="status-text">الكمية المقبولة تدخل المخزون مرة واحدة؛ الباقي (التالف) لا يدخل. صفر = لم يُقبل شيء.</p>
        <div class="form-grid"><div class="form-group"><label>الصنف في المخزون</label><select id="rtItem">${stkOpts.items.map((i) => `<option value="${i.product_id}">${esc(stkName(i))}</option>`).join('')}</select></div>
            <div class="form-group"><label>المستودع</label><select id="rtWh">${stkWhOptions(stkOpts.warehouses)}</select></div>
            <div class="form-group"><label>الطول (سم) <span class="unit">للشرائح</span></label><input type="number" id="rtLen" min="1"></div>
            <div class="form-group"><label>المقبول (من ${esc(qty)})</label><input type="number" id="rtQty" min="0" max="${qty}" step="any" value="${qty}"></div></div>
        <div class="form-buttons"><button class="btn btn-primary btn-sm" onclick="stkReturnSave(${cn}, ${index})">تسجيل</button></div>`);
}
async function stkReturnSave(cn, index) {
    try {
        await api('POST', '/api/admin/stock/returns', { credit_note_id: cn, index, product_id: $id('rtItem').value, warehouse_id: $id('rtWh').value, length_cm: Number($id('rtLen').value) || null, qty: Number($id('rtQty').value) });
        closeSheet('stkSheet'); stkReturns();
    } catch (e) { stkErr(e); }
}

let stkTimer = null;
function stkSearchSoon() { clearTimeout(stkTimer); stkTimer = setTimeout(stkBalances, 250); }

const switchTabBeforeInventory = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeInventory(tabId);
    if (!(online && tabId === 'inventory')) return;
    // Whoever only issues from the work orders: the balances alone
    document.querySelectorAll('#stkViews .chip, .inv-full').forEach((c) => { c.hidden = !stkFull() && c.dataset.view !== 'balances'; });
    $id('stkViews').hidden = !stkFull();
    stkView(stkFull() ? stkViewName : 'balances');
};
