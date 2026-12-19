/* =============================================================
   A work order's materials list (3.87.0, ERP phase 5 — docs/erp/2026-12-18-erp-analysis-plan.md).
   From the gate in its invoice (or quote): the suggested pieces, frozen once for the job, then compared with
   what was issued and brought back. Issuing stays MANUAL (the owner, 2026-12-19): the list only fills the issue
   form, the sales officer changes it and confirms.

   The owner's rule (his examples: 400×260 → 40 slats; 390×250 → 39 × 4.20 m; 385×250 → 39 × 4.15 m; a 370 cm
   gate is cut at 390 from a 4.20 piece, a 340 cm gate at 360 from a 3.70 piece):
     slats per gate = ⌈(height + 60) ÷ 8⌉, cut = width + 20, taken from the SHORTEST usual length ≥ the cut;
     each gate also takes one Starter and one End slot (the items chosen in the settings).
   The 60, 8 and 20 are settings (managers). Accessories priced in the quote (side channels…) go by their quantity.
   ============================================================= */
const inventory = require('./inventory');

const err = (status, message) => Object.assign(new Error(message), { status });
const q4 = (n) => Math.round(Number(n) * 10000) / 10000;
const EPS = 0.00005;
const DEFAULTS = { slat_pitch_cm: 8, height_add_cm: 60, width_add_cm: 20, per_gate: [] };

function ensureTables(db) {
    inventory.ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS materials_settings (
            key   TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS work_order_materials (
            work_order_id INTEGER PRIMARY KEY REFERENCES work_orders(id) ON DELETE CASCADE,
            lines_json    TEXT NOT NULL,
            source        TEXT,
            frozen_by     TEXT,
            frozen_at     TEXT NOT NULL DEFAULT (datetime('now'))
        );
    `);
    // The gates as calculated when the list was frozen (Codex #293): the metres comparison never moves after it
    const cols = db.prepare('PRAGMA table_info(work_order_materials)').all().map((c) => c.name);
    if (!cols.includes('gates_json')) db.exec("ALTER TABLE work_order_materials ADD COLUMN gates_json TEXT NOT NULL DEFAULT '[]'");
}

function settings(db) {
    ensureTables(db);
    const out = { ...DEFAULTS, per_gate: [] };
    for (const r of db.prepare('SELECT key, value FROM materials_settings').all()) {
        if (r.key === 'per_gate') out.per_gate = JSON.parse(r.value || '[]');
        else if (r.key in DEFAULTS) out[r.key] = Number(r.value);
    }
    return out;
}

function saveSettings(db, input, actor) {
    if (!actor.manager) throw err(403, 'إعدادات قائمة المواد للمديرين');
    ensureTables(db);
    const put = (k, v) => db.prepare('INSERT INTO materials_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
    const limits = { slat_pitch_cm: [1, 50], height_add_cm: [0, 300], width_add_cm: [0, 200] };
    for (const [k, [lo, hi]] of Object.entries(limits)) {
        if (input[k] === undefined) continue;
        const v = Number(input[k]);
        if (!Number.isFinite(v) || v < lo || v > hi) throw err(400, `${k}: بين ${lo} و${hi} سم`);
        put(k, v);
    }
    if (input.per_gate !== undefined) {
        const list = (Array.isArray(input.per_gate) ? input.per_gate : []).map((x) => ({ product_id: Number(x.product_id), qty: q4(x.qty) })).filter((x) => x.product_id && x.qty > 0);
        for (const x of list) if (!inventory.item(db, x.product_id).tracked) throw err(400, 'الصنف المرافق لكل بوابة يجب أن يكون مُفعَّلاً في المخزون');
        put('per_gate', JSON.stringify(list));
    }
    return settings(db);
}

/* The gate's size on a slats line: its own, or the older quote's (as doors.sizeText reads it) */
function sizeOf(item, details) {
    if (!item || item.part !== 'slats' || /إضافة لون|رسوم الصبغ/.test(item.name || '')) return null;
    const d = details || {};
    const g = Array.isArray(d.calc_groups) && item.group !== undefined ? d.calc_groups[item.group] : null;
    const z = item.size || (g && g.calc === 'rolling_shutter' ? g.params : null) || (!g && d.width_cm ? d : null);
    if (!z || !(Number(z.width_cm) > 0) || !(Number(z.height_cm) > 0)) return null;
    return { width_cm: Number(z.width_cm), height_cm: Number(z.height_cm), count: Math.max(1, Math.round(Number(z.count) || 1)) };
}

/* One gate's slats: how many, the cut, and the piece length to take */
function slatPlan(st, it, size) {
    const pieces = Math.ceil((size.height_cm + st.height_add_cm) / st.slat_pitch_cm - EPS);
    const cut = size.width_cm + st.width_add_cm;
    const length = it.lengths.filter((L) => L >= cut).sort((a, b) => a - b)[0] || null;
    return { pieces, cut, length };
}

/* Where the job's items come from: its invoice, else its quote */
function sourceOf(db, order) {
    if (order.invoice_id) {
        const inv = db.prepare('SELECT number, items_json, details_json FROM invoices WHERE id = ?').get(order.invoice_id);
        if (inv) return { label: `الفاتورة ${inv.number}`, items: JSON.parse(inv.items_json || '[]'), details: inv.details_json ? JSON.parse(inv.details_json) : null };
    }
    if (order.quote_id) {
        const q = db.prepare('SELECT ref, items_json, details_json FROM quotes WHERE id = ?').get(order.quote_id);
        if (q) return { label: `العرض ${q.ref}`, items: JSON.parse(q.items_json || '[]'), details: q.details_json ? JSON.parse(q.details_json) : null };
    }
    return null;
}

const nameOf = (p) => `${p.name}${p.type ? ` ${p.type}` : ''}`;

/* The suggested list: [{ product_id, length_cm, qty, why }], what could not be placed, and each gate */
function suggest(db, order) {
    ensureTables(db);
    const st = settings(db);
    const src = sourceOf(db, order);
    if (!src) return { source: null, lines: [], gates: [], notes: ['أمر العمل بلا فاتورة أو عرض — اكتب المواد يدوياً'] };
    const lines = new Map();
    const notes = [];
    const gates = [];
    const add = (product, length, qty, why) => {
        const k = `${product.id}|${length ?? ''}`;
        const l = lines.get(k) || { product_id: product.id, name: product.name, type: product.type, unit: product.unit, finish: inventory.finishOf(product), length_cm: length, qty: 0, why: [] };
        l.qty = q4(l.qty + qty);
        l.why.push(why);
        lines.set(k, l);
    };
    for (const item of src.items) {
        if (!item.product_id) continue;
        const product = db.prepare('SELECT id, name, type, unit, category FROM products WHERE id = ?').get(Number(item.product_id));
        if (!product) continue;
        const it = inventory.item(db, product.id);
        const size = sizeOf(item, src.details);
        if (size) {
            if (!it.tracked || !it.by_length) { notes.push(`«${nameOf(product)}» غير مُفعَّل بالطول في المخزون — لم تُحسب شرائحه`); continue; }
            const p = slatPlan(st, it, size);
            gates.push({ ...size, product_id: product.id, name: nameOf(product), ...p });
            if (!p.length) { notes.push(`بوابة ${size.width_cm}×${size.height_cm}: لا طول قياسي ≥ ${p.cut} سم لـ«${nameOf(product)}» — اختر الطول يدوياً`); continue; }
            add(product, p.length, p.pieces * size.count, `بوابة ${size.width_cm}×${size.height_cm}${size.count > 1 ? ` × ${size.count}` : ''}: ${p.pieces} شريحة، قص ${p.cut} سم`);
            for (const g of st.per_gate) {
                const extra = db.prepare('SELECT id, name, type, unit, category FROM products WHERE id = ?').get(g.product_id);
                const ei = extra && inventory.item(db, extra.id);
                if (!ei || !ei.tracked) continue;
                // A per-gate item followed by length (rare): the same piece length as the slats
                add(extra, ei.by_length ? p.length : null, g.qty * size.count, `لكل بوابة × ${size.count}`);
            }
            continue;
        }
        if (item.part === 'slats') continue;                       // colour and paint fees: no material
        if (!it.tracked) continue;                                  // services, items not followed in stock
        if (it.by_length) { notes.push(`«${nameOf(product)}» متابع بالطول — حدّد القطع يدوياً`); continue; }
        // By unit: whole pieces for «piece», the quantity as priced (metres) otherwise
        const qty = product.unit === 'piece' || product.unit === 'set' ? Math.ceil(Number(item.quantity) - EPS) : q4(item.quantity);
        if (qty > 0) add(product, null, qty, `${item.name || product.name}: ${q4(item.quantity)} ${product.unit || ''}`.trim());
    }
    return { source: src.label, lines: [...lines.values()].map((l) => ({ ...l, why: l.why.join('؛ ') })), gates, notes };
}

/* The list of a work order: frozen if it was, else the suggestion */
function plan(db, order) {
    ensureTables(db);
    const frozen = db.prepare('SELECT * FROM work_order_materials WHERE work_order_id = ?').get(order.id);
    if (frozen) return { frozen: true, frozen_by: frozen.frozen_by, frozen_at: frozen.frozen_at, source: frozen.source, lines: JSON.parse(frozen.lines_json), gates: JSON.parse(frozen.gates_json || '[]'), notes: [] };
    return { frozen: false, ...suggest(db, order) };
}

/* Freezing the list (as suggested, or as the sales officer changed it). Once something was issued
   against it, only a manager may replace it. */
function freeze(db, order, input, actor) {
    ensureTables(db);
    const had = db.prepare('SELECT 1 FROM work_order_materials WHERE work_order_id = ?').get(order.id);
    const issued = db.prepare("SELECT 1 FROM stock_docs WHERE work_order_id = ? AND kind = 'issue' LIMIT 1").get(order.id);
    if (had && issued && !actor.manager) throw err(403, 'صُرف من القائمة — تغييرها للمديرين');
    const given = Array.isArray(input.lines) ? input.lines : null;
    const base = suggest(db, order);
    const raw = given || base.lines;
    const lines = raw.filter((l) => Number(l.qty) > 0).map((l) => {
        const it = inventory.item(db, l.product_id);
        if (!it.tracked) throw err(400, `«${nameOf(it.product)}» غير مُفعَّل في المخزون`);
        const len = it.by_length ? Math.round(Number(l.length_cm)) : null;
        if (it.by_length && !(len > 0)) throw err(400, `«${nameOf(it.product)}»: اختر الطول`);
        return { product_id: it.product.id, name: it.product.name, type: it.product.type, unit: it.product.unit, finish: inventory.finishOf(it.product), length_cm: len, qty: q4(l.qty), why: String(l.why || '').slice(0, 300) };
    });
    if (!lines.length) throw err(400, 'القائمة فارغة');
    const source = given ? (input.source ? String(input.source).slice(0, 100) : 'معدّلة يدوياً') : base.source;
    db.prepare(`INSERT INTO work_order_materials (work_order_id, lines_json, gates_json, source, frozen_by) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(work_order_id) DO UPDATE SET lines_json = excluded.lines_json, gates_json = excluded.gates_json, source = excluded.source, frozen_by = excluded.frozen_by, frozen_at = datetime('now')`)
        .run(order.id, JSON.stringify(lines), JSON.stringify(base.gates), source, actor.name);
    return plan(db, order);
}

/* The list against what happened: planned, issued, brought back, used (issued − back), the difference;
   for slats, the metres needed by the gates against the metres used (what is left over is offcut or waste) */
function compare(db, order) {
    const p = plan(db, order);
    const rows = db.prepare(`SELECT d.kind, m.product_id, m.length_cm, m.qty, pr.name, pr.type, pr.unit FROM stock_docs d JOIN stock_moves m ON m.doc_id = d.id JOIN products pr ON pr.id = m.product_id
        WHERE d.work_order_id = ? AND d.kind IN ('issue', 'job_return')`).all(order.id);
    const map = new Map();
    const row = (x) => {
        const k = `${x.product_id}|${x.length_cm ?? ''}`;
        if (!map.has(k)) map.set(k, { product_id: x.product_id, name: x.name, type: x.type, unit: x.unit, finish: inventory.finishOf(x), length_cm: x.length_cm ?? null, planned: 0, issued: 0, returned: 0 });
        return map.get(k);
    };
    for (const l of p.lines) row(l).planned = q4(row(l).planned + l.qty);
    // Reversals sit in documents of the same kind with the opposite sign: summing per kind nets them out
    for (const r of rows) {
        const x = row(r);
        if (r.kind === 'issue') x.issued = q4(x.issued - r.qty);
        else x.returned = q4(x.returned + r.qty);
    }
    const lines = [...map.values()].map((x) => ({ ...x, used: q4(x.issued - x.returned), diff: q4(x.issued - x.returned - x.planned) }))
        .filter((x) => x.planned || x.issued || x.returned);
    // Slats in metres: what the gates need (pieces × cut) against the pieces used × their length
    let needed = 0;
    for (const g of p.gates) needed += (g.pieces * g.count * g.cut) / 100;    // the frozen gates, else the suggestion's
    const usedM = lines.filter((x) => x.length_cm != null).reduce((s, x) => s + (x.used * x.length_cm) / 100, 0);
    return {
        plan: p, lines,
        metres: needed ? { needed: q4(needed), used: q4(usedM), left_over: q4(usedM - needed) } : null
    };
}

module.exports = { DEFAULTS, ensureTables, settings, saveSettings, sizeOf, slatPlan, suggest, plan, freeze, compare };
