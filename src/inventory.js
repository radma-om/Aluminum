/* =============================================================
   Inventory and warehouses (3.86.0, ERP phase 4 — docs/erp/2026-12-18-erp-analysis-plan.md).
   The owner's decisions (2026-12-19):
   - Two places: «المستودع الرئيسي» and «الورشة».
   - Aluminium slats are counted in linear metres, kept as PIECES of their length (e.g. 377 × 4.2 m);
     usual lengths — 1.1 mm: 3.7, 4.2, 4.7, 5.2, 5.7 m; 1.5 mm: 5.2, 5.7, 6.2 m (editable per item).
   - Received by count and price (the factory's final invoice); the weight is information only.
   - Issuing is MANUAL, from the work order (owner, 2026-12-19): the sales officer picks the item, the piece
     length and the count (e.g. 39 × 4.2 m plus the Starter and End slots); the stock goes down by exactly
     that and the technician sees what was issued. No cutting is computed. An offcut brought back from the
     site is returned to stock by its own length (a piece like any other, issued later to a small gate).
   The ledger of posted moves is the only source of a balance (per item, place and piece length):
   physical = the sum of its moves; available = physical − open reservations. Never below zero (checked
   inside the write transaction); a resend with the same key does nothing; a move is never edited —
   a mistake is undone by an opposite document with its reason.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const q4 = (n) => Math.round(Number(n) * 10000) / 10000;
const EPS = 0.00005;
const today = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
const KINDS = {
    receipt: 'إضافة (استلام مشتريات)', issue: 'صرف', job_return: 'مرتجع من أمر عمل', transfer_out: 'تحويل — خروج', transfer_in: 'تحويل — دخول',
    adjustment: 'تسوية جرد', customer_return: 'مرتجع عميل', reversal: 'عكس', opening: 'رصيد افتتاحي'
};
const DOCS = { receipt: 'إذن إضافة', issue: 'إذن صرف', job_return: 'إرجاع من أمر عمل', transfer: 'تحويل', adjustment: 'تسوية جرد', customer_return: 'مرتجع عميل' };
/* Painted or not (the owner, 2026-12-19): two separate items (e.g. «1.1 ملم مصبوغة» / «1.1 ملم بدون صبغ»), each with its own
   balance; the label is shown wherever pieces are issued so the workers take the right ones */
const finishOf = (p) => { const t = `${p.name || ''} ${p.type || ''}`; return /بدون\s*صبغ|غير\s*مصبوغ/.test(t) ? 'unpainted' : /مصبوغ/.test(t) ? 'painted' : null; };
const DEFAULT_LENGTHS = { '1.1': [370, 420, 470, 520, 570], '1.5': [520, 570, 620] };

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS warehouses (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            code       TEXT NOT NULL UNIQUE,
            name       TEXT NOT NULL,
            active     INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS stock_items (
            product_id   INTEGER PRIMARY KEY REFERENCES products(id),
            tracked      INTEGER NOT NULL DEFAULT 1,
            by_length    INTEGER NOT NULL DEFAULT 0,
            lengths_json TEXT NOT NULL DEFAULT '[]',
            reorder_json TEXT NOT NULL DEFAULT '{}',
            updated_by   TEXT,
            updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS stock_docs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            number          TEXT NOT NULL UNIQUE,
            kind            TEXT NOT NULL,
            warehouse_id    INTEGER REFERENCES warehouses(id),
            to_warehouse_id INTEGER REFERENCES warehouses(id),
            work_order_id   INTEGER,
            ref_type        TEXT,
            ref_id          INTEGER,
            ref_key         TEXT,
            plan_json       TEXT,
            note            TEXT,
            status          TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
            reverse_reason  TEXT,
            reversed_by     TEXT, reversed_at TEXT,
            idempotency_key TEXT UNIQUE,
            created_by      TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        -- One stock document per source line (a goods receipt, a credit-note line): never received twice
        CREATE UNIQUE INDEX IF NOT EXISTS stock_docs_ref ON stock_docs (ref_type, ref_key) WHERE ref_key IS NOT NULL AND status = 'posted';
        CREATE TABLE IF NOT EXISTS stock_moves (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id       INTEGER NOT NULL REFERENCES stock_docs(id),
            product_id   INTEGER NOT NULL REFERENCES products(id),
            warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
            length_cm    INTEGER,
            qty          REAL NOT NULL,
            kind         TEXT NOT NULL,
            cost_bz      INTEGER,
            waste_cm     INTEGER NOT NULL DEFAULT 0,
            note         TEXT,
            created_at   TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS stock_moves_key ON stock_moves (product_id, warehouse_id, length_cm);
        CREATE INDEX IF NOT EXISTS stock_moves_doc ON stock_moves (doc_id);
        CREATE TABLE IF NOT EXISTS stock_reservations (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id    INTEGER NOT NULL REFERENCES products(id),
            warehouse_id  INTEGER NOT NULL REFERENCES warehouses(id),
            length_cm     INTEGER,
            qty           REAL NOT NULL CHECK (qty > 0),
            issued        REAL NOT NULL DEFAULT 0,
            work_order_id INTEGER,
            note          TEXT,
            status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
            created_by    TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS stocktakes (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            number         TEXT NOT NULL UNIQUE,
            warehouse_id   INTEGER NOT NULL REFERENCES warehouses(id),
            cutoff_move_id INTEGER NOT NULL,
            status         TEXT NOT NULL DEFAULT 'counting' CHECK (status IN ('counting', 'approved', 'cancelled')),
            note           TEXT,
            doc_id         INTEGER,
            created_by     TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            approved_by    TEXT, approved_at TEXT
        );
        CREATE TABLE IF NOT EXISTS stocktake_lines (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            stocktake_id INTEGER NOT NULL REFERENCES stocktakes(id),
            product_id   INTEGER NOT NULL REFERENCES products(id),
            length_cm    INTEGER,
            book_qty     REAL NOT NULL,
            counted_qty  REAL,
            counts       INTEGER NOT NULL DEFAULT 0,
            note         TEXT,
            UNIQUE (stocktake_id, product_id, length_cm)
        );
    `);
    if (!db.prepare('SELECT 1 FROM warehouses').get()) {
        db.prepare("INSERT INTO warehouses (code, name) VALUES ('MAIN', 'المستودع الرئيسي')").run();
        db.prepare("INSERT INTO warehouses (code, name) VALUES ('WS', 'الورشة')").run();
    }
}

/* ------------------------------ Settings and items ------------------------------ */

const warehouses = (db, { all = false } = {}) => { ensureTables(db); return db.prepare(`SELECT * FROM warehouses ${all ? '' : 'WHERE active = 1'} ORDER BY id`).all(); };
const warehouseOf = (db, id) => {
    const w = db.prepare('SELECT * FROM warehouses WHERE id = ? AND active = 1').get(Number(id));
    if (!w) throw err(400, 'اختر المستودع');
    return w;
};

/* The suggested usual lengths of a slat by its thickness (the owner's list); an item's own list wins */
const suggestLengths = (p) => (p && p.category === 'slat' && p.thickness ? DEFAULT_LENGTHS[String(Number(p.thickness))] || [] : []);

function item(db, productId) {
    ensureTables(db);
    const p = db.prepare('SELECT id, category, name, type, unit, thickness, weight_per_meter FROM products WHERE id = ?').get(Number(productId));
    if (!p) throw err(404, 'الصنف غير موجود');
    const s = db.prepare('SELECT * FROM stock_items WHERE product_id = ?').get(p.id);
    return {
        product: p, tracked: s ? Boolean(s.tracked) : false, by_length: s ? Boolean(s.by_length) : p.category === 'slat' && p.unit === 'meter',
        lengths: s ? JSON.parse(s.lengths_json) : suggestLengths(p), reorder: s ? JSON.parse(s.reorder_json) : {}, configured: Boolean(s)
    };
}

function saveItem(db, productId, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'إعداد أصناف المخزون للمديرين');
    const it = item(db, productId);
    const byLength = input.by_length !== undefined ? Boolean(input.by_length) : it.by_length;
    const lengths = (Array.isArray(input.lengths) ? input.lengths : it.lengths).map((x) => Math.round(Number(x))).filter((x) => x > 0 && x <= 2000);
    if (byLength && !lengths.length) throw err(400, 'أضف الأطوال القياسية للشريحة (بالسنتيمتر)');
    const reorder = {};
    for (const [w, v] of Object.entries(input.reorder || it.reorder)) { const n = Number(v); if (n > 0) reorder[Number(w)] = q4(n); }
    if (byLength && db.prepare('SELECT 1 FROM stock_moves WHERE product_id = ? AND length_cm IS NULL').get(it.product.id)) throw err(400, 'للصنف حركات بلا طول — لا يتحول للمتابعة بالطول');
    if (!byLength && db.prepare('SELECT 1 FROM stock_moves WHERE product_id = ? AND length_cm IS NOT NULL').get(it.product.id)) throw err(400, 'للصنف حركات بالطول — لا يتحول للمتابعة بالقطعة');
    db.prepare(`INSERT INTO stock_items (product_id, tracked, by_length, lengths_json, reorder_json, updated_by) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(product_id) DO UPDATE SET tracked = excluded.tracked, by_length = excluded.by_length, lengths_json = excluded.lengths_json, reorder_json = excluded.reorder_json,
        updated_by = excluded.updated_by, updated_at = datetime('now')`)
        .run(it.product.id, input.tracked === false ? 0 : 1, byLength ? 1 : 0, JSON.stringify([...new Set(lengths)].sort((a, b) => a - b)), JSON.stringify(reorder), actor.name);
    return item(db, it.product.id);
}

const trackedItem = (db, productId) => {
    const it = item(db, productId);
    if (!it.tracked) throw err(400, `«${it.product.name}${it.product.type ? ` ${it.product.type}` : ''}» غير مُفعَّل في المخزون`);
    return it;
};

/* ------------------------------ Balances ------------------------------ */

const keyOf = (productId, warehouseId, length) => `${productId}|${warehouseId}|${length ?? ''}`;

function physical(db, productId, warehouseId, length = null) {
    return q4(db.prepare(`SELECT IFNULL(SUM(qty), 0) AS q FROM stock_moves WHERE product_id = ? AND warehouse_id = ? AND ${length == null ? 'length_cm IS NULL' : 'length_cm = ?'}`)
        .get(...[productId, warehouseId, ...(length == null ? [] : [length])]).q);
}
function reserved(db, productId, warehouseId, length = null, exceptId = null) {
    return q4(db.prepare(`SELECT IFNULL(SUM(qty - issued), 0) AS q FROM stock_reservations WHERE status = 'open' AND product_id = ? AND warehouse_id = ? AND ${length == null ? 'length_cm IS NULL' : 'length_cm = ?'}
        ${exceptId ? 'AND id != ?' : ''}`).get(...[productId, warehouseId, ...(length == null ? [] : [length]), ...(exceptId ? [exceptId] : [])]).q);
}

/* Every balance line: item, place, piece length; physical, reserved, available, metres (slats), below the reorder level */
function balances(db, { warehouse_id = null, q = '', low = false, product_id = null } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (warehouse_id) { where.push('m.warehouse_id = ?'); args.push(Number(warehouse_id)); }
    if (product_id) { where.push('m.product_id = ?'); args.push(Number(product_id)); }
    if (q) { where.push("(p.name LIKE ? OR IFNULL(p.type, '') LIKE ?)"); args.push(`%${clip(q, 60)}%`, `%${clip(q, 60)}%`); }
    const rows = db.prepare(`SELECT m.product_id, m.warehouse_id, m.length_cm, SUM(m.qty) AS qty, p.name, p.type, p.unit, p.category, w.name AS warehouse
        FROM stock_moves m JOIN products p ON p.id = m.product_id JOIN warehouses w ON w.id = m.warehouse_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} GROUP BY m.product_id, m.warehouse_id, m.length_cm HAVING ABS(SUM(m.qty)) > ${EPS}
        ORDER BY p.name, p.type, w.id, m.length_cm DESC`).all(...args);
    const lines = rows.map((r) => {
        const res = reserved(db, r.product_id, r.warehouse_id, r.length_cm);
        const it = item(db, r.product_id);
        const usual = r.length_cm == null || it.lengths.includes(r.length_cm);
        return {
            ...r, finish: finishOf(r), qty: q4(r.qty), reserved: res, available: q4(r.qty - res), metres: r.length_cm == null ? null : q4((r.qty * r.length_cm) / 100),
            piece: r.length_cm == null ? null : usual ? 'standard' : 'offcut'
        };
    });
    // The reorder level per item and place: metres for slats, units for the rest
    const totals = new Map();
    for (const l of lines) {
        const k = `${l.product_id}|${l.warehouse_id}`;
        const t = totals.get(k) || { product_id: l.product_id, warehouse_id: l.warehouse_id, name: l.name, type: l.type, warehouse: l.warehouse, unit: l.length_cm == null ? l.unit : 'meter', amount: 0 };
        t.amount = q4(t.amount + (l.length_cm == null ? l.available : (l.available * l.length_cm) / 100));
        totals.set(k, t);
    }
    const lowList = [];
    for (const it of db.prepare("SELECT product_id, reorder_json FROM stock_items WHERE tracked = 1 AND reorder_json != '{}'").all()) {
        for (const [w, level] of Object.entries(JSON.parse(it.reorder_json))) {
            if (warehouse_id && Number(w) !== Number(warehouse_id)) continue;
            const t = totals.get(`${it.product_id}|${w}`);
            const amount = t ? t.amount : 0;
            if (amount < level) {
                const p = db.prepare('SELECT name, type FROM products WHERE id = ?').get(it.product_id);
                const wh = db.prepare('SELECT name FROM warehouses WHERE id = ?').get(Number(w));
                lowList.push({ product_id: it.product_id, warehouse_id: Number(w), name: p.name, type: p.type, warehouse: wh ? wh.name : '', available: amount, level });
            }
        }
    }
    return { lines: low ? lines.filter((l) => lowList.some((x) => x.product_id === l.product_id && x.warehouse_id === l.warehouse_id)) : lines, low: lowList, totals: [...totals.values()] };
}

/* ------------------------------ Documents and moves ------------------------------ */

const nextNumber = (db, prefix, date = today()) => {
    const p = `${prefix}-${String(date).slice(0, 4)}-`;
    const last = db.prepare('SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS n FROM stock_docs WHERE number LIKE ?').get(p.length + 1, p + '%').n || 0;
    return p + String(last + 1).padStart(4, '0');
};
const PREFIX = { receipt: 'SR', issue: 'SI', job_return: 'SB', transfer: 'ST', adjustment: 'SA', customer_return: 'SC' };

function newDoc(db, kind, fields, actor) {
    const id = Number(db.prepare(`INSERT INTO stock_docs (number, kind, warehouse_id, to_warehouse_id, work_order_id, ref_type, ref_id, ref_key, plan_json, note, idempotency_key, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(nextNumber(db, PREFIX[kind]), kind, fields.warehouse_id ?? null, fields.to_warehouse_id ?? null, fields.work_order_id ?? null,
        fields.ref_type ?? null, fields.ref_id ?? null, fields.ref_key ?? null, fields.plan ? JSON.stringify(fields.plan) : null, clip(fields.note, 500) || null, fields.key ?? null, actor.name).lastInsertRowid);
    return id;
}
const move = (db, docId, m) => db.prepare('INSERT INTO stock_moves (doc_id, product_id, warehouse_id, length_cm, qty, kind, cost_bz, waste_cm, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(docId, m.product_id, m.warehouse_id, m.length_cm ?? null, q4(m.qty), m.kind, m.cost_bz ?? null, m.waste_cm || 0, m.note || null);

/* The cost of ONE unit of a move (a piece of its length, or one unit), in baisa, at today's cost (3.88.0):
   the slat by the LME formula per metre, the rest by its purchase price, in the product's own unit —
   metre: the piece's length; m²: its length × the slat height (8 cm); kg: its length × weight per metre.
   Kept on the issue and return moves, so a later price change never rewrites a finished job. null: no cost known. */
function unitCostBz(db, productId, lengthCm) {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(productId));
    if (!p) return null;
    const c = require('./pricing').unitCost(p, require('./db').getSettings(db));
    if (!(c > 0)) return null;
    let units = 1;
    if (lengthCm != null) {
        const m = lengthCm / 100;
        let pitch = 8;
        try { const r = db.prepare("SELECT value FROM materials_settings WHERE key = 'slat_pitch_cm'").get(); if (r) pitch = Number(r.value) || 8; } catch { /* before 3.87.0 */ }
        units = p.unit === 'meter' ? m : p.unit === 'm2' ? m * (pitch / 100) : p.unit === 'kg' ? m * (Number(p.weight_per_meter) || 0) : 1;
    }
    const bz = Math.round(c * units * 1000);
    return bz > 0 ? bz : null;
}

/* What a piece brought back from a work order is worth: what it cost when it was issued to that order (Codex #295) —
   the same length: the average cost of what is STILL OUT on the order (issued − brought back, reversals included,
   each at the cost kept on its move), so an earlier issue-and-return cycle never distorts a later return (Codex #296);
   an offcut: its share by length of what is still out per cm; nothing out on the order: today's cost */
function returnCostBz(db, workOrderId, productId, lengthCm) {
    if (workOrderId) {
        const moved = db.prepare(`SELECT m.length_cm, -m.qty AS q, m.cost_bz FROM stock_moves m JOIN stock_docs d ON d.id = m.doc_id
            WHERE d.work_order_id = ? AND d.kind IN ('issue', 'job_return') AND m.product_id = ? AND m.cost_bz IS NOT NULL`).all(Number(workOrderId), Number(productId));
        const out = new Map();
        for (const r of moved) {
            const k = r.length_cm ?? null;
            const o = out.get(k) || { length_cm: k, q: 0, v: 0 };
            o.q += r.q;
            o.v += r.q * r.cost_bz;
            out.set(k, o);
        }
        const same = out.get(lengthCm ?? null);
        if (same && same.q > EPS && same.v > 0) return Math.round(same.v / same.q);
        const byLen = [...out.values()].filter((o) => o.length_cm != null && o.q > EPS && o.v > 0);
        const cm = byLen.reduce((s, o) => s + o.q * o.length_cm, 0);
        if (lengthCm != null && cm > 0) return Math.round((byLen.reduce((s, o) => s + o.v, 0) / cm) * lengthCm);
    }
    return unitCostBz(db, productId, lengthCm);
}

/* Taking out: never more than is available (physical − the open reservations of OTHER work orders) — checked
   inside the transaction; the work order's own reservation is what it is issuing */
function takeOut(db, productId, warehouseId, length, qty, workOrderId = null) {
    const others = q4(db.prepare(`SELECT IFNULL(SUM(qty - issued), 0) AS q FROM stock_reservations WHERE status = 'open' AND product_id = ? AND warehouse_id = ?
        AND ${length == null ? 'length_cm IS NULL' : 'length_cm = ?'} AND (? IS NULL OR IFNULL(work_order_id, 0) != ?)`)
        .get(...[productId, warehouseId, ...(length == null ? [] : [length]), workOrderId, workOrderId]).q);
    const can = workOrderId ? q4(physical(db, productId, warehouseId, length) - others) : q4(physical(db, productId, warehouseId, length) - reserved(db, productId, warehouseId, length));
    if (qty > can + EPS) {
        const p = db.prepare('SELECT name, type FROM products WHERE id = ?').get(productId);
        throw err(409, `«${p.name}${p.type ? ` ${p.type}` : ''}»${length ? ` بطول ${(length / 100).toFixed(2)} م` : ''}: المتاح ${q4(Math.max(0, can))} والمطلوب ${qty}`);
    }
}

/* Several withdrawals checked together: the same item, place and length summed first, so two lines
   cannot each pass against the same balance (Codex #291) */
function takeOutAll(db, list, workOrderId = null) {
    const sum = new Map();
    for (const m of list) {
        const k = keyOf(m.product_id, m.warehouse_id, m.length_cm ?? null);
        const t = sum.get(k) || { ...m, length_cm: m.length_cm ?? null, qty: 0 };
        t.qty = q4(t.qty + m.qty);
        sum.set(k, t);
    }
    for (const t of sum.values()) takeOut(db, t.product_id, t.warehouse_id, t.length_cm, t.qty, workOrderId);
}

function getDoc(db, id) {
    const d = db.prepare('SELECT d.*, w.name AS warehouse, t.name AS to_warehouse FROM stock_docs d LEFT JOIN warehouses w ON w.id = d.warehouse_id LEFT JOIN warehouses t ON t.id = d.to_warehouse_id WHERE d.id = ?').get(Number(id));
    if (!d) throw err(404, 'المستند غير موجود');
    const moves = db.prepare(`SELECT m.*, p.name, p.type, p.unit, w.name AS warehouse FROM stock_moves m JOIN products p ON p.id = m.product_id JOIN warehouses w ON w.id = m.warehouse_id
        WHERE m.doc_id = ? ORDER BY m.id`).all(d.id);
    return { ...d, kind_label: DOCS[d.kind] || d.kind, plan: d.plan_json ? JSON.parse(d.plan_json) : null, plan_json: undefined, moves };
}

function docs(db, { kind = '', warehouse_id = null, work_order_id = null, limit = 100 } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (kind && DOCS[kind]) { where.push('d.kind = ?'); args.push(kind); }
    if (warehouse_id) { where.push('(d.warehouse_id = ? OR d.to_warehouse_id = ?)'); args.push(Number(warehouse_id), Number(warehouse_id)); }
    if (work_order_id) { where.push('d.work_order_id = ?'); args.push(Number(work_order_id)); }
    return db.prepare(`SELECT d.id, d.number, d.kind, d.status, d.note, d.ref_type, d.ref_id, d.work_order_id, d.created_by, d.created_at, w.name AS warehouse, t.name AS to_warehouse,
        (SELECT COUNT(*) FROM stock_moves m WHERE m.doc_id = d.id) AS lines
        FROM stock_docs d LEFT JOIN warehouses w ON w.id = d.warehouse_id LEFT JOIN warehouses t ON t.id = d.to_warehouse_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.id DESC LIMIT ?`).all(...args, Math.min(Number(limit) || 100, 500))
        .map((d) => ({ ...d, kind_label: DOCS[d.kind] || d.kind }));
}

/* ------------------------------ Issue to a work order, return from it ------------------------------ */

/* One line: an item by unit ({ product_id, qty }) or a slat by its piece length ({ product_id, length_cm, qty } — qty in pieces) */
function lineOf(db, l) {
    const it = trackedItem(db, l.product_id);
    const len = it.by_length ? Math.round(Number(l.length_cm)) : null;
    if (it.by_length && !(len > 0)) throw err(400, `«${it.product.name}${it.product.type ? ` ${it.product.type}` : ''}»: اختر طول الشريحة`);
    const qty = q4(l.qty);
    if (!(qty > 0)) throw err(400, 'الكمية');
    if (it.by_length && !Number.isInteger(qty)) throw err(400, 'عدد الشرائح عدد صحيح');
    return { it, len, qty };
}

/* What the sales officer issues for a work order (or without one): exactly the lines chosen; the work
   order's own open reservations are used first (closed when issued in full); a resend with the same key does nothing */
function issue(db, input, actor) {
    ensureTables(db);
    const key = clip(input.idempotency_key, 80) || null;
    const w = warehouseOf(db, input.warehouse_id);
    const wo = input.work_order_id ? Number(input.work_order_id) : null;
    return tx(db, () => {
        if (key) { const had = db.prepare('SELECT id FROM stock_docs WHERE idempotency_key = ?').get(key); if (had) return { ...getDoc(db, had.id), replayed: true }; }
        const lines = (Array.isArray(input.lines) ? input.lines : []).filter((l) => Number(l.qty) > 0);
        if (!lines.length) throw err(400, 'أضف بنداً للصرف');
        const parsed = lines.map((l) => lineOf(db, l));
        const seen = new Set();
        for (const p of parsed) {
            const k = keyOf(p.it.product.id, w.id, p.len);
            if (seen.has(k)) throw err(400, `«${p.it.product.name}» مكرر بالطول نفسه — اجمعه في سطر واحد`);
            seen.add(k);
            takeOut(db, p.it.product.id, w.id, p.len, p.qty, wo);
        }
        const docId = newDoc(db, 'issue', { warehouse_id: w.id, work_order_id: wo, note: input.note, key }, actor);
        for (const p of parsed) {
            move(db, docId, { product_id: p.it.product.id, warehouse_id: w.id, length_cm: p.len, qty: -p.qty, kind: 'issue', cost_bz: unitCostBz(db, p.it.product.id, p.len) });
            if (!wo) continue;
            let left = p.qty;
            for (const r of db.prepare(`SELECT * FROM stock_reservations WHERE status = 'open' AND work_order_id = ? AND product_id = ? AND warehouse_id = ? AND ${p.len == null ? 'length_cm IS NULL' : 'length_cm = ?'} ORDER BY id`)
                .all(...[wo, p.it.product.id, w.id, ...(p.len == null ? [] : [p.len])])) {
                if (left <= EPS) break;
                const used = q4(Math.min(left, r.qty - r.issued));
                db.prepare("UPDATE stock_reservations SET issued = issued + ?, status = CASE WHEN issued + ? >= qty - 0.00005 THEN 'closed' ELSE status END WHERE id = ?").run(used, used, r.id);
                left = q4(left - used);
            }
        }
        return getDoc(db, docId);
    });
}

/* Back from a work order: unused pieces, or an offcut by its own length (it becomes a piece in stock) */
function jobReturn(db, input, actor) {
    ensureTables(db);
    const key = clip(input.idempotency_key, 80) || null;
    const w = warehouseOf(db, input.warehouse_id);
    return tx(db, () => {
        if (key) { const had = db.prepare('SELECT id FROM stock_docs WHERE idempotency_key = ?').get(key); if (had) return { ...getDoc(db, had.id), replayed: true }; }
        const lines = (Array.isArray(input.lines) ? input.lines : []).filter((l) => Number(l.qty) > 0);
        if (!lines.length) throw err(400, 'أضف بنداً للإرجاع');
        const parsed = lines.map((l) => lineOf(db, l));
        const docId = newDoc(db, 'job_return', { warehouse_id: w.id, work_order_id: input.work_order_id ? Number(input.work_order_id) : null, note: input.note, key }, actor);
        for (const p of parsed) move(db, docId, { product_id: p.it.product.id, warehouse_id: w.id, length_cm: p.len, qty: p.qty, kind: 'job_return', cost_bz: returnCostBz(db, input.work_order_id, p.it.product.id, p.len) });
        return getDoc(db, docId);
    });
}

/* What a work order took and gave back (the technician sees it too: no costs) */
function forWorkOrder(db, workOrderId) {
    ensureTables(db);
    const rows = db.prepare(`SELECT d.id AS doc_id, d.number, d.kind, d.status, d.created_by, d.created_at, d.note, m.product_id, m.length_cm, m.qty, p.name, p.type, p.unit, w.name AS warehouse
        FROM stock_docs d JOIN stock_moves m ON m.doc_id = d.id JOIN products p ON p.id = m.product_id JOIN warehouses w ON w.id = m.warehouse_id
        WHERE d.work_order_id = ? AND d.kind IN ('issue', 'job_return') ORDER BY d.id, m.id`).all(Number(workOrderId));
    // A reversed document and its opposite (posted under the same kind and work order) both count: they cancel out (Codex #291)
    const net = new Map();
    for (const r of rows) {
        const k = `${r.product_id}|${r.length_cm ?? ''}`;
        const n = net.get(k) || { product_id: r.product_id, name: r.name, type: r.type, unit: r.unit, length_cm: r.length_cm, finish: finishOf(r), qty: 0 };
        n.qty = q4(n.qty - r.qty);
        net.set(k, n);
    }
    return { moves: rows.map((r) => ({ ...r, qty: Math.abs(r.qty), finish: finishOf(r), kind_label: DOCS[r.kind] })), net: [...net.values()].filter((n) => Math.abs(n.qty) > EPS) };
}

/* The issue form: every tracked item with what is available per place and length */
function options(db) {
    ensureTables(db);
    const items = db.prepare(`SELECT s.product_id, s.by_length, s.lengths_json, p.name, p.type, p.unit, p.category FROM stock_items s JOIN products p ON p.id = s.product_id
        WHERE s.tracked = 1 ORDER BY p.category, p.name, p.type`).all();
    const bal = balances(db).lines;
    return {
        warehouses: warehouses(db),
        items: items.map((i) => ({
            product_id: i.product_id, name: i.name, type: i.type, unit: i.unit, category: i.category, by_length: Boolean(i.by_length), finish: finishOf(i), lengths: JSON.parse(i.lengths_json),
            stock: bal.filter((b) => b.product_id === i.product_id).map((b) => ({ warehouse_id: b.warehouse_id, length_cm: b.length_cm, available: b.available, piece: b.piece }))
        }))
    };
}

/* Into stock: one document per source (a goods receipt: never twice); slats by piece length */
function receive(db, { warehouse_id, lines, ref_type = null, ref_id = null, ref_key = null, note = null, key = null }, actor) {
    ensureTables(db);
    const w = warehouseOf(db, warehouse_id);
    if (ref_key && db.prepare("SELECT 1 FROM stock_docs WHERE ref_type = ? AND ref_key = ? AND status = 'posted'").get(ref_type, ref_key)) return null;
    const ms = [];
    for (const l of lines) {
        const it = item(db, l.product_id);
        if (!it.tracked) continue;
        const qty = q4(l.qty);
        if (!(qty > 0)) continue;
        let len = null;
        if (it.by_length) {
            len = Math.round(Number(l.length_cm));
            if (!(len > 0)) throw err(400, `«${it.product.name}${it.product.type ? ` ${it.product.type}` : ''}»: اكتب طول الشريحة المستلمة`);
        }
        ms.push({ product_id: it.product.id, warehouse_id: w.id, length_cm: len, qty, kind: l.kind || 'receipt', cost_bz: l.cost_bz ?? null, note: l.note || null });
    }
    if (!ms.length) return null;
    const docId = newDoc(db, ref_type === 'credit_note' ? 'customer_return' : 'receipt', { warehouse_id: w.id, ref_type, ref_id, ref_key, note, key }, actor);
    for (const m of ms) move(db, docId, m);
    return getDoc(db, docId);
}

/* Between the two places at once: out and in under one number, the total never changes */
function transfer(db, input, actor) {
    ensureTables(db);
    const key = clip(input.idempotency_key, 80) || null;
    const from = warehouseOf(db, input.from_warehouse_id);
    const to = warehouseOf(db, input.to_warehouse_id);
    if (from.id === to.id) throw err(400, 'المستودعان متطابقان');
    return tx(db, () => {
        if (key) { const had = db.prepare('SELECT id FROM stock_docs WHERE idempotency_key = ?').get(key); if (had) return { ...getDoc(db, had.id), replayed: true }; }
        const lines = (Array.isArray(input.lines) ? input.lines : []).filter((l) => Number(l.qty) > 0);
        if (!lines.length) throw err(400, 'أضف بنداً للتحويل');
        const parsed = lines.map((l) => {
            const it = trackedItem(db, l.product_id);
            const len = it.by_length ? Math.round(Number(l.length_cm)) : null;
            if (it.by_length && !(len > 0)) throw err(400, 'اختر طول القطع المحوّلة');
            return { product_id: it.product.id, warehouse_id: from.id, length_cm: len, qty: q4(l.qty) };
        });
        takeOutAll(db, parsed);
        const docId = newDoc(db, 'transfer', { warehouse_id: from.id, to_warehouse_id: to.id, note: input.note, key }, actor);
        for (const p of parsed) {
            move(db, docId, { ...p, qty: -p.qty, kind: 'transfer_out' });
            move(db, docId, { ...p, warehouse_id: to.id, kind: 'transfer_in' });
        }
        return getDoc(db, docId);
    });
}

/* A posted document undone by its opposite (with the reason); refused when what it brought in has already left */
function reverseIn(db, d, why, actor) {
    if (d.status !== 'posted') throw err(400, 'المستند معكوس من قبل');
    const rev = newDoc(db, d.kind, { warehouse_id: d.warehouse_id, to_warehouse_id: d.to_warehouse_id, work_order_id: d.work_order_id, note: `عكس ${d.number}: ${why}` }, actor);
    // Take back what came in first (checked: never below zero), then put back what went out
    takeOutAll(db, d.moves.filter((x) => x.qty > 0));
    for (const m of d.moves) move(db, rev, { product_id: m.product_id, warehouse_id: m.warehouse_id, length_cm: m.length_cm, qty: -m.qty, kind: 'reversal', cost_bz: m.cost_bz, note: `عكس ${d.number}` });
    db.prepare("UPDATE stock_docs SET status = 'reversed', reverse_reason = ?, reversed_by = ?, reversed_at = datetime('now') WHERE id = ?").run(why, actor.name, d.id);
    return getDoc(db, d.id);
}
function reverse(db, docId, reason, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'عكس مستندات المخزون للمديرين');
    const why = clip(reason, 300);
    if (!why) throw err(400, 'اكتب سبب العكس');
    return tx(db, () => {
        const d = getDoc(db, docId);
        if (d.kind === 'adjustment') throw err(400, 'تسوية الجرد تُصحَّح بجرد جديد');
        if (d.ref_type === 'goods_receipt') throw err(400, 'إذن الإضافة من استلام مشتريات — ألغِ الاستلام نفسه');
        return reverseIn(db, d, why, actor);
    });
}
/* A source cancelled (a goods receipt): its stock document undone inside the caller's transaction */
function undoRef(db, refType, refKey, why, actor) {
    ensureTables(db);
    const d = db.prepare("SELECT id FROM stock_docs WHERE ref_type = ? AND ref_key = ? AND status = 'posted'").get(refType, String(refKey));
    return d ? reverseIn(db, getDoc(db, d.id), why, actor) : null;
}

/* ------------------------------ Reservations ------------------------------ */

function reserve(db, input, actor) {
    ensureTables(db);
    const w = warehouseOf(db, input.warehouse_id);
    return tx(db, () => {
        const it = trackedItem(db, input.product_id);
        const len = it.by_length ? Math.round(Number(input.length_cm)) : null;
        if (it.by_length && !(len > 0)) throw err(400, 'اختر طول القطع المحجوزة');
        const qty = q4(input.qty);
        if (!(qty > 0)) throw err(400, 'الكمية');
        takeOut(db, it.product.id, w.id, len, qty);
        const id = Number(db.prepare('INSERT INTO stock_reservations (product_id, warehouse_id, length_cm, qty, work_order_id, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(it.product.id, w.id, len, qty, input.work_order_id ? Number(input.work_order_id) : null, clip(input.note, 300) || null, actor.name).lastInsertRowid);
        return db.prepare('SELECT * FROM stock_reservations WHERE id = ?').get(id);
    });
}
function cancelReservation(db, id) {
    ensureTables(db);
    const r = db.prepare('SELECT * FROM stock_reservations WHERE id = ?').get(Number(id));
    if (!r) throw err(404, 'الحجز غير موجود');
    if (r.status !== 'open') throw err(400, 'الحجز منتهٍ');
    db.prepare("UPDATE stock_reservations SET status = 'cancelled' WHERE id = ?").run(r.id);
    return db.prepare('SELECT * FROM stock_reservations WHERE id = ?').get(r.id);
}
const reservations = (db, { status = 'open' } = {}) => {
    ensureTables(db);
    return db.prepare(`SELECT r.*, p.name, p.type, w.name AS warehouse FROM stock_reservations r JOIN products p ON p.id = r.product_id JOIN warehouses w ON w.id = r.warehouse_id
        ${status ? 'WHERE r.status = ?' : ''} ORDER BY r.id DESC LIMIT 300`).all(...(status ? [status] : []));
};

/* ------------------------------ Stocktake ------------------------------ */

/* Opened at a cut-off (the last move then): the book quantity is as of that moment; moves after it are kept
   and never lost; approval (another manager is not required, a manager is) posts only the differences */
function openStocktake(db, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'الجرد للمديرين');
    const w = warehouseOf(db, input.warehouse_id);
    if (db.prepare("SELECT 1 FROM stocktakes WHERE warehouse_id = ? AND status = 'counting'").get(w.id)) throw err(409, 'يوجد جرد مفتوح لهذا المستودع');
    return tx(db, () => {
        const cutoff = db.prepare('SELECT IFNULL(MAX(id), 0) AS id FROM stock_moves').get().id;
        const p = `ST${String(today()).slice(0, 4)}-`;
        const n = (db.prepare('SELECT COUNT(*) AS n FROM stocktakes WHERE number LIKE ?').get(p + '%').n || 0) + 1;
        const id = Number(db.prepare('INSERT INTO stocktakes (number, warehouse_id, cutoff_move_id, note, created_by) VALUES (?, ?, ?, ?, ?)')
            .run(`${p}${String(n).padStart(3, '0')}`, w.id, cutoff, clip(input.note, 500) || null, actor.name).lastInsertRowid);
        // Every item tracked in this place (with a balance, or listed for an opening count)
        const ids = new Set((input.product_ids || []).map(Number));
        for (const r of db.prepare('SELECT DISTINCT product_id FROM stock_moves WHERE warehouse_id = ? AND id <= ?').all(w.id, cutoff)) ids.add(r.product_id);
        const ins = db.prepare('INSERT OR IGNORE INTO stocktake_lines (stocktake_id, product_id, length_cm, book_qty) VALUES (?, ?, ?, ?)');
        for (const pid of ids) {
            const it = item(db, pid);
            if (!it.tracked) continue;
            const book = db.prepare(`SELECT length_cm, SUM(qty) AS q FROM stock_moves WHERE product_id = ? AND warehouse_id = ? AND id <= ? GROUP BY length_cm`).all(pid, w.id, cutoff);
            const keys = new Map(book.map((b) => [b.length_cm, q4(b.q)]));
            if (it.by_length) { for (const L of it.lengths) if (!keys.has(L)) keys.set(L, 0); }
            else if (!keys.size) keys.set(null, 0);
            for (const [len, q] of keys) if (q > EPS || (len === null || it.lengths.includes(len))) ins.run(id, pid, len, q);
        }
        return stocktake(db, id);
    });
}

function stocktake(db, id) {
    const s = db.prepare('SELECT s.*, w.name AS warehouse FROM stocktakes s JOIN warehouses w ON w.id = s.warehouse_id WHERE s.id = ?').get(Number(id));
    if (!s) throw err(404, 'الجرد غير موجود');
    const lines = db.prepare(`SELECT l.*, p.name, p.type, p.unit FROM stocktake_lines l JOIN products p ON p.id = l.product_id WHERE l.stocktake_id = ? ORDER BY p.name, p.type, l.length_cm DESC`).all(s.id)
        .map((l) => ({ ...l, diff: l.counted_qty == null ? null : q4(l.counted_qty - l.book_qty) }));
    return { ...s, lines, counted: lines.filter((l) => l.counted_qty != null).length, differences: lines.filter((l) => l.diff && Math.abs(l.diff) > EPS).length };
}

const stocktakes = (db) => { ensureTables(db); return db.prepare('SELECT s.id, s.number, s.status, s.created_at, s.approved_at, w.name AS warehouse FROM stocktakes s JOIN warehouses w ON w.id = s.warehouse_id ORDER BY s.id DESC LIMIT 50').all(); };

/* A count (again = a recount; the last one counts). A slat piece not on the list (an offcut) may be added by its length */
function count(db, stocktakeId, input, actor) {
    ensureTables(db);
    const s = db.prepare('SELECT * FROM stocktakes WHERE id = ?').get(Number(stocktakeId));
    if (!s || s.status !== 'counting') throw err(400, 'الجرد غير مفتوح');
    const qty = Number(input.counted_qty);
    if (!(qty >= 0)) throw err(400, 'العدد المعدود');
    const it = trackedItem(db, input.product_id);
    const len = it.by_length ? Math.round(Number(input.length_cm)) : null;
    if (it.by_length && !(len > 0)) throw err(400, 'الطول');
    const line = db.prepare(`SELECT * FROM stocktake_lines WHERE stocktake_id = ? AND product_id = ? AND ${len == null ? 'length_cm IS NULL' : 'length_cm = ?'}`).get(...[s.id, it.product.id, ...(len == null ? [] : [len])]);
    if (line) db.prepare('UPDATE stocktake_lines SET counted_qty = ?, counts = counts + 1, note = ? WHERE id = ?').run(q4(qty), clip(input.note, 200) || line.note, line.id);
    else db.prepare('INSERT INTO stocktake_lines (stocktake_id, product_id, length_cm, book_qty, counted_qty, counts, note) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .run(s.id, it.product.id, len, q4(db.prepare(`SELECT IFNULL(SUM(qty), 0) AS q FROM stock_moves WHERE product_id = ? AND warehouse_id = ? AND id <= ? AND ${len == null ? 'length_cm IS NULL' : 'length_cm = ?'}`)
            .get(...[it.product.id, s.warehouse_id, s.cutoff_move_id, ...(len == null ? [] : [len])]).q), q4(qty), clip(input.note, 200) || null);
    void actor;
    return stocktake(db, s.id);
}

function approveStocktake(db, id, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'اعتماد الجرد للمديرين');
    return tx(db, () => {
        const s = stocktake(db, id);
        if (s.status !== 'counting') throw err(400, 'الجرد ليس مفتوحاً');
        const notCounted = s.lines.filter((l) => l.counted_qty == null);
        if (notCounted.length) throw err(400, `لم يُعدّ ${notCounted.length} بنداً — اكتب العدد (صفر إن لم يوجد)`);
        const diffs = s.lines.filter((l) => Math.abs(l.diff) > EPS);
        let docId = null;
        if (diffs.length) {
            docId = newDoc(db, 'adjustment', { warehouse_id: s.warehouse_id, ref_type: 'stocktake', ref_id: s.id, note: `تسوية الجرد ${s.number}` }, actor);
            // The difference against the book at the cut-off: later moves stay as they are
            for (const l of diffs) {
                if (l.diff < 0) {
                    const now = physical(db, l.product_id, s.warehouse_id, l.length_cm);
                    if (now + l.diff < -EPS) throw err(409, `«${l.name}»: الرصيد الحالي ${now} لا يحتمل تسوية ${l.diff} — راجع الحركات بعد بدء الجرد`);
                }
                move(db, docId, { product_id: l.product_id, warehouse_id: s.warehouse_id, length_cm: l.length_cm, qty: l.diff, kind: 'adjustment', note: `${s.number}: دفتري ${l.book_qty}، معدود ${l.counted_qty}` });
            }
        }
        db.prepare("UPDATE stocktakes SET status = 'approved', approved_by = ?, approved_at = datetime('now'), doc_id = ? WHERE id = ?").run(actor.name, docId, s.id);
        return stocktake(db, s.id);
    });
}

function cancelStocktake(db, id, actor) {
    if (!actor.manager) throw err(403, 'للمديرين');
    const s = db.prepare('SELECT * FROM stocktakes WHERE id = ?').get(Number(id));
    if (!s || s.status !== 'counting') throw err(400, 'الجرد ليس مفتوحاً');
    db.prepare("UPDATE stocktakes SET status = 'cancelled' WHERE id = ?").run(s.id);
    return stocktake(db, s.id);
}

/* ------------------------------ Customer returns (credit notes) ------------------------------ */

/* The goods of a credit note line, «awaiting inspection» (3.84.0): after inspection, the accepted quantity into a
   place — once per line; the rest stays out (damaged) */
function receiveReturn(db, input, actor) {
    ensureTables(db);
    const c = db.prepare('SELECT * FROM credit_notes WHERE id = ?').get(Number(input.credit_note_id));
    if (!c || c.status !== 'issued') throw err(404, 'الإشعار الدائن غير موجود أو ملغى');
    const lines = JSON.parse(c.lines_json || '[]');
    const index = Number(input.index);
    const l = lines.find((x) => x.index === index);
    if (!l) throw err(400, 'بند غير موجود في الإشعار');
    const accepted = q4(input.qty);
    if (!(accepted >= 0) || accepted > l.quantity + EPS) throw err(400, `المقبول بين 0 و${l.quantity}`);
    if (!input.product_id) throw err(400, 'اختر الصنف في المخزون');
    return tx(db, () => {
        if (db.prepare("SELECT 1 FROM stock_docs WHERE ref_type = 'credit_note' AND ref_key = ? AND status = 'posted'").get(`${c.id}:${index}`)) throw err(409, 'استُلم هذا البند من قبل');
        l.goods = accepted > EPS ? 'received' : 'rejected';
        l.inspected_qty = accepted;
        db.prepare('UPDATE credit_notes SET lines_json = ? WHERE id = ?').run(JSON.stringify(lines), c.id);
        if (!(accepted > EPS)) {
            const d = newDoc(db, 'customer_return', { warehouse_id: Number(input.warehouse_id) || null, ref_type: 'credit_note', ref_id: c.id, ref_key: `${c.id}:${index}`, note: `${c.number}: لم يُقبل بعد الفحص` }, actor);
            return getDoc(db, d);
        }
        return receive(db, { warehouse_id: input.warehouse_id, lines: [{ product_id: input.product_id, qty: accepted, length_cm: input.length_cm, kind: 'customer_return' }], ref_type: 'credit_note', ref_id: c.id, ref_key: `${c.id}:${index}`, note: `${c.number}: ${l.name}` }, actor);
    });
}

const pendingReturns = (db) => {
    ensureTables(db);
    const out = [];
    for (const c of db.prepare("SELECT * FROM credit_notes WHERE status = 'issued' AND kind = 'return' ORDER BY id DESC LIMIT 200").all()) {
        for (const l of JSON.parse(c.lines_json || '[]')) if (l.goods === 'awaiting_inspection') out.push({ credit_note_id: c.id, number: c.number, issue_date: c.issue_date, index: l.index, name: l.name, quantity: l.quantity, unit: l.unit });
    }
    return out;
};

/* ------------------------------ The ledger of one item ------------------------------ */

function itemMoves(db, productId, { warehouse_id = null, limit = 200 } = {}) {
    ensureTables(db);
    return db.prepare(`SELECT m.*, d.number, d.kind AS doc_kind, d.work_order_id, d.created_by, w.name AS warehouse FROM stock_moves m JOIN stock_docs d ON d.id = m.doc_id JOIN warehouses w ON w.id = m.warehouse_id
        WHERE m.product_id = ? ${warehouse_id ? 'AND m.warehouse_id = ?' : ''} ORDER BY m.id DESC LIMIT ?`).all(...[Number(productId), ...(warehouse_id ? [Number(warehouse_id)] : []), Math.min(Number(limit) || 200, 1000)])
        .map((m) => ({ ...m, kind_label: KINDS[m.kind] || m.kind }));
}

module.exports = {
    KINDS, DOCS, DEFAULT_LENGTHS, finishOf, ensureTables, warehouses, item, saveItem, suggestLengths, physical, reserved, balances,
    unitCostBz, issue, jobReturn, forWorkOrder, options, receive, transfer, reverse, undoRef, reserve, cancelReservation, reservations, openStocktake, stocktake, stocktakes, count, approveStocktake,
    cancelStocktake, receiveReturn, pendingReturns, getDoc, docs, itemMoves, keyOf
};
