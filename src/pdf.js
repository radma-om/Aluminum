/* =============================================================
   Arabic quotation PDF (pdfkit)
   pdfkit shapes Arabic letters correctly (via fontkit) but lays words out
   left-to-right, so this file places every word itself, right to left.
   Arabic words use Noto Naskh Arabic; digits and Latin text use Helvetica.
   ============================================================= */
const fs = require('node:fs');
const path = require('node:path');
// Loaded with the first PDF, not at start
let PDFKit = null;
const pdfDocument = (opts) => new (PDFKit = PDFKit || require('pdfkit'))(opts);

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
// Same palette as the customer calculator (company site identity)
const COLORS = { primary: '#1e40af', accent: '#16a34a', text: '#1e293b', light: '#64748b', border: '#e2e8f0', band: '#f1f5f9' };
const LOGO = path.join(__dirname, '..', 'public', 'images', 'logo.png');
const UNIT_LABELS = { meter: 'متر', piece: 'قطعة', m2: 'متر مربع', set: 'طقم', kg: 'كجم', service: 'خدمة' };

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const STRONG_LTR = /[A-Za-z0-9À-ɏ]/;
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '<': '>', '>': '<', '{': '}', '}': '{' };

/* Split text into pieces: Arabic words, spaces, and non-Arabic runs. Punctuation at
   either end of a Latin/number run ("(Channels):") is split off so it can follow the
   Arabic direction, as a browser would. */
const ARABIC_RANGE = '؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿';
const PIECE = new RegExp(`[${ARABIC_RANGE}]+|\\s+|[^\\s${ARABIC_RANGE}]+`, 'g');
const EDGES = /^([^A-Za-z0-9À-ɏ]*)(.*?)([^A-Za-z0-9À-ɏ%]*)$/;

/* What the two fonts can draw: Arabic (Noto Naskh) and Latin-1 with common punctuation (Helvetica).
   Anything else (an emoji, a flag 🇴🇲 in a promotion name) would print as garbled marks: dropped. */
const DRAWABLE = new RegExp(`[^${ARABIC_RANGE}\\u0020-\\u007E\\u00A0-\\u00FF\\u2013\\u2014\\u2018-\\u201D\\u2022\\u2026\\u20AC\\u2122\\n]`, 'gu');
const drawable = (text) => String(text ?? '').replace(DRAWABLE, '').replace(/[ \t]{2,}/g, ' ').trim();

function tokenize(text) {
    const out = [];
    for (const t of drawable(text).match(PIECE) || []) {
        const m = !ARABIC.test(t) && STRONG_LTR.test(t) && t.match(EDGES);
        if (!m) { out.push(t); continue; }
        out.push(...m[1], m[2], ...m[3]);
    }
    return out;
}

/* Minimal bidi for a right-to-left paragraph: returns pieces in visual (left→right) order */
function visualOrder(tokens) {
    // The spaced dash we use between parts ("النوع — 1.5 ملم") always separates, never joins, LTR runs
    const dirs = tokens.map((t) => (ARABIC.test(t) || t === '—' ? 'R' : STRONG_LTR.test(t) ? 'L' : 'N'));
    // A neutral between two LTR pieces joins them; any other neutral follows the paragraph (RTL)
    const resolved = dirs.map((d, i) => {
        if (d !== 'N') return d;
        const prev = dirs.slice(0, i).reverse().find((x) => x !== 'N');
        const next = dirs.slice(i + 1).find((x) => x !== 'N');
        return prev === 'L' && next === 'L' ? 'L' : 'R';
    });
    const runs = [];
    tokens.forEach((t, i) => {
        const last = runs[runs.length - 1];
        if (resolved[i] === 'L' && last && last.dir === 'L') last.tokens.push(t);
        else runs.push({ dir: resolved[i], tokens: [t] });
    });
    const pieces = [];
    for (const run of runs.reverse()) {
        if (run.dir === 'L') pieces.push({ text: run.tokens.join(''), arabic: false });
        else {
            for (const t of run.tokens) {
                const text = ARABIC.test(t) ? t : [...t].reverse().map((c) => MIRROR[c] || c).join('');
                pieces.push({ text, arabic: ARABIC.test(t) });
            }
        }
    }
    return pieces;
}

class RtlWriter {
    constructor(doc) {
        this.doc = doc;
        doc.registerFont('ar', path.join(FONT_DIR, 'NotoNaskhArabic-Regular.woff'));
        doc.registerFont('ar-bold', path.join(FONT_DIR, 'NotoNaskhArabic-Bold.woff'));
    }

    fonts(bold) {
        return { ar: bold ? 'ar-bold' : 'ar', lat: bold ? 'Helvetica-Bold' : 'Helvetica' };
    }

    width(text, { size = 10, bold = false } = {}) {
        const f = this.fonts(bold);
        this.doc.fontSize(size);
        return visualOrder(tokenize(text)).reduce((w, p) => w + this.doc.font(p.arabic ? f.ar : f.lat).widthOfString(p.text), 0);
    }

    /* Draw one line. x/width define the box; align: right | left | center */
    line(text, x, y, width, { size = 10, bold = false, color = COLORS.text, align = 'right', fit = false } = {}) {
        const f = this.fonts(bold);
        const doc = this.doc;
        const pieces = visualOrder(tokenize(text));
        // fit: shrink the font (down to 70%) rather than overflow the box
        if (fit) {
            const natural = this.width(text, { size, bold });
            if (natural > width) size = Math.max(size * 0.7, size * width / natural);
        }
        doc.fontSize(size).fillColor(color);
        const widths = pieces.map((p) => doc.font(p.arabic ? f.ar : f.lat).widthOfString(p.text));
        const total = widths.reduce((a, b) => a + b, 0);
        let cx = align === 'left' ? x : align === 'center' ? x + (width - total) / 2 : x + width - total;
        // Arabic glyphs sit lower than Helvetica; nudge Latin pieces to share a baseline
        pieces.forEach((p, i) => {
            doc.font(p.arabic ? f.ar : f.lat).text(p.text, cx, p.arabic ? y : y + size * 0.28, { lineBreak: false });
            cx += widths[i];
        });
    }

    /* The lines a text wraps into (at most `max`; the last one ends with … when cut) */
    wrap(text, width, opts = {}, max = 4) {
        const out = [];
        for (const para of String(text ?? '').split('\n')) {
            let current = '';
            for (const word of para.split(/\s+/).filter(Boolean)) {
                const candidate = current ? current + ' ' + word : word;
                if (current && this.width(candidate, opts) > width) { out.push(current); current = word; } else current = candidate;
            }
            if (current) out.push(current);
        }
        if (out.length > max) { out.length = max; out[max - 1] += ' …'; }
        return out;
    }

    /* Word-wrapped paragraph; returns the y below it */
    paragraph(text, x, y, width, opts = {}, fit = (yy) => yy) {
        // fit(y, lineHeight) → the y to draw the line at (a new page when it does not fit): a long paragraph
        // continues on the next page line by line instead of running off the bottom
        const size = opts.size || 10;
        const lineHeight = size * 1.9;
        for (const para of String(text ?? '').split('\n')) {
            let current = '';
            for (const word of para.split(/\s+/).filter(Boolean)) {
                const candidate = current ? current + ' ' + word : word;
                if (current && this.width(candidate, opts) > width) {
                    y = fit(y, lineHeight);
                    this.line(current, x, y, width, opts);
                    y += lineHeight;
                    current = word;
                } else current = candidate;
            }
            if (current) { y = fit(y, lineHeight); this.line(current, x, y, width, opts); }
            y += lineHeight;
        }
        return y;
    }
}

const money = (n) => Number(n).toFixed(3);
const amount = (from, to) => (to != null && to !== from ? `${money(from)} – ${money(to)}` : money(from));
const qty = (n) => String(Math.round(Number(n) * 100) / 100);

const METHOD_LABELS = { cash: 'نقداً', bank: 'تحويل بنكي', card: 'بطاقة', cheque: 'شيك', other: 'أخرى' };

/**
 * Stream a quotation PDF — or an invoice (opts.invoice), which shares the layout.
 * @param quote    quote row with parsed .items and optional .details (for an invoice: the invoice itself)
 * @param settings getSettings(db)
 * @param out      writable stream (HTTP response or file)
 * @param opts     { invoice?: invoice from invoices.get() (with payments, paid, balance) }
 */
function renderQuotePdf(quote, settings, out, opts = {}) {
    const inv = opts.invoice || null;
    const ref = inv ? inv.number : quote.ref;
    const doc = pdfDocument({ size: 'A4', margin: 40, info: { Title: inv ? `Invoice ${ref}` : `Quotation ${ref}` } });
    doc.pipe(out);
    const w = new RtlWriter(doc);
    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;

    // ---- Header band ----
    doc.rect(0, 0, doc.page.width, 92).fill(COLORS.primary);
    // Logo on a white badge at the right; company name beside it
    let nameRight = width;
    if (fs.existsSync(LOGO)) {
        doc.roundedRect(right - 64, 14, 64, 64, 10).fill('#ffffff');
        try { doc.image(LOGO, right - 60, 18, { fit: [56, 56], align: 'center', valign: 'center' }); nameRight = width - 76; } catch { /* unreadable image: skip */ }
    }
    w.line(settings.company_name, left, 18, nameRight, { size: 18, bold: true, color: '#ffffff' });
    w.line(inv ? (inv.status === 'cancelled' ? 'فاتورة (ملغاة)' : 'فاتورة') : 'عرض سعر', left, 52, nameRight, { size: 13, color: '#ffffff' });
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#ffffff').text(ref, left, 26, { lineBreak: false });
    const created = inv ? inv.invoice_date || inv.issue_date : (require('./leads').muscatTime(quote.created_at, 10) || require('./leads').localToday());
    doc.font('Helvetica').fontSize(10).text(created, left, 50, { lineBreak: false });
    if (settings.company_whatsapp) doc.text('WhatsApp: +' + settings.company_whatsapp.replace(/\D/g, ''), left, 66, { lineBreak: false });

    // ---- Customer & door details ----
    let y = 110;
    // Every block is placed by hand: a block that does not fit moves whole to a new page. PDFKit's own page break
    // (text past the bottom margin) is switched off — it put each stray amount on a page of its own (5 pages)
    const pageBottom = doc.page.height - 50;
    const ensureSpace = (h) => { if (y + h > pageBottom) { doc.addPage(); y = 40; } };
    const fitLine = (yy, h) => { if (yy + h > pageBottom) { doc.addPage(); return 40; } return yy; };
    doc.page.margins.bottom = 0;
    doc.on('pageAdded', () => { doc.page.margins.bottom = 0; });
    const details = quote.details || {};
    const infoRows = [
        ['اسم العميل', quote.customer_name],
        ['رقم الجوال', quote.customer_phone],
        ['الموقع', quote.customer_city || details.region || '—']
    ];
    if (inv && inv.customer_address) infoRows.push(['العنوان', inv.customer_address]);
    if (inv && opts.quoteRef) infoRows.push(['عرض السعر', opts.quoteRef]);
    // An invoice: the day it was issued from the quote, and its date once the work is completed
    if (inv) infoRows.push(['تاريخ الإصدار', inv.issue_date]);
    if (inv && inv.invoice_date) infoRows.push(['تاريخ الفاتورة', inv.invoice_date]);
    if (inv && inv.due_date) infoRows.push(['تاريخ الاستحقاق', inv.due_date]);
    if (!inv && quote.valid_until) infoRows.push(['صالح حتى', quote.valid_until]);
    // Who made it: the employee who priced the quote; on an invoice also who issued it, when that is someone else
    const seller = details.staff_quote ? details.created_by : null;
    if (inv) {
        if (seller) infoRows.push(['موظف المبيعات', seller]);
        if (inv.created_by && inv.created_by !== seller) infoRows.push(['أصدر الفاتورة', inv.created_by]);
    } else if (seller) infoRows.push(['أعدّ العرض', seller]);
    // Door basics only (gate type and size); the color and accessories are listed in the items table
    const spec = [];
    const given = new Map(Array.isArray(details.spec) ? details.spec : []);
    if (details.shutter_type) {
        spec.push(['نوع البوابة', [details.shutter_type, details.variant].filter(Boolean).join(' — ')]);
    } else if (given.has('نوع البوابة')) {
        spec.push(['نوع البوابة', given.get('نوع البوابة')]);
    } else if (details.package_name) {
        spec.push(['نوع البوابة', `${details.door_type} — ${details.package_name}`]);
    }
    if (given.has('المكينة')) spec.push(['المكينة', given.get('المكينة')]);
    if (details.width_cm) {
        spec.push(['المقاس', `العرض ${details.width_cm} سم — الارتفاع ${details.height_cm} سم` +
            (details.count > 1 ? ` — عدد ${details.count} بوابات` : '')]);
    }

    // An invoice: the company's registration, tax number and bank account under the door details (3.74.0)
    const clean = (v) => String(v ?? '').trim();
    const company = !inv ? [] : [
        ...(clean(settings.company_cr) ? [['رقم السجل التجاري', clean(settings.company_cr)]] : []),
        ...(clean(settings.company_vat_number) ? [['الرقم التعريفي الضريبي', clean(settings.company_vat_number)]] : [])
    ];
    const bank = !inv ? [] : [
        ...(clean(settings.bank_account_name) ? [['اسم الحساب', clean(settings.bank_account_name)]] : []),
        ...(clean(settings.bank_account_number) ? [['رقم الحساب', clean(settings.bank_account_number)]] : []),
        ...(clean(settings.bank_iban) ? [['IBAN', clean(settings.bank_iban)]] : [])
    ];
    // A quote: the customer on the right, the door details on the left. An invoice: the customer on the right, the
    // company's registration and bank account on the left, and the door details in their own box below
    const companyRows = [...company, ...(bank.length ? [['تفاصيل الحساب البنكي', ''], ...bank] : [])];
    const right_ = infoRows;
    const left_ = inv ? companyRows : spec;
    const colW = (width - 20) / 2;
    // A value too long for its column (a long bank account name, an address) wraps onto more lines; the row grows
    const LINE = 13;
    const layout = (list) => {
        // Label column as wide as its longest label (at most 55% of the column)
        const labelW = Math.min(colW * 0.55, Math.max(60, ...list.map(([l]) => w.width(l + ':', { size: 9.5, bold: true }))) + 8);
        const rowsOf = list.map(([label, value]) => {
            const avail = colW - labelW - 12;
            // One line when a slightly smaller font fits it (as before); else wrapped at the full size
            const lines = !clean(value) ? [''] : w.width(clean(value), { size: 9.5 }) <= avail / 0.8 ? [clean(value)] : w.wrap(clean(value), avail, { size: 9.5 }, 3);
            return { label, lines, h: 20 + (lines.length - 1) * LINE };
        });
        return { labelW, rows: rowsOf, h: rowsOf.reduce((sum, r) => sum + r.h, 0) };
    };
    const rightCol = layout(right_);
    const leftCol = left_.length ? layout(left_) : null;
    const boxH = Math.max(rightCol.h, leftCol ? leftCol.h : 0) + 16;
    doc.roundedRect(left, y, width, boxH, 6).fill(COLORS.band);
    const drawColumn = ({ labelW, rows }, x) => {
        let rowY = y + 10;
        for (const { label, lines, h } of rows) {
            // 6pt inside the box's edge, as the values on the other side
            w.line(label + ':', x + colW - labelW - 6, rowY, labelW, { size: 9.5, bold: true });
            lines.forEach((text, k) => w.line(text, x + 6, rowY + k * LINE, colW - labelW - 12, { size: 9.5, fit: true }));
            rowY += h;
        }
    };
    drawColumn(rightCol, right - colW);
    if (leftCol) drawColumn(leftCol, left);
    y += boxH + 18;
    if (inv && spec.length) {
        const gate = layout(spec);
        // The title, then the rows (drawColumn starts 10 below y), then the same bottom margin as the box above
        const gateH = 22 + 10 + gate.h + 6;
        doc.roundedRect(left, y, width, gateH, 6).fill(COLORS.band);
        w.line('تفاصيل البوابة', left + 6, y + 9, width - 12, { size: 10.5, bold: true, color: COLORS.primary, align: 'right' });
        y += 22;
        drawColumn(gate, right - colW);
        y += 10 + gate.h + 6 + 18;
    }

    // ---- Items table (columns listed right → left) ----
    const cols = [
        { key: 'idx', title: '#', w: 26 },
        { key: 'name', title: 'البيان', w: 215 },
        { key: 'qty', title: 'الكمية', w: 62 },
        { key: 'unit', title: 'الوحدة', w: 54 },
        { key: 'price', title: 'سعر الوحدة', w: 78 },
        { key: 'total', title: 'المجموع', w: width - 26 - 215 - 62 - 54 - 78 }
    ];
    const header = () => {
        doc.rect(left, y, width, 24).fill(COLORS.primary);
        let cx = right;
        for (const c of cols) {
            cx -= c.w;
            w.line(c.title, cx, y + 5, c.w, { size: 10, bold: true, color: '#ffffff', align: 'center' });
        }
        y += 24;
    };
    header();
    const groups = Array.isArray(details.calc_groups) ? details.calc_groups : [];
    let lastGroup = null;
    const nameCol = cols.find((c) => c.key === 'name');
    const DESC = { size: 8, color: COLORS.light };
    const DESC_LINE = 12;
    quote.items.forEach((item, i) => {
        // The product's description: smaller and lighter under the line's name; the row grows to hold it
        // The gate's size (a roller shutter's slats line), then the line's description
        const descText = [require('./doors').sizeText(item, details), item.description].filter(Boolean).join(' — ');
        const desc = descText ? w.wrap(descText, nameCol.w - 8, DESC) : [];
        const rowH = 24 + (desc.length ? desc.length * DESC_LINE + 2 : 0);
        if (y + rowH > doc.page.height - 166) { doc.addPage(); y = 40; header(); }
        if (item.group !== undefined && item.group !== lastGroup && groups[item.group]) {
            lastGroup = item.group;
            const g = groups[item.group];
            doc.rect(left, y, width, 22).fill('#e8eef8');
            w.line(g.label + (g.discount ? ` — خصم ${g.discount.type === 'percent' ? g.discount.value + '%' : money(g.discount.value)}` : ''), left + 6, y + 5, width - 12, { size: 9.5, bold: true, color: COLORS.primary, fit: true });
            y += 22;
        }
        if (i % 2 === 1) doc.rect(left, y, width, rowH).fill(COLORS.band);
        const cells = {
            idx: String(i + 1),
            name: item.name + (item.type ? ' — ' + item.type : '') + (item.optional ? ' (إضافة)' : '')
                + (item.gift ? ' (هدية — خصم 100%)' : '')
                + (item.discount && item.discount.amount && !item.discount.group ? ` (خصم ${item.discount.type === 'percent' ? item.discount.value + '%' : money(item.discount.amount)})` : ''),
            qty: qty(item.quantity),
            unit: UNIT_LABELS[item.unit] || item.unit,
            price: amount(item.unit_price, item.unit_price_to),
            total: amount(item.line_total, item.line_total_to)
        };
        let cx = right;
        for (const c of cols) {
            cx -= c.w;
            w.line(cells[c.key], cx + 4, y + 5, c.w - 8, { size: 9.5, align: c.key === 'name' ? 'right' : 'center', fit: true });
            if (c.key === 'name') desc.forEach((d, k) => w.line(d, cx + 4, y + 22 + k * DESC_LINE, c.w - 8, DESC));
        }
        y += rowH;
    });
    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.5).strokeColor(COLORS.border).stroke();

    // ---- Totals ----
    y += 14;
    // A range quote (overhead gates: the price depends on the color) shows "from – to" amounts
    const range = details.range || {};
    const tW = range.total_to != null ? 340 : 300;
    const tX = left;
    const valW = range.total_to != null ? 130 : 80;
    // A quote can carry the manager's promotion, the gift and the employee's own discount: one row each
    const promoLabel = () => `${details.promo_label} — خصم ${details.promo_percent}%${Array.isArray(details.promo_parts) && details.promo_parts.length ? ` (${details.promo_parts.join(' و')})` : ''}`;
    const giftRow = () => (Number(details.gift_amount) > 0.004 ? [[`هدية: ${details.gift_name || ''} — خصم 100%`, money(details.gift_amount)]] : []);
    const staffRows = () => {
        const promo = Number(details.promo_amount) || 0;
        const gift = Number(details.gift_amount) || 0;
        const own = Math.round((Number(details.discount_total) - promo - gift) * 100) / 100;
        return [
            ...(promo > 0.004 ? [[promoLabel(), money(promo)]] : []),
            ...giftRow(),
            ...(own > 0.004 ? [[details.quote_discount && details.quote_discount.type === 'percent' && !details.lines_discount
                ? `الخصم ${details.quote_discount.value}%` : 'الخصم', money(own)]] : [])
        ];
    };
    // A customer calculator's quote: the promotion (a range for overhead gates) and the gift
    const offerRows = (fmtDiscount) => {
        const gift = Number(details.gift_amount) || 0;
        if (!gift) return [[details.promo_label ? promoLabel() : 'الخصم', fmtDiscount]];
        const from = Math.round((Number(details.discount_total) - gift) * 100) / 100;
        const to = details.discount_total_to != null ? Math.round((Number(details.discount_total_to) - gift) * 100) / 100 : null;
        return [...(from > 0.004 ? [[details.promo_label ? promoLabel() : 'الخصم', amount(from, to)]] : []), ...giftRow()];
    };
    const discountRows = (fmtGross, fmtDiscount) => (details.discount_total > 0.004 ? [
        ['المجموع قبل الخصم', fmtGross],
        ...(details.staff_quote ? staffRows() : offerRows(fmtDiscount))
    ] : []);
    const totals = inv
        ? [
            ...discountRows(money(details.gross_subtotal), money(details.discount_total)),
            ...(Math.abs(inv.adjustment) >= 0.005 ? [
                ['مجموع البنود', amount(inv.quote_subtotal, range.subtotal_to)],
                [range.total_to != null ? 'السعر النهائي المتفق عليه' : inv.adjustment < 0 ? 'خصم' : 'تعديل السعر', money(inv.adjustment)]
            ] : []),
            ['المجموع قبل الضريبة', money(inv.subtotal)],
            ...(inv.vat_percent ? [[`ضريبة القيمة المضافة ${inv.vat_percent}%`, money(inv.vat)]] : [])
        ]
        : [
            // An employee's quote with discounts: the price before them, then the discount
            ...discountRows(amount(details.gross_subtotal, details.gross_subtotal_to), amount(details.discount_total, details.discount_total_to)),
            ['المجموع قبل الضريبة', amount(quote.subtotal, range.subtotal_to)],
            [`ضريبة القيمة المضافة ${quote.vat_percent}%`, amount(quote.vat, range.vat_to)]
        ];
    ensureSpace(totals.length * 20 + 48);
    totals.forEach(([label, value]) => {
        w.line(label, tX + valW + 10, y, tW - valW - 10, { size: 10, fit: true });
        doc.font('Helvetica').fontSize(10).fillColor(COLORS.text).text(value, tX, y + 3, { width: valW, align: 'left', lineBreak: false });
        y += 20;
    });
    doc.roundedRect(tX, y, tW, 30, 5).fill(COLORS.accent);
    w.line('الإجمالي (ر.ع)', tX + valW + 10, y + 6, tW - valW - 20, { size: 12, bold: true, color: '#ffffff', fit: true });
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#ffffff').text(inv ? money(inv.total) : amount(quote.total, range.total_to), tX + 10, y + 9, { width: valW, align: 'left', lineBreak: false });
    y += 48;

    // ---- Invoice: payments received and the balance ----
    if (inv && inv.status !== 'cancelled') {
        // The deposit asked of the customer, and what is still due of it
        if (inv.deposit) {
            const due = inv.deposit.remaining > 0.004;
            ensureSpace(due ? 52 : 32);
            doc.roundedRect(tX, y - 2, tW, due ? 44 : 24, 5).fill(due ? '#fff4e0' : '#e8f6ee');
            w.line(due ? inv.deposit.label : `${inv.deposit.label} — مدفوع`, tX + valW + 10, y + 2, tW - valW - 20, { size: 10.5, bold: true, color: due ? '#8a5a00' : '#1b6b3a', fit: true });
            doc.font('Helvetica-Bold').fontSize(10.5).fillColor(due ? '#8a5a00' : '#1b6b3a').text(money(inv.deposit.amount), tX + 10, y + 5, { width: valW, align: 'left', lineBreak: false });
            if (due) {
                w.line(inv.paid > 0.004 ? 'المتبقي من المقدم' : 'يُدفع قبل بدء العمل', tX + valW + 10, y + 22, tW - valW - 20, { size: 9.5, color: '#8a5a00', fit: true });
                doc.font('Helvetica').fontSize(9.5).fillColor('#8a5a00').text(money(inv.deposit.remaining), tX + 10, y + 25, { width: valW, align: 'left', lineBreak: false });
            }
            y += due ? 52 : 32;
        }
        ensureSpace(40);
        for (const [label, value, bold] of [['المدفوع', money(inv.paid)], ['المتبقي', money(inv.balance), true]]) {
            w.line(label, tX + valW + 10, y, tW - valW - 10, { size: 10.5, bold });
            doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).fillColor(COLORS.text).text(value, tX, y + 3, { width: valW, align: 'left', lineBreak: false });
            y += 20;
        }
        if (inv.payments.length) {
            ensureSpace(6 + 20 + 18);
            y += 6;
            w.line('الدفعات المستلمة:', left, y, width, { size: 10, bold: true, color: COLORS.primary });
            y += 20;
            for (const p of inv.payments) {
                ensureSpace(18);
                const line = `${p.paid_on} — ${METHOD_LABELS[p.method] || p.method}${p.reference ? ` (${p.reference})` : ''}${p.note ? ` — ${p.note}` : ''}`;
                w.line(line, left + valW + 10, y, width - valW - 10, { size: 9.5, fit: true });
                doc.font('Helvetica').fontSize(9.5).fillColor(COLORS.text).text(money(p.amount), left, y + 2, { width: valW, align: 'left', lineBreak: false });
                y += 18;
            }
        }
        y += 10;
    }
    if (inv && inv.status === 'cancelled') {
        ensureSpace(26);
        w.line(`أُلغيت هذه الفاتورة: ${inv.cancel_reason || ''}`, left, y, width, { size: 11, bold: true, color: '#c0392b' });
        y += 26;
    }

    // ---- Customer notes, installation note ----
    const notes = [];
    if (quote.notes) notes.push((inv ? 'ملاحظات: ' : 'ملاحظات العميل: ') + quote.notes);
    if (details.fees_note) notes.push(details.fees_note);
    if (details.extra_fees_note) notes.push(details.extra_fees_note);
    for (const n of notes) { ensureSpace(20); y = w.paragraph('• ' + n, left, y, width, { size: 9.5, color: COLORS.light }, fitLine) - 4; }

    // ---- Terms and conditions (admin setting; one term per line, numbered here) ----
    // The same terms on the quote and on its invoice
    const terms = String(settings.quote_terms || '').split('\n')
        .map((t) => t.trim().replace(/^\(?\d+\s*[).-]\s*/, ''))   // drop any typed "1)" — numbers are drawn below
        .filter(Boolean);
    if (terms.length) {
        ensureSpace(40);
        y += 6;
        w.line('الشروط والأحكام:', left, y, width, { size: 11, bold: true, color: COLORS.primary });
        y += 24;
        const numW = 22;
        terms.forEach((term, i) => {
            ensureSpace(22);
            // Number in its own column at the right, so it never mixes into the Arabic text order
            doc.font('Helvetica-Bold').fontSize(9.5).fillColor(COLORS.text)
                .text(`${i + 1})`, right - numW, y + 2.5, { width: numW, align: 'right', lineBreak: false });
            // A long term continues on the next page (ensureSpace above keeps its first line with its number)
            y = w.paragraph(term, left, y, width - numW - 4, { size: 9.5, color: COLORS.text }, fitLine) - 2;
        });
    }

    // ---- Footer (below the bottom margin, so disable it to avoid an automatic page break) ----
    doc.page.margins.bottom = 0;
    doc.fontSize(8).font('Helvetica').fillColor(COLORS.light)
        .text(ref, left, doc.page.height - 30, { width, align: 'center', lineBreak: false });
    doc.end();
    return doc;
}

module.exports = { renderQuotePdf, visualOrder, tokenize, drawable, RtlWriter, pdfDocument, COLORS, LOGO };
