/* =============================================================
   الموارد البشرية — المرحلة 7 (3.81.0): لوحة التحكم، التقارير والتصدير، التكلفة الفعلية،
   مؤشرات الأداء، وبوابة الموظف. الخطة: docs/hr/2026-12-17-hr-payroll-plan.md (القسم 4ز)
   - Every figure comes from the books of the earlier phases (no number typed into a report).
   - Access is decided here per section (hr / payroll / hr_violations / manager) and the same rule
     filters the screen and the export: a report the account may not see is refused, not emptied.
   - Cost on the accrual basis: the approved payroll's earnings and the employer's share, plus the
     company expenses and claims attributed to the employee — once each. An advance or petty cash is
     not a cost; the deduction of an instalment does not lower the wage cost. A month without an
     approved payroll is marked incomplete instead of shown as a low cost. Cash paid is shown apart.
   - Performance indicators: a source, a period, a target, an actual and a review by another account.
     Missing data gives «بيانات غير كافية», never a weak score; nothing here starts a penalty.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const today = (nowMs = Date.now()) => new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const accountKey = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);
const omr = (bz) => Number((Number(bz || 0) / 1000).toFixed(3));
const addMonths = (m, n) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const monthsBetween = (from, to) => { const out = []; for (let m = from; m <= to && out.length < 36; m = addMonths(m, 1)) out.push(m); return out; };
const LOCKED = ['approved', 'exported', 'partially_paid', 'paid', 'closed'];
const inLocked = `(${LOCKED.map((s) => `'${s}'`).join(', ')})`;

function ensureTables(db) {
    require('./hr-time').ensureTables(db);
    require('./hr-violations').ensureTables(db);
    require('./hr-incentives').ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_kpis (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL,
            department  TEXT,
            source      TEXT NOT NULL,
            unit        TEXT,
            description TEXT,
            active      INTEGER NOT NULL DEFAULT 1,
            created_by  TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_kpi_results (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            kpi_id        INTEGER NOT NULL REFERENCES hr_kpis(id),
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            period        TEXT NOT NULL,
            target        REAL,
            actual        REAL,
            weight        REAL,
            data_note     TEXT,
            note          TEXT,
            status        TEXT NOT NULL DEFAULT 'draft',
            created_by    TEXT,
            created_by_id INTEGER,
            reviewed_by   TEXT,
            reviewed_at   TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (kpi_id, employee_id, period)
        );
        -- Phase 8 (3.82.0): indexes for the frequent reads of the dashboard, the payroll and the reports
        CREATE INDEX IF NOT EXISTS hr_payroll_employees_emp ON hr_payroll_employees(employee_id);
        CREATE INDEX IF NOT EXISTS hr_payroll_runs_period ON hr_payroll_runs(period, status);
        CREATE INDEX IF NOT EXISTS hr_payroll_payments_run ON hr_payroll_payments(run_id, employee_id);
        CREATE INDEX IF NOT EXISTS hr_attendance_date ON hr_attendance(work_date);
        CREATE INDEX IF NOT EXISTS hr_overtime_emp ON hr_overtime(employee_id, status);
        CREATE INDEX IF NOT EXISTS hr_incentive_txns_user ON hr_incentive_txns(user_id, status);
        CREATE INDEX IF NOT EXISTS hr_incentive_txns_period ON hr_incentive_txns(period, status);
        CREATE INDEX IF NOT EXISTS hr_advances_emp ON hr_advances(employee_id, status);
        CREATE INDEX IF NOT EXISTS hr_violation_employees_emp ON hr_violation_employees(employee_id);
        CREATE INDEX IF NOT EXISTS hr_kpi_results_period ON hr_kpi_results(period, employee_id);
    `);
}

/* ------------------------------ Readiness (section 22 of the task): what the management still has to decide ------------------------------ */

/* Each item: ok (set and approved), todo (needed before the related money effect), info (to know). Nothing here
   turns a rule on: it only says what is missing and where it is set. */
function readiness(db) {
    ensureTables(db);
    require('./hr-payroll').ensureTables(db);
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    const items = [];
    const add = (key, label, ok, detail, where, level = 'todo') => items.push({ key, label, status: ok ? 'ok' : level, detail, where });
    const active = n("SELECT COUNT(*) AS n FROM hr_employees WHERE status IN ('active', 'on_leave', 'suspended')");
    const noStructure = n(`SELECT COUNT(*) AS n FROM hr_employees e WHERE e.status IN ('active', 'on_leave', 'suspended')
        AND NOT EXISTS (SELECT 1 FROM hr_salary_structures s WHERE s.employee_id = e.id AND s.status = 'approved' AND s.effective_from <= date('now', '+4 hours') AND (s.effective_to IS NULL OR s.effective_to >= date('now', '+4 hours')))`);
    add('employees', 'ملفات الموظفين', active > 0, `${active} موظفاً في الخدمة`, 'الموارد البشرية ← الموظفون');
    add('structures', 'هياكل رواتب معتمدة لكل موظف في الخدمة', active > 0 && noStructure === 0, noStructure ? `${noStructure} بلا هيكل معتمد ساري` : 'كلهم لهم هيكل معتمد', 'الرواتب ← هياكل الرواتب');
    const noBank = n("SELECT COUNT(*) AS n FROM hr_employees WHERE status IN ('active', 'on_leave', 'suspended') AND bank_account IS NULL");
    add('bank', 'حسابات بنكية معتمدة (مراجَعة من حساب آخر)', noBank === 0, noBank ? `${noBank} بلا حساب معتمد — لا يدخلون ملف البنك` : 'مكتملة', 'ملف الموظف ← الحساب البنكي');
    const covered = n(`SELECT COUNT(DISTINCT employee_id) AS n FROM hr_salary_structures WHERE status = 'approved' AND social_protection = 1 AND effective_from <= date('now', '+4 hours') AND (effective_to IS NULL OR effective_to >= date('now', '+4 hours'))`);
    // Rules in force this month, as the payroll reads them (ruleFor in src/hr-payroll.js)
    const month = thisMonth();
    const spf = n(`SELECT COUNT(DISTINCT component) AS n FROM hr_payroll_rules WHERE status = 'approved' AND component IN ('SPF_EMP', 'SPF_ER')
        AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)`, month, month);
    add('spf', 'قواعد الحماية الاجتماعية (النسب والمرجع الرسمي)', !covered || spf === 2, covered ? `${covered} مشمولاً — القواعد المعتمدة ${spf} من 2` : 'لا موظف مشمولاً حالياً', 'الرواتب ← قواعد الحماية الاجتماعية', covered ? 'todo' : 'info');
    const time = require('./hr-time');
    add('rest_days', 'أيام الراحة الأسبوعية والعطلات', time.settings(db).rest_days.length > 0, time.settings(db).rest_days.length ? 'محددة' : 'غير محددة — أيام الإجازة تُعد بكل أيام الأسبوع', 'الدوام والإجازات ← الإعدادات والقواعد');
    const alloc = n('SELECT COUNT(DISTINCT employee_id) AS n FROM hr_leave_allocations');
    add('leave', 'أرصدة الإجازات (من العقد أو القانون)', alloc > 0, alloc ? `${alloc} موظفاً لهم رصيد` : 'لا أرصدة — لا تُعتمد إجازة سنوية', 'الدوام والإجازات ← رصيد إجازات');
    add('overtime', 'قواعد العمل الإضافي', n("SELECT COUNT(*) AS n FROM hr_overtime_rules WHERE status = 'approved'") > 0, 'بلا قاعدة معتمدة يمنع العمل الإضافي المعتمد اعتماد المسير', 'الدوام والإجازات ← الإعدادات والقواعد', 'info');
    add('eos', 'قاعدة مكافأة نهاية الخدمة حسب الفئة', n("SELECT COUNT(*) AS n FROM hr_eos_rules WHERE status = 'approved'") > 0, 'بلا قاعدة تظهر المكافأة «تحتاج مراجعة قانونية»', 'الدوام والإجازات ← الإعدادات والقواعد', 'info');
    add('incentives', 'سياسات العمولات المعتمدة', n("SELECT COUNT(*) AS n FROM hr_incentive_versions WHERE status = 'approved'") > 0, '«المكافآت والعمولات» الحالية تعمل حتى تُعتمد السياسات', 'الموارد البشرية ← سياسات العمولات', 'info');
    add('deductions', 'قواعد الاستقطاع بمرجعها القانوني', n("SELECT COUNT(*) AS n FROM hr_deduction_rules WHERE status = 'approved'") > 0, 'بلا قاعدة لا يُستقطع شيء من الراتب للمخالفات', 'المخالفات ← قواعد الاستقطاع', 'info');
    const managers = n("SELECT COUNT(*) AS n FROM staff_users WHERE role = 'manager' AND active = 1");
    add('approvers', 'مدير ثانٍ للاعتماد المستقل', managers >= 1, `${managers} حساب مدير فعّال إضافة إلى المدير العام — الاعتماد لا يكون من نفس الحساب`, 'المستخدمون والصلاحيات');
    const cut = require('./hr-incentives').cutover(db);
    add('cutover', 'شهر الانتقال من «المكافآت والعمولات» إلى سياسات العمولات (بمديرين)', Boolean(cut && cut.approved_at), cut && cut.approved_at ? `من ${cut.month}` : cut ? `مقترح ${cut.month} — بانتظار مدير آخر` : 'غير محدد — السياسات لا تحتسب حتى يُعتمد', 'الموارد البشرية ← سياسات العمولات', 'info');
    const conflicts = n('SELECT COUNT(*) AS n FROM hr_incentive_conflicts');
    add('conflicts', 'تعارض سياسات العمولات', conflicts === 0, conflicts ? `${conflicts} تعارضاً يمنع اعتماد عمولات الفترة` : 'لا تعارض', 'الموارد البشرية ← سياسات العمولات');
    const openB = n("SELECT COUNT(*) AS n FROM hr_payroll_export_batches WHERE status = 'open'");
    add('batches', 'دفعات البنك بانتظار المطابقة', openB === 0, openB ? `${openB} دفعة مفتوحة` : 'لا دفعات مفتوحة', 'الرواتب ← المسير ← دفعات البنك', 'info');
    const pendingBank = n('SELECT COUNT(*) AS n FROM hr_employees WHERE bank_pending_json IS NOT NULL');
    add('bank_pending', 'تغييرات حسابات بنكية بانتظار المراجعة', pendingBank === 0, pendingBank ? `${pendingBank} بانتظار مراجعة من حساب آخر` : 'لا شيء', 'ملف الموظف ← الحساب البنكي', 'info');
    add('wps', 'قالب WPS الرسمي من البنك', false, 'ملف البنك الحالي CSV عادي وليس WPS — يُضاف القالب عند وصوله', '—');
    return { items, ready: items.every((i) => i.status !== 'todo') };
}

/* Financial integrity (3.82.1, HR-F01…F08): read-only — finds what needs a decision; changes,
   reverses and deletes nothing. Each finding: { key, finding, level: 'blocker'|'review'|'info', count, rows } */
function integrity(db) {
    ensureTables(db);
    const pay = require('./hr-payroll');
    const inc = require('./hr-incentives');
    pay.ensureTables(db);
    const all = (sql, ...a) => db.prepare(sql).all(...a);
    const out = [];
    const add = (key, finding, level, rows) => out.push({ key, finding, level: rows.length ? level : 'ok', count: rows.length, rows: rows.slice(0, 50) });
    const live = "p.reversed_at IS NULL";
    add('overpaid', 'مدفوع أكثر من الصافي المعتمد (F02/F03)', 'blocker', all(`SELECT r.id AS run_id, r.period, e.emp_no, e.name_ar, pe.net_bz, SUM(p.amount_bz) AS paid_bz
        FROM hr_payroll_payments p JOIN hr_payroll_runs r ON r.id = p.run_id JOIN hr_payroll_employees pe ON pe.run_id = p.run_id AND pe.employee_id = p.employee_id
        JOIN hr_employees e ON e.id = p.employee_id WHERE ${live} GROUP BY p.run_id, p.employee_id HAVING SUM(p.amount_bz) > pe.net_bz`));
    add('duplicate_refs', 'دفعتان بنفس المرجع لنفس الموظف في نفس المسير (F03)', 'review', all(`SELECT p.run_id, e.emp_no, e.name_ar, lower(trim(p.reference)) AS reference, COUNT(*) AS n, SUM(p.amount_bz) AS total_bz
        FROM hr_payroll_payments p JOIN hr_employees e ON e.id = p.employee_id WHERE ${live} AND p.reference IS NOT NULL AND trim(p.reference) != ''
        GROUP BY p.run_id, p.employee_id, lower(trim(p.reference)) HAVING COUNT(*) > 1`));
    add('open_batches', 'دفعات بنكية بانتظار مطابقة كشف البنك', 'review', all(`SELECT b.id AS batch_id, b.run_id, r.period, b.total_bz, b.created_at,
        (SELECT COUNT(*) FROM hr_payroll_export_items i WHERE i.batch_id = b.id AND i.status = 'pending') AS pending
        FROM hr_payroll_export_batches b JOIN hr_payroll_runs r ON r.id = b.run_id WHERE b.status = 'open'`));
    // An approved, unpaid net whose account changed after the approval: needs a payment-instruction change (F05)
    const changed = [];
    for (const pe of all(`SELECT pe.*, r.period, e.emp_no, e.name_ar FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id JOIN hr_employees e ON e.id = pe.employee_id
        WHERE r.status IN ('approved', 'exported', 'partially_paid') AND pe.net_bz > pe.paid_bz`)) {
        const t = pay.payTarget(db, pe);
        if (t.error) changed.push({ run_id: pe.run_id, period: pe.period, emp_no: pe.emp_no, name_ar: pe.name_ar, reason: t.error });
    }
    add('pay_target', 'صافٍ معتمد غير مدفوع بلا حساب معتمد مطابق (F05)', 'blocker', changed);
    add('bank_pending', 'حسابات بنكية بانتظار المراجعة', 'info', all("SELECT emp_no, name_ar FROM hr_employees WHERE bank_pending_json IS NOT NULL"));
    add('stale_runs', 'مسيرات أُعيدت للمسودة لتغيّر بيانات مؤثرة (F01)', 'review', all("SELECT id AS run_id, period, kind, stale_reason, stale_at FROM hr_payroll_runs WHERE status = 'draft' AND stale_reason IS NOT NULL"));
    add('manual_deductions', 'استقطاعات يدوية بلا قاعدة أو مرجع في مسيرات معتمدة سابقاً (F04 — للمراجعة، لا تُعكس تلقائياً)', 'review', all(`SELECT l.run_id, r.period, r.status, e.emp_no, e.name_ar, l.name, -l.amount_bz AS amount_bz, l.note
        FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id JOIN hr_employees e ON e.id = l.employee_id
        WHERE l.manual = 1 AND l.category = 'deduction' AND (l.rule_id IS NULL OR l.document_ref IS NULL) AND r.status NOT IN ('draft', 'calculated', 'review', 'cancelled')`));
    // The cumulative cap per rule in a closed period (HR-F06), whatever the split between regular and supplementary runs
    const over = [];
    for (const x of all(`SELECT r.period, l.employee_id, MIN(r.id) AS run_id, e.emp_no, e.name_ar FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id JOIN hr_employees e ON e.id = l.employee_id
        WHERE l.category = 'deduction' AND r.status IN ('approved', 'exported', 'partially_paid', 'paid', 'closed') GROUP BY r.period, l.employee_id`)) {
        const run = db.prepare('SELECT * FROM hr_payroll_runs WHERE id = ?').get(x.run_id);
        for (const k of pay.capsOf(db, run, x.employee_id)) if (k.used_bz > k.limit_bz) over.push({ period: x.period, emp_no: x.emp_no, name_ar: x.name_ar, rule: k.title, limit_bz: k.limit_bz, used_bz: k.used_bz });
    }
    add('cap_exceeded', 'استقطاع تجاوز حد قاعدته في فترة مقفلة (F06 — للمراجعة والتسوية باعتماد مستقل)', 'review', over);
    const overlaps = [];
    for (const p of inc.policies(db)) for (const v of p.versions) if (v.status === 'approved' && !v.stackable && (v.overlaps || []).some((o) => !o.stackable)) overlaps.push({ policy: p.name, version: v.version, with: v.overlaps.map((o) => o.name) });
    add('policy_overlaps', 'سياسات عمولات معتمدة متداخلة وحصرية (F08 — يُحتسب الأخص، والتساوي تعارض)', 'info', overlaps);
    // The legacy plan and its policy differ (HR-F07): the rate a person is paid must come from one place
    const legacy = [];
    for (const u of all("SELECT id, display_name, bonus_percent FROM staff_users WHERE bonus_percent IS NOT NULL AND bonus_percent > 0")) {
        const p = db.prepare('SELECT id FROM hr_incentive_policies WHERE source = ?').get(`bonuses:user:${u.id}`);
        const v = p && db.prepare("SELECT rate_percent FROM hr_incentive_versions WHERE policy_id = ? AND status = 'approved' ORDER BY version DESC LIMIT 1").get(p.id);
        if (!p) legacy.push({ user: u.display_name, legacy_percent: u.bonus_percent, policy: 'غير مستوردة' });
        else if (v && Number(v.rate_percent) !== Number(u.bonus_percent)) legacy.push({ user: u.display_name, legacy_percent: u.bonus_percent, policy_percent: v.rate_percent });
    }
    add('legacy_rates', 'خطة «المكافآت والعمولات» تختلف عن السياسة المعتمدة أو لم تُستورد (F07)', 'info', legacy);
    const c = inc.cutover(db);
    add('cutover', 'شهر الانتقال من «المكافآت والعمولات» إلى السياسات (F07)', 'review', c && c.approved_at ? [] : [{ status: c ? 'مقترح بانتظار مدير آخر' : 'غير محدد', month: c ? c.month : null }]);
    add('double_source', 'شهر معتمد في المصدرين معاً (F07)', 'blocker', c && c.approved_at ? all(`SELECT DISTINCT t.period FROM hr_incentive_txns t WHERE t.status != 'void'
        AND EXISTS (SELECT 1 FROM bonus_months b WHERE b.month = t.period)`) : []);
    add('conflicts', 'تعارض سياسات عمولات بنفس الأولوية (F08)', 'blocker', all("SELECT period, event_key, user_id, policies FROM hr_incentive_conflicts ORDER BY period DESC").map((r) => ({ ...r, policies: JSON.parse(r.policies) })));
    return { findings: out, blockers: out.filter((f) => f.level === 'blocker').length, generated_at: new Date().toISOString(), read_only: true };
}

/* Who may see what — one rule for the screen and the export */
const access = (user) => {
    const manager = !user || user.role === 'manager';
    const has = (s) => manager || (user.permissions || []).includes(s);
    return { manager, hr: has('hr'), payroll: has('payroll'), violations: has('hr_violations'), money: manager || has('payroll') };
};

/* ------------------------------ Dashboard ------------------------------ */

function dashboard(db, { month = thisMonth() } = {}, user) {
    ensureTables(db);
    if (!isMonth(month)) throw err(400, 'الشهر (YYYY-MM)');
    const a = access(user);
    const one = (sql, ...args) => db.prepare(sql).get(...args);
    const out = { month, sections: [] };
    if (a.hr) {
        const hr = require('./hr');
        const s = hr.summary(db);
        out.people = {
            active: s.active, on_leave: s.on_leave, total: s.total, docs_expired: s.docs_expired, docs_expiring: s.docs_expiring, bank_pending: s.bank_pending,
            by_department: db.prepare("SELECT IFNULL(department, '—') AS name, COUNT(*) AS n FROM hr_employees WHERE status IN ('active', 'on_leave', 'suspended') GROUP BY department ORDER BY n DESC").all(),
            by_branch: db.prepare("SELECT IFNULL(branch, '—') AS name, COUNT(*) AS n FROM hr_employees WHERE status IN ('active', 'on_leave', 'suspended') GROUP BY branch ORDER BY n DESC").all(),
            contracts_ending: one(`SELECT COUNT(*) AS n FROM hr_contracts c JOIN hr_employees e ON e.id = c.employee_id WHERE e.status NOT IN ('terminated', 'archived')
                AND c.end_date IS NOT NULL AND c.end_date BETWEEN ? AND date(?, '+60 days') AND c.version = (SELECT MAX(version) FROM hr_contracts x WHERE x.employee_id = c.employee_id)`, today(), today()).n
        };
        out.money = {
            advances_outstanding: omr(one(`SELECT IFNULL(SUM(a.amount_bz - IFNULL((SELECT SUM(r.amount_bz) FROM hr_advance_repayments r WHERE r.advance_id = a.id AND r.reversed_at IS NULL), 0)), 0) AS s
                FROM hr_advances a WHERE a.status = 'disbursed'`).s),
            claims_open: omr(one("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_expenses WHERE kind = 'claim' AND status IN ('submitted', 'approved')").s),
            expenses_month: omr(one("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_expenses WHERE kind = 'company' AND status IN ('approved', 'paid') AND substr(expense_date, 1, 7) = ?", month).s)
        };
        out.assets = {
            assigned: one("SELECT COUNT(*) AS n FROM hr_assets WHERE status = 'assigned'").n,
            review: one("SELECT COUNT(*) AS n FROM hr_assets WHERE status IN ('damaged', 'lost')").n,
            maintenance: one("SELECT COUNT(*) AS n FROM hr_assets WHERE status = 'maintenance'").n
        };
        const t = require('./hr-time').summary(db);
        out.time = { leave_requested: t.leave_requested, overtime_requested: t.overtime_requested, settlements_draft: t.settlements_draft,
            on_leave_today: one("SELECT COUNT(*) AS n FROM hr_leave_requests WHERE status = 'approved' AND ? BETWEEN from_date AND to_date", today()).n };
        out.sections.push('people', 'money', 'assets', 'time');
    }
    if (a.money) {
        const run = (kind) => one(`SELECT IFNULL(SUM(pe.gross_bz), 0) AS g, IFNULL(SUM(pe.net_bz), 0) AS net, IFNULL(SUM(pe.paid_bz), 0) AS paid, IFNULL(SUM(pe.employer_bz), 0) AS er
            FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id WHERE r.period = ? AND r.status IN ${inLocked} ${kind ? 'AND r.kind = ?' : ''}`, month, ...(kind ? [kind] : []));
        const all = run();
        const late = one(`SELECT IFNULL(SUM(pe.net_bz - pe.paid_bz), 0) AS s FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id
            WHERE r.status IN ('approved', 'exported', 'partially_paid') AND r.pay_date IS NOT NULL AND r.pay_date < ?`, today()).s;
        const draft = one("SELECT COUNT(*) AS n FROM hr_payroll_runs WHERE period = ? AND status NOT IN " + inLocked, month).n;
        out.payroll = { gross: omr(all.g), net: omr(all.net), paid: omr(all.paid), unpaid: omr(all.net - all.paid), employer_cost: omr(all.er), late: omr(late), runs_not_approved: draft };
        out.cost_trend = monthsBetween(addMonths(month, -5), month).map((m) => { const c = costOf(db, m); return { month: m, total: c.total, incomplete: c.incomplete }; });
        out.sections.push('payroll', 'cost_trend');
    }
    if (a.manager) {
        const sum = (status) => omr(one(`SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_incentive_txns WHERE period = ? AND status IN (${status.map(() => '?').join(', ')})`, month, ...status).s);
        out.incentives = { calculated: sum(['calculated', 'pending_cost']), approved: sum(['approved', 'posted']), paid: sum(['paid']),
            unpaid_all: omr(one("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_incentive_txns WHERE status IN ('approved', 'posted')").s) };
        out.sections.push('incentives');
    }
    if (a.violations) {
        const v = require('./hr-violations').summary(db);
        out.violations = { ...v,
            approved_amount: omr(one("SELECT IFNULL(SUM(decided_bz), 0) AS s FROM hr_violations WHERE status IN ('approved', 'settled')").s),
            settled_amount: omr(one("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_violation_settlements WHERE status = 'paid' AND reversed_at IS NULL").s) };
        out.sections.push('violations');
    }
    if (!out.sections.length) throw err(403, 'لا صلاحية على لوحة الموارد البشرية');
    return out;
}

/* ------------------------------ Actual cost (accrual) ------------------------------ */

/* One month: per employee — the approved payroll's earnings and employer share (by the run's period),
   the company expenses and claims attributed to them (by the expense date), and what was paid in cash */
/* An employee's department or cost centre as it was on a date: from the dated history of src/hr.js
   (the last change on or before the date; else the value before the first later change; else the current one) */
function asOf(db, e, field, date) {
    const before = db.prepare('SELECT new_value FROM hr_employee_history WHERE employee_id = ? AND field = ? AND effective_date <= ? ORDER BY effective_date DESC, id DESC LIMIT 1').get(e.id, field, date);
    if (before) return before.new_value;
    const after = db.prepare('SELECT old_value FROM hr_employee_history WHERE employee_id = ? AND field = ? AND effective_date > ? ORDER BY effective_date, id LIMIT 1').get(e.id, field, date);
    return after ? after.old_value : e[field];
}

function costOf(db, month) {
    const people = new Map();
    const monthEnd = `${month}-31`;
    const row = (e) => {
        if (!people.has(e.id)) people.set(e.id, { employee_id: e.id, name_ar: e.name_ar, emp_no: e.emp_no, department: asOf(db, e, 'department', monthEnd) || null, cost_center: asOf(db, e, 'cost_center', monthEnd) || null,
            wages_bz: 0, employer_bz: 0, expenses_bz: 0, claims_bz: 0, cash_wages_bz: 0, cash_expenses_bz: 0, payroll: false, by_center: {} });
        return people.get(e.id);
    };
    const emp = (id) => db.prepare('SELECT id, name_ar, emp_no, department, cost_center, status, hire_date, start_date, service_end_date FROM hr_employees WHERE id = ?').get(id);
    const center = (r, c, bz) => { const k = c || r.cost_center || '—'; r.by_center[k] = (r.by_center[k] || 0) + bz; };
    // The wage owed: earnings less an unpaid leave (which lowers what is earned) — not less an instalment or a
    // deduction (which the employee repays out of what was earned)
    for (const pe of db.prepare(`SELECT pe.employee_id, SUM(pe.gross_bz) + IFNULL((SELECT SUM(l.amount_bz) FROM hr_payroll_lines l JOIN hr_payroll_runs r2 ON r2.id = l.run_id
            WHERE l.employee_id = pe.employee_id AND l.component = 'UNPAID_LEAVE' AND r2.period = ? AND r2.status IN ${inLocked}), 0) AS g, SUM(pe.employer_bz) AS er
        FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id WHERE r.period = ? AND r.status IN ${inLocked} GROUP BY pe.employee_id`).all(month, month)) {
        const r = row(emp(pe.employee_id));
        r.wages_bz += pe.g; r.employer_bz += pe.er; r.payroll = true;
        center(r, null, pe.g + pe.er);
    }
    for (const x of db.prepare(`SELECT employee_id, kind, amount_bz, cost_center FROM hr_expenses WHERE status IN ('approved', 'paid') AND substr(expense_date, 1, 7) = ?`).all(month)) {
        const r = row(emp(x.employee_id));
        if (x.kind === 'company') r.expenses_bz += x.amount_bz; else r.claims_bz += x.amount_bz;
        center(r, x.cost_center, x.amount_bz);
    }
    // Cash (apart): salaries paid this month (any period) and expenses paid this month
    for (const p of db.prepare('SELECT employee_id, SUM(amount_bz) AS s FROM hr_payroll_payments WHERE substr(paid_on, 1, 7) = ? GROUP BY employee_id').all(month)) row(emp(p.employee_id)).cash_wages_bz += p.s;
    for (const p of db.prepare("SELECT employee_id, SUM(amount_bz) AS s FROM hr_expenses WHERE status = 'paid' AND substr(paid_on, 1, 7) = ? GROUP BY employee_id").all(month)) row(emp(p.employee_id)).cash_expenses_bz += p.s;
    // Who was in service this month without an approved payroll: the month is incomplete for them
    const end = `${month}-31`;
    const start = `${month}-01`;
    for (const e of db.prepare(`SELECT id, name_ar, emp_no, department, cost_center FROM hr_employees WHERE status != 'archived'
        AND IFNULL(start_date, IFNULL(hire_date, '0000')) <= ? AND IFNULL(service_end_date, '9999') >= ?`).all(end, start)) {
        const r = people.get(e.id);
        if (!r) row(e);
    }
    const employees = [...people.values()].map((r) => {
        const total = r.wages_bz + r.employer_bz + r.expenses_bz + r.claims_bz;
        return { employee_id: r.employee_id, name_ar: r.name_ar, emp_no: r.emp_no, department: r.department, cost_center: r.cost_center,
            wages: omr(r.wages_bz), employer_cost: omr(r.employer_bz), expenses: omr(r.expenses_bz), claims: omr(r.claims_bz), total: omr(total),
            cash_paid: omr(r.cash_wages_bz + r.cash_expenses_bz), incomplete: !r.payroll, by_center: Object.fromEntries(Object.entries(r.by_center).map(([k, v]) => [k, omr(v)])) };
    });
    const sumBy = (key) => {
        const m = {};
        for (const e of employees) {
            if (key === 'cost_center') for (const [k, v] of Object.entries(e.by_center)) m[k] = omr(Math.round((m[k] || 0) * 1000) + Math.round(v * 1000));
            else { const k = e[key] || '—'; m[k] = omr(Math.round((m[k] || 0) * 1000) + Math.round(e.total * 1000)); }
        }
        return Object.entries(m).map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
    };
    const totalBz = employees.reduce((s, e) => s + Math.round(e.total * 1000), 0);
    return { month, employees, total: omr(totalBz), cash_paid: omr(employees.reduce((s, e) => s + Math.round(e.cash_paid * 1000), 0)),
        incomplete: employees.some((e) => e.incomplete), by_department: sumBy('department'), by_cost_center: sumBy('cost_center') };
}

function cost(db, { month = thisMonth() } = {}, user) {
    ensureTables(db);
    if (!access(user).money) throw err(403, 'تكلفة الموظفين للإدارة وقسم «الرواتب»');
    if (!isMonth(month)) throw err(400, 'الشهر (YYYY-MM)');
    return costOf(db, month);
}

/* ------------------------------ Performance indicators ------------------------------ */

const KPI_SOURCES = {
    manual: 'يُدخل يدوياً (مع مرجعه)',
    sales_net: 'صافي مبيعات الفواتير الصادرة في الشهر (قبل الضريبة، بدون التركيب والتوصيل والخدمات) — صاحب العرض',
    collection: 'التحصيل: دفعات الشهر على فواتيره (قبل الضريبة)',
    installations: 'أوامر التركيب والخدمة المكتملة في الشهر (الفني)'
};
const KPI_STATES = { draft: 'مسودة', approved: 'معتمد' };

function kpis(db) { ensureTables(db); return db.prepare('SELECT * FROM hr_kpis ORDER BY active DESC, name').all().map((k) => ({ ...k, active: Boolean(k.active), source_label: KPI_SOURCES[k.source] })); }

function saveKpi(db, input, actor) {
    ensureTables(db);
    if (input.id) {
        db.prepare('UPDATE hr_kpis SET active = ? WHERE id = ?').run(input.active === false ? 0 : 1, Number(input.id));
        return Number(input.id);
    }
    const name = optText(input.name, 100);
    if (!name) throw err(400, 'اسم المؤشر');
    if (!KPI_SOURCES[input.source]) throw err(400, 'مصدر البيانات');
    return Number(db.prepare('INSERT INTO hr_kpis (name, department, source, unit, description, created_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, optText(input.department, 80), input.source, optText(input.unit, 20), optText(input.description, 500), actor.name).lastInsertRowid);
}

/* The actual of an automated source from the books — or null with the reason (never a zero by default) */
function actualOf(db, kpi, e, period) {
    if (kpi.source === 'manual') return { actual: null, note: null };
    if (!e.user_id) return { actual: null, note: 'لا حساب دخول مرتبط بالموظف — بيانات غير كافية' };
    const u = db.prepare('SELECT id, display_name FROM staff_users WHERE id = ?').get(e.user_id);
    if (!u) return { actual: null, note: 'الحساب غير موجود — بيانات غير كافية' };
    const bonuses = require('./bonuses');
    if (kpi.source === 'installations') return { actual: bonuses.installationsOf(db, period).filter((w) => w.technician_id === u.id).length, note: null };
    const done = new Map();
    const invs = bonuses.invoicesWithPayments(db).map((i) => bonuses.withBase(db, i, done)).filter((i) => i.owner === u.display_name);
    // invoicesWithPayments gives the issue date as `date`
    if (kpi.source === 'sales_net') return { actual: Number(invs.filter((i) => String(i.date || '').slice(0, 7) === period).reduce((s, i) => s + i.base, 0).toFixed(3)), note: null };
    if (kpi.source === 'collection') {
        let total = 0;
        const paid = db.prepare("SELECT IFNULL(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ? AND substr(paid_on, 1, 7) = ?");
        for (const i of invs) {
            const ratio = i.total ? i.base / i.total : 0;
            total += paid.get(i.id, period).s * ratio;
        }
        return { actual: Number(total.toFixed(3)), note: 'الدفعات منسوبة بنسبة الأساس إلى إجمالي الفاتورة' };
    }
    return { actual: null, note: 'مصدر غير معروف' };
}

function kpiResults(db, { period = thisMonth(), employeeId = null } = {}) {
    ensureTables(db);
    return db.prepare(`SELECT r.*, k.name AS kpi_name, k.unit, k.source, e.name_ar FROM hr_kpi_results r JOIN hr_kpis k ON k.id = r.kpi_id JOIN hr_employees e ON e.id = r.employee_id
        WHERE r.period = ? ${employeeId ? 'AND r.employee_id = ?' : ''} ORDER BY e.name_ar, k.name`).all(period, ...(employeeId ? [Number(employeeId)] : []))
        .map((r) => ({ ...r, status_label: KPI_STATES[r.status], achievement: r.actual != null && r.target ? Number((r.actual / r.target * 100).toFixed(1)) : null }));
}

/* Set (or refresh) a result: the target and weight as given; the actual from its source, or typed for a manual one */
function setResult(db, input, actor) {
    ensureTables(db);
    const k = db.prepare('SELECT * FROM hr_kpis WHERE id = ? AND active = 1').get(Number(input.kpi_id));
    if (!k) throw err(400, 'اختر المؤشر');
    const e = db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(input.employee_id));
    if (!e) throw err(404, 'الموظف غير موجود');
    if (!isMonth(input.period)) throw err(400, 'الفترة (YYYY-MM)');
    const num = (v, label) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw err(400, label); return n; };
    const target = num(input.target, 'المستهدف');
    const weight = num(input.weight, 'الوزن');
    if (weight != null && weight > 100) throw err(400, 'الوزن حتى 100');
    let { actual, note } = actualOf(db, k, e, input.period);
    if (k.source === 'manual') {
        actual = num(input.actual, 'القيمة الفعلية');
        note = optText(input.data_note, 300);
        if (actual != null && !note) throw err(400, 'اكتب مصدر القيمة اليدوية (تقرير، سجل، ملاحظة المشرف)');
    }
    const old = db.prepare('SELECT * FROM hr_kpi_results WHERE kpi_id = ? AND employee_id = ? AND period = ?').get(k.id, e.id, input.period);
    if (old && old.status === 'approved') throw err(400, 'النتيجة معتمدة — لا تُعدَّل');
    if (old) {
        db.prepare("UPDATE hr_kpi_results SET target = ?, actual = ?, weight = ?, data_note = ?, note = ?, created_by = ?, created_by_id = ? WHERE id = ?")
            .run(target, actual, weight, note, optText(input.note, 500), actor.name, actor.id ?? null, old.id);
        return old.id;
    }
    return Number(db.prepare('INSERT INTO hr_kpi_results (kpi_id, employee_id, period, target, actual, weight, data_note, note, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(k.id, e.id, input.period, target, actual, weight, note, optText(input.note, 500), actor.name, actor.id ?? null).lastInsertRowid);
}

function reviewResult(db, id, actor) {
    ensureTables(db);
    const r = db.prepare('SELECT r.*, e.user_id FROM hr_kpi_results r JOIN hr_employees e ON e.id = r.employee_id WHERE r.id = ?').get(Number(id));
    if (!r) throw err(404, 'النتيجة غير موجودة');
    if (r.status !== 'draft') throw err(400, 'معتمدة من قبل');
    if (accountKey(r.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد النتيجة حساب غير الذي أدخلها');
    if (r.user_id && actor.id != null && Number(r.user_id) === Number(actor.id)) throw err(403, 'لا يعتمد الموظف نتيجته');
    if (r.actual == null) throw err(400, 'لا قيمة فعلية — بيانات غير كافية لا تُعتمد نتيجةً');
    db.prepare("UPDATE hr_kpi_results SET status = 'approved', reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?").run(actor.name, r.id);
    return r.id;
}

/* ------------------------------ Reports (CSV) ------------------------------ */

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; };
const toCsv = (columns, rows) => '\ufeff' + [columns.map((c) => csvCell(c[1])).join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c[0]])).join(','))].join('\r\n') + '\r\n';
const monthRange = (f) => {
    const from = isMonth(f.from) ? f.from : thisMonth();
    const to = isMonth(f.to) ? f.to : from;
    if (to < from) throw err(400, 'نهاية الفترة قبل بدايتها');
    if (monthsBetween(from, to).length > 24) throw err(400, 'الفترة حتى 24 شهراً');
    return { from, to, fromDate: `${from}-01`, toDate: `${to}-31` };
};
const bankMask = (a) => (a ? `••••${String(a).slice(-4)}` : '');

const REPORTS = {
    employees: { title: 'كشف الموظفين والوثائق وتواريخ الانتهاء', need: 'hr',
        columns: [['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['department', 'القسم'], ['job_title', 'المسمى'], ['status', 'الحالة'], ['hire_date', 'التعيين'], ['document', 'الوثيقة'], ['expiry_date', 'الانتهاء'], ['doc_status', 'حالة الوثيقة']],
        rows: (db) => db.prepare(`SELECT e.emp_no, e.name_ar, e.department, e.job_title, e.status, e.hire_date, t.name AS document, d.expiry_date, d.status AS doc_status
            FROM hr_employees e LEFT JOIN hr_documents d ON d.employee_id = e.id AND d.status != 'renewed' LEFT JOIN hr_document_types t ON t.id = d.type_id
            WHERE e.status != 'archived' ORDER BY e.emp_no, d.expiry_date`).all() },
    payroll: { title: 'مسير الرواتب التفصيلي', need: 'money', period: true,
        columns: [['period', 'الفترة'], ['kind', 'النوع'], ['run_status', 'حالة المسير'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['component', 'البند'], ['name', 'الوصف'], ['category', 'الفئة'], ['amount', 'المبلغ'], ['source_type', 'المصدر'], ['note', 'ملاحظة']],
        rows: (db, f) => db.prepare(`SELECT r.period, r.kind, r.status AS run_status, e.emp_no, e.name_ar, l.component, l.name, l.category, printf('%.3f', l.amount_bz / 1000.0) AS amount, l.source_type, l.note
            FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id JOIN hr_employees e ON e.id = l.employee_id WHERE r.period BETWEEN ? AND ? ORDER BY r.period, r.id, e.emp_no, l.category, l.id`).all(f.from, f.to) },
    payroll_summary: { title: 'ملخص المسيرات ومطابقة الدفع', need: 'money', period: true,
        columns: [['period', 'الفترة'], ['kind', 'النوع'], ['status', 'الحالة'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['gross', 'الإجمالي'], ['deductions', 'الخصومات'], ['net', 'الصافي'], ['paid', 'المدفوع'], ['unpaid', 'المتبقي'], ['previous_net', 'صافي الشهر السابق'], ['difference', 'الفرق'], ['bank', 'الحساب']],
        rows: (db, f) => db.prepare(`SELECT r.period, r.kind, r.status, e.emp_no, e.name_ar, pe.gross_bz, pe.deductions_bz, pe.net_bz, pe.paid_bz, pe.previous_net_bz, pe.bank_json
            FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id JOIN hr_employees e ON e.id = pe.employee_id WHERE r.period BETWEEN ? AND ? ORDER BY r.period, r.id, e.emp_no`).all(f.from, f.to)
            .map((x) => ({ ...x, gross: omr(x.gross_bz).toFixed(3), deductions: omr(x.deductions_bz).toFixed(3), net: omr(x.net_bz).toFixed(3), paid: omr(x.paid_bz).toFixed(3), unpaid: omr(x.net_bz - x.paid_bz).toFixed(3),
                previous_net: x.previous_net_bz == null ? '' : omr(x.previous_net_bz).toFixed(3), difference: x.previous_net_bz == null ? '' : omr(x.net_bz - x.previous_net_bz).toFixed(3),
                bank: (() => { try { return bankMask((JSON.parse(x.bank_json) || {}).account); } catch { return ''; } })() })) },
    advances: { title: 'كشف السلف والأقساط', need: 'hr',
        columns: [['id', 'السلفة'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['status', 'الحالة'], ['amount', 'المبلغ'], ['repaid', 'المسدد'], ['outstanding', 'المتبقي'], ['installments', 'الأقساط'], ['first_month', 'أول قسط']],
        rows: (db) => db.prepare(`SELECT a.id, e.emp_no, e.name_ar, a.status, a.amount_bz, a.installments, a.first_month,
            IFNULL((SELECT SUM(r.amount_bz) FROM hr_advance_repayments r WHERE r.advance_id = a.id AND r.reversed_at IS NULL), 0) AS repaid_bz
            FROM hr_advances a JOIN hr_employees e ON e.id = a.employee_id ORDER BY a.id DESC`).all()
            .map((x) => ({ ...x, amount: omr(x.amount_bz).toFixed(3), repaid: omr(x.repaid_bz).toFixed(3), outstanding: x.status === 'disbursed' || x.status === 'settled' ? omr(x.amount_bz - x.repaid_bz).toFixed(3) : '' })) },
    expenses: { title: 'سجل المصروفات والمطالبات والتجديدات', need: 'hr', period: true,
        columns: [['id', 'الرقم'], ['expense_date', 'التاريخ'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['kind', 'النوع'], ['category', 'الفئة'], ['amount', 'المبلغ'], ['status', 'الحالة'], ['project', 'المشروع'], ['cost_center', 'مركز التكلفة'], ['document_id', 'وثيقة']],
        rows: (db, f) => db.prepare(`SELECT x.id, x.expense_date, e.emp_no, e.name_ar, x.kind, x.category, printf('%.3f', x.amount_bz / 1000.0) AS amount, x.status, x.project, x.cost_center, x.document_id
            FROM hr_expenses x JOIN hr_employees e ON e.id = x.employee_id WHERE x.expense_date BETWEEN ? AND ? ORDER BY x.expense_date, x.id`).all(f.fromDate, f.toDate) },
    assets: { title: 'تقرير العهد والأصول', need: 'hr',
        columns: [['code', 'الرمز'], ['category', 'الفئة'], ['description', 'الوصف'], ['status', 'الحالة'], ['holder', 'المستلم'], ['since', 'منذ']],
        rows: (db) => db.prepare(`SELECT a.code, a.category, a.description, a.status, e.name_ar AS holder, x.assigned_on AS since FROM hr_assets a
            LEFT JOIN hr_asset_assignments x ON x.asset_id = a.id AND x.returned_on IS NULL LEFT JOIN hr_employees e ON e.id = x.employee_id ORDER BY a.code`).all() },
    violations: { title: 'المخالفات والتحقيقات والتسويات', need: 'violations',
        columns: [['internal_no', 'الرقم'], ['occurred_on', 'التاريخ'], ['nature', 'الطبيعة'], ['status', 'الحالة'], ['liability', 'المسؤولية'], ['decided', 'المقرر'], ['settled', 'المسوّى'], ['employees', 'الموظفون']],
        rows: (db) => db.prepare(`SELECT v.id, v.internal_no, v.occurred_on, v.nature, v.status, v.liability, v.decided_bz,
            IFNULL((SELECT SUM(s.amount_bz) FROM hr_violation_settlements s WHERE s.violation_id = v.id AND s.status = 'paid' AND s.reversed_at IS NULL), 0) AS settled_bz,
            (SELECT GROUP_CONCAT(e.name_ar, ' / ') FROM hr_violation_employees ve JOIN hr_employees e ON e.id = ve.employee_id WHERE ve.violation_id = v.id) AS employees
            FROM hr_violations v ORDER BY v.id DESC`).all().map((x) => ({ ...x, decided: omr(x.decided_bz).toFixed(3), settled: omr(x.settled_bz).toFixed(3) })) },
    incentives: { title: 'كشف المكافآت والعمولات', need: 'manager', period: true,
        columns: [['period', 'الفترة'], ['user_name', 'المستفيد'], ['policy', 'السياسة'], ['event_key', 'المصدر'], ['basis', 'الأساس'], ['amount', 'العمولة'], ['status', 'الحالة']],
        rows: (db, f) => db.prepare(`SELECT t.period, u.display_name AS user_name, p.name AS policy, t.event_key, printf('%.3f', t.basis_bz / 1000.0) AS basis, printf('%.3f', t.amount_bz / 1000.0) AS amount, t.status
            FROM hr_incentive_txns t JOIN hr_incentive_policies p ON p.id = t.policy_id LEFT JOIN staff_users u ON u.id = t.user_id WHERE t.period BETWEEN ? AND ? ORDER BY t.period, u.display_name, t.id`).all(f.from, f.to) },
    cost: { title: 'تكلفة الموظفين (استحقاق)', need: 'money', period: true,
        columns: [['month', 'الشهر'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['department', 'القسم'], ['cost_center', 'مركز التكلفة'], ['wages', 'الأجور والمستحقات'], ['employer_cost', 'حصة صاحب العمل'], ['expenses', 'مصروفات الشركة'], ['claims', 'تعويضات'], ['total', 'الإجمالي'], ['cash_paid', 'المدفوع نقداً (للمقارنة)'], ['incomplete', 'غير مكتمل']],
        rows: (db, f) => monthsBetween(f.from, f.to).flatMap((m) => costOf(db, m).employees.map((e) => ({ month: m, ...e, incomplete: e.incomplete ? 'نعم — لا مسير معتمد' : '' }))) },
    time: { title: 'الحضور والإجازات والعمل الإضافي', need: 'hr', period: true,
        columns: [['kind', 'النوع'], ['date', 'التاريخ'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['detail', 'التفاصيل'], ['status', 'الحالة']],
        rows: (db, f) => [
            ...db.prepare(`SELECT 'حضور' AS kind, a.work_date AS date, e.emp_no, e.name_ar, IFNULL(a.check_in, '') || '-' || IFNULL(a.check_out, '') AS detail, a.status FROM hr_attendance a JOIN hr_employees e ON e.id = a.employee_id WHERE a.work_date BETWEEN ? AND ?`).all(f.fromDate, f.toDate),
            ...db.prepare(`SELECT 'إجازة' AS kind, l.from_date AS date, e.emp_no, e.name_ar, t.name || ' ' || l.from_date || ' → ' || l.to_date || ' (' || l.work_days || ' يوم عمل)' AS detail, l.status
                FROM hr_leave_requests l JOIN hr_employees e ON e.id = l.employee_id JOIN hr_leave_types t ON t.id = l.type_id WHERE l.from_date <= ? AND l.to_date >= ?`).all(f.toDate, f.fromDate),
            ...db.prepare(`SELECT 'عمل إضافي' AS kind, o.work_date AS date, e.emp_no, e.name_ar, o.hours || ' ساعة — ' || o.reason AS detail, o.status FROM hr_overtime o JOIN hr_employees e ON e.id = o.employee_id WHERE o.work_date BETWEEN ? AND ?`).all(f.fromDate, f.toDate)
        ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) },
    settlements: { title: 'تقرير التسويات النهائية', need: 'hr',
        columns: [['id', 'الرقم'], ['emp_no', 'الرقم الوظيفي'], ['name_ar', 'الاسم'], ['end_date', 'آخر يوم'], ['reason', 'السبب'], ['status', 'الحالة'], ['gratuity', 'المكافأة'], ['approved_by', 'اعتمدها'], ['reference', 'مرجع الدفع']],
        rows: (db) => db.prepare(`SELECT s.id, e.emp_no, e.name_ar, s.end_date, s.reason, s.status, CASE WHEN s.gratuity_bz IS NULL THEN 'تحتاج قاعدة' ELSE printf('%.3f', s.gratuity_bz / 1000.0) END AS gratuity, s.approved_by, s.reference
            FROM hr_final_settlements s JOIN hr_employees e ON e.id = s.employee_id ORDER BY s.id DESC`).all() },
    audit: { title: 'سجل التدقيق والاعتمادات (الموارد البشرية)', need: 'manager', period: true,
        columns: [['at', 'الوقت (UTC)'], ['actor', 'المستخدم'], ['action', 'العملية'], ['method', 'الطريقة'], ['path', 'المسار']],
        rows: (db, f) => db.prepare("SELECT at, actor, action, method, path FROM audit_log WHERE path LIKE '%/hr/%' AND at BETWEEN ? AND ? ORDER BY id DESC LIMIT 5000").all(f.fromDate, `${f.toDate} 23:59:59`) }
};

const allowed = (r, a) => (r.need === 'manager' ? a.manager : r.need === 'money' ? a.money : a[r.need]);

function reportList(user) {
    const a = access(user);
    return Object.entries(REPORTS).filter(([, r]) => allowed(r, a)).map(([key, r]) => ({ key, title: r.title, period: Boolean(r.period) }));
}

/* Codes → the words the screens use (per report and column) */
function labels() {
    const hr = require('./hr');
    const pay = require('./hr-payroll');
    const fin = require('./hr-finance');
    const vio = require('./hr-violations');
    const inc = require('./hr-incentives');
    const time = require('./hr-time');
    const kind = { regular: 'أساسي', supplementary: 'تكميلي' };
    return {
        employees: { status: hr.STATUSES, doc_status: { active: 'سارية', renewing: 'قيد التجديد', not_applicable: 'لا تنطبق' } },
        payroll: { kind, run_status: pay.RUN_STATES, category: pay.CATEGORIES,
            source_type: { structure: 'الهيكل', incentive: 'عمولة', advance: 'قسط سلفة', violation: 'استقطاع مخالفة', rule: 'قاعدة', manual: 'يدوي', leave: 'إجازة', overtime: 'عمل إضافي' } },
        payroll_summary: { kind, status: pay.RUN_STATES },
        advances: { status: fin.ADVANCE_STATES },
        expenses: { kind: fin.EXPENSE_KINDS, status: fin.EXPENSE_STATES },
        assets: { status: fin.ASSET_STATES },
        violations: { nature: vio.NATURES, status: vio.STATES, liability: vio.LIABILITY },
        incentives: { status: inc.STATES },
        time: { status: { ...time.ATTENDANCE_STATES, ...time.LEAVE_STATES, ...time.OT_STATES } },
        settlements: { reason: time.EOS_REASONS, status: time.SETTLEMENT_STATES }
    };
}

function report(db, key, filters, user) {
    ensureTables(db);
    const r = REPORTS[key];
    if (!r) throw err(404, 'تقرير غير معروف');
    if (!allowed(r, access(user))) throw err(403, 'لا صلاحية على هذا التقرير');
    const f = monthRange(filters || {});
    const map = labels()[key] || {};
    // Only the report's own columns leave here (no raw field such as a bank record), in words, not codes
    const rows = r.rows(db, f).map((row) => {
        const out = {};
        for (const [col] of r.columns) out[col] = row[col] ?? null;
        for (const [col, words] of Object.entries(map)) if (out[col] != null && words && words[out[col]]) out[col] = words[out[col]];
        return out;
    });
    return { key, title: r.title, filters: r.period ? { from: f.from, to: f.to } : {}, columns: r.columns, rows, csv: toCsv(r.columns, rows) };
}

/* ------------------------------ The employee's portal ------------------------------ */

/* Everything about the employee's own money and custody — their own only */
function portal(db, employee) {
    ensureTables(db);
    const fin = require('./hr-finance');
    const id = employee.id;
    const advances = fin.advances(db, { employeeId: id }).map((a) => ({ id: a.id, amount: a.amount, outstanding: a.outstanding, status_label: a.status_label, first_month: a.first_month, installments: a.installment_count }));
    const expenses = fin.expenses(db, { employeeId: id }).filter((x) => x.kind === 'claim').slice(0, 20).map((x) => ({ id: x.id, expense_date: x.expense_date, category: x.category, amount: x.amount, status_label: x.status_label }));
    const assets = db.prepare(`SELECT a.code, a.description, a.category, x.assigned_on FROM hr_asset_assignments x JOIN hr_assets a ON a.id = x.asset_id WHERE x.employee_id = ? AND x.returned_on IS NULL`).all(id);
    const commissions = employee.user_id ? db.prepare(`SELECT t.period, p.name AS policy, t.event_key, t.amount_bz, t.status, t.detail_json FROM hr_incentive_txns t JOIN hr_incentive_policies p ON p.id = t.policy_id
        WHERE t.user_id = ? AND t.status IN ('approved', 'posted', 'paid') ORDER BY t.period DESC, t.id DESC LIMIT 50`).all(employee.user_id)
        .map((t) => ({ period: t.period, policy: t.policy, source: t.event_key, amount: omr(t.amount_bz), status: t.status, basis: (() => { try { const d = JSON.parse(t.detail_json || '{}'); return d.invoice || d.order || d.month || null; } catch { return null; } })() })) : [];
    const results = db.prepare(`SELECT r.period, k.name, k.unit, r.target, r.actual FROM hr_kpi_results r JOIN hr_kpis k ON k.id = r.kpi_id WHERE r.employee_id = ? AND r.status = 'approved' ORDER BY r.period DESC LIMIT 24`).all(id);
    return { advances, claims: expenses, assets, commissions, kpis: results };
}

module.exports = { readiness, integrity, KPI_SOURCES, KPI_STATES, REPORTS, ensureTables, access, dashboard, costOf, cost, kpis, saveKpi, kpiResults, setResult, reviewResult, reportList, report, portal, toCsv };
