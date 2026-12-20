/* =============================================================
   «عرض سعر جديد» by an employee. The section is chosen first:
   - a roller shutter gate, an overhead gate or a gate motor: the same
     choices as the customer calculator, priced by the server with the
     installation and delivery of the customer's wilayah;
   - a part from the product list (price from the list) or a free line.
   A discount per line / gate and on the total (amount or %), live totals
   from the server (the same calculation that is saved), and the
   employee's discount limit. Uses api(), $id(), esc(), setStatus(),
   canSee(), closeSheet(), openQuotePdf(), loadQuotes().
   ============================================================= */

let qbCatalog = null;
let qbLines = [];
let qbCustomer = null;   // a customer record chosen (from the profile or the suggestions)
let qbEditing = null;    // the quote whose lines are being changed
let qbInvoice = null;    // the issued invoice whose lines are being changed (its payments stay)
let qbAnchor = null;     // an invoice opened for editing: its amount before tax, matched on the first preview
let qbRebuiltMissing = []; // choices of a calculator's quote no longer in the catalog (the employee picks them)
let qbTimer = null;
let qbLastPreview = null;
let qbCostOnly = false;  // «حاسبة التكلفة والربح»: no customer, nothing saved

const QB_UNITS = { meter: 'متر', piece: 'قطعة', m2: 'متر مربع', set: 'طقم', kg: 'كجم', service: 'خدمة' };
const QB_CATS = { slat: 'الشرائح', accessory: 'الإكسسوارات', machine: 'المكائن' };
const qbMoney = (n) => Number(n || 0).toFixed(3);
const QB_CALCS = { rolling_shutter: 'بوابة رول شتر', overhead: 'بوابة أوفرهيد', motors: 'مكينة بوابة' };
const QB_ICONS = { rolling_shutter: 'fa-warehouse', overhead: 'fa-door-closed', motors: 'fa-cogs' };

async function openQuoteBuilder({ customer = null, quote = null, costOnly = false, invoice = null, copy = false } = {}) {
    let freeCosts = [];
    try {
        qbCatalog = await api('GET', '/api/admin/quotes/catalog');
        // The costs typed with its free lines (kept apart from the quote: never on its page or PDF)
        if (quote && !invoice) freeCosts = (await api('GET', `/api/admin/quotes/${quote.id}/free-costs`).catch(() => ({ costs: [] }))).costs || [];
    } catch (err) { return alert(err.message); }
    let freeIdx = 0;
    const costOf = (i) => {
        // By its place among the free lines (two lines of the same name and price keep their own cost), else by name
        const at = freeCosts.find((c) => c.idx === freeIdx && c.name === String(i.name || ''));
        freeIdx += 1;
        if (at) return at.unit_cost;
        const same = freeCosts.filter((c) => c.name === String(i.name || ''));
        const hit = same.length > 1 ? same.find((c) => Math.abs(c.unit_price - Number(i.unit_price)) < 0.0005) || same[0] : same[0];
        return hit ? hit.unit_cost : '';
    };
    qbInvoice = invoice;
    qbRebuiltMissing = [];
    // An invoice is opened like a quote: its gates can be re-sized, its other lines keep the invoiced price
    if (invoice) quote = { ...invoice, ref: invoice.number, details: invoice.details || {}, items: invoice.items || [] };
    qbEditing = quote;
    qbCustomer = customer;
    qbCostOnly = costOnly && qbCatalog.sees_cost;
    $id('qbTitle').textContent = qbCostOnly ? 'حاسبة التكلفة والربح' : invoice ? `تعديل الفاتورة ${invoice.number}` : copy ? `عرض جديد — نسخة من ${quote.ref}` : quote ? `تعديل بنود العرض ${quote.ref}` : 'عرض سعر جديد';
    qbApplyMode();
    $id('qbExtraCost').value = '';
    const fixed = quote || customer;
    $id('qbCustFields').hidden = Boolean(fixed);
    $id('qbCustFixed').hidden = !fixed;
    $id('qbCustFixed').textContent = quote ? `${quote.customer_name} — +${quote.customer_phone}${quote.customer_city ? ' — ' + quote.customer_city : ''}`
        : customer ? `${customer.name || ''} — +${customer.phone}${customer.city ? ' — ' + customer.city : ''}` : '';
    for (const id of ['qbPhone', 'qbName', 'qbCity', 'qbNotes', 'qbDiscValue']) $id(id).value = '';
    $id('qbDiscType').value = '';
    qbDiscTypeChanged();
    $id('qbValidity').value = qbCatalog.validity_days;
    $id('qbValidity').disabled = Boolean(quote);
    if (quote) {
        const d = quote.details || {};
        const groups = Array.isArray(d.calc_groups) ? d.calc_groups : [];
        const seen = new Set();
        qbLines = [];
        // A customer calculator's quote / invoice: its lines all belong to one gate (slats, color, accessories,
        // installation, delivery, gift) — reopened as that gate's card when its choices are still in the catalog
        const rebuilt = !groups.length ? qbFromCalculator(d, quote.items) : null;
        const fromCalc = rebuilt && rebuilt.line;
        qbRebuiltMissing = rebuilt ? rebuilt.missing : [];
        if (fromCalc) qbLines.push({ ...fromCalc, params: qbScreenParams(fromCalc.calc, fromCalc.params), price_level: 'from', disc_type: '', disc_value: '' });
        // Its lines all belong to that gate; anything else on it (a line added by hand) stays a line
        const own = new Set(['slats', 'accessories', 'motor', 'installation', 'delivery', 'gate', 'kit', 'parts']);
        for (const i of fromCalc ? quote.items.filter((x) => !x.gift && !own.has(x.part)) : quote.items) {
            if (i.group !== undefined && groups[i.group]) {
                if (seen.has(i.group)) continue;
                seen.add(i.group);
                const g = groups[i.group];
                qbLines.push({ calc: g.calc, params: qbScreenParams(g.calc, g.params || {}), price_level: g.price_level || 'from',
                    disc_type: g.discount ? g.discount.type : '', disc_value: g.discount ? g.discount.value : '',
                    item_discounts: structuredClone(g.item_discounts || {}), item_notes: structuredClone(g.item_notes || {}) });
                continue;
            }
            qbLines.push({
                product_id: i.product_id || '', name: i.name, type: i.type || '', unit: i.unit, quantity: i.quantity,
                unit_price: i.unit_price, disc_type: i.discount ? i.discount.type : '', disc_value: i.discount ? i.discount.value : '',
                description: i.description || '', catalog: Boolean(i.product_id) && !invoice, part: i.part || '',
                ...(!invoice && !i.product_id && i.part !== 'service' ? { unit_cost: costOf(i) } : {}),
                ...(i.work_order_id ? { work_order_id: i.work_order_id } : {}),
                // On an invoice the line keeps what was invoiced (not today's list price)
                // (its product kept as cost_product_id: the minimum margin still counts its cost)
                ...(invoice ? { product_id: '', ...(i.product_id ? { cost_product_id: i.product_id } : {}), unit_price: i.gross != null && i.quantity ? Math.round((i.gross / i.quantity) * 1000) / 1000 : i.unit_price } : {})
            });
        }
        if (d.quote_discount) { $id('qbDiscType').value = d.quote_discount.type; $id('qbDiscValue').value = d.quote_discount.value; qbDiscTypeChanged(); }
        // An invoice opens at its own amount: whatever is above it on the first pricing (a promotion that has ended,
        // today's prices, the «المبلغ النهائي» agreed at issue) becomes a discount on the total — see qbPreview
        // (only when the gate was rebuilt as it was: with a choice to pick again, the employee sets the price)
        qbAnchor = invoice && !qbRebuiltMissing.length ? invoice.subtotal : null;
        $id('qbNotes').value = quote.notes || '';
    } else {
        qbLines = [];
    }
    // «نسخ العرض» (3.89.0): the same lines as a NEW quote — the customer and the validity can be changed; the original stays as it is
    if (copy && quote) {
        qbEditing = null;
        qbAnchor = null;
        $id('qbCustFields').hidden = false;
        $id('qbCustFixed').hidden = true;
        $id('qbPhone').value = String(quote.customer_phone || '');
        $id('qbName').value = quote.customer_name || '';
        $id('qbCity').value = quote.customer_city || '';
        $id('qbValidity').disabled = false;
    }
    if (invoice) qbApplyMode(); // the note names what could not be matched
    qbFillRegions(quote ? (quote.details || {}).region_id : null,
        quote ? ((quote.details || {}).region || quote.customer_city) : (customer && customer.city));
    qbFillAddButtons();
    // The manager's promotion is applied by itself to the gates / motors it covers
    const pr = qbCatalog.promotion;
    $id('qbPromo').hidden = !pr;
    if (pr) {
        const notes = [];
        if (pr.percent) notes.push(`🎉 ${pr.label}: خصم ${pr.percent}% يُطبَّق تلقائياً على ${pr.applies_to.map((a) => a.name + (a.parts ? ` (${a.parts.join(' و')} فقط)` : '')).join('، ')}${pr.until ? ` حتى ${pr.until}` : ''}`);
        if (pr.gift) notes.push(`🎁 هدية مع كل بوابة: ${pr.gift.name} (${Number(pr.gift.price).toFixed(3)} ر.ع، تُخصم 100%) في ${pr.gift.applies_to.map((a) => a.name).join('، ')}`);
        $id('qbPromo').textContent = notes.join(' — ') + ' — لا يُحسب من حد خصمك.';
    }
    renderQbLines();
    setStatus('qbStatus', '');
    qbApplyMode();
    $id('qbSheet').hidden = false;
    qbPreview();
}

/* A saved gate / motor (as the server keeps it) → the screen's form: one accessory per group, parts by id */
/* A quote saved by a customer calculator (or the assistant) keeps its choices by name (type, thickness, color,
   accessories, motor…). Reopen it as the gate / motor card, as when it was made: each choice found in today's
   catalog is selected; one that is not (renamed or removed since) starts at the first of its list, like a new gate,
   and is named in `missing` so the employee checks it. null: not a calculator's quote. */
function qbFromCalculator(d, items = []) {
    const c = qbCatalog.calculators;
    const same = (a, b) => String(a || '').trim() === String(b || '').trim();
    const parts = new Set(items.map((i) => i.part).filter(Boolean));
    const missing = [];
    const kind = d.shutter_type || parts.has('slats') ? 'rolling_shutter'
        : d.calculator === 'overhead' || d.gate_type || parts.has('gate') ? 'overhead'
            : d.calculator === 'motors' || parts.has('kit') ? 'motors' : null;
    if (!kind || !c[kind]) return null;
    if (kind === 'rolling_shutter') {
        const types = c.rolling_shutter.shutter_types;
        if (!types.length) return null;
        let t = types.find((x) => same(x.name, d.shutter_type));
        if (!t) { t = types[0]; missing.push(`نوع البوابة${d.shutter_type ? ` (كان: ${d.shutter_type})` : ''}`); }
        let v = t.variants.find((x) => same(x.label, d.variant)) || (t.variants.length === 1 ? t.variants[0] : null);
        if (!v) { v = t.variants[0]; missing.push(`السماكة${d.variant ? ` (كانت: ${d.variant})` : ''}`); }
        let color = d.color ? v.colors.find((x) => same(x.name, d.color)) : null;
        if (!color && v.colors.length) { color = v.colors[0]; if (d.color || !d.shutter_type) missing.push(`اللون${d.color ? ` (كان: ${d.color})` : ''}`); }
        const acc = Array.isArray(d.accessories) ? d.accessories : [];
        const option_ids = c.rolling_shutter.accessory_groups.map((g) => {
            const a = acc.find((x) => same(x.group, g.name));
            const o = a && g.options.find((x) => same(x.label, a.option));
            if (o) return o.id;
            if (a || !d.shutter_type) missing.push(`${g.name}${a ? ` (كان: ${a.option})` : ''}`);
            return g.allow_none && !a ? '' : g.options[0].id;
        });
        if (!(Number(d.width_cm) > 0 && Number(d.height_cm) > 0)) missing.push('العرض والارتفاع');
        return { line: { calc: kind, params: { shutter_type_id: t.id, variant_id: v.id, color_id: color ? color.id : '',
            width_cm: Number(d.width_cm) || '', height_cm: Number(d.height_cm) || '', count: Number(d.count) || 1, option_ids } }, missing };
    }
    if (kind === 'overhead') {
        const oh = c.overhead;
        if (!oh.gate_types.length || !oh.motors.length) return null;
        let t = oh.gate_types.find((x) => same(x.name, d.gate_type));
        if (!t) { t = oh.gate_types[0]; missing.push(`نوع البوابة${d.gate_type ? ` (كان: ${d.gate_type})` : ''}`); }
        let h = t.heights.find((x) => Number(x.height_cm) === Number(d.height_cm));
        if (!h) { h = t.heights[0]; missing.push('الارتفاع'); }
        let w = h.widths.find((x) => Number(x) === Number(d.width_cm));
        if (w === undefined) { w = h.widths[0]; missing.push('العرض'); }
        let m = oh.motors.find((x) => same(x.name, d.motor));
        if (!m) { m = oh.motors[0]; missing.push(`المحرك${d.motor ? ` (كان: ${d.motor})` : ''}`); }
        return { line: { calc: kind, params: { gate_type: t.name, height_cm: h.height_cm, width_cm: w, motor_id: m.id } }, missing };
    }
    const secs = c.motors.sections;
    if (!secs.length) return null;
    let s = secs.find((x) => x.id === Number(d.section_id) || same(x.name, d.section_label));
    if (!s) { s = secs[0]; missing.push(`نوع البوابة${d.section_label ? ` (كان: ${d.section_label})` : ''}`); }
    let kit = d.kit ? s.kits.find((x) => same(x.name, d.kit)) : null;
    if (d.kit && !kit) { kit = s.kits[0] || null; missing.push(`الطقم (كان: ${d.kit})`); }
    const partsQty = {};
    for (const txt of Array.isArray(d.parts) ? d.parts : []) {
        const m = String(txt).match(/^(.*) × (\d+)$/);
        const p = m && s.parts.find((x) => same(x.name, m[1]));
        if (p) partsQty[p.id] = Number(m[2]); else missing.push(`قطعة (كانت: ${txt})`);
    }
    return { line: { calc: 'motors', params: { section_id: s.id, kit_id: kit ? kit.id : '', kit_count: Number(d.kit_count) || 1, parts: partsQty,
        installation: !/بدون تركيب/.test(String(d.fees_note || '')) } }, missing };
}

function qbScreenParams(calc, saved) {
    const p = structuredClone(saved);
    if (calc === 'rolling_shutter') {
        const ids = (p.option_ids || []).map(String);
        p.option_ids = qbCatalog.calculators.rolling_shutter.accessory_groups.map((g) => {
            const o = g.options.find((x) => ids.includes(String(x.id)));
            return o ? o.id : '';
        });
        p.color_id = p.color_id || '';
    }
    if (calc === 'motors') {
        p.parts = Object.fromEntries((Array.isArray(p.parts) ? p.parts : []).map((x) => [x.id, x.qty]));
        p.kit_id = p.kit_id || '';
        p.installation = p.installation !== false;
    }
    return p;
}

/* The cost calculator hides what only a quote needs (the customer, validity, notes, saving) */
function qbApplyMode() {
    document.querySelectorAll('#qbSheet .qb-quote-only').forEach((el) => { el.hidden = qbCostOnly; });
    $id('qbCostIntro').hidden = !qbCostOnly;
    $id('qbSave').hidden = qbCostOnly;
    $id('qbSave').textContent = qbInvoice ? 'حفظ تعديل الفاتورة' : 'حفظ العرض';
    $id('qbInvoiceNote').hidden = !qbInvoice;
    if (qbInvoice) {
        $id('qbInvoiceNote').innerHTML = `<b>تعديل فاتورة صادرة.</b> رقمها وتاريخها ودفعاتها تبقى كما هي${qbInvoice.paid > 0.004 ? ` — المدفوع <b>${qbMoney(qbInvoice.paid)}</b> ر.ع` : ''}.
            الإجمالي الحالي <b>${qbMoney(qbInvoice.total)}</b> ر.ع، والجديد يظهر أسفل الصفحة.
            <br>غيّر المقاس أو الخيارات في بطاقة البوابة، أو احذف بنداً، أو أضف بنداً. البوابات تُسعَّر بأسعار اليوم؛ البنود الأخرى تبقى بسعر الفاتورة.
            ${qbRebuiltMissing.length ? `<br><b style="color:#a93226">⚠️ اختر من القوائم:</b> ${qbRebuiltMissing.map(esc).join('، ')} — لم تُطابَق مع الإعدادات الحالية، فبدأت بأول خيار. ثم راجع الإجمالي.` : ''}
            ${qbInvoice.adjustment > 0.004 ? `<br>⚠️ هذه الفاتورة صدرت بمبلغ نهائي متفق عليه (${qbMoney(qbInvoice.subtotal)} قبل الضريبة) — راجع الإجمالي الجديد وعدّل الخصم أو مستوى السعر ليطابق الاتفاق.` : ''}`;
    }
    const v = $id('qbValidity').closest('.form-group');
    if (v) v.hidden = qbCostOnly || Boolean(qbInvoice);
    $id('qbNotes').closest('.form-group').hidden = qbCostOnly || Boolean(qbInvoice); // an invoice's notes are edited from its own window
    $id('qbToQuote').hidden = !qbCostOnly;
    $id('qbCostBox').hidden = !qbCatalog.sees_cost;
    if (qbCostOnly) { $id('qbCustFields').hidden = true; $id('qbCustFixed').hidden = true; }
}

/* From the cost calculator to a quote with the same gates: only the customer is left to fill in */
function qbConvertToQuote() {
    qbCostOnly = false;
    $id('qbTitle').textContent = 'عرض سعر جديد';
    $id('qbCustFields').hidden = Boolean(qbCustomer);
    $id('qbCustFixed').hidden = !qbCustomer;
    qbApplyMode();
    $id('qbPhone').focus();
}

const qbBlankLine = (catalog) => ({ product_id: '', name: '', type: '', unit: 'piece', quantity: 1, unit_price: '', disc_type: '', disc_value: '', catalog });

/* The wilayah list (as in the customer calculators); a customer's city picks it when the name matches */
function qbFillRegions(regionId, city) {
    const sel = $id('qbRegion');
    sel.innerHTML = '<option value="">— اختر الولاية —</option>' + (qbCatalog.locations || []).map((g) =>
        `<optgroup label="${esc(g.name)}">${g.wilayat.map((w) => `<option value="${w.id}">${esc(w.name)}</option>`).join('')}</optgroup>`).join('');
    let id = regionId || '';
    if (!id && city) {
        const c = String(city).trim();
        for (const g of qbCatalog.locations || []) for (const w of g.wilayat) if (w.name === c || c.includes(w.name)) id = id || w.id;
    }
    sel.value = id ? String(id) : '';
}

/* One add button per section; a calculator with nothing set up yet is left out */
function qbFillAddButtons() {
    const c = qbCatalog.calculators || {};
    const has = {
        rolling_shutter: c.rolling_shutter && c.rolling_shutter.shutter_types.length,
        overhead: c.overhead && c.overhead.gate_types.length && c.overhead.motors.length,
        motors: c.motors && c.motors.sections.length
    };
    $id('qbAdd').innerHTML = Object.entries(QB_CALCS).filter(([k]) => has[k]).map(([k, label]) =>
        `<button type="button" class="btn btn-outline btn-sm" onclick="qbAddCalc('${k}')"><i class="fas ${QB_ICONS[k]}"></i> ${label}</button>`).join('')
        + (qbCatalog.products.length ? `<button type="button" class="btn btn-outline btn-sm" onclick="qbAddLine(true)"><i class="fas fa-puzzle-piece"></i> قطعة من المنتجات</button>` : '')
        + `<button type="button" class="btn btn-outline btn-sm" onclick="qbAddService()"><i class="fas fa-screwdriver-wrench"></i> خدمة</button>`
        + `<button type="button" class="btn btn-outline btn-sm" onclick="qbAddLine(false)"><i class="fas fa-pen"></i> بند حر</button>`;
}

/* A service (خدمة): a line with its own description and price; its commission is the technician's who does the work */
function qbAddService() {
    qbLines.push({ ...qbBlankLine(false), name: 'خدمة', unit: 'service', part: 'service', description: '' });
    renderQbLines();
    qbSchedule();
    const rows = $id('qbLines').querySelectorAll('.qb-line');
    const last = rows[rows.length - 1];
    if (last) last.querySelector('[data-k="description"]').focus();
}

function qbAddLine(catalog) { qbLines.push(qbBlankLine(catalog)); renderQbLines(); qbSchedule(); }
function qbRemoveLine(i) { qbLines.splice(i, 1); renderQbLines(); qbSchedule(); }

/* A new gate / motor with the first choices filled in, as the customer calculators start */
function qbAddCalc(calc) {
    const c = qbCatalog.calculators;
    let params = {};
    if (calc === 'rolling_shutter') {
        const t = c.rolling_shutter.shutter_types[0];
        const v = t.variants[0];
        params = { shutter_type_id: t.id, variant_id: v.id, color_id: v.colors[0] ? v.colors[0].id : '', width_cm: '', height_cm: '', count: 1,
            option_ids: c.rolling_shutter.accessory_groups.map((g) => (g.allow_none ? '' : g.options[0].id)) };
    } else if (calc === 'overhead') {
        const t = c.overhead.gate_types[0];
        params = { gate_type: t.name, height_cm: t.heights[0].height_cm, width_cm: t.heights[0].widths[0], motor_id: c.overhead.motors[0].id };
    } else {
        const sec = c.motors.sections[0];
        params = { section_id: sec.id, kit_id: sec.kits[0] ? sec.kits[0].id : '', kit_count: 1, parts: {}, installation: true };
    }
    qbLines.push({ calc, params, price_level: 'from', disc_type: '', disc_value: '' });
    renderQbLines();
    qbSchedule();
}

const qbOpts = (list, value, label = (x) => x.name, id = (x) => x.id) =>
    list.map((x) => `<option value="${esc(id(x))}" ${String(id(x)) === String(value) ? 'selected' : ''}>${esc(label(x))}</option>`).join('');
const qbField = (label, html, cls = '') => `<div class="${cls}"><label>${label}</label>${html}</div>`;

/* The choices of one gate / motor, like the customer calculator */
function qbCalcFields(l) {
    const c = qbCatalog.calculators;
    const p = l.params;
    if (l.calc === 'rolling_shutter') {
        const types = c.rolling_shutter.shutter_types;
        const t = types.find((x) => String(x.id) === String(p.shutter_type_id)) || types[0];
        const v = t.variants.find((x) => String(x.id) === String(p.variant_id)) || t.variants[0];
        return qbField('نوع البوابة', `<select data-p="shutter_type_id">${qbOpts(types, t.id)}</select>`)
            + qbField('السماكة', `<select data-p="variant_id">${qbOpts(t.variants, v.id, (x) => x.label)}</select>`)
            + (v.colors.length ? qbField('اللون', `<select data-p="color_id">${qbOpts(v.colors, p.color_id)}</select>`) : '')
            + qbField('العرض (سم)', `<input type="number" data-p="width_cm" min="1" step="1" value="${esc(p.width_cm)}">`)
            + qbField('الارتفاع (سم)', `<input type="number" data-p="height_cm" min="1" step="1" value="${esc(p.height_cm)}">`)
            + qbField('العدد', `<input type="number" data-p="count" min="1" max="50" step="1" value="${esc(p.count)}">`)
            + c.rolling_shutter.accessory_groups.map((g, gi) => qbField(esc(g.name), `<select data-acc="${gi}">
                ${g.allow_none ? `<option value="">${esc(g.none_label || 'بدون')}</option>` : ''}
                ${qbOpts(g.options, p.option_ids[gi], (o) => `${o.label} (${qbMoney(o.unit_price)})`)}</select>`)).join('');
    }
    if (l.calc === 'overhead') {
        const types = c.overhead.gate_types;
        const t = types.find((x) => x.name === p.gate_type) || types[0];
        const h = t.heights.find((x) => String(x.height_cm) === String(p.height_cm)) || t.heights[0];
        return qbField('نوع البوابة', `<select data-p="gate_type">${qbOpts(types, t.name, (x) => x.name, (x) => x.name)}</select>`)
            + qbField('الارتفاع (سم)', `<select data-p="height_cm">${qbOpts(t.heights, h.height_cm, (x) => x.height_cm, (x) => x.height_cm)}</select>`)
            + qbField('العرض (سم)', `<select data-p="width_cm">${qbOpts(h.widths, p.width_cm, (x) => x, (x) => x)}</select>`)
            + qbField('المحرك', `<select data-p="motor_id">${qbOpts(c.overhead.motors, p.motor_id)}</select>`)
            + qbField('السعر', `<select data-k="price_level"><option value="from" ${l.price_level !== 'to' ? 'selected' : ''}>بداية النطاق (من)</option><option value="to" ${l.price_level === 'to' ? 'selected' : ''}>نهاية النطاق (إلى)</option></select>`);
    }
    const secs = c.motors.sections;
    const sec = secs.find((x) => String(x.id) === String(p.section_id)) || secs[0];
    return qbField('نوع البوابة', `<select data-p="section_id">${qbOpts(secs, sec.id)}</select>`)
        + (sec.kits.length ? qbField('الطقم', `<select data-p="kit_id"><option value="">بدون طقم</option>${qbOpts(sec.kits, p.kit_id)}</select>`)
            + qbField('عدد الأطقم', `<input type="number" data-p="kit_count" min="1" max="20" step="1" value="${esc(p.kit_count)}" ${p.kit_id ? '' : 'disabled'}>`) : '')
        + sec.parts.map((x) => qbField(`${esc(x.name)} <span class="unit">(${esc(x.unit)})</span>`,
            `<input type="number" data-part="${x.id}" min="0" max="100" step="1" value="${esc(p.parts[x.id] || '')}" placeholder="0">`)).join('')
        + qbField('التركيب', `<select data-p="installation"><option value="1" ${p.installation ? 'selected' : ''}>مع التركيب</option><option value="0" ${p.installation ? '' : 'selected'}>بدون تركيب (توريد فقط)</option></select>`);
}

function renderQbCalc(l, i) {
    return `<div class="qb-group" data-i="${i}">
        <div class="qb-group-head"><strong><i class="fas ${QB_ICONS[l.calc]}"></i> ${QB_CALCS[l.calc]}</strong>
            <span class="qb-total" id="qbLineTotal${i}">—</span>
            <button type="button" class="btn btn-outline btn-sm" onclick="qbRemoveLine(${i})" title="حذف">×</button></div>
        <div class="qb-group-fields">${qbCalcFields(l)}
            ${qbField('خصم', `<select data-k="disc_type"><option value="">بدون</option><option value="amount" ${l.disc_type === 'amount' ? 'selected' : ''}>مبلغ</option><option value="percent" ${l.disc_type === 'percent' ? 'selected' : ''}>%</option></select>`)}
            ${qbField('قيمته', `<input type="number" data-k="disc_value" min="0" step="0.01" value="${esc(l.disc_value)}" ${l.disc_type ? '' : 'disabled'}>`)}
        </div>
        <div class="qb-group-items" id="qbGroupItems${i}"></div>
    </div>`;
}

function renderQbLines() {
    if (!qbLines.length) {
        $id('qbLines').innerHTML = '<p class="status-text">اختر القسم أولاً من الأزرار بالأسفل لإضافة بوابة أو مكينة أو قطعة.</p>';
        return;
    }
    const groups = {};
    for (const p of qbCatalog.products) (groups[p.category] = groups[p.category] || []).push(p);
    const productOptions = Object.entries(groups).map(([cat, list]) => `<optgroup label="${esc(QB_CATS[cat] || cat)}">${list.map((p) =>
        `<option value="${p.id}">${esc(p.name)}${p.type ? ' — ' + esc(p.type) : ''} (${qbMoney(p.unit_price)} / ${esc(QB_UNITS[p.unit] || p.unit)})</option>`).join('')}</optgroup>`).join('');
    $id('qbLines').innerHTML = qbLines.map((l, i) => {
        if (l.calc) return renderQbCalc(l, i);
        const free = !l.product_id && !l.catalog;
        const service = free && l.part === 'service';
        return `<div class="qb-line${service ? ' qb-service' : ''}${free && !service && !qbInvoice ? ' qb-free' : ''}" data-i="${i}">
            ${service ? `<div class="qb-prod"><label><i class="fas fa-screwdriver-wrench"></i> خدمة</label><input type="text" data-k="name" maxlength="120" placeholder="اسم الخدمة (مثلاً: صيانة محرك، تغيير ريموت)" value="${esc(l.name)}"></div>`
            : free ? `<div class="qb-prod"><label>بند حر</label><input type="text" data-k="name" maxlength="200" placeholder="اسم البند (مثلاً: صيانة محرك، قطعة خاصة)" value="${esc(l.name)}"></div>`
                : `<div class="qb-prod"><label>قطعة من المنتجات</label><select data-k="product_id"><option value="">— اختر —</option>${productOptions}</select></div>`}
            <div><label>الكمية</label><input type="number" data-k="quantity" min="0" step="0.01" value="${esc(l.quantity)}"></div>
            <div><label>الوحدة</label><select data-k="unit" ${free ? '' : 'disabled'}>${Object.entries(QB_UNITS).map(([k, v]) => `<option value="${k}" ${k === l.unit ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
            <div><label>سعر الوحدة</label><input type="number" data-k="unit_price" min="0" step="0.01" value="${esc(l.unit_price)}" ${free ? '' : 'readonly title="السعر من قائمة المنتجات — للتخفيض استخدم الخصم"'}></div>
            ${free && !service && !qbInvoice ? `<div><label>سعر التكلفة <span class="req">*</span></label><input type="number" data-k="unit_cost" min="0" step="0.001" required value="${esc(l.unit_cost ?? '')}" placeholder="مطلوب" title="تكلفة الوحدة عليك — لا تظهر للعميل"></div>` : ''}
            <div><label>خصم البند</label><select data-k="disc_type"><option value="">بدون</option><option value="amount" ${l.disc_type === 'amount' ? 'selected' : ''}>مبلغ</option><option value="percent" ${l.disc_type === 'percent' ? 'selected' : ''}>%</option></select></div>
            <div><label>قيمته</label><input type="number" data-k="disc_value" min="0" step="0.01" value="${esc(l.disc_value)}" ${l.disc_type ? '' : 'disabled'}></div>
            <div><label>المجموع</label><div class="qb-total" id="qbLineTotal${i}">—</div></div>
            <div><button type="button" class="btn btn-outline btn-sm" onclick="qbRemoveLine(${i})" title="حذف البند">×</button></div>
            <div class="qb-desc">${service
                ? `<textarea data-k="description" maxlength="600" rows="2" placeholder="وصف الخدمة — ما الذي سيُعمل؟ يظهر للعميل في العرض والفاتورة (مطلوب)">${esc(l.description || '')}</textarea>`
                : `<input type="text" data-k="description" maxlength="600" placeholder="وصف البند — يظهر للعميل تحت البند في العرض والفاتورة (اختياري)" value="${esc(l.description || '')}">`}</div>
        </div>`;
    }).join('');
    $id('qbLines').querySelectorAll('.qb-line').forEach((row) => {
        const sel = row.querySelector('[data-k="product_id"]');
        if (sel) sel.value = qbLines[Number(row.dataset.i)].product_id || '';
    });
}

/* Any change in a line: keep the state; a product chosen fills its price and unit */
$id('qbLines').addEventListener('input', qbOnChange);
$id('qbLines').addEventListener('change', qbOnChange);
function qbOnChange(e) {
    const card = e.target.closest('.qb-group');
    if (card) return qbOnCalcChange(e, qbLines[Number(card.dataset.i)]);
    const row = e.target.closest('.qb-line');
    const k = e.target.dataset.k;
    if (!row || !k) return;
    const l = qbLines[Number(row.dataset.i)];
    l[k] = e.target.value;
    if (k === 'product_id' && e.type === 'change') {
        const p = qbCatalog.products.find((x) => String(x.id) === String(l.product_id));
        if (p) { l.unit = p.unit; l.unit_price = p.unit_price; l.name = p.name; } else { l.unit_price = ''; l.name = ''; }
        renderQbLines();
    }
    if (k === 'disc_type' && e.type === 'change') { if (!l.disc_type) l.disc_value = ''; renderQbLines(); }
    qbSchedule();
}
for (const id of ['qbDiscType', 'qbDiscValue', 'qbExtraCost']) $id(id).addEventListener('input', () => qbSchedule());

/* «الإجمالي المطلوب شامل الضريبة»: the employee types what the customer pays (e.g. 550.000) and the
   server works out the discount on the whole quote (3.72.0) */
function qbDiscTypeChanged() {
    const total = $id('qbDiscType').value === 'total';
    $id('qbDiscValueLabel').textContent = total ? 'الإجمالي المطلوب (ر.ع، شامل الضريبة)' : 'قيمة الخصم';
    $id('qbDiscValue').step = total ? '0.1' : '0.01';
    $id('qbDiscValue').placeholder = total ? 'مثال: 550.000' : '';
}
$id('qbRegion').addEventListener('change', () => qbSchedule());

/* A choice changed in a gate / motor card; a parent choice (type, thickness, height, section) resets what depends on it */
function qbOnCalcChange(e, l) {
    const t = e.target;
    // A discount on one line of the gate (e.g. the slats only)
    if (t.dataset.idisc !== undefined) {
        const k = t.dataset.idisc;
        l.item_discounts = l.item_discounts || {};
        const cur = l.item_discounts[k] || { type: 'percent', value: '' };
        if (t.dataset.f === 'type') cur.type = t.value; else cur.value = t.value;
        if (cur.value === '' || !Number(cur.value)) delete l.item_discounts[k]; else l.item_discounts[k] = cur;
        if (cur.value === '' && t.dataset.f === 'type') l.item_discounts[k] = cur; // keep the chosen type while the value is empty
        return qbSchedule();
    }
    // The employee's wording of a line's description
    if (t.dataset.inote !== undefined) {
        l.item_notes = l.item_notes || {};
        l.item_notes[t.dataset.inote] = t.value;
        return qbSchedule();
    }
    const p = l.params;
    const c = qbCatalog.calculators;
    let redraw = false;
    if (t.dataset.k) {
        l[t.dataset.k] = t.value;
        if (t.dataset.k === 'disc_type' && e.type === 'change') { if (!l.disc_type) l.disc_value = ''; redraw = true; }
    } else if (t.dataset.acc !== undefined) {
        p.option_ids[Number(t.dataset.acc)] = t.value ? Number(t.value) : '';
    } else if (t.dataset.part !== undefined) {
        p.parts[t.dataset.part] = t.value;
    } else if (t.dataset.p) {
        const k = t.dataset.p;
        p[k] = k === 'installation' ? t.value === '1' : t.value;
        if (e.type !== 'change') return qbSchedule();
        if (l.calc === 'rolling_shutter' && (k === 'shutter_type_id' || k === 'variant_id')) {
            const type = c.rolling_shutter.shutter_types.find((x) => String(x.id) === String(p.shutter_type_id));
            if (k === 'shutter_type_id') p.variant_id = type.variants[0].id;
            const v = type.variants.find((x) => String(x.id) === String(p.variant_id)) || type.variants[0];
            if (!v.colors.some((x) => String(x.id) === String(p.color_id))) p.color_id = v.colors[0] ? v.colors[0].id : '';
            redraw = true;
        }
        if (l.calc === 'overhead' && (k === 'gate_type' || k === 'height_cm')) {
            const type = c.overhead.gate_types.find((x) => x.name === p.gate_type);
            if (k === 'gate_type') p.height_cm = type.heights[0].height_cm;
            const h = type.heights.find((x) => String(x.height_cm) === String(p.height_cm)) || type.heights[0];
            if (!h.widths.some((w) => String(w) === String(p.width_cm))) p.width_cm = h.widths[0];
            redraw = true;
        }
        if (l.calc === 'motors' && k === 'section_id') {
            const sec = c.motors.sections.find((x) => String(x.id) === String(p.section_id));
            Object.assign(p, { kit_id: sec.kits[0] ? sec.kits[0].id : '', kit_count: 1, parts: {} });
            redraw = true;
        }
        if (l.calc === 'motors' && k === 'kit_id') redraw = true;
    }
    if (redraw) renderQbLines();
    qbSchedule();
}

/* What the server gets for a gate / motor */
function qbCalcParams(l) {
    const p = l.params;
    if (l.calc === 'rolling_shutter') {
        return { shutter_type_id: Number(p.shutter_type_id), variant_id: Number(p.variant_id), color_id: p.color_id ? Number(p.color_id) : null,
            width_cm: p.width_cm === '' ? '' : Number(p.width_cm), height_cm: p.height_cm === '' ? '' : Number(p.height_cm),
            count: Number(p.count) || 1, option_ids: p.option_ids.filter(Boolean).map(Number) };
    }
    if (l.calc === 'overhead') return { gate_type: p.gate_type, height_cm: Number(p.height_cm), width_cm: Number(p.width_cm), motor_id: Number(p.motor_id) };
    return { section_id: Number(p.section_id), kit_id: p.kit_id ? Number(p.kit_id) : null, kit_count: Number(p.kit_count) || 1,
        parts: Object.entries(p.parts).filter(([, q]) => Number(q) > 0).map(([id, q]) => ({ id: Number(id), qty: Number(q) })),
        installation: p.installation !== false };
}

/* Still being filled in: left out of the live total (saving shows what is missing) */
function qbCalcMissing(l) {
    const p = qbCalcParams(l);
    if (l.calc === 'rolling_shutter' && !(p.width_cm > 0 && p.height_cm > 0)) return 'اكتب العرض والارتفاع';
    if (l.calc === 'motors' && !p.kit_id && !p.parts.length) return 'اختر طقماً أو قطعاً';
    return '';
}
const qbUsed = (l) => (l.calc ? !qbCalcMissing(l) : l.product_id || String(l.name).trim() || l.unit_price !== '');

function qbPayload(all = false) {
    const items = qbLines.filter((l) => (all && l.calc) || qbUsed(l)).map((l) => ({
        ...(l.calc ? { calc: l.calc, params: qbCalcParams(l), price_level: l.price_level === 'to' ? 'to' : 'from',
            ...(l.item_discounts && Object.values(l.item_discounts).some((d) => Number(d.value)) ? { item_discounts: Object.fromEntries(Object.entries(l.item_discounts).filter(([, d]) => Number(d.value)).map(([k, d]) => [k, { type: d.type, value: Number(d.value) }])) } : {}),
            ...(l.item_notes && Object.keys(l.item_notes).length ? { item_notes: { ...l.item_notes } } : {}) }
            : l.product_id ? { product_id: Number(l.product_id), quantity: Number(l.quantity) }
                : { name: l.name, unit: l.unit, unit_price: l.unit_price === '' ? '' : Number(l.unit_price), quantity: Number(l.quantity),
                    ...(l.type ? { type: l.type } : {}), ...(l.part ? { part: l.part } : {}), ...(l.work_order_id ? { work_order_id: l.work_order_id } : {}),
                    ...(l.cost_product_id ? { cost_product_id: Number(l.cost_product_id) } : {}),
                    ...(!qbInvoice && l.part !== 'service' ? { unit_cost: l.unit_cost === '' || l.unit_cost == null ? '' : Number(l.unit_cost) } : {}) }),
        ...(!l.calc && String(l.description || '').trim() ? { description: String(l.description).trim() } : {}),
        ...(l.disc_type && l.disc_value !== '' ? { discount: { type: l.disc_type, value: Number(l.disc_value) } } : {})
    }));
    const t = $id('qbDiscType').value;
    const region = $id('qbRegion').value;
    return { items, ...(region ? { region_id: Number(region) } : {}),
        ...(t && $id('qbDiscValue').value !== '' ? { discount: { type: t, value: Number($id('qbDiscValue').value) } } : {}) };
}

function qbSchedule() { clearTimeout(qbTimer); qbTimer = setTimeout(qbPreview, 300); }

async function qbPreview() {
    const body = { ...qbPayload(), ...(qbCatalog.sees_cost ? { extra_cost: Number($id('qbExtraCost').value) || 0 } : {}) };
    qbLines.forEach((l, i) => {
        if (!l.calc) return;
        const miss = qbCalcMissing(l);
        if (miss) { $id('qbLineTotal' + i).textContent = '—'; $id('qbGroupItems' + i).innerHTML = `<span class="status-text">${miss}</span>`; }
    });
    if (!body.items.length) { $id('qbTotals').innerHTML = '<span class="status-text">أضف بنداً لحساب الإجمالي.</span>'; qbLastPreview = null; return; }
    try {
        const r = await api('POST', '/api/admin/quotes/preview', body);
        // An invoice opened for editing: start from the amount it was invoiced at (before tax)
        if (qbAnchor !== null) {
            const target = qbAnchor;
            qbAnchor = null;
            const extra = Math.round((r.subtotal - target) * 100) / 100;
            if (extra > 0.004) {
                const had = r.pricing.quote_discount ? r.pricing.quote_discount.amount : 0;
                $id('qbDiscType').value = 'amount';
                $id('qbDiscValue').value = Math.round((had + extra) * 100) / 100;
                return qbPreview();
            }
        }
        qbLastPreview = r;
        // Walk the priced lines in order: a gate / motor takes all its lines (the same group), a part takes one
        let n = 0;
        let g = 0;
        qbLines.forEach((l, i) => {
            if (!qbUsed(l)) return;
            const el = $id('qbLineTotal' + i);
            if (l.calc) {
                const lines = [];
                while (r.items[n] && r.items[n].group === g) lines.push(r.items[n++]);
                if (el) el.textContent = r.groups[g] ? qbMoney(r.groups[g].total) : '—';
                const box = $id('qbGroupItems' + i);
                if (box) renderQbGroupItems(box, l, lines);
                g++;
            } else {
                if (el) el.textContent = r.items[n] ? qbMoney(r.items[n].line_total) : '—';
                n++;
            }
        });
        const p = r.pricing;
        const limit = r.discount_limit;
        $id('qbTotals').innerHTML = `
            ${p.discount_total > 0 ? `<div class="row"><span>المجموع قبل الخصم</span><span>${qbMoney(p.gross_subtotal)}</span></div>` : ''}
            ${p.promo_amount ? `<div class="row" style="color:var(--success)"><span>🎉 ${esc(p.promo_label)} — ${esc(p.promo_percent)}% (تلقائي)</span><span>-${qbMoney(p.promo_amount)}</span></div>` : ''}
            ${p.gift_amount ? `<div class="row" style="color:var(--success)"><span>🎁 هدية: ${esc(p.gift_name)} — خصم 100% (تلقائي)</span><span>-${qbMoney(p.gift_amount)}</span></div>` : ''}
            ${p.staff_discount > 0 ? `<div class="row"><span>خصمك (${p.discount_percent}%)</span><span>-${qbMoney(p.staff_discount)}</span></div>` : ''}
            <div class="row"><span>المجموع قبل الضريبة</span><span>${qbMoney(r.subtotal)}</span></div>
            <div class="row"><span>ضريبة القيمة المضافة ${esc(r.vat_percent)}%</span><span>${qbMoney(r.vat)}</span></div>
            <div class="row grand"><span>الإجمالي (ر.ع)</span><span>${qbMoney(r.total)}</span></div>
            ${qbInvoice ? `<div class="row"><span>إجمالي الفاتورة قبل التعديل</span><span>${qbMoney(qbInvoice.total)}</span></div>
                <div class="row"><span>المدفوع (لا يتغير)</span><span>${qbMoney(qbInvoice.paid)}</span></div>
                <div class="row" style="font-weight:700;color:${r.total + 0.005 < qbInvoice.paid ? '#a93226' : 'inherit'}"><span>المتبقي بعد التعديل</span><span>${qbMoney(r.total - qbInvoice.paid)}</span></div>
                ${r.total + 0.005 < qbInvoice.paid ? '<div class="status-text" style="color:#a93226">⚠️ المدفوع أكبر من الإجمالي الجديد — لا يُحفظ التعديل (الدفعات لا تتغير).</div>' : ''}` : ''}
            ${limit !== null ? `<div class="status-text" style="color:${r.over_limit ? '#a93226' : 'inherit'}">${r.over_limit ? '⚠️ ' : ''}حد الخصم المسموح لك: ${esc(limit)}%${p.promo_amount || p.gift_amount ? ' (فوق العرض والهدية)' : ''}${r.over_limit ? ' — قلّل الخصم أو اطلب من المدير' : ''}</div>` : ''}`;
        // Free lines switched off by the manager (an invoice being edited keeps its own lines)
        const freeBlocked = !qbInvoice && !r.free_lines_allowed && Number(p.free_lines) > 0;
        if (freeBlocked) $id('qbTotals').innerHTML += '<div class="status-text" style="color:#a93226">⚠️ البنود الحرة (بسعر يُكتب يدوياً) للمديرين فقط — اختر البند من المنتجات أو الحاسبات، أو اطلب من المدير.</div>';
        // «أقل هامش ربح»: a discount that sells at a loss or under the minimum margin is not saved
        if (r.below_margin) $id('qbTotals').innerHTML += `<div class="status-text" style="color:#a93226">⚠️ ${esc(r.below_margin.message)}</div>`;
        $id('qbSave').disabled = Boolean(r.over_limit) || Boolean(r.below_margin) || freeBlocked || Boolean(qbInvoice && r.total + 0.005 < qbInvoice.paid);
        renderQbCost(r.cost);
        setStatus('qbStatus', '');
    } catch (err) {
        qbLastPreview = null;
        $id('qbTotals').innerHTML = `<span style="color:#a93226">${esc(err.message)}</span>`;
        renderQbCost(null);
    }
}

/* Cost, selling price (before VAT, after every discount) and profit — per gate / line and in total */
function renderQbCost(c) {
    if (!c) { $id('qbCost').innerHTML = ''; return; }
    const cls = (n) => (n < 0 ? 'neg' : 'pos');
    const pctTxt = (n) => (n === null || n === undefined ? '—' : `${n}%`);
    // A missing cost counts as zero, so the profit shown is the most it can be: marked «≤», never shown as the real one
    const upTo = (complete, text) => (complete === false ? `<span title="تكلفة ناقصة — الربح الفعلي أقل">≤ ${text}</span>` : text);
    const rows = c.lines.map((l) => `<tr><td>${esc(l.label)}${l.missing.length ? ' <span title="بدون تكلفة مسجلة" style="color:#a93226">⚠️</span>' : ''}</td>
        <td>${qbMoney(l.cost)}</td><td>${qbMoney(l.revenue)}</td><td class="${cls(l.profit)}">${upTo(l.complete, qbMoney(l.profit))}</td><td class="${cls(l.profit)}">${upTo(l.complete, pctTxt(l.margin_percent))}</td></tr>`).join('');
    const quoteDisc = qbLastPreview && qbLastPreview.pricing.quote_discount ? qbLastPreview.pricing.quote_discount.amount : 0;
    $id('qbCost').innerHTML = `<div style="overflow-x:auto"><table>
        <thead><tr><th>البند</th><th>التكلفة</th><th>البيع</th><th>الربح</th><th>هامش الربح</th></tr></thead>
        <tbody>${rows}
            ${quoteDisc ? `<tr><td>خصم على الإجمالي</td><td>—</td><td class="neg">-${qbMoney(quoteDisc)}</td><td class="neg">-${qbMoney(quoteDisc)}</td><td></td></tr>` : ''}
            ${c.extra_cost ? `<tr><td>تكلفة التركيب والنقل</td><td>${qbMoney(c.extra_cost)}</td><td>—</td><td class="neg">-${qbMoney(c.extra_cost)}</td><td></td></tr>` : ''}
            <tr class="sum"><td>الإجمالي (قبل الضريبة)</td><td>${qbMoney(c.total_cost)}</td><td>${qbMoney(c.revenue)}</td><td class="${cls(c.profit)}">${upTo(c.complete, qbMoney(c.profit))}</td><td class="${cls(c.profit)}">${upTo(c.complete, pctTxt(c.margin_percent))}</td></tr>
        </tbody></table></div>
        <div class="status-text" style="margin-top:6px">هامش الربح = الربح ÷ سعر البيع. نسبة الربح على التكلفة: <b>${upTo(c.complete, pctTxt(c.markup_percent))}</b>. البيع بعد العرض الترويجي وكل الخصومات، وقبل الضريبة.</div>
        ${c.missing.length ? `<div class="status-text" style="color:#a93226;margin-top:4px">⚠️ <b>الربح غير مكتمل:</b> بنود بدون تكلفة مسجلة حُسبت صفراً، فالربح والهامش المعروضان (≤) أعلى من الحقيقي. سجّل سعر الشراء لها في «المنتجات والأسعار» أو «أسعار الشراء»: ${c.missing.map(esc).join('، ')}</div>` : ''}
        <div class="status-text" style="margin-top:4px">التركيب والتوصيل ورسوم الألوان تُحسب في البيع بلا تكلفة — اكتب تكلفتها الفعلية في الحقل أعلاه.</div>`;
}

async function saveBuiltQuote() {
    if (qbLines.some((l) => l.part === 'service' && !l.calc && !l.product_id && !String(l.description || '').trim())) return alert('اكتب وصف الخدمة');
    // A free line needs its cost (3.89.0): the margin and the profit are never computed on an unknown cost
    const noCost = !qbInvoice && qbLines.find((l) => !l.calc && !l.product_id && !l.catalog && l.part !== 'service' && qbUsed(l) && (l.unit_cost === '' || l.unit_cost == null || Number(l.unit_cost) < 0));
    if (noCost) return alert(`اكتب سعر التكلفة للبند الحر «${noCost.name || 'بدون اسم'}» — يلزم لحساب الربح والهامش، ولا يظهر للعميل`);
    const body = { ...qbPayload(true), notes: $id('qbNotes').value.trim() };
    try {
        let q;
        if (qbInvoice) {
            const reason = await askText(`سبب تعديل الفاتورة ${qbInvoice.number}؟ (مثلاً: تغيير المقاس بعد المعاينة) — يُحفظ في سجل التعديلات`);
            if (!reason || !reason.trim()) return;
            const inv = await api('PUT', `/api/admin/invoices/${qbInvoice.id}/items`, { ...body, reason: reason.trim() });
            closeSheet('qbSheet');
            loadInvoices().catch(() => {});
            showInvoice(inv);
            alert(`تم تعديل الفاتورة ${inv.number} ✓\nالإجمالي ${qbMoney(inv.previous_total)} ← ${qbMoney(inv.total)} ر.ع — المتبقي ${qbMoney(inv.balance)} ر.ع`
                + (inv.updated_work_orders && inv.updated_work_orders.length ? `\nحُدّثت أوامر العمل: ${inv.updated_work_orders.join('، ')} وأُبلغ الفني.` : ''));
            return;
        }
        if (qbEditing) {
            q = await api('PUT', `/api/admin/quotes/${qbEditing.id}`, body);
        } else {
            if (qbCustomer) body.customer_id = qbCustomer.id;
            else Object.assign(body, { customer_phone: $id('qbPhone').value.trim(), customer_name: $id('qbName').value.trim(), customer_city: $id('qbCity').value.trim() });
            body.validity_days = Number($id('qbValidity').value);
            q = await api('POST', '/api/admin/quotes', body);
        }
        closeSheet('qbSheet');
        if (document.querySelector('#tab-quotes.active')) loadQuotes().catch(() => {});
        else switchTab('quotes');
        // A new quote: send its page to the customer from the company's number now?
        let wa = null;
        if (!qbEditing) { try { wa = (await api('GET', `/api/admin/quotes/${q.id}`)).wa; } catch { /* optional */ } }
        if (wa && wa.login && await askYes(`تم حفظ العرض ${q.ref} ✓ — الإجمالي ${qbMoney(q.total)} ر.ع\nإرسال العرض للعميل على واتساب الآن؟ (من رقم الشركة، مع رابط مراجعة العرض والموافقة عليه)`)) {
            await sendQuoteWhatsapp(q.id);
        } else if (await askYes(`تم حفظ العرض ${q.ref} ✓ — الإجمالي ${qbMoney(q.total)} ر.ع\nفتح ملف PDF الآن؟`)) openQuotePdf(q.id);
    } catch (err) {
        setStatus('qbStatus', err.message, 'err');
    }
}

/* Customer suggestions while typing the phone or the name (with the customers permission) */
let qbCustTimer = null;
let qbCustResults = [];
for (const id of ['qbPhone', 'qbName']) {
    $id(id).addEventListener('input', () => {
        if (!canSee('customers')) return;
        clearTimeout(qbCustTimer);
        qbCustTimer = setTimeout(async () => {
            const q = $id(id).value.trim();
            if (q.length < 3) return;
            try {
                qbCustResults = (await api('GET', '/api/admin/customers?q=' + encodeURIComponent(q))).customers.slice(0, 8);
                $id('qbCustList').innerHTML = qbCustResults.map((c) => `<option value="${esc(c.phone)}">${esc(c.name || '')}</option>`).join('');
                $id('qbCustNames').innerHTML = qbCustResults.map((c) => `<option value="${esc(c.name || '')}">+${esc(c.phone)}</option>`).join('');
            } catch { /* suggestions are optional */ }
        }, 250);
    });
    $id(id).addEventListener('change', () => {
        const v = $id(id).value.trim();
        const c = qbCustResults.find((x) => x.phone === v.replace(/\D/g, '') || x.name === v);
        if (c) {
            $id('qbPhone').value = c.phone; $id('qbName').value = c.name || ''; $id('qbCity').value = c.city || '';
            if (!$id('qbRegion').value && c.city) { qbFillRegions(null, c.city); qbSchedule(); }
        }
    });
}

/* The lines of one gate: price, the promotion / gift on it, and the employee's own discount on that line.
   Rebuilt after each preview; the field being typed in keeps its focus. */
function renderQbGroupItems(box, l, lines) {
    const active = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
    const keep = active ? { sel: active.dataset.inote !== undefined ? `[data-inote="${active.dataset.inote}"]` : `[data-idisc="${active.dataset.idisc}"][data-f="${active.dataset.f}"]`, pos: active.selectionStart } : null;
    const disc = l.item_discounts || {};
    const notes = l.item_notes || {};
    box.innerHTML = lines.map((it, k) => {
        if (it.gift) {
            return `<div class="row gift-row"><span>${esc(it.name)}${it.quantity !== 1 ? ` × ${esc(it.quantity)}` : ''} <small>(خصم 100%)</small></span><span><s>${qbMoney(it.gross)}</s> 0.00</span></div>`;
        }
        const d = disc[k] || { type: 'percent', value: '' };
        const off = round2q((it.promo || 0) + (it.discount ? it.discount.amount : 0));
        return `<div class="row"><span>${esc(it.name)}${it.type ? ' — ' + esc(it.type) : ''}${it.quantity !== 1 ? ` × ${esc(it.quantity)}` : ''}
                ${it.size ? `<br><small class="muted">${esc(itemSizeText(it, {}))}</small>` : ''}
                ${it.promo ? `<small class="pos"> 🎉 -${qbMoney(it.promo)}</small>` : ''}
                <span class="qb-item-disc" title="خصم على هذا البند فقط">
                    <select data-idisc="${k}" data-f="type"><option value="percent" ${d.type === 'percent' ? 'selected' : ''}>%</option><option value="amount" ${d.type === 'amount' ? 'selected' : ''}>ر.ع</option></select>
                    <input type="number" data-idisc="${k}" data-f="value" min="0" step="0.5" placeholder="خصم" value="${esc(d.value)}">
                </span></span>
            <span>${off ? `<s>${qbMoney(it.gross)}</s> ` : ''}${qbMoney(round2q(it.gross - off))}</span>
            <textarea class="qb-item-note" data-inote="${k}" rows="1" maxlength="600" placeholder="وصف البند للعميل (اختياري)">${esc(k in notes ? notes[k] : it.description || '')}</textarea></div>`;
    }).join('');
    if (keep) {
        const el = box.querySelector(keep.sel);
        if (el) { el.focus(); try { if (keep.pos != null) el.setSelectionRange(keep.pos, keep.pos); } catch { /* not a text field */ } }
    }
}
const round2q = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
