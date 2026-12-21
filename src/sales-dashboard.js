/* =============================================================
   «المبيعات» on the dashboard (3.92.0), as in Daftra: four tabs.
     invoices  — the invoices issued each day of the period: total, paid, unpaid and returned (credit notes),
                 and the paid / unpaid split of the period (OMR, VAT included, as the invoices list)
     profit    — the last 12 months, managers only, two bases:
                   accrual: revenue = invoices before VAT − their credit notes (by invoice date);
                            expenses = materials + approved commissions (src/profitability.js, by invoice date)
                   cash:    revenue = payments received − refunds (by payment date);
                            expenses = payments to suppliers (by payment date; a reversed one is not counted)
                 An estimate: labour and overheads are not loaded yet (see src/profitability.js).
     latest    — the 10 newest invoices
     overdue   — invoices past their due date with a balance (same rule as «الفواتير» → متأخرة), and their count
   An employee sees only the invoices of their own customers (staff.seesQuote, as the invoices list).
   ============================================================= */
const invoices = require('./invoices');
const sales = require('./sales');
const staff = require('./staff');
const profitability = require('./profitability');
const leads = require('./leads');

const EPS = 0.0005;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const has = (db, t) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t));
const dayAdd = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/* What the dashboard shows of an invoice (no lines, no access key) */
const brief = (i) => ({
    id: i.id, number: i.number, customer_name: i.customer_name, customer_city: i.customer_city || null,
    issue_date: i.issue_date, due_date: i.due_date || null, created_by: i.created_by || null,
    total: r3(i.total), net_total: r3(i.net_total), paid: r3(i.paid - (i.refunded || 0)), balance: r3(i.balance),
    state: i.state, state_label: i.state_label
});

/* The invoices issued each day from → to, with what was paid of them, what is still owed and what was returned */
function invoicesByDay(db, { from, to, visible }) {
    const rows = db.prepare(`SELECT id FROM invoices WHERE status = 'issued' AND issue_date >= ? AND issue_date <= ? ORDER BY issue_date, id`).all(from, to)
        .map((r) => invoices.get(db, r.id)).filter(visible);
    const days = [];
    for (let d = from; d <= to; d = dayAdd(d, 1)) days.push({ date: d, count: 0, total: 0, paid: 0, unpaid: 0, returned: 0 });
    const at = new Map(days.map((d) => [d.date, d]));
    for (const i of rows) {
        const d = at.get(i.issue_date);
        if (!d) continue;
        const net = Math.max(0, i.total - i.credited);
        d.count += 1;
        d.total += i.total;
        d.returned += i.credited;
        d.unpaid += i.balance;
        d.paid += Math.max(0, net - i.balance); // what is no longer owed on it (a customer credit is not a sale)
    }
    for (const d of days) for (const k of ['total', 'paid', 'unpaid', 'returned']) d[k] = r3(d[k]);
    const sum = (k) => r3(days.reduce((s, d) => s + d[k], 0));
    const paid = sum('paid');
    const unpaid = sum('unpaid');
    const pct = (part) => (paid + unpaid > EPS ? Math.round((part / (paid + unpaid)) * 1000) / 10 : 0);
    return {
        from, to, per_day: days,
        totals: { count: rows.length, total: sum('total'), paid, unpaid, returned: sum('returned'), paid_pct: pct(paid), unpaid_pct: pct(unpaid) }
    };
}

/* The last 12 months (the current one last), on both bases */
function profitAndLoss(db, today) {
    const [y, m] = today.split('-').map(Number);
    const months = [];
    for (let k = 11; k >= 0; k--) {
        const d = new Date(Date.UTC(y, m - 1 - k, 1));
        months.push(d.toISOString().slice(0, 7));
    }
    const from = months[0] + '-01';
    const blank = () => Object.fromEntries(months.map((mo) => [mo, { revenue: 0, expenses: 0 }]));
    const accrual = blank();
    for (const p of profitability.report(db, { from, to: today }).rows) {
        const row = accrual[p.issue_date.slice(0, 7)];
        if (!row) continue;
        row.revenue += p.revenue;
        row.expenses += p.materials + p.commissions;
    }
    const cash = blank();
    const add = (sql, key, sign) => {
        for (const r of db.prepare(sql).all(from, today)) {
            const row = cash[r.mo];
            if (row) row[key] += sign * r.s;
        }
    };
    add("SELECT substr(paid_on, 1, 7) AS mo, SUM(amount) AS s FROM payments WHERE paid_on >= ? AND paid_on <= ? GROUP BY mo", 'revenue', 1);
    if (has(db, 'invoice_refunds')) add("SELECT substr(paid_on, 1, 7) AS mo, SUM(amount) AS s FROM invoice_refunds WHERE paid_on >= ? AND paid_on <= ? GROUP BY mo", 'revenue', -1);
    if (has(db, 'supplier_payments')) add("SELECT substr(paid_on, 1, 7) AS mo, SUM(amount_bz) / 1000.0 AS s FROM supplier_payments WHERE status = 'posted' AND paid_on >= ? AND paid_on <= ? GROUP BY mo", 'expenses', 1);
    const out = (map) => {
        const list = months.map((mo) => ({ month: mo, revenue: r3(map[mo].revenue), expenses: r3(map[mo].expenses), profit: r3(map[mo].revenue - map[mo].expenses) }));
        const t = (k) => r3(list.reduce((s, x) => s + x[k], 0));
        return { months: list, totals: { revenue: t('revenue'), expenses: t('expenses'), profit: t('profit') } };
    };
    return { from, to: today, accrual: out(accrual), cash: out(cash) };
}

function build(db, { days = 30, user, today = leads.localToday() } = {}) {
    const n = Math.max(1, Math.min(365, parseInt(days, 10) || 30));
    const visible = (inv) => staff.seesQuote(db, user, inv);
    const mineOf = user && user.leads_scope === 'mine' ? user.display_name : null;
    const latest = sales.listPage(db, { issuedOnly: true, size: 20, sort: 'number', dir: 'desc', mineOf, today });
    const overdue = sales.listPage(db, { overdue: true, size: 20, sort: 'issue_date', dir: 'desc', mineOf, today });
    return {
        days: n,
        currency: 'OMR',
        invoices: invoicesByDay(db, { from: dayAdd(today, -(n - 1)), to: today, visible }),
        profit: user && user.role === 'manager' ? profitAndLoss(db, today) : null,
        latest: latest.invoices.filter(visible).slice(0, 10).map(brief),
        overdue: { count: overdue.total, items: overdue.invoices.filter(visible).slice(0, 10).map(brief) }
    };
}

module.exports = { build, invoicesByDay, profitAndLoss };
