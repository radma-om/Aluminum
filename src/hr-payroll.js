/* =============================================================
   الموارد البشرية — المرحلة 5 (3.79.0): هياكل الرواتب، المسير الشهري، القسيمة، التصدير، الدفع.
   الخطة: docs/hr/2026-12-17-hr-payroll-plan.md (القسم 4هـ). صلاحية مستقلة «payroll».
   - Components (basic, housing, electricity & water, transport, other allowances; bonus, commission, overtime;
     advance and authorized deductions; the employee's and the employer's social protection) are definitions:
     fixed amounts in a structure, or lines coming from an approved source — never free code or SQL.
   - A salary structure per employee: dated versions, approved by a manager other than their author. A new one
     ends the previous one; a run keeps a copy of the figures it used, so a later change never touches it.
   - A run: draft → calculated → review → approved (locked; a manager other than the one who calculated;
     no blocking error) → exported → partially_paid / paid → closed. Exporting is not paying.
       * the period's days: calendar days of the month; joining / leaving / a salary change mid-month are
         prorated by the days of each part (the method is written on the run);
       * only APPROVED variable items: commissions (phase 4) not yet posted, advance instalments due and not
         repaid, violation deductions authorized under an approved rule (phase 3), and manual lines with
         their reason — each with its source;
       * an instalment is repaid, an authorized deduction settled and a commission paid only when the
         employee's net is recorded as paid — never by a draft;
       * an employee is paid once per month in regular runs; a correction after approval is a
         supplementary run, never an edit of the approved one;
       * blocking: no approved structure, a negative net, an unknown component, a social protection
         coverage without an approved rule (no rate is set by default).
   - The bank file is a plain CSV, never presented as WPS: the WPS / SIF file needs the bank's official
     template, tested with the bank (docs).
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const today = (nowMs = Date.now()) => new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
const { toBz, omr } = require('./hr-finance');
const accountKey = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);
const parse = (s, f) => { try { return JSON.parse(s) ?? f; } catch { return f; } };

const CATEGORIES = { earning_fixed: 'استحقاق ثابت', earning_variable: 'استحقاق متغير', deduction: 'خصم', employer_cost: 'تكلفة على الشركة' };
// Definitions only — no amount, no rate
const DEFAULT_COMPONENTS = [
    ['BASIC', 'الراتب الأساسي', 'earning_fixed', 10], ['HOUSING', 'علاوة السكن', 'earning_fixed', 20], ['UTILITIES', 'علاوة الكهرباء والمياه', 'earning_fixed', 30],
    ['TRANSPORT', 'علاوة النقل', 'earning_fixed', 40], ['OTHER_ALLOW', 'علاوات أخرى', 'earning_fixed', 50],
    ['BONUS', 'المكافآت', 'earning_variable', 60], ['COMMISSION', 'العمولات', 'earning_variable', 70], ['OVERTIME', 'العمل الإضافي', 'earning_variable', 80],
    ['ADVANCE_DED', 'استقطاع السلف', 'deduction', 100], ['VIOLATION_DED', 'استقطاع مصرّح به (مخالفات)', 'deduction', 110], ['OTHER_DED', 'استقطاعات أخرى معتمدة', 'deduction', 120],
    ['SPF_EMP', 'اشتراك الموظف في الحماية الاجتماعية', 'deduction', 130], ['SPF_ER', 'مساهمة صاحب العمل في الحماية الاجتماعية', 'employer_cost', 140]
];
const RUN_STATES = { draft: 'مسودة', calculated: 'محسوب', review: 'قيد المراجعة', approved: 'معتمد (مقفل)', exported: 'صُدّر ملف البنك', partially_paid: 'مدفوع جزئياً', paid: 'مدفوع', closed: 'مغلق' };
const LOCKED = ['approved', 'exported', 'partially_paid', 'paid', 'closed'];
const MANUAL = ['BONUS', 'OVERTIME', 'OTHER_ALLOW', 'OTHER_DED'];

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    require('./hr-incentives').ensureTables(db);
    require('./hr-violations').ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_salary_components (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            code      TEXT NOT NULL UNIQUE,
            name      TEXT NOT NULL,
            category  TEXT NOT NULL,
            sort      INTEGER NOT NULL DEFAULT 100,
            gl_account TEXT,
            active    INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS hr_salary_structures (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id       INTEGER NOT NULL REFERENCES hr_employees(id),
            effective_from    TEXT NOT NULL,
            effective_to      TEXT,
            social_protection INTEGER NOT NULL DEFAULT 0,
            status            TEXT NOT NULL DEFAULT 'draft',
            notes             TEXT,
            created_by        TEXT, created_by_id INTEGER,
            approved_by       TEXT, approved_at TEXT,
            created_at        TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_salary_structure_lines (
            structure_id  INTEGER NOT NULL REFERENCES hr_salary_structures(id),
            component     TEXT NOT NULL,
            amount_bz     INTEGER NOT NULL,
            PRIMARY KEY (structure_id, component)
        );
        CREATE TABLE IF NOT EXISTS hr_payroll_rules (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            component       TEXT NOT NULL,
            percent         REAL NOT NULL,
            base_components TEXT NOT NULL,
            ceiling_bz      INTEGER,
            legal_reference TEXT NOT NULL,
            effective_from  TEXT NOT NULL,
            effective_to    TEXT,
            status          TEXT NOT NULL DEFAULT 'draft',
            created_by      TEXT, created_by_id INTEGER,
            approved_by     TEXT, approved_at TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_payroll_runs (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            period          TEXT NOT NULL,
            kind            TEXT NOT NULL DEFAULT 'regular',
            parent_run_id   INTEGER REFERENCES hr_payroll_runs(id),
            pay_date        TEXT,
            status          TEXT NOT NULL DEFAULT 'draft',
            method          TEXT NOT NULL DEFAULT 'أيام الشهر التقويمية',
            notes           TEXT,
            created_by      TEXT, created_by_id INTEGER,
            calculated_by   TEXT, calculated_by_id INTEGER, calculated_at TEXT,
            approved_by     TEXT, approved_at TEXT,
            exported_at     TEXT,
            closed_at       TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS hr_payroll_regular ON hr_payroll_runs(period) WHERE kind = 'regular';
        CREATE TABLE IF NOT EXISTS hr_payroll_employees (
            run_id          INTEGER NOT NULL REFERENCES hr_payroll_runs(id),
            employee_id     INTEGER NOT NULL REFERENCES hr_employees(id),
            structure_ids   TEXT,
            days_in_period  INTEGER NOT NULL,
            days_paid       INTEGER NOT NULL,
            gross_bz        INTEGER NOT NULL DEFAULT 0,
            deductions_bz   INTEGER NOT NULL DEFAULT 0,
            net_bz          INTEGER NOT NULL DEFAULT 0,
            employer_bz     INTEGER NOT NULL DEFAULT 0,
            previous_net_bz INTEGER,
            bank_json       TEXT,
            errors_json     TEXT NOT NULL DEFAULT '[]',
            warnings_json   TEXT NOT NULL DEFAULT '[]',
            paid_bz         INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (run_id, employee_id)
        );
        CREATE TABLE IF NOT EXISTS hr_payroll_lines (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id        INTEGER NOT NULL REFERENCES hr_payroll_runs(id),
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            component     TEXT NOT NULL,
            name          TEXT NOT NULL,
            category      TEXT NOT NULL,
            amount_bz     INTEGER NOT NULL,
            source_type   TEXT NOT NULL,
            source_id     INTEGER,
            note          TEXT,
            manual        INTEGER NOT NULL DEFAULT 0,
            added_by      TEXT
        );
        CREATE INDEX IF NOT EXISTS hr_payroll_lines_run ON hr_payroll_lines(run_id, employee_id);
        CREATE TABLE IF NOT EXISTS hr_payroll_payments (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id       INTEGER NOT NULL REFERENCES hr_payroll_runs(id),
            employee_id  INTEGER NOT NULL REFERENCES hr_employees(id),
            amount_bz    INTEGER NOT NULL CHECK (amount_bz > 0),
            paid_on      TEXT NOT NULL,
            reference    TEXT,
            recorded_by  TEXT,
            created_at   TEXT NOT NULL DEFAULT (datetime('now'))
        );
    `);
    // Columns on tables of the earlier phases (non-destructive)
    const add = (table, col, def) => {
        if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    };
    add('hr_employees', 'service_end_date', 'TEXT');
    add('hr_incentive_txns', 'posted_run_id', 'INTEGER');
    add('hr_violation_settlements', 'payroll_run_id', 'INTEGER');
    add('hr_payroll_employees', 'settled_at', 'TEXT');
    if (!db.prepare('SELECT 1 FROM hr_salary_components LIMIT 1').get()) {
        const put = db.prepare('INSERT OR IGNORE INTO hr_salary_components (code, name, category, sort) VALUES (?, ?, ?, ?)');
        for (const c of DEFAULT_COMPONENTS) put.run(...c);
    }
}

const components = (db) => { ensureTables(db); return db.prepare('SELECT * FROM hr_salary_components ORDER BY sort, id').all(); };
const component = (db, code) => db.prepare('SELECT * FROM hr_salary_components WHERE code = ? AND active = 1').get(String(code));

/* ------------------------------ Salary structures ------------------------------ */

function structures(db, employeeId) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_salary_structures WHERE employee_id = ? ORDER BY effective_from DESC, id DESC').all(Number(employeeId)).map((s) => ({
        ...s, social_protection: Boolean(s.social_protection),
        lines: db.prepare('SELECT l.*, c.name, c.category FROM hr_salary_structure_lines l JOIN hr_salary_components c ON c.code = l.component WHERE l.structure_id = ? ORDER BY c.sort').all(s.id)
            .map((l) => ({ ...l, amount: omr(l.amount_bz) })),
        fixed_total: omr(db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_salary_structure_lines WHERE structure_id = ?').get(s.id).s)
    }));
}

function addStructure(db, employeeId, input, actor) {
    ensureTables(db);
    if (!db.prepare('SELECT 1 FROM hr_employees WHERE id = ?').get(Number(employeeId))) throw err(404, 'الموظف غير موجود');
    if (!isDate(input.effective_from)) throw err(400, 'تاريخ السريان (YYYY-MM-DD)');
    const lines = input.lines && typeof input.lines === 'object' ? input.lines : {};
    const rows = [];
    for (const [code, amount] of Object.entries(lines)) {
        if (amount === '' || amount === null || amount === undefined) continue;
        const c = component(db, code);
        if (!c || c.category !== 'earning_fixed') throw err(400, `بند غير معروف في هيكل الراتب: ${code}`);
        const bz = toBz(amount, c.name, { allowZero: true });
        if (bz) rows.push([c.code, bz]);
    }
    if (!rows.some(([c]) => c === 'BASIC')) throw err(400, 'اكتب الراتب الأساسي');
    return tx(db, () => {
        const id = Number(db.prepare('INSERT INTO hr_salary_structures (employee_id, effective_from, social_protection, notes, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?)')
            .run(Number(employeeId), input.effective_from, input.social_protection ? 1 : 0, optText(input.notes, 500), actor.name, actor.id ?? null).lastInsertRowid);
        const put = db.prepare('INSERT INTO hr_salary_structure_lines (structure_id, component, amount_bz) VALUES (?, ?, ?)');
        for (const [c, bz] of rows) put.run(id, c, bz);
        return id;
    });
}

const dayBefore = (d) => new Date(Date.parse(d + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);

function approveStructure(db, id, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'اعتماد هيكل الراتب للإدارة');
    return tx(db, () => {
        const s = db.prepare('SELECT * FROM hr_salary_structures WHERE id = ?').get(Number(id));
        if (!s) throw err(404, 'الهيكل غير موجود');
        if (s.status !== 'draft') throw err(400, 'الهيكل ليس مسودة');
        if (accountKey(s.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد هيكل الراتب مدير غير الذي كتبه');
        // A month already in an approved run is never changed by a structure dated back into it
        const locked = db.prepare(`SELECT MAX(r.period) AS p FROM hr_payroll_runs r JOIN hr_payroll_employees pe ON pe.run_id = r.id
            WHERE pe.employee_id = ? AND r.status IN (${LOCKED.map(() => '?').join(', ')})`).get(s.employee_id, ...LOCKED).p;
        if (locked && s.effective_from <= `${locked}-31`) throw err(400, `مسير ${locked} معتمد لهذا الموظف — اجعل السريان بعده، والفرق في مسير تكميلي`);
        for (const o of db.prepare("SELECT * FROM hr_salary_structures WHERE employee_id = ? AND status = 'approved' AND id != ?").all(s.employee_id, s.id)) {
            if (o.effective_from >= s.effective_from) throw err(400, `يوجد هيكل معتمد يبدأ ${o.effective_from} — لا يُدرج هيكل قبله`);
            if (!o.effective_to || o.effective_to >= s.effective_from) db.prepare('UPDATE hr_salary_structures SET effective_to = ? WHERE id = ?').run(dayBefore(s.effective_from), o.id);
        }
        db.prepare("UPDATE hr_salary_structures SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?").run(actor.name, s.id);
        return s.employee_id;
    });
}

/* ------------------------------ Contribution rules (social protection) ------------------------------ */

function rules(db) { ensureTables(db); return db.prepare('SELECT * FROM hr_payroll_rules ORDER BY id DESC').all().map((r) => ({ ...r, base_components: parse(r.base_components, []) })); }

function addRule(db, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'قواعد المسير للإدارة');
    if (!['SPF_EMP', 'SPF_ER'].includes(input.component)) throw err(400, 'القاعدة لاشتراك الموظف أو مساهمة صاحب العمل');
    const pct = Number(input.percent);
    if (!(pct > 0 && pct < 100)) throw err(400, 'النسبة بين 0 و100');
    const base = Array.isArray(input.base_components) ? input.base_components.filter((c) => { const x = component(db, c); return x && x.category === 'earning_fixed'; }) : [];
    if (!base.length) throw err(400, 'حدد بنود أجر الاشتراك (مثل الأساسي والعلاوات)');
    const legal = optText(input.legal_reference, 1000);
    if (!legal) throw err(400, 'اكتب المرجع الرسمي (القانون والقرار) بعد التحقق من صندوق الحماية الاجتماعية');
    if (!isMonth(input.effective_from)) throw err(400, 'شهر السريان (YYYY-MM)');
    return Number(db.prepare(`INSERT INTO hr_payroll_rules (component, percent, base_components, ceiling_bz, legal_reference, effective_from, effective_to, created_by, created_by_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.component, pct, JSON.stringify(base), input.ceiling ? toBz(input.ceiling, 'سقف أجر الاشتراك') : null, legal,
        input.effective_from, isMonth(input.effective_to) ? input.effective_to : null, actor.name, actor.id ?? null).lastInsertRowid);
}

function ruleAction(db, id, action, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'قواعد المسير للإدارة');
    const r = db.prepare('SELECT * FROM hr_payroll_rules WHERE id = ?').get(Number(id));
    if (!r) throw err(404, 'القاعدة غير موجودة');
    if (action === 'approve') {
        if (r.status !== 'draft') throw err(400, 'القاعدة ليست مسودة');
        if (accountKey(r.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد القاعدة مدير غير الذي كتبها');
        db.prepare("UPDATE hr_payroll_rules SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?").run(actor.name, r.id);
    } else if (action === 'retire') db.prepare("UPDATE hr_payroll_rules SET status = 'retired' WHERE id = ?").run(r.id);
    else throw err(400, 'إجراء غير معروف');
}

const ruleFor = (db, comp, period) => db.prepare(`SELECT * FROM hr_payroll_rules WHERE status = 'approved' AND component = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
    ORDER BY effective_from DESC, id DESC LIMIT 1`).get(comp, period, period) || null;

/* ------------------------------ Runs ------------------------------ */

function monthRange(period) {
    const [y, m] = period.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}`, days };
}
const daysIncl = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;

function createRun(db, input, actor) {
    ensureTables(db);
    const period = String(input.period || '');
    if (!isMonth(period)) throw err(400, 'الفترة بصيغة YYYY-MM');
    const kind = input.kind === 'supplementary' ? 'supplementary' : 'regular';
    let parent = null;
    if (kind === 'supplementary') {
        parent = db.prepare("SELECT * FROM hr_payroll_runs WHERE period = ? AND kind = 'regular'").get(period);
        if (!parent || !LOCKED.includes(parent.status)) throw err(400, 'المسير التكميلي بعد اعتماد المسير الأساسي للفترة');
    } else if (db.prepare("SELECT 1 FROM hr_payroll_runs WHERE period = ? AND kind = 'regular'").get(period)) throw err(400, `يوجد مسير أساسي لفترة ${period} — للتصحيح أنشئ مسيراً تكميلياً`);
    const payDate = input.pay_date ? String(input.pay_date) : null;
    if (payDate && !isDate(payDate)) throw err(400, 'تاريخ الاستحقاق (YYYY-MM-DD)');
    return Number(db.prepare('INSERT INTO hr_payroll_runs (period, kind, parent_run_id, pay_date, notes, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(period, kind, parent ? parent.id : null, payDate, optText(input.notes, 500), actor.name, actor.id ?? null).lastInsertRowid);
}

const runRow = (db, id) => {
    const r = db.prepare('SELECT * FROM hr_payroll_runs WHERE id = ?').get(Number(id));
    if (!r) throw err(404, 'المسير غير موجود');
    return r;
};

/* (Re)calculate a run that is not locked: its employees, their lines from the approved sources, the checks */
function calculate(db, id, actor) {
    ensureTables(db);
    return tx(db, () => {
        const run = runRow(db, id);
        if (LOCKED.includes(run.status)) throw err(400, 'المسير معتمد ومقفل — التصحيح بمسير تكميلي');
        const { from, to, days } = monthRange(run.period);
        // Keep the manual lines (with their reason); everything else is computed again from its source
        const manual = db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? AND manual = 1').all(run.id);
        db.prepare('DELETE FROM hr_payroll_lines WHERE run_id = ? AND manual = 0').run(run.id);
        db.prepare('DELETE FROM hr_payroll_employees WHERE run_id = ?').run(run.id);
        const put = db.prepare(`INSERT INTO hr_payroll_lines (run_id, employee_id, component, name, category, amount_bz, source_type, source_id, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        const line = (empId, code, amount, src, srcId, note) => { const c = component(db, code); put.run(run.id, empId, code, c ? c.name : code, c ? c.category : 'unknown', amount, src, srcId ?? null, note || null); };
        // Who: active / on leave / suspended employees with an approved structure in the period, plus those who left in it;
        // a supplementary run: only those with manual lines or variable items left
        const emps = db.prepare("SELECT * FROM hr_employees WHERE status != 'archived'").all();
        for (const e of emps) {
            const errors = [];
            const warnings = [];
            const structs = db.prepare(`SELECT * FROM hr_salary_structures WHERE employee_id = ? AND status = 'approved' AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) ORDER BY effective_from`)
                .all(e.id, to, from);
            const start = [from, e.hire_date || from, e.start_date || from].sort().pop();
            const end = [to, e.service_end_date || to].sort()[0];
            if (e.status === 'terminated' && !e.service_end_date && structs.length) errors.push('الموظف منتهي الخدمة بلا تاريخ انتهاء الخدمة — اكتبه في ملفه ثم أعد الاحتساب');

            // Paid once a month in regular runs
            if (run.kind === 'regular') {
                const other = db.prepare(`SELECT r.id FROM hr_payroll_runs r JOIN hr_payroll_employees pe ON pe.run_id = r.id WHERE r.period = ? AND r.kind = 'regular' AND r.id != ? AND pe.employee_id = ?`).get(run.period, run.id, e.id);
                if (other) { errors.push('للموظف مسير أساسي آخر لنفس الفترة'); }
            }
            let daysPaid = 0;
            const used = [];
            const segments = [];
            if (run.kind === 'regular' && start <= end) {
                for (const s of structs) {
                    const a = [start, s.effective_from].sort().pop();
                    const b = [end, s.effective_to || end].sort()[0];
                    if (a > b) continue;
                    const segDays = daysIncl(a, b);
                    daysPaid += segDays;
                    used.push(s.id);
                    segments.push({ from: a, to: b, fixed_bz: db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS t FROM hr_salary_structure_lines WHERE structure_id = ?').get(s.id).t });
                    for (const l of db.prepare('SELECT * FROM hr_salary_structure_lines WHERE structure_id = ?').all(s.id)) {
                        // Prorated by the calendar days of the part; whole when the part is the whole month
                        const amount = segDays === days ? l.amount_bz : Math.round(l.amount_bz * segDays / days);
                        line(e.id, l.component, amount, 'structure', s.id, segDays === days ? null : `${segDays}/${days} يوماً (${a} ← ${b})`);
                    }
                }
            }
            // Approved commissions not yet posted (this period or earlier)
            for (const t of db.prepare(`SELECT t.*, p.kind FROM hr_incentive_txns t JOIN hr_incentive_policies p ON p.id = t.policy_id WHERE t.status = 'approved' AND t.posted_run_id IS NULL AND t.period <= ?
                AND t.user_id IS NOT NULL AND t.user_id = ?`).all(run.period, e.user_id ?? -1)) {
                line(e.id, t.kind === 'sales' || t.kind === 'collection' ? 'COMMISSION' : 'BONUS', t.amount_bz, 'incentive', t.id, `${t.event_key} — ${t.period}`);
            }
            // Advance instalments due by this period and not repaid (in order), not already in another unpaid run
            for (const a of db.prepare("SELECT * FROM hr_advances WHERE employee_id = ? AND status = 'disbursed'").all(e.id)) {
                const repaid = db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_advance_repayments WHERE advance_id = ? AND reversed_at IS NULL').get(a.id).s;
                const reserved = reservedAdvance(db, a.id, run.id);
                const due = db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_advance_installments WHERE advance_id = ? AND due_month <= ?').get(a.id, run.period).s;
                const take = Math.min(a.amount_bz - repaid - reserved, Math.max(0, due - repaid - reserved));
                if (take > 0) line(e.id, 'ADVANCE_DED', -take, 'advance', a.id, `سلفة #${a.id} — الأقساط المستحقة حتى ${run.period}`);
            }
            // Violation deductions authorized under an approved rule (phase 3), not yet in a run
            for (const st of db.prepare("SELECT * FROM hr_violation_settlements WHERE employee_id = ? AND status = 'authorized' AND reversed_at IS NULL AND (payroll_run_id IS NULL OR payroll_run_id = ?)").all(e.id, run.id)) {
                line(e.id, 'VIOLATION_DED', -st.amount_bz, 'violation', st.id, `مخالفة #${st.violation_id}`);
            }
            // Phase 6: leave with less than full pay, and approved overtime by its approved rule
            const time = require('./hr-time').payrollItems(db, e, run, { from, to, days, segments });
            for (const l of time.lines) line(e.id, l.code, l.amount, l.source, l.id, l.note);
            errors.push(...time.errors);
            // In service during the period with no approved structure (a regular run): listed with a blocking error, never left out silently
            if (run.kind === 'regular' && !structs.length && start <= end && e.status !== 'terminated') errors.push('لا يوجد هيكل راتب معتمد للفترة');
            const rows = db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? AND employee_id = ?').all(run.id, e.id);
            if (!rows.length && !errors.length) continue;
            // Amounts due (commissions, deductions, manual lines) for someone with no approved structure in a regular run: blocking
            if (run.kind === 'regular' && !structs.length && !errors.includes('لا يوجد هيكل راتب معتمد للفترة')) errors.push('لا يوجد هيكل راتب معتمد للفترة');
            if (rows.some((l) => l.category === 'unknown')) errors.push('بند غير معروف المصدر');
            // Social protection: only under an approved rule; covered without one → blocking
            const covered = structs.some((s) => s.social_protection);
            for (const code of ['SPF_EMP', 'SPF_ER']) {
                if (!covered || run.kind !== 'regular') continue;
                const r = ruleFor(db, code, run.period);
                if (!r) { errors.push(`مشمول بالحماية الاجتماعية ولا توجد قاعدة معتمدة لـ«${component(db, code).name}» — لا تُخمَّن النسب`); continue; }
                const base = parse(r.base_components, []);
                let wage = rows.filter((l) => base.includes(l.component)).reduce((s, l) => s + l.amount_bz, 0);
                if (r.ceiling_bz) wage = Math.min(wage, r.ceiling_bz);
                const amt = Math.round(wage * r.percent / 100);
                if (amt) line(e.id, code, code === 'SPF_EMP' ? -amt : amt, 'rule', r.id, `${r.percent}% من ${(wage / 1000).toFixed(3)}`);
            }
            const all = db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? AND employee_id = ?').all(run.id, e.id);
            const gross = all.filter((l) => l.category.startsWith('earning')).reduce((s, l) => s + l.amount_bz, 0);
            const ded = -all.filter((l) => l.category === 'deduction').reduce((s, l) => s + l.amount_bz, 0);
            const er = all.filter((l) => l.category === 'employer_cost').reduce((s, l) => s + l.amount_bz, 0);
            const net = gross - ded;
            if (net < 0) errors.push('صافي الراتب سالب');
            // A deduction rule's maximum share of the wage (phase 3)
            for (const st of all.filter((l) => l.source_type === 'violation')) {
                const s = db.prepare('SELECT r.* FROM hr_violation_settlements st JOIN hr_deduction_rules r ON r.id = st.rule_id WHERE st.id = ?').get(st.source_id);
                if (s && s.max_percent && -st.amount_bz > Math.round(gross * s.max_percent / 100)) errors.push(`استقطاع المخالفة يتجاوز ${s.max_percent}% من الأجر حسب القاعدة «${s.title}»`);
            }
            if (!e.bank_account) warnings.push('لا يوجد حساب بنكي معتمد — لا يدخل ملف البنك');
            const prev = db.prepare(`SELECT pe.net_bz FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id WHERE pe.employee_id = ? AND r.kind = 'regular' AND r.period < ?
                AND r.status IN (${LOCKED.map(() => '?').join(', ')}) ORDER BY r.period DESC LIMIT 1`).get(e.id, run.period, ...LOCKED);
            if (prev && prev.net_bz && Math.abs(net - prev.net_bz) > prev.net_bz * 0.2) warnings.push(`الصافي يختلف أكثر من 20% عن الشهر السابق (${(prev.net_bz / 1000).toFixed(3)})`);
            db.prepare(`INSERT INTO hr_payroll_employees (run_id, employee_id, structure_ids, days_in_period, days_paid, gross_bz, deductions_bz, net_bz, employer_bz, previous_net_bz, bank_json, errors_json, warnings_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(run.id, e.id, JSON.stringify(used), days, daysPaid, gross, ded, net, er, prev ? prev.net_bz : null,
                JSON.stringify(e.bank_account ? { bank_name: e.bank_name, holder: e.bank_holder, account: e.bank_account, code: e.bank_code } : null), JSON.stringify(errors), JSON.stringify(warnings));
        }
        db.prepare("UPDATE hr_payroll_runs SET status = 'calculated', calculated_by = ?, calculated_by_id = ?, calculated_at = datetime('now'), approved_by = NULL, approved_at = NULL WHERE id = ?")
            .run(actor.name, actor.id ?? null, run.id);
        return run.id;
    });
}

/* What of an advance is already taken in another approved run, for employees not yet paid there */
const reservedAdvance = (db, advanceId, runId) => db.prepare(`SELECT IFNULL(SUM(-l.amount_bz), 0) AS s FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
    JOIN hr_payroll_employees pe ON pe.run_id = l.run_id AND pe.employee_id = l.employee_id
    WHERE l.source_type = 'advance' AND l.source_id = ? AND r.id != ? AND r.status IN ('approved', 'exported', 'partially_paid') AND pe.settled_at IS NULL`).get(advanceId, runId).s;

/* A manual line: a bonus, overtime, another allowance or an approved deduction — with its reason; the run is calculated again */
function addManualLine(db, id, input, actor) {
    ensureTables(db);
    const run = runRow(db, id);
    if (LOCKED.includes(run.status)) throw err(400, 'المسير معتمد ومقفل');
    if (!MANUAL.includes(input.component)) throw err(400, 'بند يدوي غير مسموح');
    const c = component(db, input.component);
    const e = db.prepare('SELECT id FROM hr_employees WHERE id = ?').get(Number(input.employee_id));
    if (!e) throw err(400, 'الموظف غير موجود');
    const note = optText(input.reason, 300);
    if (!note) throw err(400, 'اكتب سبب البند ومرجعه (قرار المكافأة، ساعات العمل الإضافي المعتمدة، قرار الاستقطاع)');
    const bz = toBz(input.amount);
    db.prepare(`INSERT INTO hr_payroll_lines (run_id, employee_id, component, name, category, amount_bz, source_type, note, manual, added_by) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, 1, ?)`)
        .run(run.id, e.id, c.code, c.name, c.category, c.category === 'deduction' ? -bz : bz, note, actor.name);
    return calculate(db, run.id, actor);
}

function removeManualLine(db, id, lineId, actor) {
    const run = runRow(db, id);
    if (LOCKED.includes(run.status)) throw err(400, 'المسير معتمد ومقفل');
    if (!db.prepare('DELETE FROM hr_payroll_lines WHERE id = ? AND run_id = ? AND manual = 1').run(Number(lineId), run.id).changes) throw err(404, 'البند غير موجود');
    return calculate(db, run.id, actor);
}

function action(db, id, what, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const run = runRow(db, id);
        const emps = db.prepare('SELECT * FROM hr_payroll_employees WHERE run_id = ?').all(run.id);
        if (what === 'submit') {
            if (run.status !== 'calculated') throw err(400, 'يُرسل للمراجعة بعد الاحتساب');
            db.prepare("UPDATE hr_payroll_runs SET status = 'review' WHERE id = ?").run(run.id);
        } else if (what === 'approve') {
            if (!actor.manager) throw err(403, 'اعتماد المسير للإدارة');
            if (!['review', 'calculated'].includes(run.status)) throw err(400, 'يُعتمد المسير المحسوب أو قيد المراجعة');
            if (accountKey(run.calculated_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد المسير مدير غير الذي احتسبه');
            const blocking = emps.filter((e) => parse(e.errors_json, []).length);
            if (blocking.length) throw err(400, `أخطاء مانعة في ${blocking.length} موظف — أصلحها ثم أعد الاحتساب`);
            if (!emps.length) throw err(400, 'المسير فارغ');
            // Variable items are posted to this run (never to another)
            for (const l of db.prepare("SELECT * FROM hr_payroll_lines WHERE run_id = ? AND source_type = 'incentive'").all(run.id)) {
                const ch = db.prepare("UPDATE hr_incentive_txns SET status = 'posted', posted_run_id = ?, updated_at = datetime('now') WHERE id = ? AND status = 'approved' AND posted_run_id IS NULL").run(run.id, l.source_id).changes;
                if (!ch) throw err(409, 'عمولة في المسير رُحّلت أو تغيّرت — أعد الاحتساب');
            }
            // Approved overtime: posted to this run only
            for (const l of db.prepare("SELECT * FROM hr_payroll_lines WHERE run_id = ? AND source_type = 'overtime'").all(run.id)) {
                const ch = db.prepare("UPDATE hr_overtime SET status = 'posted', posted_run_id = ? WHERE id = ? AND status = 'approved' AND posted_run_id IS NULL").run(run.id, l.source_id).changes;
                if (!ch) throw err(409, 'عمل إضافي في المسير رُحّل أو تغيّر — أعد الاحتساب');
            }
            // An advance taken by another run approved meanwhile: never more than what is left of it
            for (const l of db.prepare("SELECT * FROM hr_payroll_lines WHERE run_id = ? AND source_type = 'advance'").all(run.id)) {
                const a = db.prepare('SELECT * FROM hr_advances WHERE id = ?').get(l.source_id);
                const repaid = db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_advance_repayments WHERE advance_id = ? AND reversed_at IS NULL').get(a.id).s;
                if (a.status !== 'disbursed' || -l.amount_bz > a.amount_bz - repaid - reservedAdvance(db, a.id, run.id)) throw err(409, 'قسط سلفة في المسير تغيّر — أعد الاحتساب');
            }
            for (const l of db.prepare("SELECT * FROM hr_payroll_lines WHERE run_id = ? AND source_type = 'violation'").all(run.id)) {
                const ch = db.prepare("UPDATE hr_violation_settlements SET payroll_run_id = ? WHERE id = ? AND status = 'authorized' AND reversed_at IS NULL AND (payroll_run_id IS NULL OR payroll_run_id = ?)").run(run.id, l.source_id, run.id).changes;
                if (!ch) throw err(409, 'استقطاع مخالفة تغيّر — أعد الاحتساب');
            }
            db.prepare("UPDATE hr_payroll_runs SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?").run(actor.name, run.id);
        } else if (what === 'reopen') {
            if (!actor.manager) throw err(403, 'للإدارة');
            if (run.status !== 'review') throw err(400, 'يُعاد المسير قيد المراجعة فقط — المعتمد يُصحح بمسير تكميلي');
            db.prepare("UPDATE hr_payroll_runs SET status = 'calculated' WHERE id = ?").run(run.id);
        } else if (what === 'close') {
            if (run.status !== 'paid') throw err(400, 'يُغلق المسير بعد دفع كل الرواتب');
            db.prepare("UPDATE hr_payroll_runs SET status = 'closed', closed_at = datetime('now') WHERE id = ?").run(run.id);
        } else throw err(400, 'إجراء غير معروف');
        return run.id;
    });
}

/* The bank file: a plain CSV of the approved nets with the reviewed accounts (NOT a WPS / SIF file) */
function exportCsv(db, id, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'تصدير ملف البنك للإدارة');
    const run = runRow(db, id);
    if (!LOCKED.includes(run.status)) throw err(400, 'يُصدَّر المسير بعد اعتماده');
    const rows = db.prepare('SELECT pe.*, e.emp_no, e.name_ar, e.name_en, e.civil_id FROM hr_payroll_employees pe JOIN hr_employees e ON e.id = pe.employee_id WHERE pe.run_id = ? ORDER BY e.emp_no').all(run.id);
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = ['emp_no,name,bank,account_holder,account_or_iban,net_omr,period'];
    for (const r of rows) {
        const b = parse(r.bank_json, null);
        if (!b || r.net_bz <= 0) continue;
        lines.push([q(r.emp_no), q(r.name_en || r.name_ar), q(b.bank_name), q(b.holder), q(b.account), (r.net_bz / 1000).toFixed(3), q(run.period)].join(','));
    }
    if (run.status === 'approved') db.prepare("UPDATE hr_payroll_runs SET status = 'exported', exported_at = datetime('now') WHERE id = ?").run(run.id);
    return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/* A payment of an employee's net (after the bank confirmed it): only then are the instalments repaid,
   the authorized deductions settled and the commissions paid */
function pay(db, id, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'تسجيل الدفع للإدارة');
    return tx(db, () => {
        const run = runRow(db, id);
        if (!['approved', 'exported', 'partially_paid'].includes(run.status)) throw err(400, 'يُسجَّل الدفع على مسير معتمد');
        const ids = input.employee_id ? [Number(input.employee_id)] : db.prepare('SELECT employee_id FROM hr_payroll_employees WHERE run_id = ? AND (paid_bz < net_bz OR settled_at IS NULL)').all(run.id).map((r) => r.employee_id);
        const paidOn = input.paid_on && isDate(input.paid_on) ? input.paid_on : today();
        const ref = optText(input.reference, 80);
        if (!ref) throw err(400, 'اكتب مرجع التحويل أو الدفع (بعد إثباته)');
        for (const empId of ids) {
            const pe = db.prepare('SELECT * FROM hr_payroll_employees WHERE run_id = ? AND employee_id = ?').get(run.id, empId);
            if (!pe) throw err(404, 'الموظف ليس في المسير');
            const left = pe.net_bz - pe.paid_bz;
            // A zero net (deductions equal to the earnings): nothing to transfer, its sources are settled once
            if (left <= 0) { if (!pe.settled_at) settleEmployee(db, run, empId, paidOn, ref, actor); continue; }
            const amount = input.employee_id && input.amount !== undefined && input.amount !== '' ? toBz(input.amount) : left;
            if (amount <= 0) continue;
            if (amount > left) throw err(400, `أكبر من المتبقي (${(left / 1000).toFixed(3)} ر.ع)`);
            db.prepare('INSERT INTO hr_payroll_payments (run_id, employee_id, amount_bz, paid_on, reference, recorded_by) VALUES (?, ?, ?, ?, ?, ?)').run(run.id, empId, amount, paidOn, ref, actor.name);
            db.prepare('UPDATE hr_payroll_employees SET paid_bz = paid_bz + ? WHERE run_id = ? AND employee_id = ?').run(amount, run.id, empId);
            if (amount === left) settleEmployee(db, run, empId, paidOn, ref, actor);
        }
        const open = db.prepare('SELECT COUNT(*) AS n FROM hr_payroll_employees WHERE run_id = ? AND (paid_bz < net_bz OR settled_at IS NULL)').get(run.id).n;
        db.prepare('UPDATE hr_payroll_runs SET status = ? WHERE id = ?').run(open ? 'partially_paid' : 'paid', run.id);
        return run.id;
    });
}

function settleEmployee(db, run, empId, paidOn, ref, actor) {
    db.prepare("UPDATE hr_payroll_employees SET settled_at = datetime('now') WHERE run_id = ? AND employee_id = ?").run(run.id, empId);
    for (const l of db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? AND employee_id = ?').all(run.id, empId)) {
        if (l.source_type === 'advance') {
            const a = db.prepare('SELECT * FROM hr_advances WHERE id = ?').get(l.source_id);
            const repaid = () => db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_advance_repayments WHERE advance_id = ? AND reversed_at IS NULL').get(a.id).s;
            // Never more than what is left of the advance (the reservation also blocks a cash repayment of it)
            const amount = Math.min(-l.amount_bz, a.amount_bz - repaid());
            if (amount > 0) db.prepare("INSERT INTO hr_advance_repayments (advance_id, amount_bz, paid_on, method, reference, recorded_by) VALUES (?, ?, ?, 'payroll', ?, ?)")
                .run(a.id, amount, paidOn, `مسير ${run.period} #${run.id} — ${ref}`, actor.name);
            if (repaid() >= a.amount_bz) db.prepare("UPDATE hr_advances SET status = 'settled' WHERE id = ?").run(a.id);
        } else if (l.source_type === 'violation') {
            db.prepare("UPDATE hr_violation_settlements SET status = 'paid', paid_on = ?, reference = ? WHERE id = ? AND status = 'authorized' AND reversed_at IS NULL").run(paidOn, `مسير ${run.period} #${run.id}`, l.source_id);
            const st = db.prepare('SELECT violation_id FROM hr_violation_settlements WHERE id = ?').get(l.source_id);
            const open = db.prepare('SELECT employee_id, share_bz FROM hr_violation_employees WHERE violation_id = ? AND share_bz > 0').all(st.violation_id).some((x) =>
                db.prepare("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_violation_settlements WHERE violation_id = ? AND employee_id = ? AND status = 'paid' AND reversed_at IS NULL").get(st.violation_id, x.employee_id).s < x.share_bz);
            if (!open) db.prepare("UPDATE hr_violations SET status = 'settled' WHERE id = ?").run(st.violation_id);
        } else if (l.source_type === 'overtime') {
            db.prepare("UPDATE hr_overtime SET status = 'paid' WHERE id = ? AND status = 'posted'").run(l.source_id);
        } else if (l.source_type === 'incentive') {
            db.prepare("UPDATE hr_incentive_txns SET status = 'paid', updated_at = datetime('now') WHERE id = ? AND status = 'posted'").run(l.source_id);
        }
    }
}

/* ------------------------------ Reading ------------------------------ */

function runs(db) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_payroll_runs ORDER BY period DESC, id DESC LIMIT 60').all().map((r) => summary(db, r));
}

function summary(db, r) {
    const t = db.prepare('SELECT COUNT(*) AS n, IFNULL(SUM(gross_bz), 0) AS g, IFNULL(SUM(net_bz), 0) AS net, IFNULL(SUM(employer_bz), 0) AS er, IFNULL(SUM(paid_bz), 0) AS paid FROM hr_payroll_employees WHERE run_id = ?').get(r.id);
    return { ...r, status_label: RUN_STATES[r.status], employees: t.n, gross: omr(t.g), net: omr(t.net), employer_cost: omr(t.er), paid: omr(t.paid) };
}

function getRun(db, id, { fullBank = false } = {}) {
    ensureTables(db);
    const run = runRow(db, id);
    const emps = db.prepare('SELECT pe.*, e.name_ar, e.emp_no FROM hr_payroll_employees pe JOIN hr_employees e ON e.id = pe.employee_id WHERE pe.run_id = ? ORDER BY e.name_ar').all(run.id).map((pe) => {
        const bank = parse(pe.bank_json, null);
        return {
            ...pe, bank_json: undefined, bank: bank ? { ...bank, account: fullBank ? bank.account : `••••${String(bank.account).slice(-4)}` } : null,
            gross: omr(pe.gross_bz), deductions: omr(pe.deductions_bz), net: omr(pe.net_bz), employer_cost: omr(pe.employer_bz), paid: omr(pe.paid_bz),
            previous_net: pe.previous_net_bz == null ? null : omr(pe.previous_net_bz), errors: parse(pe.errors_json, []), warnings: parse(pe.warnings_json, []),
            lines: db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? AND employee_id = ? ORDER BY category, id').all(run.id, pe.employee_id).map((l) => ({ ...l, amount: omr(l.amount_bz) }))
        };
    });
    return { ...summary(db, runRow(db, run.id)), employees: emps, payments: db.prepare('SELECT * FROM hr_payroll_payments WHERE run_id = ? ORDER BY id').all(run.id).map((p) => ({ ...p, amount: omr(p.amount_bz) })) };
}

/* ------------------------------ The payslip (PDF) ------------------------------ */

function payslip(db, runId, employeeId, settings, out) {
    ensureTables(db);
    const run = runRow(db, runId);
    if (!LOCKED.includes(run.status)) throw err(400, 'القسيمة بعد اعتماد المسير');
    const pe = db.prepare('SELECT pe.*, e.name_ar, e.name_en, e.emp_no, e.job_title, e.department FROM hr_payroll_employees pe JOIN hr_employees e ON e.id = pe.employee_id WHERE pe.run_id = ? AND pe.employee_id = ?')
        .get(run.id, Number(employeeId));
    if (!pe) throw err(404, 'لا توجد قسيمة');
    const lines = db.prepare('SELECT * FROM hr_payroll_lines WHERE run_id = ? AND employee_id = ? ORDER BY category, id').all(run.id, pe.employee_id);
    const { pdfDocument, RtlWriter, COLORS } = require('./pdf');
    const doc = pdfDocument({ size: 'A4', margin: 40, info: { Title: `Payslip ${run.period} ${pe.emp_no}` } });
    doc.pipe(out);
    doc.page.margins.bottom = 0;
    const w = new RtlWriter(doc);
    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;
    doc.rect(0, 0, doc.page.width, 80).fill(COLORS.primary);
    w.line(settings.company_name || '', left, 16, width, { size: 16, bold: true, color: '#ffffff' });
    w.line(`قسيمة راتب — ${run.period}${run.kind === 'supplementary' ? ' (تكميلي)' : ''}`, left, 46, width, { size: 12, color: '#ffffff' });
    let y = 100;
    for (const [label, value] of [['الموظف', `${pe.name_ar}${pe.name_en ? ` — ${pe.name_en}` : ''}`], ['الرقم الوظيفي', pe.emp_no], ['القسم / المسمى', [pe.department, pe.job_title].filter(Boolean).join(' — ') || '—'],
        ['أيام الفترة', `${pe.days_paid} من ${pe.days_in_period}`], ['حالة الدفع', pe.paid_bz >= pe.net_bz ? 'مدفوع' : pe.paid_bz ? 'مدفوع جزئياً' : 'غير مدفوع بعد']]) {
        w.line(`${label}:`, right - 140, y, 140, { size: 10, bold: true });
        w.line(String(value), left, y, width - 150, { size: 10, fit: true });
        y += 20;
    }
    y += 8;
    const block = (title, rows) => {
        doc.rect(left, y, width, 22).fill(COLORS.band);
        w.line(title, left + 6, y + 4, width - 12, { size: 11, bold: true, color: COLORS.primary });
        y += 28;
        for (const l of rows) {
            w.line(l.name + (l.note ? ` (${l.note})` : ''), left + 110, y, width - 110, { size: 9.5, fit: true });
            doc.font('Helvetica').fontSize(9.5).fillColor(COLORS.text).text((Math.abs(l.amount_bz) / 1000).toFixed(3), left, y + 2, { width: 100, align: 'left', lineBreak: false });
            y += 18;
        }
    };
    block('الاستحقاقات', lines.filter((l) => l.category.startsWith('earning')));
    block('الخصومات', lines.filter((l) => l.category === 'deduction'));
    y += 6;
    for (const [label, v, bold] of [['إجمالي الاستحقاقات', pe.gross_bz], ['إجمالي الخصومات', pe.deductions_bz], ['صافي الراتب (ر.ع)', pe.net_bz, true]]) {
        w.line(label, left + 110, y, width - 110, { size: 11, bold });
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(11).fillColor(COLORS.text).text((v / 1000).toFixed(3), left, y + 2, { width: 100, align: 'left', lineBreak: false });
        y += 20;
    }
    doc.end();
}

/* The employee's own payslips (approved runs) */
function myPayslips(db, employeeId) {
    ensureTables(db);
    return db.prepare(`SELECT r.id, r.period, r.kind, r.status, pe.net_bz, pe.paid_bz FROM hr_payroll_employees pe JOIN hr_payroll_runs r ON r.id = pe.run_id
        WHERE pe.employee_id = ? AND r.status IN (${LOCKED.map(() => '?').join(', ')}) ORDER BY r.period DESC`).all(Number(employeeId), ...LOCKED)
        .map((r) => ({ run_id: r.id, period: r.period, kind: r.kind, net: omr(r.net_bz), paid: r.paid_bz >= r.net_bz }));
}

module.exports = {
    CATEGORIES, RUN_STATES, LOCKED, MANUAL, ensureTables, components, structures, addStructure, approveStructure, rules, addRule, ruleAction,
    createRun, calculate, addManualLine, removeManualLine, action, exportCsv, pay, runs, getRun, payslip, myPayslips, monthRange
};
