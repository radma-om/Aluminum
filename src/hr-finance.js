/* =============================================================
   الموارد البشرية — المرحلة 2 (3.76.0): المصروفات والمطالبات، السلف وأقساطها وسدادها،
   كشف حساب الموظف (مع «العهدة» القائمة)، والعهد والأصول. الخطة: docs/hr/2026-12-17-hr-payroll-plan.md
   - Money is kept in whole baisa (INTEGER): no floating point in the books. The API speaks OMR (3 decimals).
   - Kept apart, never one vague balance:
       company expense (مصروف شركة)  → a cost of the company, never a debt on the employee;
       claim (مطالبة تعويض)          → owed TO the employee until it is paid;
       advance (سلفة)                → owed BY the employee; its balance comes only from the recorded
                                       repayments (never a field typed by hand), with no interest;
       petty cash (العهدة)           → the existing book (src/wallets.js) of the employee's account, shown,
                                       not copied: it is settled with receipts and returns there.
   - Approving is done by a manager other than the account that asked. A repayment is reversed (with the
     reason), never deleted. Nothing is taken from a salary here: deducting an instalment from payroll comes
     with the payroll (phase 5), after it is approved.
   - Assets (العهد العينية): one holder at a time — an asset is never handed to two people for overlapping
     periods (a unique index on the open assignment). A transfer is a return and a handover in one step.
     Damaged / lost opens a review; nothing is taken from the employee automatically.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const today = (nowMs = Date.now()) => new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));

/* OMR (up to 3 decimals) → whole baisa; refuses more decimals, negatives and absurd amounts */
function toBz(v, label = 'المبلغ', { allowZero = false } = {}) {
    const s = String(v ?? '').trim();
    if (!/^\d{1,7}(\.\d{1,3})?$/.test(s)) throw err(400, `${label}: اكتب مبلغاً صحيحاً بثلاث منازل عشرية على الأكثر`);
    const [whole, frac = ''] = s.split('.');
    const bz = Number(whole) * 1000 + Number(frac.padEnd(3, '0'));
    if (!allowZero && bz <= 0) throw err(400, `${label}: يجب أن يكون أكبر من صفر`);
    if (bz > 100_000_000) throw err(400, `${label}: كبير جداً`);
    return bz;
}
const omr = (bz) => Number((Number(bz || 0) / 1000).toFixed(3));
const fmt = (bz) => (Number(bz || 0) / 1000).toFixed(3);

const EXPENSE_KINDS = { company: 'مصروف تتحمله الشركة', claim: 'مطالبة تعويض للموظف' };
const EXPENSE_STATES = { submitted: 'بانتظار الاعتماد', approved: 'معتمد', paid: 'مدفوع', rejected: 'مرفوض', cancelled: 'ملغى' };
const DEFAULT_CATEGORIES = ['تصاريح وتجديد وثائق', 'فحص طبي', 'نقل ووقود', 'سفر', 'إقامة', 'تدريب', 'مواد عمل', 'وجبات عمل', 'مشتريات عاجلة', 'أخرى'];
const PAY_METHODS = { cash: 'نقداً', bank: 'تحويل بنكي', cheque: 'شيك', other: 'أخرى' };
const ADVANCE_STATES = { requested: 'بانتظار الاعتماد', approved: 'معتمدة — لم تُصرف', disbursed: 'مصروفة', settled: 'مسددة', rejected: 'مرفوضة', cancelled: 'ملغاة' };
const ASSET_STATES = { available: 'متاح', assigned: 'مسلّم', maintenance: 'قيد الصيانة', damaged: 'تالف — قيد المراجعة', lost: 'مفقود — قيد المراجعة', retired: 'مستبعد' };
const ASSET_CATEGORIES = ['أدوات تركيب وصيانة', 'عدد كهربائية', 'مركبة', 'هاتف', 'حاسب', 'معدات سلامة', 'مفاتيح', 'أخرى'];

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    require('./hr').ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_expenses (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            kind          TEXT NOT NULL CHECK (kind IN ('company', 'claim')),
            category      TEXT NOT NULL,
            expense_date  TEXT NOT NULL,
            amount_bz     INTEGER NOT NULL CHECK (amount_bz > 0),
            currency      TEXT NOT NULL DEFAULT 'OMR',
            reason        TEXT NOT NULL,
            project       TEXT,
            cost_center   TEXT,
            document_id   INTEGER REFERENCES hr_documents(id),
            status        TEXT NOT NULL DEFAULT 'submitted',
            requested_by  TEXT, requested_by_id INTEGER,
            reviewed_by   TEXT, reviewed_at TEXT, review_note TEXT,
            pay_method    TEXT, pay_ref TEXT, paid_on TEXT, paid_by TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS hr_expenses_emp ON hr_expenses(employee_id, expense_date);
        -- A document's renewal cost becomes one expense, never two
        CREATE UNIQUE INDEX IF NOT EXISTS hr_expenses_doc ON hr_expenses(document_id) WHERE document_id IS NOT NULL AND status NOT IN ('rejected', 'cancelled');
        CREATE TABLE IF NOT EXISTS hr_advances (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            amount_bz     INTEGER NOT NULL CHECK (amount_bz > 0),
            installments  INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 60),
            first_month   TEXT NOT NULL,
            agreement     TEXT NOT NULL,
            status        TEXT NOT NULL DEFAULT 'requested',
            requested_by  TEXT, requested_by_id INTEGER,
            approved_by   TEXT, approved_at TEXT,
            disbursed_on  TEXT, disbursed_by TEXT, disburse_method TEXT, disburse_ref TEXT,
            closed_note   TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_advance_installments (
            advance_id    INTEGER NOT NULL REFERENCES hr_advances(id),
            seq           INTEGER NOT NULL,
            due_month     TEXT NOT NULL,
            amount_bz     INTEGER NOT NULL,
            PRIMARY KEY (advance_id, seq)
        );
        CREATE TABLE IF NOT EXISTS hr_advance_repayments (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            advance_id    INTEGER NOT NULL REFERENCES hr_advances(id),
            amount_bz     INTEGER NOT NULL CHECK (amount_bz > 0),
            paid_on       TEXT NOT NULL,
            method        TEXT NOT NULL,
            reference     TEXT,
            recorded_by   TEXT,
            reversed_at   TEXT, reversed_by TEXT, reverse_reason TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_assets (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            code          TEXT NOT NULL UNIQUE,
            serial        TEXT,
            category      TEXT NOT NULL,
            description   TEXT NOT NULL,
            value_bz      INTEGER,
            purchase_date TEXT,
            status        TEXT NOT NULL DEFAULT 'available',
            notes         TEXT,
            created_by    TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_asset_assignments (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_id      INTEGER NOT NULL REFERENCES hr_assets(id),
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            assigned_on   TEXT NOT NULL,
            due_return    TEXT,
            condition_out TEXT,
            assigned_by   TEXT,
            acknowledged  INTEGER NOT NULL DEFAULT 0,
            returned_on   TEXT,
            condition_in  TEXT,
            received_by   TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        -- One holder at a time
        CREATE UNIQUE INDEX IF NOT EXISTS hr_asset_open ON hr_asset_assignments(asset_id) WHERE returned_on IS NULL;
        CREATE TABLE IF NOT EXISTS hr_asset_events (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_id      INTEGER NOT NULL REFERENCES hr_assets(id),
            event         TEXT NOT NULL,
            note          TEXT,
            by_name       TEXT,
            at            TEXT NOT NULL DEFAULT (datetime('now'))
        );
    `);
}

const employeeOf = (db, id) => {
    const e = db.prepare('SELECT * FROM hr_employees WHERE id = ?').get(Number(id));
    if (!e) throw err(404, 'الموظف غير موجود');
    return e;
};
const optDate = (v, label, required = false) => {
    if (v === undefined || v === null || v === '') { if (required) throw err(400, `اكتب ${label}`); return null; }
    if (!isDate(v)) throw err(400, `${label}: تاريخ غير صالح (YYYY-MM-DD)`);
    return String(v);
};
/* The account that asked never approves its own request — by the account itself, never its display name
   (a name can change, and the general manager's shown name comes from the request): the general manager
   (ADMIN_TOKEN, no account id) is one identity */
const accountKey = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);
const notSelf = (row, actor, what) => {
    if (accountKey(row.requested_by_id) === accountKey(actor.id)) throw err(403, `يعتمد ${what} حساب آخر غير الذي طلبه`);
};

/* ------------------------------ Expenses and claims ------------------------------ */

const expenseView = (x) => ({ ...x, amount: omr(x.amount_bz), kind_label: EXPENSE_KINDS[x.kind], status_label: EXPENSE_STATES[x.status] || x.status,
    pay_method_label: x.pay_method ? PAY_METHODS[x.pay_method] || x.pay_method : null });

function expenses(db, { employeeId = null, status = '', kind = '' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (employeeId) { where.push('x.employee_id = ?'); args.push(Number(employeeId)); }
    if (status) { where.push('x.status = ?'); args.push(String(status)); }
    if (kind) { where.push('x.kind = ?'); args.push(String(kind)); }
    return db.prepare(`SELECT x.*, e.name_ar AS employee_name, e.emp_no FROM hr_expenses x JOIN hr_employees e ON e.id = x.employee_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY x.expense_date DESC, x.id DESC LIMIT 500`).all(...args).map(expenseView);
}

function addExpense(db, employeeId, input, actor) {
    ensureTables(db);
    employeeOf(db, employeeId);
    if (!EXPENSE_KINDS[input.kind]) throw err(400, 'اختر: مصروف شركة أو مطالبة تعويض');
    const category = optText(input.category, 60);
    if (!category) throw err(400, 'اختر فئة المصروف');
    const reason = optText(input.reason, 500);
    if (!reason) throw err(400, 'اكتب سبب المصروف');
    const row = {
        employee_id: Number(employeeId), kind: input.kind, category, reason,
        expense_date: optDate(input.expense_date, 'تاريخ المصروف') || today(), amount_bz: toBz(input.amount),
        project: optText(input.project, 80), cost_center: optText(input.cost_center, 40), document_id: null,
        requested_by: actor.name, requested_by_id: actor.id ?? null
    };
    // A document's renewal cost: the company's expense, once per document version
    if (input.document_id) {
        const d = db.prepare('SELECT * FROM hr_documents WHERE id = ? AND employee_id = ?').get(Number(input.document_id), Number(employeeId));
        if (!d) throw err(400, 'الوثيقة ليست لهذا الموظف');
        if (input.kind !== 'company') throw err(400, 'تكلفة تجديد الوثيقة مصروف تتحمله الشركة');
        if (db.prepare("SELECT 1 FROM hr_expenses WHERE document_id = ? AND status NOT IN ('rejected', 'cancelled')").get(d.id)) throw err(400, 'سُجلت تكلفة هذه الوثيقة مصروفاً من قبل');
        row.document_id = d.id;
    }
    const cols = Object.keys(row);
    return Number(db.prepare(`INSERT INTO hr_expenses (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c])).lastInsertRowid);
}

/* approve / reject (a manager, not the one who asked) → pay (approved only, with how and the reference) → or cancel */
function expenseAction(db, id, action, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const x = db.prepare('SELECT * FROM hr_expenses WHERE id = ?').get(Number(id));
        if (!x) throw err(404, 'المصروف غير موجود');
        if (action === 'approve' || action === 'reject') {
            if (!actor.manager) throw err(403, 'الاعتماد للإدارة');
            if (x.status !== 'submitted') throw err(400, `المصروف ${EXPENSE_STATES[x.status]} — لا يُعتمد مرة أخرى`);
            notSelf(x, actor, 'المصروف');
            if (action === 'reject' && !optText(input.note, 300)) throw err(400, 'اكتب سبب الرفض');
            db.prepare("UPDATE hr_expenses SET status = ?, reviewed_by = ?, reviewed_at = datetime('now'), review_note = ? WHERE id = ?")
                .run(action === 'approve' ? 'approved' : 'rejected', actor.name, optText(input.note, 300), x.id);
        } else if (action === 'pay') {
            if (!actor.manager) throw err(403, 'تسجيل الدفع للإدارة');
            if (x.status !== 'approved') throw err(400, 'يُدفع المصروف المعتمد فقط');
            if (!PAY_METHODS[input.method]) throw err(400, 'اختر طريقة الدفع');
            db.prepare("UPDATE hr_expenses SET status = 'paid', pay_method = ?, pay_ref = ?, paid_on = ?, paid_by = ? WHERE id = ?")
                .run(input.method, optText(input.reference, 60), optDate(input.paid_on, 'تاريخ الدفع') || today(), actor.name, x.id);
        } else if (action === 'cancel') {
            if (!['submitted', 'approved'].includes(x.status)) throw err(400, 'لا يُلغى مصروف مدفوع أو مرفوض');
            if (!optText(input.note, 300)) throw err(400, 'اكتب سبب الإلغاء');
            db.prepare("UPDATE hr_expenses SET status = 'cancelled', review_note = ? WHERE id = ?").run(optText(input.note, 300), x.id);
        } else throw err(400, 'إجراء غير معروف');
        return x.employee_id;
    });
}

/* ------------------------------ Advances ------------------------------ */

const addMonths = (month, n) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };

/* Equal instalments in baisa; the last one takes what is left, so they add up to the advance exactly */
function schedule(amountBz, count, firstMonth) {
    const base = Math.floor(amountBz / count);
    return Array.from({ length: count }, (_, i) => ({ seq: i + 1, due_month: addMonths(firstMonth, i), amount_bz: i === count - 1 ? amountBz - base * (count - 1) : base }));
}

function advanceView(db, a) {
    const reps = db.prepare('SELECT * FROM hr_advance_repayments WHERE advance_id = ? ORDER BY paid_on, id').all(a.id);
    const repaid = reps.filter((r) => !r.reversed_at).reduce((s, r) => s + r.amount_bz, 0);
    const outstanding = ['disbursed', 'settled'].includes(a.status) ? a.amount_bz - repaid : 0;
    const inst = db.prepare('SELECT * FROM hr_advance_installments WHERE advance_id = ? ORDER BY seq').all(a.id);
    // Which instalments the repayments cover so far (in order), to show what is due — not a payment by itself
    let left = repaid;
    const installments = inst.map((i) => { const covered = Math.min(i.amount_bz, Math.max(0, left)); left -= covered; return { ...i, amount: omr(i.amount_bz), covered: omr(covered), done: covered >= i.amount_bz }; });
    return {
        ...a, installment_count: a.installments, amount: omr(a.amount_bz), status_label: ADVANCE_STATES[a.status] || a.status, repaid: omr(repaid), outstanding: omr(outstanding),
        installments, repayments: reps.map((r) => ({ ...r, amount: omr(r.amount_bz), method_label: PAY_METHODS[r.method] || (r.method === 'payroll' ? 'استقطاع من الراتب' : r.method), reversed: Boolean(r.reversed_at) }))
    };
}

function advances(db, { employeeId = null, status = '' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (employeeId) { where.push('a.employee_id = ?'); args.push(Number(employeeId)); }
    if (status) { where.push('a.status = ?'); args.push(String(status)); }
    return db.prepare(`SELECT a.*, e.name_ar AS employee_name, e.emp_no FROM hr_advances a JOIN hr_employees e ON e.id = a.employee_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 500`).all(...args).map((a) => advanceView(db, a));
}

function getAdvance(db, id) {
    ensureTables(db);
    const a = db.prepare('SELECT * FROM hr_advances WHERE id = ?').get(Number(id));
    return a ? advanceView(db, a) : null;
}

function addAdvance(db, employeeId, input, actor) {
    ensureTables(db);
    const e = employeeOf(db, employeeId);
    if (['terminated', 'archived'].includes(e.status)) throw err(400, 'لا سلفة لموظف منتهية خدمته');
    const amount = toBz(input.amount);
    const count = Number(input.installments);
    if (!Number.isInteger(count) || count < 1 || count > 60) throw err(400, 'عدد الأقساط من 1 إلى 60');
    const first = String(input.first_month || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(first)) throw err(400, 'شهر أول قسط بصيغة YYYY-MM');
    const agreement = optText(input.agreement, 1000);
    if (!agreement) throw err(400, 'اكتب نص الاتفاق مع الموظف (المبلغ والأقساط وطريقة السداد)');
    return tx(db, () => {
        const id = Number(db.prepare(`INSERT INTO hr_advances (employee_id, amount_bz, installments, first_month, agreement, requested_by, requested_by_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(e.id, amount, count, first, agreement, actor.name, actor.id ?? null).lastInsertRowid);
        const put = db.prepare('INSERT INTO hr_advance_installments (advance_id, seq, due_month, amount_bz) VALUES (?, ?, ?, ?)');
        for (const i of schedule(amount, count, first)) put.run(id, i.seq, i.due_month, i.amount_bz);
        return id;
    });
}

/* What approved payroll runs not yet paid to the employee have reserved of an advance (phase 5) */
function reservedByPayroll(db, advanceId) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'hr_payroll_lines'").get()) return 0;
    return db.prepare(`SELECT IFNULL(SUM(-l.amount_bz), 0) AS s FROM hr_payroll_lines l JOIN hr_payroll_runs r ON r.id = l.run_id
        JOIN hr_payroll_employees pe ON pe.run_id = l.run_id AND pe.employee_id = l.employee_id
        WHERE l.source_type = 'advance' AND l.source_id = ? AND r.status IN ('approved', 'exported', 'partially_paid') AND pe.settled_at IS NULL`).get(Number(advanceId)).s;
}

function advanceAction(db, id, action, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const a = db.prepare('SELECT * FROM hr_advances WHERE id = ?').get(Number(id));
        if (!a) throw err(404, 'السلفة غير موجودة');
        const balance = () => a.amount_bz - db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_advance_repayments WHERE advance_id = ? AND reversed_at IS NULL').get(a.id).s;
        if (action === 'approve' || action === 'reject') {
            if (!actor.manager) throw err(403, 'الاعتماد للإدارة');
            if (a.status !== 'requested') throw err(400, `السلفة ${ADVANCE_STATES[a.status]}`);
            notSelf(a, actor, 'السلفة');
            if (action === 'reject' && !optText(input.note, 300)) throw err(400, 'اكتب سبب الرفض');
            db.prepare("UPDATE hr_advances SET status = ?, approved_by = ?, approved_at = datetime('now'), closed_note = ? WHERE id = ?")
                .run(action === 'approve' ? 'approved' : 'rejected', actor.name, optText(input.note, 300), a.id);
        } else if (action === 'disburse') {
            if (!actor.manager) throw err(403, 'تسجيل الصرف للإدارة');
            if (a.status !== 'approved') throw err(400, 'تُصرف السلفة المعتمدة فقط');
            if (!PAY_METHODS[input.method]) throw err(400, 'اختر طريقة الصرف');
            db.prepare("UPDATE hr_advances SET status = 'disbursed', disbursed_on = ?, disbursed_by = ?, disburse_method = ?, disburse_ref = ? WHERE id = ?")
                .run(optDate(input.disbursed_on, 'تاريخ الصرف') || today(), actor.name, input.method, optText(input.reference, 60), a.id);
        } else if (action === 'repay') {
            if (a.status !== 'disbursed') throw err(400, 'يُسجَّل السداد على سلفة مصروفة غير مسددة');
            // Deducting from the salary comes with the payroll (phase 5), once it is approved
            if (!PAY_METHODS[input.method]) throw err(400, 'اختر طريقة السداد (الخصم من الراتب يأتي مع مسير الرواتب)');
            const amount = toBz(input.amount);
            const left = balance();
            if (amount > left) throw err(400, `المبلغ أكبر من المتبقي (${fmt(left)} ر.ع)`);
            // An instalment reserved by an approved payroll run not yet paid is repaid by that run, not again here
            const reserved = reservedByPayroll(db, a.id);
            if (amount > left - reserved) throw err(400, `${fmt(reserved)} ر.ع من المتبقي محجوز في مسير رواتب معتمد — المتاح للسداد الآن ${fmt(left - reserved)} ر.ع`);
            db.prepare('INSERT INTO hr_advance_repayments (advance_id, amount_bz, paid_on, method, reference, recorded_by) VALUES (?, ?, ?, ?, ?, ?)')
                .run(a.id, amount, optDate(input.paid_on, 'تاريخ السداد') || today(), input.method, optText(input.reference, 60), actor.name);
            if (amount === left) db.prepare("UPDATE hr_advances SET status = 'settled' WHERE id = ?").run(a.id);
        } else if (action === 'reverse') {
            if (!actor.manager) throw err(403, 'عكس السداد للإدارة');
            const why = optText(input.reason, 300);
            if (!why) throw err(400, 'اكتب سبب عكس السداد');
            const r = db.prepare('SELECT * FROM hr_advance_repayments WHERE id = ? AND advance_id = ?').get(Number(input.repayment_id), a.id);
            if (!r) throw err(404, 'السداد غير موجود');
            if (r.reversed_at) throw err(400, 'عُكس هذا السداد من قبل');
            db.prepare("UPDATE hr_advance_repayments SET reversed_at = datetime('now'), reversed_by = ?, reverse_reason = ? WHERE id = ?").run(actor.name, why, r.id);
            if (a.status === 'settled') db.prepare("UPDATE hr_advances SET status = 'disbursed' WHERE id = ?").run(a.id);
        } else if (action === 'cancel') {
            if (!['requested', 'approved'].includes(a.status)) throw err(400, 'لا تُلغى سلفة مصروفة — سجّل سدادها أو اعكس ما يلزم');
            if (!optText(input.note, 300)) throw err(400, 'اكتب سبب الإلغاء');
            db.prepare("UPDATE hr_advances SET status = 'cancelled', closed_note = ? WHERE id = ?").run(optText(input.note, 300), a.id);
        } else throw err(400, 'إجراء غير معروف');
        return a.employee_id;
    });
}

/* ------------------------------ Assets ------------------------------ */

function assetView(db, a) {
    const holder = db.prepare(`SELECT s.*, e.name_ar AS employee_name, e.emp_no FROM hr_asset_assignments s JOIN hr_employees e ON e.id = s.employee_id
        WHERE s.asset_id = ? AND s.returned_on IS NULL`).get(a.id);
    return { ...a, value: a.value_bz == null ? null : omr(a.value_bz), status_label: ASSET_STATES[a.status] || a.status, holder: holder || null,
        overdue: Boolean(holder && holder.due_return && holder.due_return < today()) };
}

function assets(db, { status = '', q = '' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (status === 'overdue') {
        where.push('id IN (SELECT asset_id FROM hr_asset_assignments WHERE returned_on IS NULL AND due_return IS NOT NULL AND due_return < ?)');
        args.push(today());
    } else if (status) { where.push('status = ?'); args.push(String(status)); }
    if (q) { const like = `%${String(q).trim().slice(0, 60)}%`; where.push('(code LIKE ? OR serial LIKE ? OR description LIKE ?)'); args.push(like, like, like); }
    return db.prepare(`SELECT * FROM hr_assets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY code LIMIT 1000`).all(...args).map((a) => assetView(db, a));
}

function getAsset(db, id) {
    ensureTables(db);
    const a = db.prepare('SELECT * FROM hr_assets WHERE id = ?').get(Number(id));
    if (!a) return null;
    return { ...assetView(db, a),
        assignments: db.prepare('SELECT s.*, e.name_ar AS employee_name FROM hr_asset_assignments s JOIN hr_employees e ON e.id = s.employee_id WHERE s.asset_id = ? ORDER BY s.id DESC').all(a.id),
        events: db.prepare('SELECT * FROM hr_asset_events WHERE asset_id = ? ORDER BY id DESC LIMIT 100').all(a.id) };
}

function saveAsset(db, id, input, actor) {
    ensureTables(db);
    const code = optText(input.code, 30);
    if (!code || !/^[A-Za-z0-9-]{1,30}$/.test(code)) throw err(400, 'رمز الأصل: أحرف وأرقام فقط');
    const description = optText(input.description, 200);
    if (!description) throw err(400, 'اكتب وصف الأصل');
    const category = optText(input.category, 60) || 'أخرى';
    const value = input.value === undefined || input.value === null || input.value === '' ? null : toBz(input.value, 'القيمة', { allowZero: true });
    const row = { code, serial: optText(input.serial, 60), category, description, value_bz: value, purchase_date: optDate(input.purchase_date, 'تاريخ الشراء'), notes: optText(input.notes, 500) };
    if (db.prepare('SELECT 1 FROM hr_assets WHERE code = ? AND id != ?').get(code, Number(id) || 0)) throw err(400, `الرمز ${code} مستخدم`);
    const cols = Object.keys(row);
    if (id) {
        if (!db.prepare('SELECT 1 FROM hr_assets WHERE id = ?').get(Number(id))) throw err(404, 'الأصل غير موجود');
        db.prepare(`UPDATE hr_assets SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => row[c]), Number(id));
        return Number(id);
    }
    const newId = Number(db.prepare(`INSERT INTO hr_assets (${cols.join(', ')}, created_by) VALUES (${cols.map(() => '?').join(', ')}, ?)`).run(...cols.map((c) => row[c]), actor.name).lastInsertRowid);
    db.prepare('INSERT INTO hr_asset_events (asset_id, event, by_name) VALUES (?, ?, ?)').run(newId, 'إضافة الأصل', actor.name);
    return newId;
}

const event = (db, assetId, text, note, actor) => db.prepare('INSERT INTO hr_asset_events (asset_id, event, note, by_name) VALUES (?, ?, ?, ?)').run(assetId, text, note || null, actor.name);

/* assign → return (with its condition) → transfer (return + assign at once) → status (maintenance / damaged / lost / retired / available) */
function assetAction(db, id, action, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const a = db.prepare('SELECT * FROM hr_assets WHERE id = ?').get(Number(id));
        if (!a) throw err(404, 'الأصل غير موجود');
        const open = db.prepare('SELECT * FROM hr_asset_assignments WHERE asset_id = ? AND returned_on IS NULL').get(a.id);
        const handOver = (employeeId) => {
            const e = employeeOf(db, employeeId);
            if (['terminated', 'archived'].includes(e.status)) throw err(400, 'لا يُسلَّم أصل لموظف منتهية خدمته');
            const on = optDate(input.assigned_on, 'تاريخ التسليم') || today();
            // Never two holders for overlapping periods: a handover starts on or after the last return
            const last = db.prepare('SELECT MAX(returned_on) AS d FROM hr_asset_assignments WHERE asset_id = ? AND returned_on IS NOT NULL').get(a.id).d;
            if (last && on < last) throw err(400, `تاريخ التسليم قبل آخر إرجاع للأصل (${last})`);
            const due = optDate(input.due_return, 'موعد الإرجاع');
            if (due && due < on) throw err(400, 'موعد الإرجاع قبل التسليم');
            db.prepare(`INSERT INTO hr_asset_assignments (asset_id, employee_id, assigned_on, due_return, condition_out, assigned_by, acknowledged) VALUES (?, ?, ?, ?, ?, ?, ?)`)
                .run(a.id, e.id, on, due, optText(input.condition, 200), actor.name, input.acknowledged ? 1 : 0);
            db.prepare("UPDATE hr_assets SET status = 'assigned' WHERE id = ?").run(a.id);
            event(db, a.id, `تسليم إلى ${e.name_ar}`, optText(input.condition, 200), actor);
        };
        const takeBack = (status = 'available') => {
            if (!open) throw err(400, 'الأصل ليس مسلّماً لأحد');
            const on = optDate(input.returned_on, 'تاريخ الإرجاع') || today();
            if (on < open.assigned_on) throw err(400, 'تاريخ الإرجاع قبل التسليم');
            db.prepare('UPDATE hr_asset_assignments SET returned_on = ?, condition_in = ?, received_by = ? WHERE id = ?').run(on, optText(input.condition_in, 200), actor.name, open.id);
            db.prepare('UPDATE hr_assets SET status = ? WHERE id = ?').run(status, a.id);
            event(db, a.id, 'إرجاع', optText(input.condition_in, 200), actor);
        };
        if (action === 'assign') {
            if (open) throw err(400, 'الأصل مسلّم لموظف آخر — أرجعه أو انقله أولاً');
            if (a.status !== 'available') throw err(400, `الأصل ${ASSET_STATES[a.status]} — لا يُسلَّم`);
            handOver(input.employee_id);
        } else if (action === 'return') {
            takeBack();
        } else if (action === 'transfer') {
            if (!open) throw err(400, 'الأصل ليس مسلّماً لأحد — سلّمه مباشرة');
            if (Number(input.employee_id) === open.employee_id) throw err(400, 'الأصل مع هذا الموظف أصلاً');
            takeBack();
            handOver(input.employee_id);
        } else if (action === 'status') {
            const status = String(input.status || '');
            if (!['maintenance', 'damaged', 'lost', 'retired', 'available'].includes(status)) throw err(400, 'حالة غير معروفة');
            const note = optText(input.note, 300);
            if (['damaged', 'lost'].includes(status) && !note) throw err(400, 'اكتب ما حدث — تفتح الحالة مراجعة، ولا يُخصم شيء تلقائياً');
            // Damaged or lost while held: the holder stays recorded (the review), the asset is no longer in use
            if (open && ['maintenance', 'retired', 'available'].includes(status)) takeBack(status);
            else db.prepare('UPDATE hr_assets SET status = ? WHERE id = ?').run(status, a.id);
            event(db, a.id, ASSET_STATES[status], note, actor);
        } else throw err(400, 'إجراء غير معروف');
        return a.id;
    });
}

/* ------------------------------ The employee's statement ------------------------------ */

/* Each kind in its own place: what is owed to the employee, what they owe, what they hold, what the company paid for them */
function ledger(db, employeeId) {
    ensureTables(db);
    const e = employeeOf(db, employeeId);
    const xs = expenses(db, { employeeId: e.id });
    const ads = advances(db, { employeeId: e.id });
    // The balances from every record (the lists above are capped for display only)
    const sum = (kind, status) => db.prepare('SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_expenses WHERE employee_id = ? AND kind = ? AND status = ?').get(e.id, kind, status).s;
    const claimsOwed = sum('claim', 'approved');
    const claimsPending = sum('claim', 'submitted');
    const companyPaid = sum('company', 'paid');
    const advanceOwed = db.prepare(`SELECT IFNULL(SUM(a.amount_bz - IFNULL((SELECT SUM(r.amount_bz) FROM hr_advance_repayments r WHERE r.advance_id = a.id AND r.reversed_at IS NULL), 0)), 0) AS s
        FROM hr_advances a WHERE a.employee_id = ? AND a.status = 'disbursed'`).get(e.id).s;
    const wallet = e.user_id ? require('./wallets').balanceOf(db, e.user_id) : null;
    const held = db.prepare(`SELECT a.code, a.description, a.value_bz, s.assigned_on, s.due_return FROM hr_asset_assignments s JOIN hr_assets a ON a.id = s.asset_id
        WHERE s.employee_id = ? AND s.returned_on IS NULL ORDER BY s.assigned_on`).all(e.id).map((r) => ({ ...r, value: r.value_bz == null ? null : omr(r.value_bz) }));
    // One timeline of the documents (each with its kind), newest first
    const lines = [
        ...xs.map((x) => ({ date: x.expense_date, kind: x.kind === 'claim' ? 'claim' : 'company_expense', label: `${x.kind_label} — ${x.category}`, ref: `EXP-${x.id}`, amount: x.amount, status: x.status_label })),
        ...ads.flatMap((a) => [
            ...(a.disbursed_on ? [{ date: a.disbursed_on, kind: 'advance', label: 'صرف سلفة', ref: `ADV-${a.id}`, amount: a.amount, status: a.status_label }] : []),
            ...a.repayments.map((r) => ({ date: r.paid_on, kind: 'advance_repayment', label: `سداد سلفة — ${r.method_label}`, ref: `ADV-${a.id}/${r.id}`, amount: -r.amount, status: r.reversed ? `معكوس: ${r.reverse_reason}` : 'مسجّل' }))
        ])
    ].sort((p, q) => (p.date < q.date ? 1 : p.date > q.date ? -1 : 0));
    return {
        employee: { id: e.id, name_ar: e.name_ar, emp_no: e.emp_no, linked_account: Boolean(e.user_id) },
        owed_to_employee: { claims_approved_unpaid: omr(claimsOwed), claims_pending: omr(claimsPending) },
        owed_by_employee: { advances_outstanding: omr(advanceOwed) },
        custody: { petty_cash_balance: wallet, assets: held },
        company_costs: { expenses_paid: omr(companyPaid) },
        lines
    };
}

function summary(db) {
    ensureTables(db);
    const one = (sql) => db.prepare(sql).get().n;
    return {
        expenses_pending: one("SELECT COUNT(*) AS n FROM hr_expenses WHERE status = 'submitted'"),
        claims_unpaid_bz: one("SELECT IFNULL(SUM(amount_bz), 0) AS n FROM hr_expenses WHERE kind = 'claim' AND status = 'approved'"),
        advances_pending: one("SELECT COUNT(*) AS n FROM hr_advances WHERE status IN ('requested', 'approved')"),
        advances_outstanding_bz: one(`SELECT IFNULL(SUM(a.amount_bz - IFNULL((SELECT SUM(r.amount_bz) FROM hr_advance_repayments r WHERE r.advance_id = a.id AND r.reversed_at IS NULL), 0)), 0) AS n
            FROM hr_advances a WHERE a.status = 'disbursed'`),
        assets_assigned: one("SELECT COUNT(*) AS n FROM hr_assets WHERE status = 'assigned'"),
        assets_overdue: db.prepare('SELECT COUNT(*) AS n FROM hr_asset_assignments WHERE returned_on IS NULL AND due_return IS NOT NULL AND due_return < ?').get(today()).n,
        assets_review: one("SELECT COUNT(*) AS n FROM hr_assets WHERE status IN ('damaged', 'lost')")
    };
}

module.exports = {
    EXPENSE_KINDS, EXPENSE_STATES, DEFAULT_CATEGORIES, PAY_METHODS, ADVANCE_STATES, ASSET_STATES, ASSET_CATEGORIES,
    ensureTables, toBz, omr, schedule, expenses, addExpense, expenseAction, advances, getAdvance, addAdvance, advanceAction,
    assets, getAsset, saveAsset, assetAction, ledger, summary
};
