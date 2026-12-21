/* =============================================================
   Project profitability and the ERP summary (3.88.0, ERP phase 6 — docs/erp/2026-12-18-erp-analysis-plan.md).
   A project = an invoice (and its work orders). Managers only.

   revenue      = the invoice before VAT − its issued credit notes before VAT
   materials    = what was ISSUED to its work orders (issued − brought back), each piece at its cost on the day
                  it was issued (kept on the move: the LME formula for slats, the purchase price otherwise);
                  nothing issued yet → the invoice's estimated cost (costs.recordCost), marked «estimated»
   commissions  = the APPROVED commission transactions of the invoice, its payments and its work orders
   gross profit = revenue − materials − commissions; labour and overheads are not loaded yet (a management
                  decision on how to spread them), so this is a contribution, not a net profit.
   A cost that is not known is listed, never counted as zero silently.
   ============================================================= */
const inventory = require('./inventory');
const costs = require('./costs');
const { getSettings } = require('./db');

const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const bz = (omr) => Math.round(Number(omr) * 1000);
const omr = (b) => r3(Number(b) / 1000);
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 10000) / 100 : null);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const has = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));

/* What a set of work orders took from stock, at the cost kept on each move (or today's, marked) */
function materialsOf(db, orderIds) {
    if (!orderIds.length || !has(db, 'stock_moves')) return { cost_bz: 0, lines: [], missing: [], estimated_lines: 0, moved: false };
    const m = orderIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT m.product_id, m.length_cm, m.qty, m.cost_bz, p.name, p.type FROM stock_moves m JOIN stock_docs d ON d.id = m.doc_id JOIN products p ON p.id = m.product_id
        WHERE d.work_order_id IN (${m}) AND d.kind IN ('issue', 'job_return')`).all(...orderIds);
    const map = new Map();
    const missing = new Set();
    let estimated = 0;
    let total = 0;
    for (const r of rows) {
        let c = r.cost_bz;
        if (c == null) {                       // issued before 3.88.0, or no cost then: today's cost
            c = inventory.unitCostBz(db, r.product_id, r.length_cm);
            if (c != null) estimated += 1;
        }
        const k = `${r.product_id}|${r.length_cm ?? ''}`;
        const l = map.get(k) || { product_id: r.product_id, name: r.name, type: r.type, length_cm: r.length_cm, qty: 0, cost_bz: 0 };
        l.qty = r3(l.qty - r.qty);
        if (c == null) missing.add(`${r.name}${r.type ? ` ${r.type}` : ''}`);
        else { l.cost_bz += Math.round(-r.qty * c); total += Math.round(-r.qty * c); }
        map.set(k, l);
    }
    return { cost_bz: total, lines: [...map.values()].filter((l) => Math.abs(l.qty) > 0.00005).map((l) => ({ ...l, cost: omr(l.cost_bz) })), missing: [...missing], estimated_lines: estimated, moved: rows.length > 0 };
}

/* The approved commissions of the invoice, its payments and its work orders (reversals included) */
function commissionsOf(db, invoiceId, orderIds) {
    if (!has(db, 'hr_incentive_txns')) return 0;
    const keys = [`inv:${invoiceId}`, ...orderIds.map((id) => `wo:${id}`),
        ...db.prepare('SELECT id FROM payments WHERE invoice_id = ?').all(invoiceId).map((p) => `pay:${p.id}`)];
    const m = keys.map(() => '?').join(',');
    // A collection commission keeps its invoice in its detail: still counted after its payment was deleted (Codex #295) —
    // the approved transaction stays in the ledger until an approved adjustment reverses it
    const number = (db.prepare('SELECT number FROM invoices WHERE id = ?').get(invoiceId) || {}).number || '';
    return db.prepare(`SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_incentive_txns WHERE status IN ('approved', 'posted', 'paid')
        AND (event_key IN (${m}) OR (event_key LIKE 'pay:%' AND json_extract(detail_json, '$.invoice') = ?))`).get(...keys, number).s;
}

/* One project */
function project(db, invoiceId, settings = getSettings(db)) {
    const inv = require('./invoices').get(db, invoiceId);
    if (!inv) throw Object.assign(new Error('الفاتورة غير موجودة'), { status: 404 });
    const orders = db.prepare('SELECT id, number, status FROM work_orders WHERE invoice_id = ? ORDER BY id').all(inv.id);
    const ids = orders.map((o) => o.id);
    const creditedNet = (inv.credit_notes || []).filter((c) => c.status === 'issued').reduce((s, c) => s + Number(c.subtotal || 0), 0);
    const revenueBz = inv.status === 'cancelled' ? 0 : bz(inv.subtotal) - bz(creditedNet);
    const mat = materialsOf(db, ids);
    let materialsBz;
    let basis;
    let missing = mat.missing;
    if (mat.moved) { materialsBz = mat.cost_bz; basis = mat.estimated_lines ? 'issued_today_cost' : 'issued'; }
    else {
        const est = costs.recordCost(db, inv, settings);
        materialsBz = bz(est.cost);
        basis = 'estimated';
        missing = est.missing;
    }
    const commissionBz = commissionsOf(db, inv.id, ids);
    const profitBz = revenueBz - materialsBz - commissionBz;
    return {
        invoice_id: inv.id, number: inv.number, issue_date: inv.issue_date, customer_name: inv.customer_name, status: inv.status,
        work_orders: orders,
        revenue: omr(revenueBz), materials: omr(materialsBz), commissions: omr(commissionBz), profit: omr(profitBz), margin: pct(profitBz, revenueBz),
        materials_basis: basis, missing,
        materials_lines: mat.lines
    };
}

const BASIS_LABELS = { issued: 'المصروف فعلاً', issued_today_cost: 'المصروف (بعضه بتكلفة اليوم)', estimated: 'تقديري من بنود الفاتورة' };

/* The projects of a period (by invoice date), with the totals */
function report(db, { from = '', to = '', q = '' } = {}) {
    const where = ["status = 'issued'"];
    const args = [];
    if (isDate(from)) { where.push('issue_date >= ?'); args.push(from); }
    if (isDate(to)) { where.push('issue_date <= ?'); args.push(to); }
    if (q) { where.push('(number LIKE ? OR customer_name LIKE ?)'); args.push(`%${String(q).slice(0, 60)}%`, `%${String(q).slice(0, 60)}%`); }
    const settings = getSettings(db);
    // Every matching invoice: the totals and the CSV never drop a project (Codex #295)
    const rows = db.prepare(`SELECT id FROM invoices WHERE ${where.join(' AND ')} ORDER BY issue_date DESC, id DESC`).all(...args)
        .map((r) => { const p = project(db, r.id, settings); return { ...p, basis_label: BASIS_LABELS[p.materials_basis], materials_lines: undefined }; });
    const sum = (k) => omr(rows.reduce((s, r) => s + bz(r[k]), 0));
    const t = { revenue: sum('revenue'), materials: sum('materials'), commissions: sum('commissions'), profit: sum('profit') };
    return {
        rows,
        totals: { ...t, margin: pct(bz(t.profit), bz(t.revenue)), count: rows.length, estimated: rows.filter((r) => r.materials_basis === 'estimated').length,
            with_missing: rows.filter((r) => r.missing.length).length }
    };
}

/* The ERP summary: sales, collection, purchases, what customers owe and what is owed to suppliers, the stock */
function summary(db, { from = '', to = '' } = {}) {
    const range = (col) => {
        const w = [];
        const a = [];
        if (isDate(from)) { w.push(`${col} >= ?`); a.push(from); }
        if (isDate(to)) { w.push(`${col} <= ?`); a.push(to); }
        return [w.length ? ` AND ${w.join(' AND ')}` : '', a];
    };
    const [wi, ai] = range('issue_date');
    // Net of the issued credit notes of those invoices, as the project report counts revenue (Codex #296)
    const credited = (col) => `IFNULL((SELECT SUM(cn.${col}) FROM credit_notes cn WHERE cn.invoice_id = invoices.id AND cn.status = 'issued'), 0)`;
    const sales = has(db, 'credit_notes')
        ? db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(subtotal - ${credited('subtotal')}), 0) AS net, IFNULL(SUM(total - ${credited('total')}), 0) AS total FROM invoices WHERE status = 'issued'${wi}`).get(...ai)
        : db.prepare(`SELECT COUNT(*) AS n, IFNULL(SUM(subtotal), 0) AS net, IFNULL(SUM(total), 0) AS total FROM invoices WHERE status = 'issued'${wi}`).get(...ai);
    const [wp, ap] = range('paid_on');
    const collected = db.prepare(`SELECT IFNULL(SUM(amount), 0) AS s FROM payments WHERE 1 = 1${wp}`).get(...ap).s;
    let purchases = 0;
    let supplierDue = 0;
    if (has(db, 'supplier_bills')) {
        const [wb, ab] = range('bill_date');
        purchases = omr(db.prepare(`SELECT IFNULL(SUM(total_bz), 0) AS s FROM supplier_bills WHERE status = 'posted'${wb}`).get(...ab).s);
        const p = require('./purchasing');
        supplierDue = omr(db.prepare('SELECT id FROM suppliers').all().reduce((s, x) => s + bz(p.supplier(db, x.id).due || 0), 0));
    }
    const inv = require('./invoices');
    const owed = r3(db.prepare("SELECT id FROM invoices WHERE status = 'issued'").all().reduce((s, r) => s + (inv.get(db, r.id).balance || 0), 0));
    // The stock at today's cost (the valuation method is the accountant's decision — this is an indication)
    let stockBz = 0;
    let stockMissing = 0;
    let low = 0;
    if (has(db, 'stock_moves')) {
        const b = inventory.balances(db);
        for (const l of b.lines) {
            const c = inventory.unitCostBz(db, l.product_id, l.length_cm);
            if (c == null) stockMissing += 1; else stockBz += Math.round(l.qty * c);
        }
        low = b.low.length;
    }
    return {
        from: isDate(from) ? from : null, to: isDate(to) ? to : null,
        sales: { count: sales.n, net: r3(sales.net), total: r3(sales.total) }, collected: r3(collected), purchases, owed_by_customers: owed,
        owed_to_suppliers: supplierDue, stock: { value: omr(stockBz), lines_without_cost: stockMissing, low }
    };
}

module.exports = { BASIS_LABELS, materialsOf, commissionsOf, project, report, summary };
