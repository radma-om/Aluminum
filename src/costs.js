/* =============================================================
   Cost & profit of a quote being built by an employee (never shown to
   customers; only to managers and the «أسعار الشراء» section).
   - Roller shutter: each slat / accessory line at its product's cost
     (purchase price, or the LME formula), in the product's own unit.
   - Overhead: the cost entered for the size and for the motor.
   - Motors: the cost of the kit / part.
   - Catalog parts: the product's cost. Free lines: no known cost.
   - Installation, delivery and colour fees have no recorded cost: the
     employee types the installation & transport cost by hand.
   Anything without a cost is listed, so the profit is never overstated
   silently.
   ============================================================= */
const { unitCost, round2, roundMoney } = require('./pricing');

const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 10000) / 100 : null);

/* Cost of one line of the quote (as sent to staffquotes.price), from the engine's own priced lines */
function lineCost(db, line, pricedItems, settings) {
    const missing = [];
    let cost = 0;
    const products = new Map();
    const product = (id) => {
        if (!products.has(id)) products.set(id, db.prepare('SELECT * FROM products WHERE id = ?').get(Number(id)) || null);
        return products.get(id);
    };
    const productCost = (id, quantity, unit, name) => {
        const p = product(id);
        if (!p) { missing.push(name); return; }
        const c = unitCost(p, settings);
        if (!(c > 0)) { missing.push(name); return; }
        // A colour sold per m² while the slat is bought per meter: the same area in meters (13 m / m² rule)
        const qty = unit === p.unit ? quantity : unit === 'm2' && p.unit !== 'm2' ? quantity * settings.sqm_to_linear : quantity;
        cost += c * qty;
    };

    if (line.calc === 'rolling_shutter') {
        // The same engine run as the quote line (it keeps which product each slat / accessory line is)
        const p = line.params || {};
        const n = (v) => (v === '' || v === null || v === undefined ? undefined : Number(v));
        const door = require('./doors').finalPrice(db, {
            widthCm: n(p.width_cm), heightCm: n(p.height_cm), count: Number(p.count) || 1,
            shutterTypeId: p.shutter_type_id, variantId: p.variant_id, colorId: p.color_id,
            optionIds: Array.isArray(p.option_ids) ? p.option_ids.filter(Boolean) : []
        });
        for (const it of door.items) if (it.product_id) productCost(it.product_id, it.quantity, it.unit, it.type ? `${it.name} — ${it.type}` : it.name);
    } else if (line.calc === 'overhead') {
        const p = line.params || {};
        const size = db.prepare('SELECT * FROM overhead_sizes WHERE gate_type = ? AND height_cm = ? AND width_cm = ?').get(String(p.gate_type), Number(p.height_cm), Number(p.width_cm));
        const motor = db.prepare('SELECT * FROM overhead_motors WHERE id = ?').get(Number(p.motor_id));
        if (size && size.cost != null) cost += Number(size.cost); else missing.push(`بوابة أوفرهيد ${p.gate_type} ${p.width_cm}×${p.height_cm}`);
        if (motor && motor.cost != null) cost += Number(motor.cost); else missing.push(motor ? motor.name : 'المحرك');
    } else if (line.calc === 'motors') {
        const p = line.params || {};
        const item = (id) => db.prepare('SELECT * FROM motor_items WHERE id = ?').get(Number(id));
        const add = (id, qty) => {
            const i = item(id);
            if (i && i.cost != null) cost += Number(i.cost) * qty; else missing.push(i ? i.name : 'قطعة');
        };
        if (p.kit_id) add(p.kit_id, Number(p.kit_count) || 1);
        for (const part of Array.isArray(p.parts) ? p.parts : []) if (Number(part.qty) > 0) add(part.id, Number(part.qty));
    } else if (line.product_id) {
        const it = pricedItems[0];
        productCost(line.product_id, it.quantity, it.unit, it.name);
    } else if (line.unit_cost !== '' && line.unit_cost !== null && line.unit_cost !== undefined && Number.isFinite(Number(line.unit_cost)) && Number(line.unit_cost) >= 0) {
        // A free line with the cost typed with it (3.89.0)
        cost += Number(line.unit_cost) * Number((pricedItems[0] || line).quantity || 0);
    } else {
        missing.push(String(line.name || 'بند حر'));
    }
    return { cost: round2(cost), missing };
}

/* The costs typed with the free lines of a quote (3.89.0), kept apart from its lines */
function ensureTable(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS free_line_costs (
        quote_id   INTEGER PRIMARY KEY REFERENCES quotes(id) ON DELETE CASCADE,
        costs_json TEXT NOT NULL DEFAULT '[]',
        updated_by TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
}
function saveFreeCosts(db, quoteId, list, by) {
    ensureTable(db);
    db.prepare(`INSERT INTO free_line_costs (quote_id, costs_json, updated_by) VALUES (?, ?, ?)
        ON CONFLICT(quote_id) DO UPDATE SET costs_json = excluded.costs_json, updated_by = excluded.updated_by, updated_at = datetime('now')`).run(Number(quoteId), JSON.stringify(list || []), by || null);
}
function freeCostsOf(db, quoteId) {
    if (!quoteId) return [];
    ensureTable(db);
    const r = db.prepare('SELECT costs_json FROM free_line_costs WHERE quote_id = ?').get(Number(quoteId));
    return r ? JSON.parse(r.costs_json || '[]') : [];
}
/* The cost of a saved free line: by its place among the free lines when the name there is the same (Codex #298),
   else by its name (and price, when the name repeats) — e.g. an invoice whose lines were edited since */
function freeCostFor(list, item, idx = null) {
    const at = idx != null ? list.find((c) => c.idx === idx && c.name === String(item.name || '')) : null;
    if (at) return at.unit_cost;
    const same = list.filter((c) => c.name === String(item.name || ''));
    const hit = same.length > 1 ? same.find((c) => Math.abs(c.unit_price - Number(item.unit_price)) < 0.0005) || same[0] : same[0];
    return hit ? hit.unit_cost : null;
}

/**
 * input: the body sent to staffquotes.price; priced: its result.
 * extra_cost: installation, transport, labour… typed by the employee.
 */
function quoteCost(db, input, priced, settings) {
    const lines = Array.isArray(input.items) ? input.items : [];
    let n = 0;
    let g = 0;
    const out = lines.map((line) => {
        let items;
        let revenue;
        let label;
        if (line && line.calc) {
            items = [];
            while (priced.items[n] && priced.items[n].group === g) items.push(priced.items[n++]);
            revenue = priced.groups[g].total;
            label = priced.groups[g].label;
            g++;
        } else {
            items = [priced.items[n++]];
            revenue = items[0].line_total;
            label = items[0].name;
        }
        const { cost, missing } = lineCost(db, line, items, settings);
        // A missing cost counts as zero: the profit shown is then the most it can be, not the real one
        return { label, cost, revenue: round2(revenue), profit: round2(revenue - cost), margin_percent: pct(revenue - cost, revenue), missing, complete: !missing.length };
    });
    const extra = Math.max(0, round2(Number(input.extra_cost) || 0));
    const totalCost = round2(out.reduce((s, l) => s + l.cost, 0) + extra);
    // The revenue is the price before VAT, after every discount (the promotion, the lines and the total)
    const revenue = priced.subtotal;
    const profit = round2(revenue - totalCost);
    return {
        lines: out, extra_cost: extra, total_cost: totalCost, revenue, profit,
        margin_percent: pct(profit, revenue),    // profit / selling price
        markup_percent: pct(profit, totalCost),  // profit / cost
        missing: out.flatMap((l) => l.missing),
        complete: out.every((l) => l.complete)
    };
}

/* A customer calculator's overhead gate / motors order keeps its choices by name (its lines carry no product):
   their recorded costs, found by those names. null: not one of them. */
function calculatorCost(db, d) {
    const missing = [];
    let cost = 0;
    if (d.calculator === 'overhead' || (d.gate_type && !d.shutter_type)) {
        const size = db.prepare('SELECT cost FROM overhead_sizes WHERE gate_type = ? AND height_cm = ? AND width_cm = ?').get(String(d.gate_type || ''), Number(d.height_cm), Number(d.width_cm));
        const motor = db.prepare('SELECT cost FROM overhead_motors WHERE name = ?').get(String(d.motor || ''));
        if (size && size.cost != null) cost += Number(size.cost); else missing.push(`بوابة أوفرهيد ${d.gate_type || ''} ${d.width_cm}×${d.height_cm}`);
        if (motor && motor.cost != null) cost += Number(motor.cost); else missing.push(d.motor || 'المحرك');
        return { cost: round2(cost), missing };
    }
    if (d.calculator === 'motors') {
        const item = (name) => db.prepare('SELECT cost FROM motor_items WHERE section_id = ? AND name = ?').get(Number(d.section_id), String(name));
        const add = (name, qty) => {
            const i = item(name);
            if (i && i.cost != null) cost += Number(i.cost) * qty; else missing.push(String(name));
        };
        if (d.kit) add(d.kit, Number(d.kit_count) || 1);
        for (const txt of Array.isArray(d.parts) ? d.parts : []) {
            const m = String(txt).match(/^(.*) × (\d+)$/);
            if (m) add(m[1], Number(m[2])); else missing.push(String(txt));
        }
        return { cost: round2(cost), missing };
    }
    return null;
}

/* The known cost of a saved quote / invoice, from its items (each gate / kit once, as the builder rebuilds it) */
function recordCost(db, record, settings) {
    const groups = (record.details && record.details.calc_groups) || [];
    const calc = !groups.length ? calculatorCost(db, record.details || {}) : null;
    if (calc) return calc;
    const seen = new Set();
    let cost = 0;
    const missing = [];
    let freeList = null;
    let freeIdx = 0;
    // A quote (it has a ref): its own costs; an invoice: those of the quote it came from (none: none)
    const free = () => (freeList = freeList || freeCostsOf(db, record.ref ? record.id : record.quote_id));
    for (const i of record.items || []) {
        if (i.gift) continue;
        let r;
        if (i.group !== undefined && i.group !== null && groups[i.group]) {
            if (seen.has(i.group)) continue;
            seen.add(i.group);
            r = lineCost(db, { calc: groups[i.group].calc, params: groups[i.group].params || {} }, [], settings);
        } else if (i.product_id) {
            r = lineCost(db, { product_id: i.product_id }, [i], settings);
        } else {
            // A free line: the cost typed with it on the quote (an invoice: on the quote it came from)
            const c = i.part === 'service' ? null : freeCostFor(free(), i, freeIdx++);
            r = c != null && i.part !== 'service' ? { cost: c * Number(i.quantity || 0), missing: [] } : { cost: 0, missing: [String(i.name || 'بند حر')] };
        }
        cost += r.cost;
        missing.push(...r.missing);
    }
    return { cost: round2(cost), missing };
}

/* «أقل هامش ربح» (3.73.0): a discount may not bring the price before VAT under cost + the minimum margin.
   Only the known costs count (a line without a cost counts zero), so a refusal is always a real loss of margin.
   → null when allowed, else { min, margin, min_subtotal, min_total } (the lowest price allowed, with VAT) */
function marginCheck(cost, subtotal, vatPercent, settings) {
    const min = Number(settings.min_margin_percent ?? 10);
    if (!(min > 0) || !(cost > 0)) return null;
    const margin = subtotal > 0 ? Math.round(((subtotal - cost) / subtotal) * 10000) / 100 : -100;
    if (margin + 0.005 >= min) return null;
    // The lowest price on the 100-baisa grid that keeps the margin
    const minSubtotal = Math.ceil(round2(cost / (1 - min / 100)) * 10 - 1e-9) / 10;
    const vat = Number(vatPercent) || 0;
    return { min, margin, min_subtotal: roundMoney(minSubtotal), min_total: roundMoney(minSubtotal + roundMoney(minSubtotal * vat / 100)) };
}

module.exports = { quoteCost, lineCost, recordCost, marginCheck, ensureTable, saveFreeCosts, freeCostsOf, freeCostFor };
