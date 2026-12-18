/* =============================================================
   الموارد البشرية — المرحلة 6 (3.80.0): الحضور، الإجازات وأرصدتها، العمل الإضافي، تسوية نهاية الخدمة.
   الخطة: docs/hr/2026-12-17-hr-payroll-plan.md (القسم 4و)
   - No legal number is assumed: rest days, holidays, entitlements, overtime multipliers and the
     end-of-service rule are written by the management (with the official reference where it is a legal
     rule) and approved by another manager. Until then the related amount is not computed: it is shown as
     «needs an approved rule» and blocks the payroll instead of guessing.
   - Attendance never deducts by itself: an absence is a fact to review. A deduction comes only from an
     approved unpaid (or partly paid) leave, or a manual line with its reason in the payroll.
   - Leave: request → review (by an account other than the one who asked, never the employee themselves)
     → approved / rejected; the balance is the recorded allocations less the approved days. The employee
     is notified by the app's notification (no WhatsApp).
   - Overtime: recorded with its hours and source → approved by a manager other than the one who recorded
     it → valued by the approved rule in the payroll of the month and posted to that run only.
   - End of service: a checklist from the books (advances, assets, violations, commissions, claims, leave
     balance) and a gratuity only under an approved rule. Open custody or a dispute is shown for review;
     it never stops what is due.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ''));
const today = (nowMs = Date.now()) => new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
const accountKey = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);
const parse = (s, f) => { try { return JSON.parse(s) ?? f; } catch { return f; } };
const omr = (bz) => Number((Number(bz || 0) / 1000).toFixed(3));
const dayMs = 86400000;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * dayMs).toISOString().slice(0, 10);
const daysIncl = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / dayMs) + 1;
const weekday = (d) => new Date(d + 'T00:00:00Z').getUTCDay(); // 0 = Sunday … 5 = Friday, 6 = Saturday

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const LEAVE_STATES = { requested: 'بانتظار المراجعة', approved: 'معتمدة', rejected: 'مرفوضة', cancelled: 'ملغاة' };
const ATTENDANCE_STATES = { present: 'حاضر', late: 'متأخر', absent: 'غائب', excused: 'غياب بعذر', leave: 'إجازة', rest: 'راحة / عطلة' };
const OT_KINDS = { normal: 'يوم عمل', rest_day: 'يوم راحة', holiday: 'عطلة رسمية' };
const OT_STATES = { requested: 'بانتظار الاعتماد', approved: 'معتمد', rejected: 'مرفوض', posted: 'مُرحَّل لمسير', paid: 'مدفوع' };
const EOS_CATEGORIES = { all: 'كل الموظفين', omani: 'العمانيون', non_omani: 'غير العمانيين' };
const SETTLEMENT_STATES = { draft: 'مسودة', approved: 'معتمدة', paid: 'مدفوعة', cancelled: 'ملغاة' };
const EOS_REASONS = { resignation: 'استقالة', end_of_contract: 'انتهاء العقد', termination: 'إنهاء من الشركة', retirement: 'تقاعد', death: 'وفاة', other: 'أخرى' };
// Seeded names only: annual leave is paid in full and unpaid leave is unpaid by their very names —
// no entitlement (days) is seeded; the management allocates them
const DEFAULT_LEAVE_TYPES = [['إجازة سنوية', 100, 1], ['إجازة بدون راتب', 0, 0]];

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    require('./hr-payroll').ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_time_settings (
            key   TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS hr_holidays (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            holiday_on TEXT NOT NULL UNIQUE,
            name       TEXT NOT NULL,
            created_by TEXT
        );
        CREATE TABLE IF NOT EXISTS hr_leave_types (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            name            TEXT NOT NULL UNIQUE,
            pay_percent     INTEGER NOT NULL CHECK (pay_percent BETWEEN 0 AND 100),
            balance_tracked INTEGER NOT NULL DEFAULT 0,
            legal_reference TEXT,
            active          INTEGER NOT NULL DEFAULT 1,
            created_by      TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_leave_allocations (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            type_id       INTEGER NOT NULL REFERENCES hr_leave_types(id),
            year          INTEGER NOT NULL,
            days          REAL NOT NULL,
            reason        TEXT NOT NULL,
            created_by    TEXT,
            created_by_id INTEGER,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_leave_requests (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id     INTEGER NOT NULL REFERENCES hr_employees(id),
            type_id         INTEGER NOT NULL REFERENCES hr_leave_types(id),
            from_date       TEXT NOT NULL,
            to_date         TEXT NOT NULL,
            work_days       REAL NOT NULL,
            calendar_days   INTEGER NOT NULL,
            reason          TEXT,
            status          TEXT NOT NULL DEFAULT 'requested',
            requested_by    TEXT,
            requested_by_id INTEGER,
            decided_by      TEXT,
            decided_by_id   INTEGER,
            decided_at      TEXT,
            decision_note   TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS hr_leave_requests_emp ON hr_leave_requests(employee_id, from_date);
        CREATE TABLE IF NOT EXISTS hr_attendance (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id INTEGER NOT NULL REFERENCES hr_employees(id),
            work_date   TEXT NOT NULL,
            check_in    TEXT,
            check_out   TEXT,
            status      TEXT NOT NULL,
            source      TEXT NOT NULL DEFAULT 'manual',
            note        TEXT,
            created_by  TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT,
            UNIQUE (employee_id, work_date)
        );
        CREATE TABLE IF NOT EXISTS hr_attendance_changes (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            attendance_id INTEGER NOT NULL REFERENCES hr_attendance(id),
            old_json      TEXT NOT NULL,
            new_json      TEXT NOT NULL,
            reason        TEXT NOT NULL,
            changed_by    TEXT,
            changed_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_overtime_rules (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            kind            TEXT NOT NULL,
            multiplier      REAL NOT NULL,
            base_components TEXT NOT NULL,
            hours_per_month REAL NOT NULL,
            legal_reference TEXT NOT NULL,
            effective_from  TEXT NOT NULL,
            effective_to    TEXT,
            status          TEXT NOT NULL DEFAULT 'draft',
            created_by      TEXT,
            created_by_id   INTEGER,
            approved_by     TEXT,
            approved_at     TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_overtime (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id     INTEGER NOT NULL REFERENCES hr_employees(id),
            work_date       TEXT NOT NULL,
            hours           REAL NOT NULL,
            kind            TEXT NOT NULL DEFAULT 'normal',
            reason          TEXT NOT NULL,
            source          TEXT NOT NULL DEFAULT 'manual',
            status          TEXT NOT NULL DEFAULT 'requested',
            requested_by    TEXT,
            requested_by_id INTEGER,
            decided_by      TEXT,
            decided_by_id   INTEGER,
            decided_at      TEXT,
            posted_run_id   INTEGER,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_eos_rules (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            category        TEXT NOT NULL,
            tiers           TEXT NOT NULL,
            base_components TEXT NOT NULL,
            days_per_month  REAL NOT NULL,
            legal_reference TEXT NOT NULL,
            effective_from  TEXT NOT NULL,
            status          TEXT NOT NULL DEFAULT 'draft',
            created_by      TEXT,
            created_by_id   INTEGER,
            approved_by     TEXT,
            approved_at     TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_final_settlements (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            end_date      TEXT NOT NULL,
            reason        TEXT NOT NULL,
            category      TEXT NOT NULL,
            notes         TEXT,
            snapshot_json TEXT NOT NULL,
            gratuity_bz   INTEGER,
            rule_id       INTEGER,
            status        TEXT NOT NULL DEFAULT 'draft',
            disable_login INTEGER NOT NULL DEFAULT 0,
            created_by    TEXT,
            created_by_id INTEGER,
            approved_by   TEXT,
            approved_at   TEXT,
            paid_on       TEXT,
            reference     TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS hr_final_settlement_open ON hr_final_settlements(employee_id) WHERE status != 'cancelled';
    `);
    if (!db.prepare('SELECT 1 FROM hr_leave_types LIMIT 1').get()) {
        const put = db.prepare('INSERT OR IGNORE INTO hr_leave_types (name, pay_percent, balance_tracked, created_by) VALUES (?, ?, ?, ?)');
        for (const t of DEFAULT_LEAVE_TYPES) put.run(...t, 'النظام');
    }
    // The payslip line of an unpaid (or partly paid) leave
    db.prepare("INSERT OR IGNORE INTO hr_salary_components (code, name, category, sort) VALUES ('UNPAID_LEAVE', 'إجازة غير مدفوعة', 'deduction', 95)").run();
}

const employee = (db, id) => {
    const e = db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(id));
    if (!e) throw err(404, 'الموظف غير موجود');
    return e;
};
const needManager = (actor, what) => { if (!actor.manager) throw err(403, `${what} للإدارة`); };

/* ------------------------------ The working calendar ------------------------------ */

function settings(db) {
    ensureTables(db);
    const row = (k) => (db.prepare('SELECT value FROM hr_time_settings WHERE key = ?').get(k) || {}).value;
    return {
        rest_days: parse(row('rest_days'), []),
        holidays: db.prepare('SELECT * FROM hr_holidays ORDER BY holiday_on').all(),
        weekdays: WEEKDAYS
    };
}

function saveSettings(db, input, actor) {
    ensureTables(db);
    needManager(actor, 'أيام الراحة والعطلات');
    tx(db, () => {
        if (input.rest_days !== undefined) {
            const days = [...new Set((Array.isArray(input.rest_days) ? input.rest_days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
            if (days.length > 3) throw err(400, 'أيام الراحة الأسبوعية ثلاثة على الأكثر');
            db.prepare('INSERT INTO hr_time_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('rest_days', JSON.stringify(days.sort()));
        }
        if (input.add_holiday) {
            const h = input.add_holiday;
            if (!isDate(h.date)) throw err(400, 'تاريخ العطلة (YYYY-MM-DD)');
            const name = optText(h.name, 100);
            if (!name) throw err(400, 'اكتب اسم العطلة');
            db.prepare('INSERT INTO hr_holidays (holiday_on, name, created_by) VALUES (?, ?, ?) ON CONFLICT(holiday_on) DO UPDATE SET name = excluded.name').run(h.date, name, actor.name);
        }
        if (input.remove_holiday) db.prepare('DELETE FROM hr_holidays WHERE id = ?').run(Number(input.remove_holiday));
    });
    return settings(db);
}

/* Working days between two dates (inclusive): without the weekly rest days and the holidays */
function workingDays(db, from, to) {
    const s = settings(db);
    const holidays = new Set(s.holidays.map((h) => h.holiday_on));
    let n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (!s.rest_days.includes(weekday(d)) && !holidays.has(d)) n += 1;
    return n;
}

/* ------------------------------ Leave types, allocations and balances ------------------------------ */

const leaveTypes = (db) => { ensureTables(db); return db.prepare('SELECT * FROM hr_leave_types ORDER BY id').all().map((t) => ({ ...t, balance_tracked: Boolean(t.balance_tracked), active: Boolean(t.active) })); };

function saveLeaveType(db, input, actor) {
    ensureTables(db);
    needManager(actor, 'أنواع الإجازات');
    const name = optText(input.name, 80);
    const pay = Number(input.pay_percent);
    const legal = optText(input.legal_reference, 500);
    if (input.id) {
        const t = db.prepare('SELECT * FROM hr_leave_types WHERE id = ?').get(Number(input.id));
        if (!t) throw err(404, 'النوع غير موجود');
        // Its pay and tracking stay as approved (earlier leaves and payrolls depend on them): only on / off and the reference
        db.prepare('UPDATE hr_leave_types SET active = ?, legal_reference = COALESCE(?, legal_reference) WHERE id = ?').run(input.active === false ? 0 : 1, legal, t.id);
        return t.id;
    }
    if (!name) throw err(400, 'اكتب اسم نوع الإجازة');
    if (!(Number.isInteger(pay) && pay >= 0 && pay <= 100)) throw err(400, 'نسبة الأجر أثناء الإجازة بين 0 و100');
    // Sick, maternity, bereavement… are legal entitlements: their pay and length come from the law, with its reference
    if (!legal) throw err(400, 'اكتب المرجع (مادة القانون أو سياسة الشركة المعتمدة) لهذا النوع');
    if (db.prepare('SELECT 1 FROM hr_leave_types WHERE name = ?').get(name)) throw err(400, 'يوجد نوع بهذا الاسم');
    return Number(db.prepare('INSERT INTO hr_leave_types (name, pay_percent, balance_tracked, legal_reference, created_by) VALUES (?, ?, ?, ?, ?)')
        .run(name, pay, input.balance_tracked ? 1 : 0, legal, actor.name).lastInsertRowid);
}

function allocate(db, input, actor) {
    ensureTables(db);
    const e = employee(db, input.employee_id);
    const t = db.prepare('SELECT * FROM hr_leave_types WHERE id = ? AND balance_tracked = 1').get(Number(input.type_id));
    if (!t) throw err(400, 'اختر نوع إجازة له رصيد');
    const year = Number(input.year);
    if (!(Number.isInteger(year) && year >= 2000 && year <= 2100)) throw err(400, 'السنة');
    const days = Number(input.days);
    if (!(Number.isFinite(days) && days !== 0 && Math.abs(days) <= 366 && Math.round(days * 2) === days * 2)) throw err(400, 'عدد الأيام (أنصاف الأيام مسموحة، والسالب للتصحيح)');
    const reason = optText(input.reason, 300);
    if (!reason) throw err(400, 'اكتب سبب الرصيد ومرجعه (العقد، الاستحقاق السنوي المعتمد، رصيد مُرحّل…)');
    return Number(db.prepare('INSERT INTO hr_leave_allocations (employee_id, type_id, year, days, reason, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(e.id, t.id, year, days, reason, actor.name, actor.id ?? null).lastInsertRowid);
}

/* Per tracked type: allocated, taken (approved), pending (requested) and left — for one year */
function balances(db, employeeId, year) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_leave_types WHERE balance_tracked = 1 ORDER BY id').all().map((t) => {
        const allocated = db.prepare('SELECT IFNULL(SUM(days), 0) AS s FROM hr_leave_allocations WHERE employee_id = ? AND type_id = ? AND year = ?').get(Number(employeeId), t.id, year).s;
        const used = (status) => db.prepare("SELECT IFNULL(SUM(work_days), 0) AS s FROM hr_leave_requests WHERE employee_id = ? AND type_id = ? AND status = ? AND substr(from_date, 1, 4) = ?")
            .get(Number(employeeId), t.id, status, String(year)).s;
        const taken = used('approved');
        const pending = used('requested');
        return { type_id: t.id, name: t.name, year, allocated, taken, pending, left: allocated - taken };
    });
}

/* ------------------------------ Leave requests ------------------------------ */

const leaveView = (db, r) => ({ ...r, status_label: LEAVE_STATES[r.status] || r.status,
    type_name: (db.prepare('SELECT name FROM hr_leave_types WHERE id = ?').get(r.type_id) || {}).name,
    pay_percent: (db.prepare('SELECT pay_percent FROM hr_leave_types WHERE id = ?').get(r.type_id) || {}).pay_percent });

function leaves(db, { employeeId = null, status = '', month = '' } = {}) {
    ensureTables(db);
    const where = ['1 = 1'];
    const args = [];
    if (employeeId) { where.push('r.employee_id = ?'); args.push(Number(employeeId)); }
    if (status) { where.push('r.status = ?'); args.push(String(status)); }
    if (isMonth(month)) { where.push('r.from_date <= ? AND r.to_date >= ?'); args.push(`${month}-31`, `${month}-01`); }
    return db.prepare(`SELECT r.*, e.name_ar, e.emp_no FROM hr_leave_requests r JOIN hr_employees e ON e.id = r.employee_id WHERE ${where.join(' AND ')} ORDER BY r.from_date DESC, r.id DESC LIMIT 300`)
        .all(...args).map((r) => leaveView(db, r));
}

function requestLeave(db, input, actor) {
    ensureTables(db);
    const e = employee(db, input.employee_id);
    const t = db.prepare('SELECT * FROM hr_leave_types WHERE id = ? AND active = 1').get(Number(input.type_id));
    if (!t) throw err(400, 'اختر نوع الإجازة');
    if (!isDate(input.from_date) || !isDate(input.to_date)) throw err(400, 'تاريخ البداية والنهاية (YYYY-MM-DD)');
    if (input.to_date < input.from_date) throw err(400, 'النهاية قبل البداية');
    if (daysIncl(input.from_date, input.to_date) > 366) throw err(400, 'الإجازة أطول من سنة');
    // Each year's balance is its own: a leave across the new year is two requests
    if (input.from_date.slice(0, 4) !== input.to_date.slice(0, 4)) throw err(400, `الإجازة تمتد على سنتين — قسّمها إلى طلبين (حتى ${input.from_date.slice(0, 4)}-12-31، ومن ${input.to_date.slice(0, 4)}-01-01)`);
    const overlap = db.prepare("SELECT id FROM hr_leave_requests WHERE employee_id = ? AND status IN ('requested', 'approved') AND from_date <= ? AND to_date >= ?").get(e.id, input.to_date, input.from_date);
    if (overlap) throw err(400, `تتداخل مع طلب إجازة قائم (#${overlap.id})`);
    const work = workingDays(db, input.from_date, input.to_date);
    if (!work && t.pay_percent === 100) throw err(400, 'كل أيام الفترة راحة أو عطلات');
    return Number(db.prepare(`INSERT INTO hr_leave_requests (employee_id, type_id, from_date, to_date, work_days, calendar_days, reason, requested_by, requested_by_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(e.id, t.id, input.from_date, input.to_date, work, daysIncl(input.from_date, input.to_date), optText(input.reason, 500), actor.name, actor.id ?? null).lastInsertRowid);
}

/* A leave with less than full pay inside a payroll that is already approved: never changed behind it */
function lockedFor(db, employeeId, from, to) {
    const { LOCKED } = require('./hr-payroll');
    return db.prepare(`SELECT r.period FROM hr_payroll_runs r JOIN hr_payroll_employees pe ON pe.run_id = r.id WHERE pe.employee_id = ? AND r.kind = 'regular'
        AND r.status IN (${LOCKED.map(() => '?').join(', ')}) AND r.period >= ? AND r.period <= ? ORDER BY r.period LIMIT 1`).get(Number(employeeId), ...LOCKED, from.slice(0, 7), to.slice(0, 7));
}

/* A calculated (not yet approved) run of these months no longer matches the approved leaves: back to draft,
   so it is calculated again before anyone can approve it */
function invalidateRuns(db, from, to, reason = 'تغيّرت إجازة بأجر ناقص في هذه الفترة — أعد الاحتساب', by = null) {
    require('./hr-payroll').invalidate(db, { fromPeriod: from, toPeriod: to, reason, by });
}

/* Returns { id, notify } — notify: the employee's account to tell (the caller sends the app notification) */
function leaveAction(db, id, what, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const r = db.prepare('SELECT * FROM hr_leave_requests WHERE id = ?').get(Number(id));
        if (!r) throw err(404, 'الطلب غير موجود');
        const e = employee(db, r.employee_id);
        const t = db.prepare('SELECT * FROM hr_leave_types WHERE id = ?').get(r.type_id);
        if (what === 'approve' || what === 'reject') {
            if (r.status !== 'requested') throw err(400, 'الطلب ليس بانتظار المراجعة');
            if (accountKey(r.requested_by_id) === accountKey(actor.id)) throw err(403, 'يراجع الطلب حساب غير الذي سجّله');
            if (e.user_id && actor.id !== null && actor.id !== undefined && Number(e.user_id) === Number(actor.id)) throw err(403, 'لا يعتمد الموظف إجازته');
            if (what === 'approve') {
                if (t.balance_tracked) {
                    const b = balances(db, e.id, Number(r.from_date.slice(0, 4))).find((x) => x.type_id === t.id);
                    if (!b || b.left < r.work_days) throw err(400, `الرصيد لا يكفي (المتبقي ${b ? b.left : 0} يوم، والمطلوب ${r.work_days}) — أضف رصيداً معتمداً أو اختر نوعاً آخر`);
                }
                if (t.pay_percent < 100) {
                    const l = lockedFor(db, e.id, r.from_date, r.to_date);
                    if (l) throw err(400, `مسير ${l.period} معتمد لهذا الموظف — إجازة بأجر ناقص فيه تُسوّى بمسير تكميلي`);
                }
            } else if (!optText(input.note, 300)) throw err(400, 'اكتب سبب الرفض');
            db.prepare("UPDATE hr_leave_requests SET status = ?, decided_by = ?, decided_by_id = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?")
                .run(what === 'approve' ? 'approved' : 'rejected', actor.name, actor.id ?? null, optText(input.note, 300), r.id);
            if (what === 'approve' && t.pay_percent < 100) invalidateRuns(db, r.from_date, r.to_date);
        } else if (what === 'cancel') {
            if (r.status === 'requested') {
                const own = accountKey(r.requested_by_id) === accountKey(actor.id) || (e.user_id && Number(e.user_id) === Number(actor.id));
                if (!own && !actor.manager && !actor.hr) throw err(403, 'يلغي الطلب صاحبه أو الموارد البشرية');
            } else if (r.status === 'approved') {
                needManager(actor, 'إلغاء إجازة معتمدة');
                if (t.pay_percent < 100 && lockedFor(db, e.id, r.from_date, r.to_date)) throw err(400, 'الإجازة في مسير معتمد — التصحيح بمسير تكميلي');
            } else throw err(400, 'لا يُلغى هذا الطلب');
            db.prepare("UPDATE hr_leave_requests SET status = 'cancelled', decided_by = ?, decided_by_id = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?")
                .run(actor.name, actor.id ?? null, optText(input.note, 300), r.id);
            if (r.status === 'approved' && t.pay_percent < 100) invalidateRuns(db, r.from_date, r.to_date);
        } else throw err(400, 'إجراء غير معروف');
        return { id: r.id, notify: what !== 'cancel' && e.user_id ? { user_id: e.user_id, text: `${t.name} ${r.from_date} ← ${r.to_date}: ${what === 'approve' ? 'اعتُمدت' : 'رُفضت'}` } : null };
    });
}

/* ------------------------------ Attendance (no automatic money effect) ------------------------------ */

function cleanAttendance(input) {
    if (!isDate(input.work_date)) throw err(400, 'التاريخ (YYYY-MM-DD)');
    const status = String(input.status || (input.check_in ? 'present' : ''));
    if (!ATTENDANCE_STATES[status]) throw err(400, 'حالة الحضور غير معروفة');
    for (const k of ['check_in', 'check_out']) if (input[k] && !isTime(input[k])) throw err(400, 'الوقت بصيغة HH:MM');
    if (input.check_in && input.check_out && input.check_out < input.check_in) throw err(400, 'الانصراف قبل الحضور (الوردية الليلية: سجّل يومين)');
    return { work_date: input.work_date, check_in: input.check_in || null, check_out: input.check_out || null, status, note: optText(input.note, 300) };
}

/* A new day, or a documented correction (the old and new values and the reason are kept) */
function saveAttendance(db, input, actor, { source = 'manual' } = {}) {
    ensureTables(db);
    const e = employee(db, input.employee_id);
    const a = cleanAttendance(input);
    const old = db.prepare('SELECT * FROM hr_attendance WHERE employee_id = ? AND work_date = ?').get(e.id, a.work_date);
    if (!old) {
        return Number(db.prepare('INSERT INTO hr_attendance (employee_id, work_date, check_in, check_out, status, source, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(e.id, a.work_date, a.check_in, a.check_out, a.status, source, a.note, actor.name).lastInsertRowid);
    }
    const reason = optText(input.reason, 300);
    if (!reason) throw err(400, 'يوجد سجل لهذا اليوم — التصحيح يحتاج سبباً موثقاً');
    return tx(db, () => {
        const pick = (x) => ({ check_in: x.check_in, check_out: x.check_out, status: x.status, note: x.note });
        db.prepare('INSERT INTO hr_attendance_changes (attendance_id, old_json, new_json, reason, changed_by) VALUES (?, ?, ?, ?, ?)').run(old.id, JSON.stringify(pick(old)), JSON.stringify(pick(a)), reason, actor.name);
        db.prepare("UPDATE hr_attendance SET check_in = ?, check_out = ?, status = ?, note = ?, updated_at = datetime('now') WHERE id = ?").run(a.check_in, a.check_out, a.status, a.note, old.id);
        return old.id;
    });
}

/* CSV: emp_no,date,check_in,check_out[,status][,note] — checked row by row; an existing day is never
   overwritten by an import (a correction is done one by one, with its reason) */
function importAttendance(db, text, actor, { dryRun = false } = {}) {
    ensureTables(db);
    const rows = String(text || '').replace(/^\ufeff/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rows.length > 5001) throw err(400, 'الملف أكبر من 5000 سطر — قسّمه');
    const split = (l) => l.split(/[,;\t]/).map((x) => x.trim().replace(/^"|"$/g, ''));
    if (rows.length && /emp|رقم/i.test(split(rows[0])[0])) rows.shift();
    const result = { added: 0, duplicates: 0, errors: [] };
    const seen = new Set();
    const work = () => {
        rows.forEach((l, i) => {
            const [empNo, date, cin, cout, status, note] = split(l);
            const line = i + 2;
            try {
                const e = db.prepare("SELECT id FROM hr_employees WHERE emp_no = ? AND status != 'archived'").get(empNo);
                if (!e) throw err(400, `لا يوجد موظف برقم ${empNo || '—'}`);
                const key = `${e.id}|${date}`;
                if (seen.has(key)) throw err(400, 'مكرر في الملف نفسه');
                seen.add(key);
                const a = cleanAttendance({ work_date: date, check_in: cin, check_out: cout, status: status || (cin ? 'present' : 'absent'), note });
                if (db.prepare('SELECT 1 FROM hr_attendance WHERE employee_id = ? AND work_date = ?').get(e.id, a.work_date)) { result.duplicates += 1; return; }
                if (!dryRun) db.prepare("INSERT INTO hr_attendance (employee_id, work_date, check_in, check_out, status, source, note, created_by) VALUES (?, ?, ?, ?, ?, 'import', ?, ?)")
                    .run(e.id, a.work_date, a.check_in, a.check_out, a.status, a.note, actor.name);
                result.added += 1;
            } catch (e) { if (result.errors.length < 200) result.errors.push({ line, error: e.message }); }
        });
    };
    if (dryRun) work(); else tx(db, work);
    return result;
}

function attendance(db, { month, employeeId = null } = {}) {
    ensureTables(db);
    if (!isMonth(month)) throw err(400, 'الشهر (YYYY-MM)');
    const args = [`${month}-01`, `${month}-31`];
    const rows = db.prepare(`SELECT a.*, e.name_ar, e.emp_no FROM hr_attendance a JOIN hr_employees e ON e.id = a.employee_id WHERE a.work_date BETWEEN ? AND ?
        ${employeeId ? 'AND a.employee_id = ?' : ''} ORDER BY a.work_date DESC, e.name_ar LIMIT 2000`).all(...args, ...(employeeId ? [Number(employeeId)] : []))
        .map((a) => ({ ...a, status_label: ATTENDANCE_STATES[a.status] || a.status, changes: db.prepare('SELECT * FROM hr_attendance_changes WHERE attendance_id = ? ORDER BY id').all(a.id) }));
    // The month per employee: a review list (absences not covered by an approved leave), never a deduction
    const per = {};
    for (const a of rows) {
        const p = per[a.employee_id] || (per[a.employee_id] = { employee_id: a.employee_id, name_ar: a.name_ar, emp_no: a.emp_no, present: 0, late: 0, absent: 0, excused: 0, uncovered_absences: [] });
        if (a.status === 'present') p.present += 1;
        if (a.status === 'late') { p.late += 1; p.present += 1; }
        if (a.status === 'excused') p.excused += 1;
        if (a.status === 'absent') {
            p.absent += 1;
            const leave = db.prepare("SELECT 1 FROM hr_leave_requests WHERE employee_id = ? AND status = 'approved' AND from_date <= ? AND to_date >= ?").get(a.employee_id, a.work_date, a.work_date);
            if (!leave) p.uncovered_absences.push(a.work_date);
        }
    }
    return { rows, summary: Object.values(per) };
}

/* ------------------------------ Overtime ------------------------------ */

function overtimeRules(db) { ensureTables(db); return db.prepare('SELECT * FROM hr_overtime_rules ORDER BY id DESC').all().map((r) => ({ ...r, base_components: parse(r.base_components, []), kind_label: OT_KINDS[r.kind] })); }

function addOvertimeRule(db, input, actor) {
    ensureTables(db);
    needManager(actor, 'قواعد العمل الإضافي');
    if (!OT_KINDS[input.kind]) throw err(400, 'نوع العمل الإضافي');
    const m = Number(input.multiplier);
    if (!(m >= 1 && m <= 5)) throw err(400, 'معامل الأجر الإضافي بين 1 و5 (مثل 1.25 تعني الأجر وربعه)');
    const hours = Number(input.hours_per_month);
    if (!(hours >= 100 && hours <= 320)) throw err(400, 'ساعات العمل الشهرية التي يُقسم عليها الأجر (بين 100 و320)');
    const { components } = require('./hr-payroll');
    const fixed = new Set(components(db).filter((c) => c.category === 'earning_fixed').map((c) => c.code));
    const base = (Array.isArray(input.base_components) ? input.base_components : []).filter((c) => fixed.has(c));
    if (!base.length) throw err(400, 'حدد بنود الأجر الذي يُحسب منه أجر الساعة');
    const legal = optText(input.legal_reference, 1000);
    if (!legal) throw err(400, 'اكتب المرجع (مادة قانون العمل أو العقد) بعد التحقق');
    if (!isMonth(input.effective_from)) throw err(400, 'شهر السريان (YYYY-MM)');
    return Number(db.prepare(`INSERT INTO hr_overtime_rules (kind, multiplier, base_components, hours_per_month, legal_reference, effective_from, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.kind, m, JSON.stringify(base), hours, legal, input.effective_from, actor.name, actor.id ?? null).lastInsertRowid);
}

function ruleAction(db, table, id, what, actor) {
    ensureTables(db);
    needManager(actor, 'القواعد');
    const r = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
    if (!r) throw err(404, 'القاعدة غير موجودة');
    if (what === 'approve') {
        if (r.status !== 'draft') throw err(400, 'القاعدة ليست مسودة');
        if (accountKey(r.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد القاعدة مدير غير الذي كتبها');
        db.prepare(`UPDATE ${table} SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?`).run(actor.name, r.id);
    } else if (what === 'retire') db.prepare(`UPDATE ${table} SET status = 'retired' WHERE id = ?`).run(r.id);
    else throw err(400, 'إجراء غير معروف');
}
const overtimeRuleAction = (db, id, what, actor) => ruleAction(db, 'hr_overtime_rules', id, what, actor);

function overtime(db, { month = '', status = '', employeeId = null } = {}) {
    ensureTables(db);
    const where = ['1 = 1'];
    const args = [];
    if (isMonth(month)) { where.push('o.work_date BETWEEN ? AND ?'); args.push(`${month}-01`, `${month}-31`); }
    if (status) { where.push('o.status = ?'); args.push(String(status)); }
    if (employeeId) { where.push('o.employee_id = ?'); args.push(Number(employeeId)); }
    return db.prepare(`SELECT o.*, e.name_ar, e.emp_no FROM hr_overtime o JOIN hr_employees e ON e.id = o.employee_id WHERE ${where.join(' AND ')} ORDER BY o.work_date DESC, o.id DESC LIMIT 500`)
        .all(...args).map((o) => ({ ...o, kind_label: OT_KINDS[o.kind], status_label: OT_STATES[o.status] }));
}

function addOvertime(db, input, actor) {
    ensureTables(db);
    const e = employee(db, input.employee_id);
    if (!isDate(input.work_date)) throw err(400, 'تاريخ العمل (YYYY-MM-DD)');
    if (input.work_date > today()) throw err(400, 'لا يُسجَّل عمل إضافي لم يحدث بعد');
    const hours = Number(input.hours);
    if (!(hours > 0 && hours <= 16 && Math.round(hours * 4) === hours * 4)) throw err(400, 'الساعات (أرباع الساعة، حتى 16)');
    const kind = OT_KINDS[input.kind] ? input.kind : 'normal';
    const reason = optText(input.reason, 300);
    if (!reason) throw err(400, 'اكتب سبب العمل الإضافي ومن كلّف به');
    const daySum = db.prepare("SELECT IFNULL(SUM(hours), 0) AS s FROM hr_overtime WHERE employee_id = ? AND work_date = ? AND status NOT IN ('rejected')").get(e.id, input.work_date).s;
    if (daySum + hours > 16) throw err(400, 'مجموع الساعات الإضافية لهذا اليوم يتجاوز 16');
    return Number(db.prepare('INSERT INTO hr_overtime (employee_id, work_date, hours, kind, reason, source, requested_by, requested_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(e.id, input.work_date, hours, kind, reason, input.source === 'attendance' ? 'attendance' : 'manual', actor.name, actor.id ?? null).lastInsertRowid);
}

function overtimeAction(db, id, what, actor) {
    ensureTables(db);
    needManager(actor, 'اعتماد العمل الإضافي');
    const o = db.prepare('SELECT * FROM hr_overtime WHERE id = ?').get(Number(id));
    if (!o) throw err(404, 'السجل غير موجود');
    if (!['approve', 'reject'].includes(what)) throw err(400, 'إجراء غير معروف');
    if (o.status !== 'requested') throw err(400, 'السجل ليس بانتظار الاعتماد');
    if (accountKey(o.requested_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد العمل الإضافي مدير غير الذي سجّله');
    db.prepare("UPDATE hr_overtime SET status = ?, decided_by = ?, decided_by_id = ?, decided_at = datetime('now') WHERE id = ?").run(what === 'approve' ? 'approved' : 'rejected', actor.name, actor.id ?? null, o.id);
    return o.id;
}

/* ------------------------------ Into the payroll (called by src/hr-payroll.js calculate) ------------------------------ */

/* The lines a run takes from this phase for one employee: a deduction for the leave days with less than full
   pay (calendar days, like the proration), and the approved overtime valued by its approved rule. Problems
   come back as blocking errors — nothing is guessed. */
function payrollItems(db, e, run, { from, to, days, segments }) {
    ensureTables(db);
    const lines = [];
    const errors = [];
    if (run.kind === 'regular') {
        for (const l of db.prepare(`SELECT r.*, t.name AS type_name, t.pay_percent FROM hr_leave_requests r JOIN hr_leave_types t ON t.id = r.type_id
            WHERE r.employee_id = ? AND r.status = 'approved' AND t.pay_percent < 100 AND r.from_date <= ? AND r.to_date >= ?`).all(e.id, to, from)) {
            let amount = 0;
            let leaveDays = 0;
            for (const s of segments) {
                const a = [s.from, l.from_date].sort().pop();
                const b = [s.to, l.to_date].sort()[0];
                if (a > b) continue;
                const d = daysIncl(a, b);
                leaveDays += d;
                amount += Math.round(s.fixed_bz * d / days * (100 - l.pay_percent) / 100);
            }
            if (amount > 0) lines.push({ code: 'UNPAID_LEAVE', amount: -amount, source: 'leave', id: l.id, note: `${l.type_name} #${l.id}: ${leaveDays} يوماً × ${100 - l.pay_percent}%` });
        }
    }
    for (const o of db.prepare("SELECT * FROM hr_overtime WHERE employee_id = ? AND status = 'approved' AND posted_run_id IS NULL AND work_date <= ?").all(e.id, to)) {
        const month = o.work_date.slice(0, 7);
        const rule = db.prepare(`SELECT * FROM hr_overtime_rules WHERE status = 'approved' AND kind = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) ORDER BY effective_from DESC, id DESC LIMIT 1`)
            .get(o.kind, month, month);
        if (!rule) { errors.push(`عمل إضافي معتمد (${o.work_date}، ${OT_KINDS[o.kind]}) بلا قاعدة معتمدة — لا يُخمَّن المعامل`); continue; }
        const s = db.prepare(`SELECT * FROM hr_salary_structures WHERE employee_id = ? AND status = 'approved' AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) ORDER BY effective_from DESC LIMIT 1`)
            .get(e.id, o.work_date, o.work_date);
        if (!s) { errors.push(`عمل إضافي ${o.work_date} بلا هيكل راتب معتمد في تاريخه`); continue; }
        const base = parse(rule.base_components, []);
        const wage = db.prepare(`SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_salary_structure_lines WHERE structure_id = ? AND component IN (${base.map(() => '?').join(', ')})`).get(s.id, ...base).s;
        const amount = Math.round(wage / rule.hours_per_month * rule.multiplier * o.hours);
        lines.push({ code: 'OVERTIME', amount, source: 'overtime', id: o.id, note: `${o.work_date}: ${o.hours} ساعة × ${rule.multiplier} (${OT_KINDS[o.kind]})` });
    }
    return { lines, errors };
}

/* ------------------------------ End of service ------------------------------ */

function eosRules(db) { ensureTables(db); return db.prepare('SELECT * FROM hr_eos_rules ORDER BY id DESC').all().map((r) => ({ ...r, tiers: parse(r.tiers, []), base_components: parse(r.base_components, []), category_label: EOS_CATEGORIES[r.category] })); }

function addEosRule(db, input, actor) {
    ensureTables(db);
    needManager(actor, 'قواعد نهاية الخدمة');
    if (!EOS_CATEGORIES[input.category]) throw err(400, 'الفئة');
    const tiers = (Array.isArray(input.tiers) ? input.tiers : []).map((t) => ({ from_year: Number(t.from_year), days_per_year: Number(t.days_per_year) }))
        .sort((a, b) => a.from_year - b.from_year);
    if (!tiers.length || tiers[0].from_year !== 0 || tiers.some((t) => !(t.from_year >= 0 && t.days_per_year >= 0 && t.days_per_year <= 60)) || new Set(tiers.map((t) => t.from_year)).size !== tiers.length) {
        throw err(400, 'الشرائح: تبدأ من السنة 0، وأيام لكل سنة بين 0 و60 (مثل 0:15, 3:30)');
    }
    const { components } = require('./hr-payroll');
    const fixed = new Set(components(db).filter((c) => c.category === 'earning_fixed').map((c) => c.code));
    const base = (Array.isArray(input.base_components) ? input.base_components : []).filter((c) => fixed.has(c));
    if (!base.length) throw err(400, 'حدد بنود الأجر الذي تُحسب منه المكافأة');
    const dpm = Number(input.days_per_month);
    if (!(dpm >= 20 && dpm <= 31)) throw err(400, 'أيام الشهر التي يُقسم عليها الأجر (بين 20 و31)');
    const legal = optText(input.legal_reference, 1000);
    if (!legal) throw err(400, 'اكتب المرجع الرسمي (القانون ونظام الحماية الاجتماعية حسب الفئة) بعد التحقق');
    if (!isDate(input.effective_from)) throw err(400, 'تاريخ السريان (YYYY-MM-DD)');
    return Number(db.prepare('INSERT INTO hr_eos_rules (category, tiers, base_components, days_per_month, legal_reference, effective_from, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.category, JSON.stringify(tiers), JSON.stringify(base), dpm, legal, input.effective_from, actor.name, actor.id ?? null).lastInsertRowid);
}
const eosRuleAction = (db, id, what, actor) => ruleAction(db, 'hr_eos_rules', id, what, actor);

const guessCategory = (e) => (/عمان|عماني|oman/i.test(String(e.nationality || '')) ? 'omani' : 'non_omani');

/* Years of service in tiers → gratuity days; the wage of the structure in force on the last day */
function gratuity(db, e, endDate, category) {
    const start = e.start_date || e.hire_date;
    const rule = db.prepare(`SELECT * FROM hr_eos_rules WHERE status = 'approved' AND category IN (?, 'all') AND effective_from <= ? ORDER BY category = 'all', effective_from DESC, id DESC LIMIT 1`).get(category, endDate);
    if (!start) return { amount_bz: null, issue: 'تاريخ التعيين غير مسجل' };
    const years = Math.max(0, (daysIncl(start, endDate)) / 365);
    if (!rule) return { amount_bz: null, years, issue: 'لا توجد قاعدة نهاية خدمة معتمدة لهذه الفئة — تحتاج مراجعة قانونية (لا تُخمَّن الأرقام)' };
    const s = db.prepare(`SELECT * FROM hr_salary_structures WHERE employee_id = ? AND status = 'approved' AND effective_from <= ? ORDER BY effective_from DESC LIMIT 1`).get(e.id, endDate);
    if (!s) return { amount_bz: null, years, rule_id: rule.id, issue: 'لا يوجد هيكل راتب معتمد في تاريخ الانتهاء' };
    const base = parse(rule.base_components, []);
    const wage = db.prepare(`SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_salary_structure_lines WHERE structure_id = ? AND component IN (${base.map(() => '?').join(', ')})`).get(s.id, ...base).s;
    const tiers = parse(rule.tiers, []);
    let gDays = 0;
    tiers.forEach((t, i) => {
        const upto = i + 1 < tiers.length ? tiers[i + 1].from_year : Infinity;
        const span = Math.max(0, Math.min(years, upto) - t.from_year);
        gDays += span * t.days_per_year;
    });
    return { amount_bz: Math.round(wage / rule.days_per_month * gDays), years, days: Number(gDays.toFixed(2)), wage_bz: wage, rule_id: rule.id };
}

/* The checklist from the books on the last day — what is owed each way, and what needs a review */
function checklist(db, e, endDate, category) {
    require('./hr-finance').ensureTables(db);
    const vio = require('./hr-violations');
    const sum = (sql, ...a) => db.prepare(sql).get(...a).s;
    const advances = db.prepare("SELECT id, amount_bz FROM hr_advances WHERE employee_id = ? AND status = 'disbursed'").all(e.id)
        .map((a) => ({ id: a.id, outstanding: omr(a.amount_bz - sum('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_advance_repayments WHERE advance_id = ? AND reversed_at IS NULL', a.id)) }));
    const assets = db.prepare(`SELECT a.id, a.description AS name, a.code FROM hr_asset_assignments x JOIN hr_assets a ON a.id = x.asset_id WHERE x.employee_id = ? AND x.returned_on IS NULL`).all(e.id);
    const claims = omr(sum("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_expenses WHERE employee_id = ? AND kind = 'claim' AND status = 'approved'", e.id));
    const commissions = e.user_id ? omr(sum("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_incentive_txns WHERE user_id = ? AND status IN ('approved', 'calculated', 'pending_cost') AND posted_run_id IS NULL", e.user_id)) : 0;
    const overtimeOpen = db.prepare("SELECT COUNT(*) AS n FROM hr_overtime WHERE employee_id = ? AND status IN ('requested', 'approved')").get(e.id).n;
    const leaveLeft = balances(db, e.id, Number(endDate.slice(0, 4))).filter((b) => b.left);
    const lastRun = db.prepare(`SELECT r.period, r.status FROM hr_payroll_runs r JOIN hr_payroll_employees pe ON pe.run_id = r.id WHERE pe.employee_id = ? ORDER BY r.period DESC LIMIT 1`).get(e.id);
    const owed = vio.owedBy(db, e.id);
    const g = gratuity(db, e, endDate, category);
    const review = [];
    if (!lastRun || lastRun.period < endDate.slice(0, 7)) review.push(`أجر الفترة حتى ${endDate}: أدرجه في مسير ${endDate.slice(0, 7)} (يتوقف الراتب عند تاريخ الانتهاء تلقائياً)`);
    if (advances.some((a) => a.outstanding > 0)) review.push('سلف غير مسددة — الاستقطاع من المستحقات يحتاج اتفاقاً أو قاعدة معتمدة');
    if (assets.length) review.push('عهد لم تُسترجع — لا يوقف ذلك صرف المستحقات الواجبة؛ تُتابع إدارياً أو قانونياً');
    if (owed.outstanding > 0) review.push('مبالغ مخالفات معتمدة غير مسوّاة — تُراجع قبل أي استقطاع');
    if (commissions > 0) review.push('عمولات لم تُرحَّل بعد — تُعتمد وتُدرج في المسير الأخير أو التكميلي');
    if (overtimeOpen) review.push('عمل إضافي لم يُرحَّل');
    if (leaveLeft.length) review.push('رصيد إجازات متبقٍ — بدل الإجازة يحتاج قاعدة أو قراراً معتمداً');
    if (g.issue) review.push(g.issue);
    return {
        end_date: endDate, category, service_years: g.years != null ? Number(g.years.toFixed(2)) : null,
        last_payroll: lastRun || null, advances, assets, claims_owed_to_employee: claims, commissions_unposted: commissions,
        violations_outstanding: owed.outstanding, overtime_open: overtimeOpen, leave_left: leaveLeft,
        gratuity: { amount: g.amount_bz == null ? null : omr(g.amount_bz), days: g.days ?? null, wage: g.wage_bz != null ? omr(g.wage_bz) : null, rule_id: g.rule_id ?? null },
        review
    };
}

const settlementView = (db, s) => ({ ...s, status_label: SETTLEMENT_STATES[s.status], reason_label: EOS_REASONS[s.reason] || s.reason, category_label: EOS_CATEGORIES[s.category],
    snapshot: parse(s.snapshot_json, {}), snapshot_json: undefined, gratuity: s.gratuity_bz == null ? null : omr(s.gratuity_bz),
    name_ar: (db.prepare('SELECT name_ar FROM hr_employees WHERE id = ?').get(s.employee_id) || {}).name_ar });

function settlements(db) { ensureTables(db); return db.prepare('SELECT * FROM hr_final_settlements ORDER BY id DESC LIMIT 200').all().map((s) => settlementView(db, s)); }
function getSettlement(db, id) {
    ensureTables(db);
    const s = db.prepare('SELECT * FROM hr_final_settlements WHERE id = ?').get(Number(id));
    if (!s) throw err(404, 'التسوية غير موجودة');
    return settlementView(db, s);
}

function prepareSettlement(db, input, actor) {
    ensureTables(db);
    const e = employee(db, input.employee_id);
    if (!isDate(input.end_date)) throw err(400, 'تاريخ انتهاء الخدمة (YYYY-MM-DD)');
    if (e.hire_date && input.end_date < e.hire_date) throw err(400, 'الانتهاء قبل التعيين');
    if (!EOS_REASONS[input.reason]) throw err(400, 'سبب انتهاء الخدمة');
    const category = EOS_CATEGORIES[input.category] && input.category !== 'all' ? input.category : guessCategory(e);
    if (db.prepare("SELECT 1 FROM hr_final_settlements WHERE employee_id = ? AND status != 'cancelled'").get(e.id)) throw err(400, 'توجد تسوية قائمة لهذا الموظف');
    const snap = checklist(db, e, input.end_date, category);
    return Number(db.prepare(`INSERT INTO hr_final_settlements (employee_id, end_date, reason, category, notes, snapshot_json, gratuity_bz, rule_id, disable_login, created_by, created_by_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(e.id, input.end_date, input.reason, category, optText(input.notes, 1000), JSON.stringify(snap),
        snap.gratuity.amount == null ? null : Math.round(snap.gratuity.amount * 1000), snap.gratuity.rule_id, input.disable_login ? 1 : 0, actor.name, actor.id ?? null).lastInsertRowid);
}

function settlementAction(db, id, what, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const s = db.prepare('SELECT * FROM hr_final_settlements WHERE id = ?').get(Number(id));
        if (!s) throw err(404, 'التسوية غير موجودة');
        const e = employee(db, s.employee_id);
        if (what === 'refresh') {
            if (s.status !== 'draft') throw err(400, 'تُحدَّث المسودة فقط');
            const snap = checklist(db, e, s.end_date, s.category);
            db.prepare('UPDATE hr_final_settlements SET snapshot_json = ?, gratuity_bz = ?, rule_id = ? WHERE id = ?')
                .run(JSON.stringify(snap), snap.gratuity.amount == null ? null : Math.round(snap.gratuity.amount * 1000), snap.gratuity.rule_id, s.id);
        } else if (what === 'approve') {
            needManager(actor, 'اعتماد التسوية النهائية');
            if (s.status !== 'draft') throw err(400, 'التسوية ليست مسودة');
            if (accountKey(s.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد التسوية مدير غير الذي أعدّها');
            // The checklist again on the day of approval: what is approved is what the books say now
            const snap = checklist(db, e, s.end_date, s.category);
            db.prepare("UPDATE hr_final_settlements SET status = 'approved', approved_by = ?, approved_at = datetime('now'), snapshot_json = ?, gratuity_bz = ?, rule_id = ? WHERE id = ?")
                .run(actor.name, JSON.stringify(snap), snap.gratuity.amount == null ? null : Math.round(snap.gratuity.amount * 1000), snap.gratuity.rule_id, s.id);
            // The file: terminated on its last day (kept in the history, like src/hr.js update); records are kept
            db.prepare("UPDATE hr_employees SET status = 'terminated', service_end_date = ?, updated_at = datetime('now') WHERE id = ?").run(s.end_date, e.id);
            if (e.status !== 'terminated') db.prepare('INSERT INTO hr_employee_history (employee_id, field, old_value, new_value, effective_date, by_name) VALUES (?, ?, ?, ?, ?, ?)')
                .run(e.id, 'status', e.status, 'terminated', s.end_date, actor.name);
            // A calculated run from that month on still pays the full month: calculated again before anyone approves it
            invalidateRuns(db, s.end_date, '9999-12-31', 'اعتُمدت تسوية نهائية لموظف — أعد الاحتساب', actor.name);
            if (s.disable_login && e.user_id) {
                db.prepare('UPDATE staff_users SET active = 0 WHERE id = ?').run(e.user_id);
                db.prepare('DELETE FROM staff_sessions WHERE user_id = ?').run(e.user_id);
            }
        } else if (what === 'pay') {
            needManager(actor, 'تسجيل الدفع');
            if (s.status !== 'approved') throw err(400, 'يُسجَّل الدفع بعد الاعتماد');
            if (s.gratuity_bz == null) throw err(400, 'لا يوجد مبلغ مكافأة محسوب بقاعدة معتمدة');
            const ref = optText(input.reference, 80);
            if (!ref) throw err(400, 'اكتب مرجع التحويل أو الدفع');
            db.prepare("UPDATE hr_final_settlements SET status = 'paid', paid_on = ?, reference = ? WHERE id = ?").run(isDate(input.paid_on) ? input.paid_on : today(), ref, s.id);
        } else if (what === 'cancel') {
            if (s.status !== 'draft') throw err(400, 'تُلغى المسودة فقط');
            db.prepare("UPDATE hr_final_settlements SET status = 'cancelled' WHERE id = ?").run(s.id);
        } else throw err(400, 'إجراء غير معروف');
        return s.id;
    });
}

/* The final settlement statement, or a service certificate (PDF) */
function settlementPdf(db, id, kind, settings, out) {
    const s = getSettlement(db, id);
    if (s.status === 'draft' || s.status === 'cancelled') throw err(400, 'بعد اعتماد التسوية');
    const e = employee(db, s.employee_id);
    const { pdfDocument, RtlWriter, COLORS } = require('./pdf');
    const doc = pdfDocument({ size: 'A4', margin: 40, info: { Title: `${kind === 'certificate' ? 'Service certificate' : 'Final settlement'} ${e.emp_no}` } });
    doc.pipe(out);
    doc.page.margins.bottom = 0;
    const w = new RtlWriter(doc);
    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;
    doc.rect(0, 0, doc.page.width, 80).fill(COLORS.primary);
    w.line(settings.company_name || '', left, 16, width, { size: 16, bold: true, color: '#ffffff' });
    w.line(kind === 'certificate' ? 'شهادة خدمة' : 'كشف التسوية النهائية', left, 46, width, { size: 12, color: '#ffffff' });
    let y = 104;
    const row = (label, value) => {
        w.line(`${label}:`, right - 160, y, 160, { size: 10.5, bold: true });
        w.line(String(value ?? '—'), left, y, width - 170, { size: 10.5, fit: true });
        y += 21;
    };
    const snap = s.snapshot;
    row('الموظف', `${e.name_ar}${e.name_en ? ` — ${e.name_en}` : ''}`);
    row('الرقم الوظيفي', e.emp_no);
    row('المسمى الوظيفي', e.job_title || '—');
    row('تاريخ التعيين', e.start_date || e.hire_date || '—');
    row('آخر يوم عمل', s.end_date);
    if (kind === 'certificate') {
        y += 12;
        w.paragraph(`تشهد ${settings.company_name || 'الشركة'} بأن الموظف المذكور عمل لديها في الفترة من ${e.start_date || e.hire_date || '—'} إلى ${s.end_date}${e.job_title ? ` بوظيفة ${e.job_title}` : ''}. أُعطيت هذه الشهادة بناءً على طلبه دون أدنى مسؤولية على الشركة.`, left, y, width, { size: 11 });
    } else {
        row('سبب الانتهاء', s.reason_label);
        row('مدة الخدمة', snap.service_years != null ? `${snap.service_years} سنة` : '—');
        row('مكافأة نهاية الخدمة', s.gratuity == null ? 'تحتاج قاعدة معتمدة / مراجعة قانونية' : `${s.gratuity.toFixed(3)} ر.ع (${snap.gratuity.days} يوماً)`);
        row('مطالبات معتمدة للموظف', `${Number(snap.claims_owed_to_employee || 0).toFixed(3)} ر.ع`);
        row('عمولات لم تُرحَّل', `${Number(snap.commissions_unposted || 0).toFixed(3)} ر.ع`);
        row('سلف غير مسددة', `${snap.advances.reduce((t, a) => t + a.outstanding, 0).toFixed(3)} ر.ع`);
        row('مخالفات غير مسوّاة', `${Number(snap.violations_outstanding || 0).toFixed(3)} ر.ع`);
        row('عهد لم تُسترجع', snap.assets.length ? snap.assets.map((a) => a.name).join('، ') : 'لا يوجد');
        row('رصيد الإجازات', snap.leave_left.length ? snap.leave_left.map((b) => `${b.name}: ${b.left}`).join('، ') : '—');
        row('الحالة', `${s.status_label}${s.reference ? ` — ${s.reference}` : ''}`);
        if (snap.review.length) {
            y += 8;
            w.line('ملاحظات تحتاج مراجعة:', left, y, width, { size: 10.5, bold: true });
            y += 20;
            for (const r of snap.review) { w.paragraph(`• ${r}`, left, y, width, { size: 9.5 }); y += 18; }
        }
    }
    y = Math.max(y + 40, 640);
    w.line(`اعتمدها: ${s.approved_by || '—'}`, left, y, width, { size: 10 });
    doc.end();
}

/* What the employee sees of their own: balances, requests, overtime */
function mine(db, employeeId) {
    ensureTables(db);
    const year = Number(today().slice(0, 4));
    return { balances: balances(db, employeeId, year), leaves: leaves(db, { employeeId }), overtime: overtime(db, { employeeId }), types: leaveTypes(db).filter((t) => t.active) };
}

function summary(db) {
    ensureTables(db);
    const n = (sql) => db.prepare(sql).get().n;
    return { leave_requested: n("SELECT COUNT(*) AS n FROM hr_leave_requests WHERE status = 'requested'"), overtime_requested: n("SELECT COUNT(*) AS n FROM hr_overtime WHERE status = 'requested'"),
        settlements_draft: n("SELECT COUNT(*) AS n FROM hr_final_settlements WHERE status = 'draft'"), rest_days_set: settings(db).rest_days.length > 0 };
}

module.exports = {
    WEEKDAYS, LEAVE_STATES, ATTENDANCE_STATES, OT_KINDS, OT_STATES, EOS_CATEGORIES, EOS_REASONS, SETTLEMENT_STATES,
    ensureTables, settings, saveSettings, workingDays, leaveTypes, saveLeaveType, allocate, balances, leaves, requestLeave, leaveAction,
    saveAttendance, importAttendance, attendance, overtimeRules, addOvertimeRule, overtimeRuleAction, overtime, addOvertime, overtimeAction,
    payrollItems, eosRules, addEosRule, eosRuleAction, gratuity, settlements, getSettlement, prepareSettlement, settlementAction, settlementPdf, mine, summary
};
