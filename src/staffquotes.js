/* =============================================================
   Quotes built by an employee (without the customer calculators).
   - Lines from the product catalog (the price comes from the catalog and
     cannot be typed over) or free lines (a service, a special item: name,
     quantity, unit, unit price).
   - A discount on any line and on the whole quote, as an amount or a %.
   - A customer promotion switched on by the manager is applied by itself
     to the gates and motors it covers, exactly as in the customer
     calculators. It is not the employee's discount.
   - The employee's own discounts, as a % of the price after the
     promotion, are limited per employee (their own limit, or the general
     one); managers have no limit. The same limit applies when an invoice
     lowers the amount.
   ============================================================= */
const { unitSellPrice, round2, roundMoney } = require('./pricing');
const promotions = require('./promotions');

const UNITS = ['meter', 'piece', 'm2', 'set', 'kg', 'service'];
const CALCS = { rolling_shutter: 'بوابة رول شتر', overhead: 'بوابة أوفرهيد', motors: 'مكينة بوابة' };
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));

/* { type: 'amount' | 'percent', value } on a base amount → the discount amount */
function discountOf(d, base, what) {
    if (!d || d.value === '' || d.value === null || d.value === undefined || Number(d.value) === 0) return { type: null, value: 0, amount: 0 };
    const type = d.type === 'percent' ? 'percent' : 'amount';
    const value = num(d.value);
    if (!Number.isFinite(value) || value < 0) throw err(400, `قيمة الخصم غير صالحة (${what})`);
    if (type === 'percent' && value > 100) throw err(400, `نسبة الخصم لا تتجاوز 100% (${what})`);
    const amount = roundMoney(type === 'percent' ? base * value / 100 : value);
    if (amount > base + 0.0005) throw err(400, `الخصم أكبر من المبلغ (${what})`);
    return { type, value: round2(value), amount };
}

/* The discount that makes the quote's total with VAT exactly `wanted` */
function totalDiscount(wanted, linesTotal, vatPercent) {
    const value = num(wanted);
    if (!Number.isFinite(value) || value <= 0) throw err(400, 'الإجمالي المطلوب غير صالح (خصم الإجمالي)');
    const target = require('./invoices').subtotalForTotal(value, vatPercent);
    const amount = roundMoney(linesTotal - target);
    if (amount < -0.0005) {
        const now = roundMoney(linesTotal + roundMoney(linesTotal * vatPercent / 100));
        throw err(400, `الإجمالي المطلوب ${value.toFixed(3)} أعلى من سعر العرض ${now.toFixed(3)} — الخصم يخفض السعر فقط`);
    }
    return { type: 'total', value: roundMoney(value), amount: Math.max(0, amount) };
}

/* A calculator line (a whole gate or motor kit, as the customer calculators price it, with the
   installation of the quote's wilayah) → its priced lines. Prices never come from the screen.
   The lines are the prices before the customer promotion (price() applies it per gate). */
function calcLines(db, line, regionId, where) {
    const pr = line.params || {};
    const num = (v) => (v === '' || v === null || v === undefined ? undefined : Number(v));
    let priced;
    let label;
    let units = 1;
    if (line.calc === 'rolling_shutter') {
        priced = require('./doors').finalPrice(db, {
            widthCm: num(pr.width_cm), heightCm: num(pr.height_cm), count: Number(pr.count) || 1,
            shutterTypeId: pr.shutter_type_id, variantId: pr.variant_id, colorId: pr.color_id,
            optionIds: Array.isArray(pr.option_ids) ? pr.option_ids.filter(Boolean) : [], regionId
        });
        label = `${Number(pr.width_cm)}×${Number(pr.height_cm)} سم${Number(pr.count) > 1 ? ` × ${Number(pr.count)}` : ''}`;
        units = priced.door.count;
    } else if (line.calc === 'overhead') {
        priced = require('./overhead').overheadPrice(db, { gateType: pr.gate_type, widthCm: num(pr.width_cm), heightCm: num(pr.height_cm), motorId: pr.motor_id, regionId });
        label = `أوفرهيد ${pr.gate_type} ${Number(pr.width_cm)}×${Number(pr.height_cm)} سم`;
        units = 1;
    } else if (line.calc === 'motors') {
        priced = require('./motors').motorPrice(db, {
            sectionId: pr.section_id, kitId: pr.kit_id || null, kitCount: Number(pr.kit_count) || 1,
            parts: Array.isArray(pr.parts) ? pr.parts : [], regionId, installation: pr.installation !== false
        });
        label = (priced.order && priced.order.section_label) || CALCS.motors;
        units = priced.order ? priced.order.kit_count : 0;
    } else {
        throw err(400, `نوع البند غير معروف (${where})`);
    }
    const high = line.price_level === 'to';
    // The engine's gift line is left out: price() adds the offers per gate itself
    return { label, units, items: priced.items.filter((i) => !i.gift).map(({ product_id, category, unit_price_to, line_total_to, ...i }) => ({
        ...i,
        unit_price: high && unit_price_to != null ? unit_price_to : i.unit_price,
        line_total: high && line_total_to != null ? line_total_to : i.line_total
    })) };
}

/* An amount on a whole gate / kit, spread over its lines by their price (the last line takes the rounding) */
function spread(lines, amount, set) {
    const base = roundMoney(lines.reduce((s, l) => s + l.line_total, 0));
    if (!amount || !base) return;
    let left = amount;
    lines.forEach((l, i) => {
        const part = i === lines.length - 1 ? roundMoney(left) : roundMoney(amount * l.line_total / base);
        left = roundMoney(left - part);
        set(l, part);
        l.line_total = roundMoney(l.line_total - part);
    });
}

/**
 * input: { region_id?, items: [{ calc, params, price_level?, discount? } | { product_id? | name, type?, unit?, quantity, unit_price?, discount? }], discount? }
 * Returns { items, subtotal, vat_percent, vat, total, pricing } — pricing = gross, discounts and the % for the limit.
 */
function price(db, input, settings) {
    const lines = Array.isArray(input.items) ? input.items : [];
    if (!lines.length) throw err(400, 'أضف بنداً واحداً على الأقل');
    if (lines.length > 100) throw err(400, 'عدد البنود كبير جداً');
    const hasCalc = lines.some((l) => l && l.calc);
    if (hasCalc && !input.region_id) throw err(400, 'اختر ولاية العميل — التركيب والتوصيل يُحسبان حسبها كما في حاسبة العملاء');
    const groups = [];
    let promoUsed = null;
    let giftUsed = null;
    const items = lines.flatMap((line, i) => {
        const where = `البند ${i + 1}`;
        if (line && line.calc) {
            const { label, items: calc, units } = calcLines(db, line, input.region_id, where);
            const g = groups.length;
            const priced = calc.map((it) => ({ ...it, gross: roundMoney(it.line_total), group: g }));
            const gross = roundMoney(priced.reduce((s, l) => s + l.gross, 0));
            // 1) The manager's promotion, on the parts it covers (the same amount as the customer calculator)
            const promo = promotions.active(settings, line.calc);
            let promoAmount = 0;
            if (promo) {
                const covered = priced.filter((l) => promo.parts.includes(l.part));
                promoAmount = promotions.promoCut(promo, covered);
                if (promoAmount) { promoUsed = promoUsed || promo; spread(covered, promoAmount, (l, part) => { l.promo = part; }); }
            }
            // 2) The employee's discount on single lines of the gate (e.g. the slats only)
            const itemDiscounts = {};
            for (const [k, v] of Object.entries(line.item_discounts && typeof line.item_discounts === 'object' ? line.item_discounts : {})) {
                const l = priced[Number(k)];
                if (!l || !v || !Number(v.value)) continue;
                const d = discountOf(v, l.line_total, `${where} — ${l.name}`);
                if (!d.amount) continue;
                l.discount = d;
                l.line_total = roundMoney(l.line_total - d.amount);
                itemDiscounts[k] = { type: d.type, value: d.value };
            }
            // The employee's own wording of a line's description (empty = no description on that line)
            const itemNotes = {};
            for (const [k, v] of Object.entries(line.item_notes && typeof line.item_notes === 'object' ? line.item_notes : {})) {
                const l = priced[Number(k)];
                if (!l || typeof v !== 'string') continue;
                const text = clip(v, 600);
                if (text === (l.description || '')) continue;
                if (text) l.description = text; else delete l.description;
                itemNotes[k] = text;
            }
            // 3) The employee's discount on the whole gate, spread over its lines
            const d = discountOf(line.discount, roundMoney(priced.reduce((s, l) => s + l.line_total, 0)), where);
            spread(priced, d.amount, (l, part) => { l.group_discount = roundMoney((l.group_discount || 0) + part); });
            // 4) The manager's gift, one per gate: its price, given in full
            const gift = units > 0 ? promotions.activeGift(settings, line.calc) : null;
            let giftAmount = 0;
            if (gift) {
                const gl = promotions.giftLine(gift, units);
                giftAmount = gl.line_total;
                giftUsed = giftUsed || gift;
                const { product_id, category, ...rest } = gl;
                priced.push({ ...rest, gross: giftAmount, promo: giftAmount, line_total: 0, group: g });
            }
            groups.push({ calc: line.calc, label: `${CALCS[line.calc]} — ${label}`, params: line.params || {}, price_level: line.price_level === 'to' ? 'to' : 'from',
                ...(line.discount && Number(line.discount.value) ? { discount: { type: line.discount.type === 'percent' ? 'percent' : 'amount', value: Number(line.discount.value) } } : {}),
                ...(Object.keys(itemDiscounts).length ? { item_discounts: itemDiscounts } : {}),
                ...(Object.keys(itemNotes).length ? { item_notes: itemNotes } : {}),
                ...(promoAmount ? { promo: promoAmount } : {}),
                ...(giftAmount ? { gift: giftAmount } : {}),
                gross: roundMoney(gross + giftAmount), total: roundMoney(priced.reduce((s, l) => s + l.line_total, 0)) });
            return priced;
        }
        const quantity = Math.round(num(line.quantity) * 1000) / 1000;
        if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e6) throw err(400, `الكمية غير صالحة (${where})`);
        let item;
        if (line.product_id) {
            const product = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(Number(line.product_id));
            if (!product) throw err(400, `المنتج غير متوفر (${where})`);
            item = { product_id: product.id, category: product.category, name: product.name, type: product.type, unit: product.unit, unit_price: unitSellPrice(product, settings) };
        } else {
            const name = clip(line.name, 200);
            if (!name) throw err(400, `اكتب اسم البند (${where})`);
            const unitPrice = round2(num(line.unit_price));
            if (!Number.isFinite(unitPrice) || unitPrice < 0) throw err(400, `سعر الوحدة غير صالح (${where})`);
            const part = typeof line.part === 'string' && /^[a-z_]{2,20}$/.test(line.part) ? line.part : null;
            // «سعر التكلفة» of a free line (per unit, typed by the employee): kept on the line for the profit and the
            // minimum margin; never sent to customers or webhooks (costs.hideCostPrice). Required on save: checkFreeCosts
            const hasCost = line.cost_price !== undefined && line.cost_price !== null && line.cost_price !== '';
            const costPrice = hasCost ? Math.round(num(line.cost_price) * 1000) / 1000 : null;
            if (hasCost && (!Number.isFinite(costPrice) || costPrice < 0 || costPrice > 1e7)) throw err(400, `سعر التكلفة غير صالح (${where})`);
            item = { name, type: clip(line.type, 120) || null, unit: UNITS.includes(line.unit) ? line.unit : 'piece', unit_price: unitPrice,
                ...(part ? { part } : {}),
                ...(hasCost ? { cost_price: costPrice } : {}),
                // A service (خدمة) is a «service» line, and keeps the work order it was added on (the technician's commission)
                ...(part === 'service' ? { category: 'service', ...(Number(line.work_order_id) > 0 ? { work_order_id: Number(line.work_order_id) } : {}) } : {}) };
        }
        const gross = roundMoney(item.unit_price * quantity);
        const d = discountOf(line.discount, gross, where);
        const description = clip(line.description, 600);
        return [{
            ...item, quantity,
            ...(description ? { description } : {}),
            gross,
            ...(d.amount ? { discount: d } : {}),
            line_total: roundMoney(gross - d.amount)
        }];
    });
    const grossSubtotal = roundMoney(items.reduce((s, i) => s + i.gross, 0));
    // The manager's offers (promotion and gift) are not the employee's discount
    const giftAmount = roundMoney(items.filter((i) => i.gift).reduce((s, i) => s + (i.promo || 0), 0));
    const promoAmount = roundMoney(items.filter((i) => !i.gift).reduce((s, i) => s + (i.promo || 0), 0));
    const afterPromo = roundMoney(grossSubtotal - promoAmount - giftAmount);
    const linesTotal = roundMoney(items.reduce((s, i) => s + i.line_total, 0));
    const vatPercent = Number(settings.vat_percent) || 0;
    // «الإجمالي المطلوب شامل الضريبة» (3.72.0): the discount is what brings the quote, with VAT, to exactly
    // that total — the same sums as the invoice's «الإجمالي النهائي» (src/invoices.js subtotalForTotal)
    const quoteDiscount = input.discount && input.discount.type === 'total' && input.discount.value !== '' && input.discount.value !== null && input.discount.value !== undefined
        ? totalDiscount(input.discount.value, linesTotal, vatPercent)
        : discountOf(input.discount, linesTotal, 'خصم الإجمالي');
    const subtotal = roundMoney(linesTotal - quoteDiscount.amount);
    const vat = roundMoney(subtotal * vatPercent / 100);
    const staffDiscount = roundMoney(afterPromo - subtotal);
    return {
        items, subtotal, vat_percent: vatPercent, vat, total: roundMoney(subtotal + vat),
        groups,
        pricing: {
            gross_subtotal: grossSubtotal,
            ...(promoAmount ? { promo_label: promoUsed.label, promo_percent: promoUsed.percent, promo_amount: promoAmount } : {}),
            ...(giftAmount ? { gift_name: giftUsed.name, gift_amount: giftAmount } : {}),
            lines_discount: roundMoney(afterPromo - linesTotal),
            // A required total is kept even at a zero discount, so a later edit of the lines still aims at it
            quote_discount: quoteDiscount.amount || quoteDiscount.type === 'total' ? quoteDiscount : null,
            discount_total: roundMoney(grossSubtotal - subtotal),
            staff_discount: staffDiscount,
            // The employee's own discount, from the price after the promotion: this is what the limit checks
            discount_percent: afterPromo > 0 ? Math.round((staffDiscount / afterPromo) * 10000) / 100 : 0,
            // Lines whose price the employee typed (not from the catalog or a calculator): the limit cannot see
            // a low price typed there, so managers see how many there are
            ...(freeLines(input) ? { free_lines: freeLines(input) } : {})
        }
    };
}

/* Lines priced by hand: neither a calculator gate nor a catalog product */
const freeLines = (input) => (Array.isArray(input && input.items) ? input.items : []).filter((l) => l && !l.calc && !l.product_id && l.part !== 'service').length;
/* Services (خدمة): any employee may add them, with a description */
function checkServices(input) {
    const lines = (Array.isArray(input && input.items) ? input.items : []).filter((l) => l && !l.calc && !l.product_id && l.part === 'service');
    if (lines.some((l) => !String(l.description || '').trim())) throw err(400, 'اكتب وصف الخدمة');
}

/* «بند حر» typed by hand (no product, no calculator, no part such as a service, installation or delivery, and not
   an invoiced product reopened with its cost_product_id): its cost price per unit is required, above zero */
const needsCost = (l) => l && !l.calc && !l.product_id && !l.cost_product_id && !l.part;
function checkFreeCosts(input) {
    const lines = Array.isArray(input && input.items) ? input.items : [];
    lines.forEach((l, i) => {
        if (!needsCost(l)) return;
        const c = num(l.cost_price);
        if (!Number.isFinite(c) || c <= 0) throw err(400, `اكتب سعر التكلفة للبند الحر «${clip(l.name, 60) || `البند ${i + 1}`}» — مطلوب لحساب الربح`);
    });
}

/* A free line sent without its cost price (an employee who may not see costs gets them hidden) keeps the cost it
   had on the quote / invoice it comes from: the builder sends back the line's position there (src_index), so two
   lines of the same name keep their own costs; a line without a position falls back to the first of its name */
function keepFreeCosts(input, fromItems) {
    const from = Array.isArray(fromItems) ? fromItems : [];
    const hasCost = (i) => i && !i.product_id && Number(i.cost_price) > 0;
    const byName = new Map();
    for (const i of from) if (hasCost(i) && !byName.has(String(i.name))) byName.set(String(i.name), Number(i.cost_price));
    if (!from.some(hasCost) || !Array.isArray(input && input.items)) return input;
    return { ...input, items: input.items.map((l) => {
        if (!needsCost(l) || !(l.cost_price === undefined || l.cost_price === null || l.cost_price === '')) return l;
        const at = Number.isInteger(l.src_index) ? from[l.src_index] : undefined;
        if (at !== undefined) return hasCost(at) ? { ...l, cost_price: Number(at.cost_price) } : l;
        const name = String(l.name || '').trim();
        return byName.has(name) ? { ...l, cost_price: byName.get(name) } : l;
    }) };
}

/* Free lines are the manager's to allow: when switched off, only managers add them to a quote
   (an invoice being edited keeps its own lines at the invoiced price) */
function checkFreeLines(user, settings, input) {
    checkServices(input);
    const n = freeLines(input);
    if (!n || settings.staff_free_lines !== false || limitFor(user, settings) === null) return;
    throw err(400, 'البنود الحرة (بسعر يُكتب يدوياً) للمديرين فقط — اختر البند من المنتجات أو الحاسبات، أو اطلب من المدير');
}

/* The employee's limit in % (null = no limit: managers and the general manager) */
/* The price an invoice's lower amount is measured against for the limit: after the customer
   promotion (it is not the employee's discount), before the employee's own discounts */
function limitBase(quote) {
    const d = quote.details || {};
    const gross = Number(d.gross_subtotal ?? quote.subtotal);
    if (d.staff_quote) return roundMoney(gross - Number(d.promo_amount || 0) - Number(d.gift_amount || 0)); // employee quote: after the manager's offers
    if (d.promo_label || d.gift_amount) return Number(quote.subtotal);                                 // customer calculator: the offers are its only discounts
    return gross;
}

function limitFor(user, settings) {
    if (!user || user.role === 'manager') return null;
    const own = user.max_discount_percent;
    return own !== null && own !== undefined && own !== '' ? Number(own) : Number(settings.staff_max_discount_percent ?? 10);
}

function checkLimit(user, settings, percent) {
    const limit = limitFor(user, settings);
    if (limit !== null && percent > limit + 0.005) {
        throw err(400, `الخصم ${percent}% أكبر من الحد المسموح لك (${limit}%) — اطلب من المدير اعتماده`);
    }
    return limit;
}

module.exports = { price, discountOf, limitFor, checkLimit, checkFreeLines, checkFreeCosts, keepFreeCosts, freeLines, limitBase, UNITS, CALCS };
