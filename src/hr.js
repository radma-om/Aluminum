/* =============================================================
   الموارد البشرية — المرحلة 1 (3.75.0): ملف الموظف، العقود، الوثائق والتجديدات.
   الخطة الكاملة والمراحل التالية: docs/hr/2026-12-17-hr-payroll-plan.md
   - The employee is not the account: an employee may be linked to one staff account
     (staff_users), or to none (not every employee signs in). Never deleted: archived
     or ended (a later payroll keeps its history).
   - A job change (department, title, manager, branch, status…) is kept in the history
     with its effective date; the past is never rewritten.
   - Contracts are versions: a new contract is added, an old one is never edited.
   - Bank details: shown in full to managers only (masked to others). A change waits for
     a review by another account before it becomes the one used (payroll, phase 5).
   - Documents (ID, passport, work permit…): number, dates, renewal cost, files. Renewing
     adds a new version linked to the old one. Expiry alerts at the stages of each type
     (90/60/30/7/0 days by default), each stage sent once (failures retried).
   - Every change goes through the admin API, so it is in the activity log (audit.js),
     with the ID and bank numbers masked there.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const today = (nowMs = Date.now()) => new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
const round3 = (n) => Math.round(Number(n) * 1000) / 1000;

const STATUSES = { active: 'فعّال', on_leave: 'في إجازة', suspended: 'موقوف', terminated: 'منتهية الخدمة', archived: 'مؤرشف' };
const CONTRACT_TYPES = { unlimited: 'غير محدد المدة', limited: 'محدد المدة', part_time: 'دوام جزئي', temporary: 'مؤقت', training: 'تدريب' };
const DOC_STATES = { valid: 'سارية', expiring: 'قريبة الانتهاء', expired: 'منتهية', renewing: 'قيد التجديد', renewed: 'مجددة', not_applicable: 'لا تنطبق', no_expiry: 'بلا تاريخ انتهاء' };
const DEFAULT_ALERT_DAYS = [90, 60, 30, 7, 0];
const DEFAULT_DOC_TYPES = ['البطاقة الشخصية / بطاقة المقيم', 'جواز السفر', 'تصريح العمل', 'التأشيرة', 'رخصة القيادة', 'عقد العمل', 'شهادة مهنية'];
// Fields whose change is a step in the employee's service (kept with its effective date)
const TRACKED = { department: 'القسم', job_title: 'المسمى الوظيفي', manager_employee_id: 'المدير المباشر', branch: 'الفرع',
    work_location: 'موقع العمل', cost_center: 'مركز التكلفة', status: 'الحالة', user_id: 'حساب الدخول' };
const MAX_FILE = 3 * 1024 * 1024;
const FILE_TYPES = { 'application/pdf': [0x25, 0x50, 0x44, 0x46], 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/webp': [0x52, 0x49, 0x46, 0x46] };

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_employees (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            company_id          INTEGER NOT NULL DEFAULT 1,
            emp_no              TEXT NOT NULL,
            name_ar             TEXT NOT NULL,
            name_en             TEXT,
            user_id             INTEGER REFERENCES staff_users(id),
            nationality         TEXT,
            birth_date          TEXT,
            civil_id            TEXT,
            phone               TEXT,
            email               TEXT,
            address             TEXT,
            emergency_contact   TEXT,
            branch              TEXT,
            department          TEXT,
            job_title           TEXT,
            manager_employee_id INTEGER REFERENCES hr_employees(id),
            cost_center         TEXT,
            work_location       TEXT,
            hire_date           TEXT,
            start_date          TEXT,
            status              TEXT NOT NULL DEFAULT 'active',
            bank_name           TEXT,
            bank_holder         TEXT,
            bank_account        TEXT,
            bank_code           TEXT,
            bank_reviewed_by    TEXT,
            bank_reviewed_at    TEXT,
            bank_pending_json   TEXT,
            notes               TEXT,
            created_by          TEXT,
            created_at          TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (company_id, emp_no)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS hr_employees_user ON hr_employees(user_id) WHERE user_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS hr_employee_history (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id    INTEGER NOT NULL REFERENCES hr_employees(id),
            field          TEXT NOT NULL,
            old_value      TEXT,
            new_value      TEXT,
            effective_date TEXT NOT NULL,
            by_name        TEXT,
            at             TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS hr_history_emp ON hr_employee_history(employee_id, id);
        CREATE TABLE IF NOT EXISTS hr_contracts (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id    INTEGER NOT NULL REFERENCES hr_employees(id),
            version        INTEGER NOT NULL,
            contract_type  TEXT NOT NULL,
            start_date     TEXT NOT NULL,
            end_date       TEXT,
            probation_end  TEXT,
            notes          TEXT,
            created_by     TEXT,
            created_at     TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (employee_id, version)
        );
        CREATE TABLE IF NOT EXISTS hr_document_types (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            name             TEXT NOT NULL UNIQUE,
            alert_days_json  TEXT NOT NULL DEFAULT '[90,60,30,7,0]',
            active           INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS hr_documents (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id      INTEGER NOT NULL REFERENCES hr_employees(id),
            type_id          INTEGER NOT NULL REFERENCES hr_document_types(id),
            doc_number       TEXT,
            issuer           TEXT,
            issue_date       TEXT,
            expiry_date      TEXT,
            renewal_cost     REAL,
            verified         INTEGER NOT NULL DEFAULT 0,
            verified_by      TEXT,
            follow_up_user_id INTEGER,
            status           TEXT NOT NULL DEFAULT 'active',
            previous_id      INTEGER REFERENCES hr_documents(id),
            notes            TEXT,
            created_by       TEXT,
            created_at       TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS hr_documents_emp ON hr_documents(employee_id);
        CREATE INDEX IF NOT EXISTS hr_documents_expiry ON hr_documents(status, expiry_date);
        CREATE UNIQUE INDEX IF NOT EXISTS hr_documents_renewal ON hr_documents(previous_id) WHERE previous_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS hr_document_files (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            document_id  INTEGER NOT NULL REFERENCES hr_documents(id),
            name         TEXT NOT NULL,
            mime         TEXT NOT NULL,
            size         INTEGER NOT NULL,
            data         BLOB NOT NULL,
            uploaded_by  TEXT,
            at           TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_document_alerts (
            document_id  INTEGER NOT NULL REFERENCES hr_documents(id),
            stage        INTEGER NOT NULL,
            ok           INTEGER NOT NULL DEFAULT 0,
            attempts     INTEGER NOT NULL DEFAULT 0,
            error        TEXT,
            at           TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (document_id, stage)
        );
    `);
    // The last day of service (phase 5's payroll stops there)
    if (!db.prepare('PRAGMA table_info(hr_employees)').all().some((c) => c.name === 'service_end_date')) db.exec('ALTER TABLE hr_employees ADD COLUMN service_end_date TEXT');
    if (!db.prepare('SELECT 1 FROM hr_document_types LIMIT 1').get()) {
        const put = db.prepare('INSERT OR IGNORE INTO hr_document_types (name) VALUES (?)');
        for (const n of DEFAULT_DOC_TYPES) put.run(n);
    }
}

/* ------------------------------ Validation ------------------------------ */

const optDate = (v, label) => {
    if (v === undefined || v === null || v === '') return null;
    if (!isDate(v)) throw err(400, `${label}: تاريخ غير صالح (YYYY-MM-DD)`);
    return String(v);
};
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));
const cleanPhone = (v) => {
    const s = optText(v, 30);
    if (s && !/^\+?[\d\s-]{6,20}$/.test(s)) throw err(400, 'رقم الهاتف غير صالح');
    return s ? s.replace(/[\s-]/g, '') : null;
};
const cleanEmail = (v) => {
    const s = optText(v, 120);
    if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw err(400, 'البريد الإلكتروني غير صالح');
    return s;
};
const cleanAccount = (v) => {
    const s = optText(v, 40);
    if (s && !/^[A-Za-z0-9 ]{6,40}$/.test(s)) throw err(400, 'رقم الحساب / IBAN: أحرف وأرقام فقط');
    return s ? s.replace(/\s/g, '').toUpperCase() : null;
};
/* «OM61…0017» → «••••0017» for whoever may not see it in full */
const mask = (v) => (v ? `••••${String(v).slice(-4)}` : null);

const PROFILE = {
    name_ar: (v) => { const s = optText(v, 120); if (!s) throw err(400, 'اكتب اسم الموظف بالعربية'); return s; },
    name_en: (v) => optText(v, 120),
    nationality: (v) => optText(v, 60),
    birth_date: (v) => optDate(v, 'تاريخ الميلاد'),
    civil_id: (v) => { const s = optText(v, 30); if (s && !/^[A-Za-z0-9-]{4,30}$/.test(s)) throw err(400, 'رقم البطاقة المدنية غير صالح'); return s; },
    phone: cleanPhone,
    email: cleanEmail,
    address: (v) => optText(v, 300),
    emergency_contact: (v) => optText(v, 200),
    branch: (v) => optText(v, 80),
    department: (v) => optText(v, 80),
    job_title: (v) => optText(v, 80),
    cost_center: (v) => optText(v, 40),
    work_location: (v) => optText(v, 120),
    hire_date: (v) => optDate(v, 'تاريخ التعيين'),
    start_date: (v) => optDate(v, 'تاريخ المباشرة'),
    service_end_date: (v) => optDate(v, 'تاريخ انتهاء الخدمة'),
    notes: (v) => optText(v, 1000)
};

function checkUser(db, userId, selfId = null) {
    if (userId === undefined || userId === null || userId === '') return null;
    const u = db.prepare('SELECT id FROM staff_users WHERE id = ?').get(Number(userId));
    if (!u) throw err(400, 'حساب الدخول غير موجود');
    const other = db.prepare('SELECT id, name_ar FROM hr_employees WHERE user_id = ? AND id != ?').get(u.id, selfId || 0);
    if (other) throw err(400, `هذا الحساب مرتبط بالموظف ${other.name_ar}`);
    return u.id;
}
function checkManager(db, managerId, selfId = null) {
    if (managerId === undefined || managerId === null || managerId === '') return null;
    const m = db.prepare('SELECT id FROM hr_employees WHERE id = ?').get(Number(managerId));
    if (!m) throw err(400, 'المدير المباشر غير موجود');
    if (selfId && m.id === Number(selfId)) throw err(400, 'لا يكون الموظف مديراً لنفسه');
    return m.id;
}

/* ------------------------------ Employees ------------------------------ */

function nextEmpNo(db) {
    const rows = db.prepare("SELECT emp_no FROM hr_employees WHERE emp_no GLOB 'E-[0-9]*'").all();
    const max = rows.reduce((m, r) => Math.max(m, Number(r.emp_no.slice(2)) || 0), 0);
    return `E-${String(max + 1).padStart(4, '0')}`;
}

/* An employee as an account sees it: the bank account in full only for managers */
function view(db, e, { full = false } = {}) {
    if (!e) return null;
    const mgr = e.manager_employee_id ? db.prepare('SELECT id, name_ar FROM hr_employees WHERE id = ?').get(e.manager_employee_id) : null;
    const user = e.user_id ? db.prepare('SELECT id, username, display_name, role FROM staff_users WHERE id = ?').get(e.user_id) : null;
    const pending = e.bank_pending_json ? JSON.parse(e.bank_pending_json) : null;
    const { bank_pending_json, ...rest } = e;
    return {
        ...rest,
        status_label: STATUSES[e.status] || e.status,
        manager: mgr, user,
        bank_account: full ? e.bank_account : mask(e.bank_account),
        bank_masked: !full,
        bank_pending: pending ? { ...pending, bank_account: full ? pending.bank_account : mask(pending.bank_account) } : null
    };
}

function list(db, { q = '', status = '', department = '' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (status) { where.push('e.status = ?'); args.push(String(status)); } else where.push("e.status != 'archived'");
    if (department) { where.push('e.department = ?'); args.push(String(department)); }
    if (q) {
        where.push('(e.name_ar LIKE ? OR e.name_en LIKE ? OR e.emp_no LIKE ? OR e.phone LIKE ? OR e.job_title LIKE ?)');
        const like = `%${String(q).trim().slice(0, 60)}%`;
        args.push(like, like, like, like, like);
    }
    const rows = db.prepare(`SELECT e.id, e.emp_no, e.name_ar, e.name_en, e.department, e.job_title, e.branch, e.status, e.phone, e.hire_date, e.user_id,
            (SELECT COUNT(*) FROM hr_documents d WHERE d.employee_id = e.id AND d.status = 'active' AND d.expiry_date IS NOT NULL AND d.expiry_date < ?) AS docs_expired
        FROM hr_employees e WHERE ${where.join(' AND ')} ORDER BY e.name_ar LIMIT 1000`).all(today(), ...args);
    const departments = db.prepare("SELECT DISTINCT department FROM hr_employees WHERE department IS NOT NULL AND department != '' ORDER BY department").all().map((r) => r.department);
    return { employees: rows.map((r) => ({ ...r, status_label: STATUSES[r.status] || r.status })), departments, statuses: STATUSES };
}

function get(db, id, opts) {
    ensureTables(db);
    return view(db, db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(id)), opts);
}

function create(db, input, actor) {
    ensureTables(db);
    const row = {};
    for (const [k, fn] of Object.entries(PROFILE)) row[k] = fn(input[k]);
    row.emp_no = optText(input.emp_no, 20) || nextEmpNo(db);
    if (!/^[A-Za-z0-9-]{1,20}$/.test(row.emp_no)) throw err(400, 'الرقم الوظيفي: أحرف وأرقام فقط');
    if (db.prepare('SELECT 1 FROM hr_employees WHERE company_id = 1 AND emp_no = ?').get(row.emp_no)) throw err(400, `الرقم الوظيفي ${row.emp_no} مستخدم`);
    row.status = input.status && STATUSES[input.status] ? input.status : 'active';
    return tx(db, () => {
        row.user_id = checkUser(db, input.user_id);
        row.manager_employee_id = checkManager(db, input.manager_employee_id);
        const cols = Object.keys(row);
        const r = db.prepare(`INSERT INTO hr_employees (${cols.join(', ')}, created_by) VALUES (${cols.map(() => '?').join(', ')}, ?)`)
            .run(...cols.map((c) => row[c]), actor.name);
        const id = Number(r.lastInsertRowid);
        // The bank details given at creation also wait for a review by someone else
        if (['bank_name', 'bank_holder', 'bank_account', 'bank_code'].some((k) => input[k])) requestBank(db, id, input, actor, { inTx: true });
        return id;
    });
}

function update(db, id, input, actor) {
    ensureTables(db);
    const before = db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(id));
    if (!before) throw err(404, 'الموظف غير موجود');
    const set = {};
    for (const [k, fn] of Object.entries(PROFILE)) if (Object.prototype.hasOwnProperty.call(input, k)) set[k] = fn(input[k]);
    if (Object.prototype.hasOwnProperty.call(input, 'emp_no')) {
        const no = optText(input.emp_no, 20);
        if (!no || !/^[A-Za-z0-9-]{1,20}$/.test(no)) throw err(400, 'الرقم الوظيفي: أحرف وأرقام فقط');
        if (db.prepare('SELECT 1 FROM hr_employees WHERE company_id = ? AND emp_no = ? AND id != ?').get(before.company_id, no, before.id)) throw err(400, `الرقم الوظيفي ${no} مستخدم`);
        set.emp_no = no;
    }
    if (Object.prototype.hasOwnProperty.call(input, 'status')) {
        if (!STATUSES[input.status]) throw err(400, 'حالة الموظف غير معروفة');
        set.status = input.status;
    }
    const effective = optDate(input.effective_date, 'تاريخ السريان') || today();
    // A termination keeps its effective date as the last day of service, unless one is given
    if (set.status === 'terminated' && before.status !== 'terminated' && !set.service_end_date && !before.service_end_date) set.service_end_date = effective;
    return tx(db, () => {
        if (Object.prototype.hasOwnProperty.call(input, 'user_id')) set.user_id = checkUser(db, input.user_id, before.id);
        if (Object.prototype.hasOwnProperty.call(input, 'manager_employee_id')) set.manager_employee_id = checkManager(db, input.manager_employee_id, before.id);
        const cols = Object.keys(set).filter((k) => String(set[k] ?? '') !== String(before[k] ?? ''));
        if (!cols.length) return before.id;
        // The days of service changed: a calculated (not yet approved) payroll run is calculated again before approval (phase 5)
        if (cols.some((c) => ['hire_date', 'start_date', 'service_end_date', 'status', 'user_id'].includes(c))) {
            require('./hr-payroll').invalidate(db, { reason: `تغيّرت بيانات خدمة موظف (${cols.filter((c) => ['hire_date', 'start_date', 'service_end_date', 'status', 'user_id'].includes(c)).join('، ')}) — أعد الاحتساب`, by: actor.name });
        }
        db.prepare(`UPDATE hr_employees SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
            .run(...cols.map((c) => set[c]), before.id);
        const hist = db.prepare('INSERT INTO hr_employee_history (employee_id, field, old_value, new_value, effective_date, by_name) VALUES (?, ?, ?, ?, ?, ?)');
        for (const c of cols.filter((x) => TRACKED[x])) hist.run(before.id, c, before[c] == null ? null : String(before[c]), set[c] == null ? null : String(set[c]), effective, actor.name);
        return before.id;
    });
}

/* A change of bank details is a request: it becomes the account used only once another account reviews it */
function requestBank(db, id, input, actor, { inTx = false } = {}) {
    const run = () => {
        const e = db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(id));
        if (!e) throw err(404, 'الموظف غير موجود');
        const pending = {
            bank_name: optText(input.bank_name, 80), bank_holder: optText(input.bank_holder, 120),
            bank_account: cleanAccount(input.bank_account), bank_code: optText(input.bank_code, 20),
            requested_by: actor.name, requested_by_id: actor.id ?? null, requested_at: new Date().toISOString()
        };
        if (!pending.bank_account) throw err(400, 'اكتب رقم الحساب أو IBAN');
        db.prepare("UPDATE hr_employees SET bank_pending_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(pending), e.id);
        return e.id;
    };
    return inTx ? run() : tx(db, run);
}

function reviewBank(db, id, approve, actor) {
    return tx(db, () => {
        const e = db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(id));
        if (!e) throw err(404, 'الموظف غير موجود');
        if (!e.bank_pending_json) throw err(400, 'لا يوجد تغيير بنكي بانتظار المراجعة');
        const p = JSON.parse(e.bank_pending_json);
        // By the account, never its display name (the general manager, without an account id, is one identity)
        const key = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);
        const same = key(p.requested_by_id) === key(actor.id);
        if (same) throw err(403, 'يراجع التغيير البنكي حساب آخر غير الذي طلبه');
        if (approve) {
            db.prepare(`UPDATE hr_employees SET bank_name = ?, bank_holder = ?, bank_account = ?, bank_code = ?, bank_reviewed_by = ?, bank_reviewed_at = datetime('now'),
                bank_pending_json = NULL, updated_at = datetime('now') WHERE id = ?`).run(p.bank_name, p.bank_holder, p.bank_account, p.bank_code, actor.name, e.id);
            db.prepare('INSERT INTO hr_employee_history (employee_id, field, old_value, new_value, effective_date, by_name) VALUES (?, ?, ?, ?, ?, ?)')
                .run(e.id, 'bank_account', mask(e.bank_account), mask(p.bank_account), today(), `${actor.name} (طلب ${p.requested_by})`);
            // HR-F05: an unapproved run holds the old account — reviewed again before approval
            require('./hr-payroll').invalidate(db, { employeeIds: [e.id], reason: 'اعتُمد حساب بنكي جديد للموظف — أعد الاحتساب لاستخدام الحساب المعتمد', by: actor.name });
        } else {
            db.prepare("UPDATE hr_employees SET bank_pending_json = NULL, updated_at = datetime('now') WHERE id = ?").run(e.id);
        }
        return e.id;
    });
}

function history(db, id) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_employee_history WHERE employee_id = ? ORDER BY id DESC LIMIT 200').all(Number(id))
        .map((h) => ({ ...h, field_label: TRACKED[h.field] || (h.field === 'bank_account' ? 'الحساب البنكي' : h.field),
            old_label: h.field === 'status' ? STATUSES[h.old_value] || h.old_value : h.old_value,
            new_label: h.field === 'status' ? STATUSES[h.new_value] || h.new_value : h.new_value }));
}

/* ------------------------------ Contracts ------------------------------ */

function contracts(db, employeeId) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_contracts WHERE employee_id = ? ORDER BY version DESC').all(Number(employeeId))
        .map((c) => ({ ...c, type_label: CONTRACT_TYPES[c.contract_type] || c.contract_type }));
}

function addContract(db, employeeId, input, actor) {
    ensureTables(db);
    if (!db.prepare('SELECT 1 FROM hr_employees WHERE id = ?').get(Number(employeeId))) throw err(404, 'الموظف غير موجود');
    if (!CONTRACT_TYPES[input.contract_type]) throw err(400, 'اختر نوع العقد');
    const start = optDate(input.start_date, 'بداية العقد');
    if (!start) throw err(400, 'اكتب تاريخ بداية العقد');
    const end = optDate(input.end_date, 'نهاية العقد');
    const probation = optDate(input.probation_end, 'نهاية التجربة');
    if (end && end < start) throw err(400, 'نهاية العقد قبل بدايته');
    if (probation && probation < start) throw err(400, 'نهاية التجربة قبل بداية العقد');
    if (input.contract_type === 'limited' && !end) throw err(400, 'العقد محدد المدة يحتاج تاريخ نهاية');
    return tx(db, () => {
        const last = db.prepare('SELECT MAX(version) AS v, MAX(start_date) AS s FROM hr_contracts WHERE employee_id = ?').get(Number(employeeId));
        // A new version starts after the last one: the past contract is never rewritten
        if (last.s && start < last.s) throw err(400, `العقد الجديد يبدأ قبل العقد السابق (${last.s}) — لا يُعدَّل الماضي`);
        const r = db.prepare(`INSERT INTO hr_contracts (employee_id, version, contract_type, start_date, end_date, probation_end, notes, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(Number(employeeId), (last.v || 0) + 1, input.contract_type, start, end, probation, optText(input.notes, 1000), actor.name);
        return Number(r.lastInsertRowid);
    });
}

/* ------------------------------ Documents ------------------------------ */

function types(db) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_document_types ORDER BY active DESC, id').all()
        .map((t) => ({ ...t, alert_days: JSON.parse(t.alert_days_json), active: Boolean(t.active) }));
}

function cleanAlertDays(v) {
    const list = (Array.isArray(v) ? v : String(v ?? '').split(/[,،\s]+/)).filter((x) => String(x).trim() !== '').map(Number);
    if (!list.length) return DEFAULT_ALERT_DAYS;
    if (list.some((n) => !Number.isInteger(n) || n < 0 || n > 365)) throw err(400, 'أيام التنبيه أعداد من 0 إلى 365');
    return [...new Set(list)].sort((a, b) => b - a).slice(0, 8);
}

function saveType(db, id, input) {
    ensureTables(db);
    const name = optText(input.name, 80);
    if (!name) throw err(400, 'اكتب اسم نوع الوثيقة');
    const days = JSON.stringify(cleanAlertDays(input.alert_days));
    const active = input.active === false ? 0 : 1;
    const dup = db.prepare('SELECT id FROM hr_document_types WHERE name = ? AND id != ?').get(name, Number(id) || 0);
    if (dup) throw err(400, 'هذا النوع موجود');
    if (id) {
        if (!db.prepare('SELECT 1 FROM hr_document_types WHERE id = ?').get(Number(id))) throw err(404, 'النوع غير موجود');
        db.prepare('UPDATE hr_document_types SET name = ?, alert_days_json = ?, active = ? WHERE id = ?').run(name, days, active, Number(id));
        return Number(id);
    }
    return Number(db.prepare('INSERT INTO hr_document_types (name, alert_days_json, active) VALUES (?, ?, ?)').run(name, days, active).lastInsertRowid);
}

/* The state shown: from the dates (valid / expiring within the type's first alert / expired), or as recorded */
function docState(d, alertDays, now = today()) {
    if (d.status === 'renewed') return 'renewed';
    if (d.status === 'renewing') return 'renewing';
    if (d.status === 'not_applicable') return 'not_applicable';
    if (!d.expiry_date) return 'no_expiry';
    const left = daysBetween(now, d.expiry_date);
    if (left < 0) return 'expired';
    return left <= Math.max(...alertDays, 0) ? 'expiring' : 'valid';
}

function docView(db, d, { now = today(), full = true } = {}) {
    const t = db.prepare('SELECT * FROM hr_document_types WHERE id = ?').get(d.type_id);
    const alertDays = t ? JSON.parse(t.alert_days_json) : DEFAULT_ALERT_DAYS;
    const state = docState(d, alertDays, now);
    const files = db.prepare('SELECT id, name, mime, size, uploaded_by, at FROM hr_document_files WHERE document_id = ? ORDER BY id').all(d.id);
    return {
        ...d, doc_number: full ? d.doc_number : mask(d.doc_number), verified: Boolean(d.verified),
        type_name: t ? t.name : '', state, state_label: DOC_STATES[state],
        days_left: d.expiry_date ? daysBetween(now, d.expiry_date) : null, files
    };
}

const DOC_FIELDS = (input) => ({
    doc_number: (() => { const s = optText(input.doc_number, 40); if (s && !/^[A-Za-z0-9/ -]{1,40}$/.test(s)) throw err(400, 'رقم الوثيقة غير صالح'); return s; })(),
    issuer: optText(input.issuer, 120),
    issue_date: optDate(input.issue_date, 'تاريخ الإصدار'),
    expiry_date: optDate(input.expiry_date, 'تاريخ الانتهاء'),
    renewal_cost: (() => {
        if (input.renewal_cost === undefined || input.renewal_cost === null || input.renewal_cost === '') return null;
        const n = Number(input.renewal_cost);
        if (!Number.isFinite(n) || n < 0 || n > 100000) throw err(400, 'تكلفة التجديد غير صالحة');
        return round3(n);
    })(),
    notes: optText(input.notes, 1000)
});

function documents(db, employeeId, opts) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_documents WHERE employee_id = ? ORDER BY (status = \'renewed\'), type_id, id DESC').all(Number(employeeId)).map((d) => docView(db, d, opts));
}

function addDocument(db, employeeId, input, actor) {
    ensureTables(db);
    if (!db.prepare('SELECT 1 FROM hr_employees WHERE id = ?').get(Number(employeeId))) throw err(404, 'الموظف غير موجود');
    const type = db.prepare('SELECT * FROM hr_document_types WHERE id = ? AND active = 1').get(Number(input.type_id));
    if (!type) throw err(400, 'اختر نوع الوثيقة');
    const f = DOC_FIELDS(input);
    if (f.issue_date && f.expiry_date && f.expiry_date < f.issue_date) throw err(400, 'تاريخ الانتهاء قبل الإصدار');
    const status = input.status === 'not_applicable' ? 'not_applicable' : 'active';
    const follow = input.follow_up_user_id ? db.prepare('SELECT id FROM staff_users WHERE id = ?').get(Number(input.follow_up_user_id)) : null;
    const r = db.prepare(`INSERT INTO hr_documents (employee_id, type_id, doc_number, issuer, issue_date, expiry_date, renewal_cost, follow_up_user_id, status, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(Number(employeeId), type.id, f.doc_number, f.issuer, f.issue_date, f.expiry_date, f.renewal_cost, follow ? follow.id : null, status, f.notes, actor.name);
    return Number(r.lastInsertRowid);
}

function getDocument(db, id) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_documents WHERE id = ?').get(Number(id)) || null;
}

/* Details that are not the dates of the version (verification, follow-up, notes, «قيد التجديد») */
function updateDocument(db, id, input, actor) {
    const d = getDocument(db, id);
    if (!d) throw err(404, 'الوثيقة غير موجودة');
    if (d.status === 'renewed') throw err(400, 'وثيقة مجددة — عدّل الإصدار الجديد');
    const set = {};
    if (Object.prototype.hasOwnProperty.call(input, 'verified')) { set.verified = input.verified ? 1 : 0; set.verified_by = input.verified ? actor.name : null; }
    if (Object.prototype.hasOwnProperty.call(input, 'status')) {
        if (!['active', 'renewing', 'not_applicable'].includes(input.status)) throw err(400, 'حالة الوثيقة غير معروفة');
        set.status = input.status;
    }
    if (Object.prototype.hasOwnProperty.call(input, 'follow_up_user_id')) {
        const u = input.follow_up_user_id ? db.prepare('SELECT id FROM staff_users WHERE id = ?').get(Number(input.follow_up_user_id)) : null;
        if (input.follow_up_user_id && !u) throw err(400, 'المسؤول عن المتابعة غير موجود');
        set.follow_up_user_id = u ? u.id : null;
    }
    // Before any alert went out, a typing mistake in the version itself may still be corrected
    const sent = db.prepare('SELECT 1 FROM hr_document_alerts WHERE document_id = ? AND ok = 1').get(d.id);
    const f = DOC_FIELDS({ ...d, ...input });
    for (const k of ['doc_number', 'issuer', 'issue_date', 'expiry_date', 'renewal_cost', 'notes']) {
        if (!Object.prototype.hasOwnProperty.call(input, k)) continue;
        if (sent && ['expiry_date', 'issue_date'].includes(k) && f[k] !== d[k]) throw err(400, 'أُرسلت تنبيهات لهذه الوثيقة — لتغيير تواريخها استخدم «تجديد»');
        set[k] = f[k];
    }
    if (f.issue_date && f.expiry_date && f.expiry_date < f.issue_date) throw err(400, 'تاريخ الانتهاء قبل الإصدار');
    const cols = Object.keys(set);
    if (cols.length) db.prepare(`UPDATE hr_documents SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => set[c]), d.id);
    return d.id;
}

/* Renewal: a new version linked to the old one (kept as «مجددة») */
function renewDocument(db, id, input, actor) {
    return tx(db, () => {
        const d = getDocument(db, id);
        if (!d) throw err(404, 'الوثيقة غير موجودة');
        if (d.status === 'renewed') throw err(400, 'جُدّدت هذه الوثيقة من قبل');
        const f = DOC_FIELDS({ doc_number: d.doc_number, issuer: d.issuer, ...input });
        if (!f.expiry_date) throw err(400, 'اكتب تاريخ الانتهاء الجديد');
        if (d.expiry_date && f.expiry_date <= d.expiry_date) throw err(400, `تاريخ الانتهاء الجديد يجب أن يكون بعد ${d.expiry_date}`);
        if (f.issue_date && f.expiry_date < f.issue_date) throw err(400, 'تاريخ الانتهاء قبل الإصدار');
        const r = db.prepare(`INSERT INTO hr_documents (employee_id, type_id, doc_number, issuer, issue_date, expiry_date, renewal_cost, follow_up_user_id, status, previous_id, notes, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`).run(d.employee_id, d.type_id, f.doc_number, f.issuer, f.issue_date, f.expiry_date, f.renewal_cost,
            d.follow_up_user_id, d.id, f.notes, actor.name);
        db.prepare("UPDATE hr_documents SET status = 'renewed' WHERE id = ?").run(d.id);
        return Number(r.lastInsertRowid);
    });
}

function addFile(db, documentId, { name, mime, data }, actor) {
    const d = getDocument(db, documentId);
    if (!d) throw err(404, 'الوثيقة غير موجودة');
    const magic = FILE_TYPES[mime];
    if (!magic) throw err(400, 'الملف يجب أن يكون PDF أو صورة (JPEG / PNG / WebP)');
    if (!data || !data.length) throw err(400, 'الملف فارغ');
    if (data.length > MAX_FILE) throw err(400, 'الملف أكبر من 3 ميجابايت');
    // The content must be what the type says (not a renamed file)
    if (!magic.every((b, i) => data[i] === b)) throw err(400, 'محتوى الملف لا يطابق نوعه');
    if (db.prepare('SELECT COUNT(*) AS n FROM hr_document_files WHERE document_id = ?').get(d.id).n >= 10) throw err(400, '10 ملفات كحد أقصى لكل وثيقة');
    const r = db.prepare('INSERT INTO hr_document_files (document_id, name, mime, size, data, uploaded_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(d.id, clip(name, 120).replace(/[\\/:*?"<>|\r\n]/g, '_') || 'file', mime, data.length, data, actor.name);
    return Number(r.lastInsertRowid);
}

const file = (db, documentId, fileId) => db.prepare('SELECT * FROM hr_document_files WHERE id = ? AND document_id = ?').get(Number(fileId), Number(documentId)) || null;

/* «الوثائق التي تحتاج إجراءً»: expired, expiring within the type's first alert, or being renewed */
function attention(db, { typeId = null, state = '', now = today() } = {}) {
    ensureTables(db);
    const rows = db.prepare(`SELECT d.*, e.name_ar AS employee_name, e.emp_no, e.department, e.branch FROM hr_documents d JOIN hr_employees e ON e.id = d.employee_id
        WHERE d.status IN ('active', 'renewing') AND e.status NOT IN ('terminated', 'archived') ${typeId ? 'AND d.type_id = ?' : ''} ORDER BY d.expiry_date IS NULL, d.expiry_date`)
        .all(...(typeId ? [Number(typeId)] : []));
    return rows.map((d) => ({ ...docView(db, d, { now, full: false }), employee_name: d.employee_name, emp_no: d.emp_no, department: d.department, branch: d.branch }))
        .filter((d) => ['expired', 'expiring', 'renewing'].includes(d.state) && (!state || d.state === state));
}

/* ------------------------------ Expiry alerts ------------------------------ */

/* The stage due now for a document: the smallest alert day ≥ the days left (one alert, not every past stage at once) */
function dueStage(daysLeft, alertDays) {
    const stages = [...alertDays].sort((a, b) => a - b);
    if (daysLeft < 0) return stages.includes(0) ? 0 : null;
    return stages.find((s) => daysLeft <= s) ?? null;
}

/* Run daily: one alert per document and stage; a failed send is retried (3 attempts) */
async function sendAlerts(db, sendFn, { now = today() } = {}) {
    ensureTables(db);
    const docs = db.prepare(`SELECT d.*, e.name_ar AS employee_name, t.name AS type_name, t.alert_days_json FROM hr_documents d
        JOIN hr_employees e ON e.id = d.employee_id JOIN hr_document_types t ON t.id = d.type_id
        WHERE d.status = 'active' AND d.expiry_date IS NOT NULL AND e.status NOT IN ('terminated', 'archived')`).all();
    const out = { sent: 0, failed: 0 };
    for (const d of docs) {
        const left = daysBetween(now, d.expiry_date);
        const stage = dueStage(left, JSON.parse(d.alert_days_json));
        if (stage === null) continue;
        const done = db.prepare('SELECT ok, attempts FROM hr_document_alerts WHERE document_id = ? AND stage = ?').get(d.id, stage);
        if (done && (done.ok || done.attempts >= 3)) continue;
        // Stages already passed (the document was added late) are not sent afterwards
        db.prepare(`INSERT OR IGNORE INTO hr_document_alerts (document_id, stage, ok, attempts, error) SELECT ?, value, 1, 0, 'تجاوزها الوقت' FROM json_each(?) WHERE value > ?`)
            .run(d.id, d.alert_days_json, stage);
        const text = left < 0 ? `انتهت منذ ${-left} يوماً` : left === 0 ? 'تنتهي اليوم' : `تنتهي خلال ${left} يوماً (${d.expiry_date})`;
        // No ID or document number in the message: the name of the document and the employee only
        const message = { title: `📄 ${d.type_name} — ${d.employee_name}`, body: text, url: '/admin#tab=hr', tag: `hr-doc-${d.id}-${stage}`, follow_up_user_id: d.follow_up_user_id };
        let ok = false;
        let error = null;
        try { await sendFn(message); ok = true; } catch (e) { error = clip(e.message, 200); }
        db.prepare(`INSERT INTO hr_document_alerts (document_id, stage, ok, attempts, error, at) VALUES (?, ?, ?, 1, ?, datetime('now'))
            ON CONFLICT(document_id, stage) DO UPDATE SET ok = excluded.ok, attempts = attempts + 1, error = excluded.error, at = excluded.at`).run(d.id, stage, ok ? 1 : 0, error);
        if (ok) out.sent++; else out.failed++;
    }
    return out;
}

function schedule(db, sendFn) {
    const run = () => {
        const key = today();
        const last = (db.prepare("SELECT last_key FROM scheduled_runs WHERE name = 'hr_doc_alerts'").get() || {}).last_key;
        if (last === key) return;
        db.prepare(`INSERT INTO scheduled_runs (name, last_key, at) VALUES ('hr_doc_alerts', ?, datetime('now'))
            ON CONFLICT(name) DO UPDATE SET last_key = excluded.last_key, at = excluded.at`).run(key);
        sendAlerts(db, sendFn).catch((e) => console.error('[hr-alerts]', e.message));
    };
    setTimeout(run, 120_000).unref();
    setInterval(run, 60 * 60_000).unref();
}

/* ------------------------------ The employee's own file ------------------------------ */

function mine(db, userId) {
    ensureTables(db);
    const e = userId ? db.prepare('SELECT * FROM hr_employees WHERE user_id = ?').get(Number(userId)) : null;
    if (!e) return null;
    const v = view(db, e, { full: false });
    // The employee's own record, without what the office keeps about them
    const { notes, bank_reviewed_by, created_by, cost_center, ...own } = v;
    return { employee: own, contracts: contracts(db, e.id), documents: documents(db, e.id, { full: false }).filter((d) => d.status !== 'renewed') };
}

/* Counts for the HR page header */
function summary(db, now = today()) {
    ensureTables(db);
    const byStatus = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM hr_employees GROUP BY status').all().map((r) => [r.status, r.n]));
    const att = attention(db, { now });
    return {
        active: byStatus.active || 0, on_leave: byStatus.on_leave || 0, total: Object.values(byStatus).reduce((a, b) => a + b, 0) - (byStatus.archived || 0),
        docs_expired: att.filter((d) => d.state === 'expired').length, docs_expiring: att.filter((d) => d.state === 'expiring').length,
        bank_pending: db.prepare('SELECT COUNT(*) AS n FROM hr_employees WHERE bank_pending_json IS NOT NULL').get().n
    };
}

module.exports = {
    STATUSES, CONTRACT_TYPES, DOC_STATES, DEFAULT_ALERT_DAYS, ensureTables, list, get, create, update, requestBank, reviewBank, history,
    contracts, addContract, types, saveType, documents, addDocument, getDocument, updateDocument, renewDocument, addFile, file, attention,
    dueStage, sendAlerts, schedule, mine, summary, mask, docState
};
