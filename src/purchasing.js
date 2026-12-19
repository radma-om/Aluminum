/* =============================================================
   Suppliers and purchases (3.85.0, ERP phase 3 — docs/erp/2026-12-18-erp-analysis-plan.md).
   - Suppliers: one record each (code, contacts, currency, payment terms); the supplier names already
     typed on the purchase-price log are linked on request, never guessed silently.
   - Purchase order → goods receipts (partial or full) → supplier bill → payments. A bill may also be
     direct (no order), and a service line has no receipt.
   - Matching per order line: ordered, received, billed, and the price difference; a bill that runs
     ahead of what was received is «awaiting receipt» and is posted only with a recorded reason.
   - One supplier bill number per supplier (the internal PB- number is separate); a resend of a
     receipt, a bill or a payment with the same key does nothing.
   - Landed cost: the shipping / customs on a bill (OMR) spread over its product lines by value,
     quantity or weight, to the baisa (the rounding baisa to the largest shares, recorded); VAT is
     never part of the cost.
   - Posting a bill writes each product line into the existing purchase-price log (`purchases`) —
     the one source of a product's cost — with the same rule as before: a manual-priced product takes
     the newest cost; an older bill entered late is recorded, not applied; LME-priced slats are never
     touched (the calculators keep their pricing).
   - Payments in OMR, allocated to one or several open bills, never beyond what is open.
   Money: OMR in baisa (integers, *_bz); a supplier price in its own currency (REAL) with the rate
   (OMR per one unit) kept as it was on the day.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const bz = (omr) => Math.round(Number(omr) * 1000);
const omr = (b) => Math.round(Number(b || 0)) / 1000;
const r4 = (n) => Math.round(Number(n) * 10000) / 10000;
const inventory = require('./inventory');
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));
const today = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
const EPS = 0.00005;
const METHODS = { cash: 'نقداً', bank: 'تحويل بنكي', cheque: 'شيك', card: 'بطاقة', other: 'أخرى' };
const ALLOCATION = { value: 'حسب القيمة', quantity: 'حسب الكمية', weight: 'حسب الوزن' };
const PO_STATES = { draft: 'مسودة', approved: 'معتمد', partial: 'مستلم جزئياً', received: 'مستلم', closed: 'مغلق', cancelled: 'ملغى' };
const BILL_STATES = { draft: 'مسودة', posted: 'مرحّلة', cancelled: 'ملغاة' };

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS suppliers (
            id                 INTEGER PRIMARY KEY AUTOINCREMENT,
            code               TEXT NOT NULL UNIQUE,
            name               TEXT NOT NULL,
            contact_person     TEXT,
            phone              TEXT,
            email              TEXT,
            currency           TEXT NOT NULL DEFAULT 'OMR',
            payment_terms_days INTEGER,
            address            TEXT,
            tax_number         TEXT,
            notes              TEXT,
            active             INTEGER NOT NULL DEFAULT 1,
            created_by         TEXT,
            created_at         TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS purchase_orders (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            number         TEXT NOT NULL UNIQUE,
            supplier_id    INTEGER NOT NULL REFERENCES suppliers(id),
            order_date     TEXT NOT NULL,
            expected_date  TEXT,
            currency       TEXT NOT NULL DEFAULT 'OMR',
            exchange_rate  REAL NOT NULL DEFAULT 1,
            status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'partial', 'received', 'closed', 'cancelled')),
            notes          TEXT,
            cancel_reason  TEXT,
            created_by     TEXT, created_by_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            approved_by    TEXT, approved_at TEXT
        );
        CREATE TABLE IF NOT EXISTS purchase_order_lines (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            po_id        INTEGER NOT NULL REFERENCES purchase_orders(id),
            product_id   INTEGER REFERENCES products(id),
            description  TEXT NOT NULL,
            unit         TEXT,
            is_service   INTEGER NOT NULL DEFAULT 0,
            quantity     REAL NOT NULL CHECK (quantity > 0),
            unit_price   REAL NOT NULL CHECK (unit_price >= 0)
        );
        CREATE TABLE IF NOT EXISTS goods_receipts (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            number          TEXT NOT NULL UNIQUE,
            supplier_id     INTEGER NOT NULL REFERENCES suppliers(id),
            po_id           INTEGER REFERENCES purchase_orders(id),
            receipt_date    TEXT NOT NULL,
            status          TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'cancelled')),
            notes           TEXT,
            cancel_reason   TEXT,
            idempotency_key TEXT UNIQUE,
            created_by      TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS goods_receipt_lines (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            receipt_id  INTEGER NOT NULL REFERENCES goods_receipts(id),
            po_line_id  INTEGER REFERENCES purchase_order_lines(id),
            product_id  INTEGER REFERENCES products(id),
            description TEXT NOT NULL,
            quantity    REAL NOT NULL CHECK (quantity > 0)
        );
        CREATE TABLE IF NOT EXISTS supplier_bills (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            number           TEXT NOT NULL UNIQUE,
            supplier_id      INTEGER NOT NULL REFERENCES suppliers(id),
            supplier_ref     TEXT,
            po_id            INTEGER REFERENCES purchase_orders(id),
            bill_date        TEXT NOT NULL,
            due_date         TEXT,
            currency         TEXT NOT NULL DEFAULT 'OMR',
            exchange_rate    REAL NOT NULL DEFAULT 1,
            subtotal         REAL NOT NULL DEFAULT 0,
            vat              REAL NOT NULL DEFAULT 0,
            extra_bz         INTEGER NOT NULL DEFAULT 0,
            extra_label      TEXT,
            allocation       TEXT NOT NULL DEFAULT 'value' CHECK (allocation IN ('value', 'quantity', 'weight')),
            total_bz         INTEGER NOT NULL DEFAULT 0,
            status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
            match_json       TEXT,
            exception_reason TEXT,
            notes            TEXT,
            cancel_reason    TEXT,
            idempotency_key  TEXT UNIQUE,
            created_by       TEXT, created_by_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            posted_by        TEXT, posted_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS supplier_bills_ref ON supplier_bills (supplier_id, supplier_ref) WHERE supplier_ref IS NOT NULL AND status != 'cancelled';
        CREATE TABLE IF NOT EXISTS supplier_bill_lines (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            bill_id      INTEGER NOT NULL REFERENCES supplier_bills(id),
            po_line_id   INTEGER REFERENCES purchase_order_lines(id),
            product_id   INTEGER REFERENCES products(id),
            description  TEXT NOT NULL,
            unit         TEXT,
            is_service   INTEGER NOT NULL DEFAULT 0,
            quantity     REAL NOT NULL CHECK (quantity > 0),
            unit_price   REAL NOT NULL CHECK (unit_price >= 0),
            weight       REAL,
            landed_bz    INTEGER NOT NULL DEFAULT 0,
            unit_cost_bz INTEGER,
            purchase_id  INTEGER
        );
        CREATE TABLE IF NOT EXISTS supplier_payments (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            number          TEXT NOT NULL UNIQUE,
            supplier_id     INTEGER NOT NULL REFERENCES suppliers(id),
            amount_bz       INTEGER NOT NULL CHECK (amount_bz > 0),
            paid_on         TEXT NOT NULL,
            method          TEXT NOT NULL,
            reference       TEXT,
            note            TEXT,
            status          TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
            reverse_reason  TEXT,
            idempotency_key TEXT UNIQUE,
            created_by      TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS supplier_payment_allocations (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            payment_id  INTEGER NOT NULL REFERENCES supplier_payments(id),
            bill_id     INTEGER NOT NULL REFERENCES supplier_bills(id),
            amount_bz   INTEGER NOT NULL CHECK (amount_bz > 0)
        );
        CREATE INDEX IF NOT EXISTS supplier_payment_alloc_bill ON supplier_payment_allocations (bill_id);
    `);
    const add = (table, col, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
    // The purchase-price log learns where a line came from (a posted bill), never the other way round
    add('purchases', 'supplier_id', 'INTEGER');
    add('purchases', 'bill_id', 'INTEGER');
    // A cost line of a cancelled bill: kept as history, never read as a live cost (Codex #289)
    add('purchases', 'voided', 'INTEGER NOT NULL DEFAULT 0');
}

const nextNumber = (db, table, prefix, date) => {
    const p = `${prefix}-${String(date).slice(0, 4)}-`;
    const last = db.prepare(`SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS n FROM ${table} WHERE number LIKE ?`).get(p.length + 1, p + '%').n || 0;
    return p + String(last + 1).padStart(4, '0');
};

/* ------------------------------ Suppliers ------------------------------ */

function cleanSupplier(input, partial = false) {
    const out = {};
    if (!partial || input.name !== undefined) { out.name = clip(input.name, 120); if (!out.name) throw err(400, 'اكتب اسم المورد'); }
    for (const [k, n] of [['contact_person', 120], ['address', 200], ['tax_number', 40], ['notes', 1000]]) if (!partial || input[k] !== undefined) out[k] = clip(input[k], n) || null;
    if (!partial || input.phone !== undefined) out.phone = clip(input.phone, 30).replace(/[^\d+ ]/g, '') || null;
    if (!partial || input.email !== undefined) {
        const e = clip(input.email, 120).toLowerCase();
        if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw err(400, 'البريد الإلكتروني غير صالح');
        out.email = e || null;
    }
    if (!partial || input.currency !== undefined) { out.currency = clip(input.currency || 'OMR', 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(out.currency)) throw err(400, 'رمز العملة من 3 أحرف (OMR، USD، AED…)'); }
    if (!partial || input.payment_terms_days !== undefined) {
        const d = input.payment_terms_days === '' || input.payment_terms_days === null || input.payment_terms_days === undefined ? null : Number(input.payment_terms_days);
        if (d !== null && (!Number.isInteger(d) || d < 0 || d > 365)) throw err(400, 'مدة السداد بالأيام (0–365)');
        out.payment_terms_days = d;
    }
    if (input.active !== undefined) out.active = input.active ? 1 : 0;
    return out;
}

function createSupplier(db, input, actor) {
    ensureTables(db);
    const s = cleanSupplier(input);
    if (db.prepare('SELECT 1 FROM suppliers WHERE lower(name) = lower(?)').get(s.name)) throw err(400, 'يوجد مورد بهذا الاسم');
    let code = clip(input.code, 20);
    if (code && db.prepare('SELECT 1 FROM suppliers WHERE code = ?').get(code)) throw err(400, 'كود المورد مستخدم');
    if (!code) { const n = (db.prepare("SELECT MAX(CAST(substr(code, 3) AS INTEGER)) AS n FROM suppliers WHERE code LIKE 'S-%'").get().n || 0) + 1; code = `S-${String(n).padStart(4, '0')}`; }
    const id = Number(db.prepare(`INSERT INTO suppliers (code, name, contact_person, phone, email, currency, payment_terms_days, address, tax_number, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code, s.name, s.contact_person, s.phone, s.email, s.currency, s.payment_terms_days, s.address, s.tax_number, s.notes, actor ? actor.name : null).lastInsertRowid);
    return supplier(db, id);
}

function updateSupplier(db, id, input) {
    ensureTables(db);
    const cur = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(id));
    if (!cur) throw err(404, 'المورد غير موجود');
    const s = cleanSupplier(input, true);
    if (s.name && db.prepare('SELECT 1 FROM suppliers WHERE lower(name) = lower(?) AND id != ?').get(s.name, cur.id)) throw err(400, 'يوجد مورد بهذا الاسم');
    if (Object.keys(s).length) db.prepare(`UPDATE suppliers SET ${Object.keys(s).map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(s), cur.id);
    return supplier(db, cur.id);
}

/* What is open with a supplier: posted bills less the payments allocated to them */
const billOpen = (db, billId) => {
    const b = db.prepare('SELECT total_bz, status FROM supplier_bills WHERE id = ?').get(billId);
    if (!b || b.status !== 'posted') return 0;
    const paid = db.prepare(`SELECT IFNULL(SUM(a.amount_bz), 0) AS s FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
        WHERE a.bill_id = ? AND p.status = 'posted'`).get(billId).s;
    return b.total_bz - paid;
};

function supplier(db, id) {
    ensureTables(db);
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(id));
    if (!s) throw err(404, 'المورد غير موجود');
    const bills = db.prepare("SELECT id FROM supplier_bills WHERE supplier_id = ? AND status = 'posted'").all(s.id);
    const due = bills.reduce((t, b) => t + billOpen(db, b.id), 0);
    const unapplied = db.prepare(`SELECT IFNULL(SUM(p.amount_bz - IFNULL((SELECT SUM(a.amount_bz) FROM supplier_payment_allocations a WHERE a.payment_id = p.id), 0)), 0) AS s
        FROM supplier_payments p WHERE p.supplier_id = ? AND p.status = 'posted'`).get(s.id).s;
    const last = db.prepare("SELECT MAX(bill_date) AS d FROM supplier_bills WHERE supplier_id = ? AND status = 'posted'").get(s.id).d;
    return { ...s, due: omr(due), unapplied: omr(unapplied), last_supply: last, open_bills: bills.filter((b) => billOpen(db, b.id) > 0).length };
}

const SUPPLIER_SORTS = { code: 'code', name: 'name', due: 'due_bz', last_supply: "IFNULL(last_supply, '')" };
function suppliers(db, { q = '', active = '', page = 1, size = 20, sort = 'name', dir = 'asc' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (q) { const like = `%${clip(q, 60)}%`; where.push('(s.name LIKE ? OR s.code LIKE ? OR IFNULL(s.phone, \'\') LIKE ? OR IFNULL(s.email, \'\') LIKE ?)'); args.push(like, like, like, like); }
    if (active === '1' || active === '0') { where.push('s.active = ?'); args.push(Number(active)); }
    const base = `SELECT s.*,
        IFNULL((SELECT SUM(b.total_bz) FROM supplier_bills b WHERE b.supplier_id = s.id AND b.status = 'posted'), 0)
          - IFNULL((SELECT SUM(a.amount_bz) FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id JOIN supplier_bills b ON b.id = a.bill_id
                    WHERE b.supplier_id = s.id AND b.status = 'posted' AND p.status = 'posted'), 0) AS due_bz,
        (SELECT MAX(bill_date) FROM supplier_bills b WHERE b.supplier_id = s.id AND b.status = 'posted') AS last_supply
        FROM suppliers s ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const n = [20, 50, 100].includes(Number(size)) ? Number(size) : 20;
    const p = Math.max(Math.floor(Number(page)) || 1, 1);
    const d = dir === 'desc' ? 'DESC' : 'ASC';
    const t = db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(due_bz), 0) AS due FROM (${base})`).get(...args);
    const rows = db.prepare(`${base} ORDER BY ${SUPPLIER_SORTS[sort] || 'name'} ${d}, id ${d} LIMIT ? OFFSET ?`).all(...args, n, (p - 1) * n);
    return { suppliers: rows.map(({ due_bz, ...r }) => ({ ...r, due: omr(due_bz) })), total: t.n, page: p, size: n, totals: { due: omr(t.due), currency: 'OMR' } };
}

/* The supplier names typed on the purchase-price log, not yet linked: a preview, then linked on request */
function legacyNames(db) {
    ensureTables(db);
    return db.prepare(`SELECT TRIM(supplier) AS name, COUNT(*) AS lines, MAX(purchased_at) AS last FROM purchases
        WHERE supplier_id IS NULL AND TRIM(IFNULL(supplier, '')) != '' GROUP BY lower(TRIM(supplier)) ORDER BY lines DESC`).all();
}
function linkLegacyNames(db, actor) {
    ensureTables(db);
    return tx(db, () => {
        let created = 0, linked = 0;
        for (const r of legacyNames(db)) {
            let s = db.prepare('SELECT id FROM suppliers WHERE lower(name) = lower(?)').get(r.name);
            if (!s) { s = createSupplier(db, { name: r.name }, actor); created += 1; }
            linked += Number(db.prepare("UPDATE purchases SET supplier_id = ? WHERE supplier_id IS NULL AND lower(TRIM(supplier)) = lower(?)").run(s.id, r.name).changes);
        }
        return { created, linked };
    });
}

/* ------------------------------ Lines (orders and bills) ------------------------------ */

function cleanLines(db, lines) {
    if (!Array.isArray(lines) || !lines.length) throw err(400, 'أضف بنداً واحداً على الأقل');
    if (lines.length > 200) throw err(400, 'البنود أكثر من 200');
    return lines.map((l, i) => {
        const product = l.product_id ? db.prepare('SELECT id, name, unit, weight_per_meter FROM products WHERE id = ?').get(Number(l.product_id)) : null;
        if (l.product_id && !product) throw err(400, `البند ${i + 1}: المنتج غير موجود`);
        const description = clip(l.description, 200) || (product ? product.name : '');
        if (!description) throw err(400, `البند ${i + 1}: اكتب الوصف أو اختر منتجاً`);
        const quantity = r4(l.quantity);
        if (!(quantity > 0)) throw err(400, `البند ${i + 1}: الكمية`);
        const unitPrice = r4(l.unit_price);
        if (!Number.isFinite(unitPrice) || unitPrice < 0) throw err(400, `البند ${i + 1}: السعر`);
        const weight = l.weight === undefined || l.weight === '' || l.weight === null ? null : Number(l.weight);
        if (weight !== null && !(weight >= 0)) throw err(400, `البند ${i + 1}: الوزن`);
        return { product_id: product ? product.id : null, description, unit: clip(l.unit, 20) || (product ? product.unit : null), is_service: l.is_service ? 1 : 0, quantity, unit_price: unitPrice, weight, po_line_id: l.po_line_id ? Number(l.po_line_id) : null };
    });
}

const cleanRate = (currency, rate) => {
    const c = clip(currency || 'OMR', 3).toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw err(400, 'رمز العملة');
    const r = c === 'OMR' ? 1 : Number(rate);
    if (!(r > 0)) throw err(400, 'سعر الصرف: كم ريالاً عُمانياً للوحدة الواحدة من العملة');
    return { currency: c, exchange_rate: r };
};

/* ------------------------------ Purchase orders and receipts ------------------------------ */

function createOrder(db, input, actor) {
    ensureTables(db);
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND active = 1').get(Number(input.supplier_id));
    if (!s) throw err(400, 'اختر مورداً فعّالاً');
    const date = isDate(input.order_date) ? input.order_date : today();
    const lines = cleanLines(db, input.lines);
    const { currency, exchange_rate } = cleanRate(input.currency || s.currency, input.exchange_rate);
    return tx(db, () => {
        const number = nextNumber(db, 'purchase_orders', 'PO', date);
        const id = Number(db.prepare('INSERT INTO purchase_orders (number, supplier_id, order_date, expected_date, currency, exchange_rate, notes, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(number, s.id, date, isDate(input.expected_date) ? input.expected_date : null, currency, exchange_rate, clip(input.notes, 1000) || null, actor.name, actor.id ?? null).lastInsertRowid);
        const ins = db.prepare('INSERT INTO purchase_order_lines (po_id, product_id, description, unit, is_service, quantity, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const l of lines) ins.run(id, l.product_id, l.description, l.unit, l.is_service, l.quantity, l.unit_price);
        return order(db, id);
    });
}

function approveOrder(db, id, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'اعتماد أمر الشراء للمديرين');
    const o = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(id));
    if (!o) throw err(404, 'أمر الشراء غير موجود');
    if (o.status !== 'draft') throw err(400, 'أمر الشراء ليس مسودة');
    db.prepare("UPDATE purchase_orders SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?").run(actor.name, o.id);
    return order(db, o.id);
}

function cancelOrder(db, id, reason, actor) {
    ensureTables(db);
    const why = clip(reason, 300);
    if (!why) throw err(400, 'اكتب سبب الإلغاء');
    const o = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(id));
    if (!o) throw err(404, 'أمر الشراء غير موجود');
    if (['cancelled', 'closed'].includes(o.status)) throw err(400, 'أمر الشراء منتهٍ');
    if (db.prepare("SELECT 1 FROM goods_receipts WHERE po_id = ? AND status = 'posted'").get(o.id)) throw err(400, 'على الأمر استلامات — أغلقه بدل إلغائه');
    db.prepare("UPDATE purchase_orders SET status = 'cancelled', cancel_reason = ? WHERE id = ?").run(`${why} (${actor.name})`, o.id);
    return order(db, o.id);
}

/* Per order line: ordered, received (posted receipts), billed (posted bills) */
function orderLines(db, poId) {
    return db.prepare('SELECT * FROM purchase_order_lines WHERE po_id = ? ORDER BY id').all(poId).map((l) => {
        const received = db.prepare("SELECT IFNULL(SUM(rl.quantity), 0) AS q FROM goods_receipt_lines rl JOIN goods_receipts r ON r.id = rl.receipt_id WHERE rl.po_line_id = ? AND r.status = 'posted'").get(l.id).q;
        const billed = db.prepare("SELECT IFNULL(SUM(bl.quantity), 0) AS q FROM supplier_bill_lines bl JOIN supplier_bills b ON b.id = bl.bill_id WHERE bl.po_line_id = ? AND b.status = 'posted'").get(l.id).q;
        return { ...l, received: r4(received), billed: r4(billed), to_receive: r4(Math.max(0, l.quantity - received)), to_bill: r4(Math.max(0, l.quantity - billed)) };
    });
}

function refreshOrderStatus(db, poId) {
    const o = db.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(poId);
    if (!o || ['draft', 'cancelled', 'closed'].includes(o.status)) return;
    const lines = orderLines(db, poId).filter((l) => !l.is_service);
    const any = lines.some((l) => l.received > EPS);
    const all = lines.length && lines.every((l) => l.received >= l.quantity - EPS);
    db.prepare('UPDATE purchase_orders SET status = ? WHERE id = ?').run(all ? 'received' : any ? 'partial' : 'approved', poId);
}

function order(db, id) {
    ensureTables(db);
    const o = db.prepare('SELECT o.*, s.name AS supplier_name, s.code AS supplier_code FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = ?').get(Number(id));
    if (!o) throw err(404, 'أمر الشراء غير موجود');
    const lines = orderLines(db, o.id);
    const total = lines.reduce((s, l) => s + l.quantity * l.unit_price, 0);
    return {
        ...o, status_label: PO_STATES[o.status], lines, total: r4(total), total_omr: omr(bz(total * o.exchange_rate)),
        receipts: db.prepare('SELECT id, number, receipt_date, status, created_by FROM goods_receipts WHERE po_id = ? ORDER BY id').all(o.id),
        bills: db.prepare('SELECT id, number, supplier_ref, bill_date, status, total_bz FROM supplier_bills WHERE po_id = ? ORDER BY id').all(o.id).map((b) => ({ ...b, total: omr(b.total_bz) }))
    };
}

function orders(db, { supplier_id = null, status = '' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (supplier_id) { where.push('o.supplier_id = ?'); args.push(Number(supplier_id)); }
    if (status && PO_STATES[status]) { where.push('o.status = ?'); args.push(status); }
    return db.prepare(`SELECT o.id FROM purchase_orders o ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.id DESC LIMIT 200`).all(...args).map((r) => order(db, r.id));
}

/* Goods in (partial or full) against an order, or direct; received quantity never above what is still due on the line */
function receive(db, input, actor) {
    ensureTables(db);
    const key = clip(input.idempotency_key, 80) || null;
    const date = isDate(input.receipt_date) ? input.receipt_date : today();
    return tx(db, () => {
        if (key) { const had = db.prepare('SELECT * FROM goods_receipts WHERE idempotency_key = ?').get(key); if (had) return { ...receipt(db, had.id), replayed: true }; }
        let o = null;
        if (input.po_id) {
            o = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(input.po_id));
            if (!o) throw err(404, 'أمر الشراء غير موجود');
            if (!['approved', 'partial'].includes(o.status)) throw err(400, o.status === 'draft' ? 'يُعتمد أمر الشراء قبل الاستلام' : 'أمر الشراء مستلم أو منتهٍ');
        }
        const supplierId = o ? o.supplier_id : Number(input.supplier_id);
        if (!db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(supplierId)) throw err(400, 'اختر المورد');
        const want = (Array.isArray(input.lines) ? input.lines : []).filter((l) => Number(l.quantity) > 0);
        if (!want.length) throw err(400, 'اكتب الكميات المستلمة');
        const due = o ? new Map(orderLines(db, o.id).map((l) => [l.id, l])) : null;
        // One entry per order line, so the remaining quantity is checked once (Codex #289)
        if (o && new Set(want.map((l) => Number(l.po_line_id))).size !== want.length) throw err(400, 'بند أمر الشراء مكرر في الاستلام — اجمع كميته في سطر واحد');
        const lines = want.map((l, i) => {
            if (o) {
                const pl = due.get(Number(l.po_line_id));
                if (!pl) throw err(400, `البند ${i + 1}: ليس من أمر الشراء`);
                if (pl.is_service) throw err(400, `«${pl.description}» خدمة — لا استلام لها`);
                const q = r4(l.quantity);
                if (q > pl.to_receive + EPS) throw err(400, `«${pl.description}»: المستلم ${q} أكبر من المتبقي ${pl.to_receive}`);
                return { po_line_id: pl.id, product_id: pl.product_id, description: pl.description, quantity: q };
            }
            const [c] = cleanLines(db, [{ ...l, unit_price: 0 }]);
            return { po_line_id: null, product_id: c.product_id, description: c.description, quantity: c.quantity };
        });
        const number = nextNumber(db, 'goods_receipts', 'GR', date);
        const id = Number(db.prepare('INSERT INTO goods_receipts (number, supplier_id, po_id, receipt_date, notes, idempotency_key, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(number, supplierId, o ? o.id : null, date, clip(input.notes, 500) || null, key, actor.name).lastInsertRowid);
        const ins = db.prepare('INSERT INTO goods_receipt_lines (receipt_id, po_line_id, product_id, description, quantity) VALUES (?, ?, ?, ?, ?)');
        for (const l of lines) ins.run(id, l.po_line_id, l.product_id, l.description, l.quantity);
        if (o) refreshOrderStatus(db, o.id);
        stockIn(db, id, number, want, lines, input, actor);
        return receipt(db, id);
    });
}

/* Into stock (3.86.0): the items followed in the inventory enter the chosen place — by count; a slat by
   its pieces per length ({ length_cm, qty }) as delivered: from a factory by weight (377 × 4.20 m), from a
   wholesaler by the square metre of the gate (415×330 → 39 × 4.15 m) — the count is typed by hand. `extras`:
   what came with a line without a price of its own (the Starter and End slots of a wholesaler's gate) */
function stockIn(db, receiptId, number, want, lines, input, actor) {
    const tracked = lines.map((l, i) => ({ l, raw: want[i], it: l.product_id ? inventory.item(db, l.product_id) : null })).filter((x) => x.it && x.it.tracked);
    const extras = (Array.isArray(input.extras) ? input.extras : []).filter((x) => Number(x.qty) > 0);
    if (!tracked.length && !extras.length) return null;
    if (!input.warehouse_id) throw err(400, 'اختر المستودع الذي تدخله البضاعة');
    const stock = [];
    const whole = (desc, q) => { if (!Number.isInteger(Number(q))) throw err(400, `«${desc}»: عدد الشرائح عدد صحيح`); return Number(q); };
    for (const { l, raw, it } of tracked) {
        if (!it.by_length) { stock.push({ product_id: l.product_id, qty: l.quantity }); continue; }
        const pieces = (Array.isArray(raw.pieces) ? raw.pieces : []).filter((p) => Number(p.qty) > 0);
        if (!pieces.length) throw err(400, `«${l.description}»: اكتب عدد الشرائح لكل طول`);
        for (const p of pieces) stock.push({ product_id: l.product_id, length_cm: p.length_cm, qty: whole(l.description, p.qty) });
    }
    for (const x of extras) {
        const it = inventory.item(db, x.product_id);
        if (!it.tracked) throw err(400, `«${it.product.name}» غير مُفعَّل في المخزون`);
        stock.push({ product_id: it.product.id, length_cm: it.by_length ? x.length_cm : null, qty: it.by_length ? whole(it.product.name, x.qty) : Number(x.qty) });
    }
    return inventory.receive(db, { warehouse_id: input.warehouse_id, lines: stock, ref_type: 'goods_receipt', ref_id: receiptId, ref_key: String(receiptId), note: `استلام ${number}` }, actor);
}

function receipt(db, id) {
    const r = db.prepare('SELECT r.*, s.name AS supplier_name FROM goods_receipts r JOIN suppliers s ON s.id = r.supplier_id WHERE r.id = ?').get(Number(id));
    if (!r) throw err(404, 'الاستلام غير موجود');
    inventory.ensureTables(db);
    const stock = db.prepare("SELECT id, number, status FROM stock_docs WHERE ref_type = 'goods_receipt' AND ref_key = ? ORDER BY id DESC").get(String(r.id)) || null;
    return { ...r, lines: db.prepare('SELECT * FROM goods_receipt_lines WHERE receipt_id = ? ORDER BY id').all(r.id), stock_doc: stock };
}

function cancelReceipt(db, id, reason, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'إلغاء الاستلام للمديرين');
    const why = clip(reason, 300);
    if (!why) throw err(400, 'اكتب سبب الإلغاء');
    return tx(db, () => {
        const r = db.prepare('SELECT * FROM goods_receipts WHERE id = ?').get(Number(id));
        if (!r) throw err(404, 'الاستلام غير موجود');
        if (r.status !== 'posted') throw err(400, 'الاستلام ملغى');
        db.prepare("UPDATE goods_receipts SET status = 'cancelled', cancel_reason = ? WHERE id = ?").run(`${why} (${actor.name})`, r.id);
        if (r.po_id) refreshOrderStatus(db, r.po_id);
        // What it brought into stock leaves again — refused if it was already issued
        inventory.undoRef(db, 'goods_receipt', r.id, `إلغاء الاستلام ${r.number}: ${why}`, actor);
        return receipt(db, r.id);
    });
}

/* ------------------------------ Supplier bills ------------------------------ */

/* The landed cost (baisa) spread over the product lines: by value (in OMR), quantity or weight;
   whole baisa, the remaining baisa to the largest remainders (then the line order) */
function allocate(lines, extraBz, method, rate) {
    const goods = lines.map((l, i) => ({ i, l })).filter((x) => !x.l.is_service);
    const out = lines.map(() => 0);
    if (!extraBz || !goods.length) return out;
    const basis = goods.map((x) => (method === 'quantity' ? x.l.quantity : method === 'weight' ? Number(x.l.weight || 0) : x.l.quantity * x.l.unit_price * rate));
    const sum = basis.reduce((s, v) => s + v, 0);
    if (!(sum > 0)) throw err(400, method === 'weight' ? 'التوزيع حسب الوزن يحتاج وزن كل بند' : 'لا أساس لتوزيع المصروفات');
    const exact = basis.map((v) => (extraBz * v) / sum);
    const floor = exact.map(Math.floor);
    let left = extraBz - floor.reduce((s, v) => s + v, 0);
    const order = exact.map((v, k) => ({ k, rest: v - floor[k] })).sort((a, b) => b.rest - a.rest || a.k - b.k);
    for (const o of order) { if (left <= 0) break; floor[o.k] += 1; left -= 1; }
    goods.forEach((x, k) => { out[x.i] = floor[k]; });
    return out;
}

function totalsOf(lines, vat, rate, extraBz) {
    const subtotal = r4(lines.reduce((s, l) => s + l.quantity * l.unit_price, 0));
    const v = r4(vat || 0);
    return { subtotal, vat: v, total_bz: bz((subtotal + v) * rate) + extraBz };
}

function createBill(db, input, actor) {
    ensureTables(db);
    const key = clip(input.idempotency_key, 80) || null;
    const date = isDate(input.bill_date) ? input.bill_date : today();
    const due = input.due_date ? String(input.due_date) : null;
    if (due && (!isDate(due) || due < date)) throw err(400, 'تاريخ الاستحقاق لا يسبق تاريخ الفاتورة');
    const ref = clip(input.supplier_ref, 60) || null;
    const extraBz = bz(input.extra_cost || 0);
    if (extraBz < 0) throw err(400, 'المصروفات الإضافية');
    const allocation = ALLOCATION[input.allocation] ? input.allocation : 'value';
    return tx(db, () => {
        if (key) { const had = db.prepare('SELECT id FROM supplier_bills WHERE idempotency_key = ?').get(key); if (had) return { ...bill(db, had.id), replayed: true }; }
        let o = null;
        if (input.po_id) {
            o = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(Number(input.po_id));
            if (!o || ['draft', 'cancelled'].includes(o.status)) throw err(400, 'أمر الشراء غير معتمد أو ملغى');
        }
        const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(o ? o.supplier_id : Number(input.supplier_id));
        if (!s) throw err(400, 'اختر المورد');
        if (ref && db.prepare("SELECT number FROM supplier_bills WHERE supplier_id = ? AND supplier_ref = ? AND status != 'cancelled'").get(s.id, ref)) {
            throw err(409, `رقم فاتورة المورد «${ref}» مسجّل من قبل لهذا المورد`);
        }
        const lines = cleanLines(db, input.lines);
        if (o) {
            const mine = new Set(db.prepare('SELECT id FROM purchase_order_lines WHERE po_id = ?').all(o.id).map((x) => x.id));
            for (const l of lines) if (l.po_line_id && !mine.has(l.po_line_id)) throw err(400, 'بند ليس من أمر الشراء');
            // One bill line per order line, so the matching counts the whole quantity (Codex #289)
            const refs = lines.filter((l) => l.po_line_id).map((l) => l.po_line_id);
            if (new Set(refs).size !== refs.length) throw err(400, 'بند أمر الشراء مكرر في الفاتورة — اجمع كميته في سطر واحد');
        }
        const { currency, exchange_rate } = cleanRate(input.currency || (o ? o.currency : s.currency), input.exchange_rate || (o ? o.exchange_rate : null));
        const t = totalsOf(lines, input.vat, exchange_rate, extraBz);
        const number = nextNumber(db, 'supplier_bills', 'PB', date);
        const terms = s.payment_terms_days;
        const dueDate = due || (terms != null ? new Date(Date.parse(date + 'T00:00:00Z') + terms * 86400000).toISOString().slice(0, 10) : null);
        const id = Number(db.prepare(`INSERT INTO supplier_bills (number, supplier_id, supplier_ref, po_id, bill_date, due_date, currency, exchange_rate, subtotal, vat, extra_bz, extra_label, allocation, total_bz, notes, idempotency_key, created_by, created_by_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(number, s.id, ref, o ? o.id : null, date, dueDate, currency, exchange_rate, t.subtotal, t.vat, extraBz,
            clip(input.extra_label, 120) || null, allocation, t.total_bz, clip(input.notes, 1000) || null, key, actor.name, actor.id ?? null).lastInsertRowid);
        const landed = allocate(lines, extraBz, allocation, exchange_rate);
        const ins = db.prepare('INSERT INTO supplier_bill_lines (bill_id, po_line_id, product_id, description, unit, is_service, quantity, unit_price, weight, landed_bz, unit_cost_bz) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        lines.forEach((l, i) => ins.run(id, l.po_line_id, l.product_id, l.description, l.unit, l.is_service, l.quantity, l.unit_price, l.weight, landed[i],
            Math.round((l.unit_price * exchange_rate * 1000 * l.quantity + landed[i]) / l.quantity)));
        return bill(db, id);
    });
}

/* Each order line on the bill: ordered, received, billed so far (other posted bills) + this bill, and the price against the order */
function matchOf(db, b, lines) {
    if (!b.po_id) return { status: 'direct', label: 'فاتورة مباشرة (بلا أمر شراء)', lines: [] };
    const po = new Map(orderLines(db, b.po_id).map((l) => [l.id, l]));
    const out = [];
    for (const l of lines.filter((x) => x.po_line_id)) {
        const p = po.get(l.po_line_id);
        const before = b.status === 'posted' ? p.billed - l.quantity : p.billed;
        const billed = r4(before + l.quantity);
        const issues = [];
        if (!p.is_service && billed > p.received + EPS) issues.push(`مفوتر ${billed} والمستلم ${p.received}`);
        if (billed > p.quantity + EPS) issues.push(`مفوتر ${billed} أكثر من المطلوب ${p.quantity}`);
        if (Math.abs(l.unit_price - p.unit_price) > EPS) issues.push(`السعر ${l.unit_price} والأمر ${p.unit_price}`);
        out.push({ po_line_id: p.id, description: p.description, ordered: p.quantity, received: p.received, billed, price_order: p.unit_price, price_bill: l.unit_price, issues });
    }
    const bad = out.some((x) => x.issues.length);
    const waiting = out.some((x) => x.issues.some((i) => i.startsWith('مفوتر') && i.includes('المستلم')));
    return { status: bad ? (waiting ? 'awaiting_receipt' : 'difference') : 'matched', label: bad ? (waiting ? 'بانتظار الاستلام' : 'فرق في الكمية أو السعر') : 'مطابقة', lines: out };
}

function bill(db, id) {
    ensureTables(db);
    const b = db.prepare('SELECT b.*, s.name AS supplier_name, s.code AS supplier_code FROM supplier_bills b JOIN suppliers s ON s.id = b.supplier_id WHERE b.id = ?').get(Number(id));
    if (!b) throw err(404, 'فاتورة المورد غير موجودة');
    const lines = db.prepare('SELECT * FROM supplier_bill_lines WHERE bill_id = ? ORDER BY id').all(b.id).map((l) => ({ ...l, landed: omr(l.landed_bz), unit_cost: l.unit_cost_bz == null ? null : omr(l.unit_cost_bz) }));
    const open = b.status === 'posted' ? billOpen(db, b.id) : 0;
    const payments = db.prepare(`SELECT p.id, p.number, p.paid_on, p.method, p.status, a.amount_bz FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id WHERE a.bill_id = ? ORDER BY p.id`).all(b.id)
        .map((p) => ({ ...p, amount: omr(p.amount_bz) }));
    const paid = payments.filter((p) => p.status === 'posted').reduce((s, p) => s + p.amount_bz, 0);
    return {
        ...b, status_label: BILL_STATES[b.status], total: omr(b.total_bz), extra: omr(b.extra_bz), allocation_label: ALLOCATION[b.allocation],
        lines, match: b.status === 'posted' && b.match_json ? JSON.parse(b.match_json) : matchOf(db, b, lines),
        paid: omr(paid), open: omr(open), pay_state: b.status !== 'posted' ? b.status : open <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid', payments
    };
}

/* Posting: the bill becomes payable and its product lines enter the purchase-price log (the cost) once */
function postBill(db, id, { exception_reason = '' } = {}, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'ترحيل فاتورة المورد للمديرين');
    return tx(db, () => {
        const b = bill(db, id);
        if (b.status === 'posted') return { ...b, replayed: true, costs: [] };
        if (b.status !== 'draft') throw err(400, 'الفاتورة ملغاة');
        const m = matchOf(db, b, b.lines);
        const why = clip(exception_reason, 300);
        if (!['matched', 'direct'].includes(m.status) && !why) throw err(409, `${m.label}: ${m.lines.flatMap((x) => x.issues).join('؛ ')} — اكتب سبب قبول الاستثناء للترحيل`);
        db.prepare("UPDATE supplier_bills SET status = 'posted', posted_by = ?, posted_at = datetime('now'), match_json = ?, exception_reason = ? WHERE id = ?")
            .run(actor.name, JSON.stringify(m), why || null, b.id);
        const costs = [];
        for (const l of b.lines.filter((x) => x.product_id && !x.is_service)) {
            const unitPrice = l.unit_price;
            const extraOmr = Math.round(l.landed_bz / l.quantity) / 1000;
            const unitCost = omr(l.unit_cost_bz);
            const info = db.prepare(`INSERT INTO purchases (product_id, supplier, quantity, unit_price, currency, exchange_rate, extra_cost, unit_cost_omr, purchased_at, notes, supplier_id, bill_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(l.product_id, b.supplier_name, l.quantity, unitPrice, b.currency, b.exchange_rate, extraOmr, unitCost, b.bill_date,
                `${b.number}${b.supplier_ref ? ` (${b.supplier_ref})` : ''}`, b.supplier_id, b.id);
            const purchaseId = Number(info.lastInsertRowid);
            db.prepare('UPDATE supplier_bill_lines SET purchase_id = ? WHERE id = ?').run(purchaseId, l.id);
            costs.push({ purchase_id: purchaseId, ...applyCost(db, l.product_id, purchaseId, unitCost, b.bill_date) });
        }
        return { ...bill(db, b.id), costs };
    });
}

/* The product's purchase price follows the newest cost (the rule of the purchase-price log): manual pricing only,
   never an older bill entered late, never an LME-priced slat (the calculators keep their own pricing) */
function applyCost(db, productId, purchaseId, unitCost, date) {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    const newer = db.prepare('SELECT MAX(purchased_at) AS d FROM purchases WHERE product_id = ? AND id != ? AND purchased_at > ? AND voided = 0').get(productId, purchaseId, date).d;
    if (p.pricing_mode !== 'manual' || newer || Math.abs(unitCost - p.purchase_price) < EPS) return { product_id: productId, applied: false, newer_purchase_on: newer || null };
    db.prepare("UPDATE products SET purchase_price = ?, updated_at = datetime('now') WHERE id = ?").run(unitCost, productId);
    db.prepare("INSERT INTO price_history (product_id, field, old_value, new_value, source) VALUES (?, 'purchase_price', ?, ?, 'purchase')").run(productId, p.purchase_price, unitCost);
    return { product_id: productId, applied: true };
}

/* After a cancelled bill: a manual product takes its newest cost that is not voided; with none left, the price it had
   before the cancelled bill's cost was applied (price_history). An LME product is never touched. */
function restoreCost(db, productId, billId) {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    if (!p || p.pricing_mode !== 'manual') return;
    const live = db.prepare('SELECT unit_cost_omr FROM purchases WHERE product_id = ? AND voided = 0 ORDER BY purchased_at DESC, id DESC LIMIT 1').get(productId);
    let price = live ? live.unit_cost_omr : null;
    if (price === null) {
        const ids = db.prepare('SELECT unit_cost_omr FROM purchases WHERE bill_id = ? AND product_id = ?').all(billId, productId).map((x) => x.unit_cost_omr);
        const h = db.prepare("SELECT old_value FROM price_history WHERE product_id = ? AND field = 'purchase_price' AND source = 'purchase' ORDER BY id DESC").all(productId)
            .find(() => true);
        price = h && ids.includes(p.purchase_price) ? h.old_value : p.purchase_price;
    }
    if (price === null || Math.abs(price - p.purchase_price) < EPS) return;
    db.prepare("UPDATE products SET purchase_price = ?, updated_at = datetime('now') WHERE id = ?").run(price, productId);
    db.prepare("INSERT INTO price_history (product_id, field, old_value, new_value, source) VALUES (?, 'purchase_price', ?, ?, 'purchase_cancelled')").run(productId, p.purchase_price, price);
}

function cancelBill(db, id, reason, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'إلغاء فاتورة المورد للمديرين');
    const why = clip(reason, 300);
    if (!why) throw err(400, 'اكتب سبب الإلغاء');
    return tx(db, () => {
        const b = bill(db, id);
        if (b.status === 'cancelled') throw err(400, 'ملغاة من قبل');
        if (b.payments.some((p) => p.status === 'posted')) throw err(400, 'على الفاتورة مدفوعات — اعكسها أولاً');
        // The cost lines stay in the log as history, voided; each product's live cost goes back to its newest valid cost
        if (b.status === 'posted') {
            db.prepare("UPDATE purchases SET voided = 1, notes = IFNULL(notes, '') || ' — ملغاة: ' || ? WHERE bill_id = ?").run(why, b.id);
            for (const r of db.prepare('SELECT DISTINCT product_id FROM purchases WHERE bill_id = ?').all(b.id)) restoreCost(db, r.product_id, b.id);
        }
        db.prepare("UPDATE supplier_bills SET status = 'cancelled', cancel_reason = ? WHERE id = ?").run(`${why} (${actor.name})`, b.id);
        return bill(db, b.id);
    });
}

const BILL_SORTS = { number: 'id', bill_date: 'bill_date', due_date: "IFNULL(due_date, '9999')", supplier: 'supplier_name', total: 'total_bz', open: 'open_bz' };
function bills(db, { q = '', status = '', supplier_id = null, open = false, overdue = false, page = 1, size = 20, sort = 'number', dir = 'desc', on = today() } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (q) { const like = `%${clip(q, 60)}%`; where.push('(b.number LIKE ? OR IFNULL(b.supplier_ref, \'\') LIKE ? OR s.name LIKE ?)'); args.push(like, like, like); }
    if (status && BILL_STATES[status]) { where.push('b.status = ?'); args.push(status); }
    if (supplier_id) { where.push('b.supplier_id = ?'); args.push(Number(supplier_id)); }
    const base = `SELECT * FROM (SELECT b.id, b.number, b.supplier_ref, b.bill_date, b.due_date, b.status, b.total_bz, b.currency, s.name AS supplier_name, b.supplier_id,
        CASE WHEN b.status = 'posted' THEN b.total_bz - IFNULL((SELECT SUM(a.amount_bz) FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
            WHERE a.bill_id = b.id AND p.status = 'posted'), 0) ELSE 0 END AS open_bz
        FROM supplier_bills b JOIN suppliers s ON s.id = b.supplier_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}) x
        ${open || overdue ? `WHERE open_bz > 0${overdue ? ' AND due_date IS NOT NULL AND due_date < ?' : ''}` : ''}`;
    const a2 = overdue ? [...args, on] : args;
    const n = [20, 50, 100].includes(Number(size)) ? Number(size) : 20;
    const p = Math.max(Math.floor(Number(page)) || 1, 1);
    const d = dir === 'asc' ? 'ASC' : 'DESC';
    const t = db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(CASE WHEN status = 'posted' THEN total_bz END), 0) AS total, IFNULL(SUM(open_bz), 0) AS open FROM (${base})`).get(...a2);
    const rows = db.prepare(`${base} ORDER BY ${BILL_SORTS[sort] || 'id'} ${d}, id ${d} LIMIT ? OFFSET ?`).all(...a2, n, (p - 1) * n);
    return { bills: rows.map(({ total_bz, open_bz, ...r }) => ({ ...r, status_label: BILL_STATES[r.status], total: omr(total_bz), open: omr(open_bz) })), total: t.n, page: p, size: n, totals: { total: omr(t.total), open: omr(t.open), currency: 'OMR' } };
}

/* ------------------------------ Supplier payments ------------------------------ */

/* One payment to a supplier, allocated to one or several open bills (never beyond each one's open amount);
   what is not allocated stays an advance on the supplier */
function pay(db, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'دفع الموردين للمديرين');
    const amountBz = bz(input.amount);
    if (!(amountBz > 0)) throw err(400, 'اكتب المبلغ');
    if (!METHODS[input.method]) throw err(400, 'اختر طريقة الدفع');
    const date = isDate(input.paid_on) ? input.paid_on : today();
    const key = clip(input.idempotency_key, 80) || null;
    return tx(db, () => {
        if (key) {
            const had = db.prepare('SELECT * FROM supplier_payments WHERE idempotency_key = ?').get(key);
            if (had) { if (had.amount_bz !== amountBz) throw err(409, 'نفس الطلب أُرسل بمبلغ مختلف'); return { ...payment(db, had.id), replayed: true }; }
        }
        const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(input.supplier_id));
        if (!s) throw err(400, 'اختر المورد');
        const alloc = (Array.isArray(input.allocations) ? input.allocations : []).map((a) => ({ bill_id: Number(a.bill_id), amount_bz: bz(a.amount) })).filter((a) => a.amount_bz > 0);
        const sum = alloc.reduce((t, a) => t + a.amount_bz, 0);
        if (sum > amountBz) throw err(400, 'التوزيع أكبر من مبلغ الدفعة');
        const seen = new Set();
        for (const a of alloc) {
            if (seen.has(a.bill_id)) throw err(400, 'فاتورة مكررة في التوزيع');
            seen.add(a.bill_id);
            const b = db.prepare('SELECT * FROM supplier_bills WHERE id = ?').get(a.bill_id);
            if (!b || b.supplier_id !== s.id) throw err(400, 'فاتورة ليست لهذا المورد');
            if (b.status !== 'posted') throw err(400, `${b.number}: تُدفع الفاتورة بعد ترحيلها`);
            const open = billOpen(db, b.id);
            if (a.amount_bz > open) throw err(400, `${b.number}: المبلغ أكبر من المفتوح ${(open / 1000).toFixed(3)}`);
        }
        const number = nextNumber(db, 'supplier_payments', 'SP', date);
        const id = Number(db.prepare('INSERT INTO supplier_payments (number, supplier_id, amount_bz, paid_on, method, reference, note, idempotency_key, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(number, s.id, amountBz, date, input.method, clip(input.reference, 80) || null, clip(input.note, 300) || null, key, actor.name).lastInsertRowid);
        const ins = db.prepare('INSERT INTO supplier_payment_allocations (payment_id, bill_id, amount_bz) VALUES (?, ?, ?)');
        for (const a of alloc) ins.run(id, a.bill_id, a.amount_bz);
        return payment(db, id);
    });
}

function payment(db, id) {
    const p = db.prepare('SELECT p.*, s.name AS supplier_name FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = ?').get(Number(id));
    if (!p) throw err(404, 'الدفعة غير موجودة');
    const allocations = db.prepare('SELECT a.bill_id, a.amount_bz, b.number, b.supplier_ref FROM supplier_payment_allocations a JOIN supplier_bills b ON b.id = a.bill_id WHERE a.payment_id = ?').all(p.id)
        .map((a) => ({ ...a, amount: omr(a.amount_bz) }));
    const used = allocations.reduce((t, a) => t + a.amount_bz, 0);
    return { ...p, amount: omr(p.amount_bz), method_label: METHODS[p.method], allocations, unapplied: omr(p.amount_bz - used) };
}

function reversePayment(db, id, reason, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'للمديرين');
    const why = clip(reason, 300);
    if (!why) throw err(400, 'اكتب سبب العكس');
    const p = db.prepare('SELECT * FROM supplier_payments WHERE id = ?').get(Number(id));
    if (!p) throw err(404, 'الدفعة غير موجودة');
    if (p.status !== 'posted') throw err(400, 'معكوسة من قبل');
    db.prepare("UPDATE supplier_payments SET status = 'reversed', reverse_reason = ? WHERE id = ?").run(`${why} (${actor.name})`, p.id);
    return payment(db, p.id);
}

/* The supplier's statement: bills (we owe) and payments (we paid), opening, running and closing balance */
function statement(db, supplierId, { from = '', to = '' } = {}) {
    const s = supplier(db, supplierId);
    const end = isDate(to) ? to : today();
    const start = isDate(from) ? from : null;
    const all = [
        ...db.prepare("SELECT bill_date AS date, number AS ref, supplier_ref, total_bz FROM supplier_bills WHERE supplier_id = ? AND status = 'posted'").all(s.id)
            .map((b) => ({ date: b.date, kind: 'bill', ref: b.ref, description: `فاتورة مورد${b.supplier_ref ? ` رقم ${b.supplier_ref}` : ''}`, credit: b.total_bz, debit: 0, o: 1 })),
        ...db.prepare("SELECT paid_on AS date, number AS ref, method, reference, amount_bz FROM supplier_payments WHERE supplier_id = ? AND status = 'posted'").all(s.id)
            .map((p) => ({ date: p.date, kind: 'payment', ref: p.ref, description: `دفعة — ${METHODS[p.method] || p.method}${p.reference ? ` (${p.reference})` : ''}`, credit: 0, debit: p.amount_bz, o: 2 }))
    ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.o - b.o));
    let opening = 0, run = 0;
    const entries = [];
    for (const e of all) {
        if (e.date > end) continue;
        if (start && e.date < start) { opening += e.credit - e.debit; continue; }
        if (!entries.length) run = opening;
        run += e.credit - e.debit;
        entries.push({ date: e.date, kind: e.kind, ref: e.ref, description: e.description, credit: omr(e.credit), debit: omr(e.debit), balance: omr(run) });
    }
    return { supplier: { id: s.id, code: s.code, name: s.name }, from: start, to: end, currency: 'OMR', opening: omr(opening), entries, closing: entries.length ? omr(run) : omr(opening) };
}

module.exports = {
    METHODS, ALLOCATION, PO_STATES, BILL_STATES, ensureTables, createSupplier, updateSupplier, supplier, suppliers, legacyNames, linkLegacyNames,
    createOrder, approveOrder, cancelOrder, order, orders, receive, receipt, cancelReceipt, allocate, createBill, bill, postBill, cancelBill, bills,
    pay, payment, reversePayment, statement
};
