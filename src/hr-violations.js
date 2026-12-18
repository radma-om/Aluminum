/* =============================================================
   الموارد البشرية — المرحلة 3 (3.77.0): المخالفات، الإخطار، التحقيق، القرار، الاعتراض، والتسوية.
   الخطة: docs/hr/2026-12-17-hr-payroll-plan.md (القسم 4ج). صلاحية مستقلة مشددة: «hr_violations».
   - Recording a violation proves nothing and allows no deduction. The way is:
       recorded → notified (the employee is told, with the date) → investigating (their defence heard,
       the findings) → decided (who bears it: the company, the employee, shared, or no one; the amounts
       and the reasons) → approved (by a manager other than the one who decided) → settled / closed.
     An appeal stops everything until it is ruled on (upheld / a new decision / cancelled).
   - Four natures, never mixed, each its own basis: a fine of an outside authority, an internal
     disciplinary penalty, compensation for damaged custody, a money debt.
   - Settling: paid by the employee (cash / transfer), recorded with its reference — or a deduction from
     the salary, allowed ONLY under a deduction rule the management wrote with its legal reference and
     approved (a manager other than its author), in force on that date. No rule is set by default: with
     none, nothing can be deducted. A deduction is «authorized — waiting for the payroll» (phase 5): it is
     not paid until the payroll posts it. What is settled never goes over what was decided (no double
     collection). A settlement is reversed with its reason, never deleted.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const today = (nowMs = Date.now()) => new Date(nowMs + 4 * 3600_000).toISOString().slice(0, 10);
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));
const { toBz, omr } = require('./hr-finance');
const accountKey = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);

const CATEGORIES = { traffic: 'مرورية', municipal: 'بلدية', health: 'صحية', safety: 'سلامة مهنية', operational: 'تشغيلية', administrative: 'إدارية', financial: 'مالية', other: 'أخرى' };
const NATURES = { external_fine: 'غرامة جهة خارجية', disciplinary: 'جزاء تأديبي داخلي', asset_damage: 'تعويض عن تلف عهدة', debt: 'دين مالي' };
const STATES = { recorded: 'مسجلة', notified: 'أُخطر الموظف', investigating: 'قيد التحقيق', decided: 'صدر القرار — بانتظار الاعتماد', appealed: 'معترض عليها',
    approved: 'قرار معتمد', settled: 'مسوّاة', closed: 'مغلقة', cancelled: 'ملغاة' };
const LIABILITY = { company: 'الشركة', employee: 'الموظف', split: 'موزعة', none: 'لا مسؤولية مالية' };
const STEPS = { notice: 'إخطار الموظف', defence: 'دفاع الموظف', investigation: 'نتيجة التحقيق', decision: 'القرار', approval: 'اعتماد القرار', appeal: 'اعتراض',
    appeal_ruling: 'البت في الاعتراض', settlement: 'تسوية', reversal: 'عكس تسوية', external_paid: 'سداد للجهة الخارجية', note: 'ملاحظة', cancel: 'إلغاء' };
const SETTLE_METHODS = { cash: 'نقداً من الموظف', bank: 'تحويل من الموظف', payroll: 'استقطاع من الراتب (بقاعدة معتمدة)' };

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    require('./hr-finance').ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_violation_types (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            name      TEXT NOT NULL UNIQUE,
            category  TEXT NOT NULL,
            active    INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS hr_violations (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            internal_no     TEXT NOT NULL UNIQUE,
            external_no     TEXT,
            issuer          TEXT,
            type_id         INTEGER NOT NULL REFERENCES hr_violation_types(id),
            nature          TEXT NOT NULL,
            occurred_on     TEXT NOT NULL,
            discovered_on   TEXT,
            notified_on     TEXT,
            asset_id        INTEGER REFERENCES hr_assets(id),
            location        TEXT,
            description     TEXT NOT NULL,
            claimed_bz      INTEGER,
            external_paid_on TEXT, external_paid_ref TEXT,
            status          TEXT NOT NULL DEFAULT 'recorded',
            liability       TEXT,
            decided_bz      INTEGER,
            decision_reason TEXT,
            decided_by      TEXT, decided_by_id INTEGER, decided_at TEXT,
            approved_by     TEXT, approved_at TEXT,
            created_by      TEXT, created_by_id INTEGER,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_violation_employees (
            violation_id  INTEGER NOT NULL REFERENCES hr_violations(id),
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            share_bz      INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (violation_id, employee_id)
        );
        CREATE TABLE IF NOT EXISTS hr_violation_steps (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            violation_id  INTEGER NOT NULL REFERENCES hr_violations(id),
            kind          TEXT NOT NULL,
            text          TEXT,
            by_name       TEXT, by_id INTEGER,
            at            TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_violation_settlements (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            violation_id  INTEGER NOT NULL REFERENCES hr_violations(id),
            employee_id   INTEGER NOT NULL REFERENCES hr_employees(id),
            amount_bz     INTEGER NOT NULL CHECK (amount_bz > 0),
            method        TEXT NOT NULL,
            status        TEXT NOT NULL,
            rule_id       INTEGER,
            paid_on       TEXT,
            reference     TEXT,
            recorded_by   TEXT,
            reversed_at   TEXT, reversed_by TEXT, reverse_reason TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS hr_deduction_rules (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            nature          TEXT NOT NULL,
            title           TEXT NOT NULL,
            legal_reference TEXT NOT NULL,
            max_percent     REAL,
            effective_from  TEXT NOT NULL,
            effective_to    TEXT,
            status          TEXT NOT NULL DEFAULT 'draft',
            created_by      TEXT, created_by_id INTEGER,
            approved_by     TEXT, approved_at TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
    `);
    if (!db.prepare('SELECT 1 FROM hr_violation_types LIMIT 1').get()) {
        const put = db.prepare('INSERT OR IGNORE INTO hr_violation_types (name, category) VALUES (?, ?)');
        for (const [k, v] of Object.entries(CATEGORIES)) put.run(`مخالفة ${v}`, k);
    }
}

const optDate = (v, label, required = false) => {
    if (v === undefined || v === null || v === '') { if (required) throw err(400, `اكتب ${label}`); return null; }
    if (!isDate(v)) throw err(400, `${label}: تاريخ غير صالح (YYYY-MM-DD)`);
    return String(v);
};
const step = (db, id, kind, text, actor) => db.prepare('INSERT INTO hr_violation_steps (violation_id, kind, text, by_name, by_id) VALUES (?, ?, ?, ?, ?)')
    .run(id, kind, text || null, actor.name, actor.id ?? null);

/* ------------------------------ Reading ------------------------------ */

function settledOf(db, id, employeeId) {
    const rows = db.prepare('SELECT * FROM hr_violation_settlements WHERE violation_id = ? AND employee_id = ? AND reversed_at IS NULL').all(id, employeeId);
    return { paid: rows.filter((r) => r.status === 'paid').reduce((s, r) => s + r.amount_bz, 0), authorized: rows.filter((r) => r.status === 'authorized').reduce((s, r) => s + r.amount_bz, 0) };
}

function view(db, v, { detail = false } = {}) {
    const type = db.prepare('SELECT * FROM hr_violation_types WHERE id = ?').get(v.type_id);
    const people = db.prepare(`SELECT ve.*, e.name_ar, e.emp_no FROM hr_violation_employees ve JOIN hr_employees e ON e.id = ve.employee_id WHERE ve.violation_id = ? ORDER BY e.name_ar`).all(v.id)
        .map((p) => { const s = settledOf(db, v.id, p.employee_id); return { ...p, share: omr(p.share_bz), paid: omr(s.paid), authorized: omr(s.authorized), outstanding: omr(p.share_bz - s.paid - s.authorized) }; });
    const out = {
        ...v, type_name: type ? type.name : '', category_label: type ? CATEGORIES[type.category] : '', nature_label: NATURES[v.nature], status_label: STATES[v.status] || v.status,
        liability_label: v.liability ? LIABILITY[v.liability] : null, claimed: v.claimed_bz == null ? null : omr(v.claimed_bz), decided: v.decided_bz == null ? null : omr(v.decided_bz), employees: people
    };
    if (detail) {
        out.steps = db.prepare('SELECT * FROM hr_violation_steps WHERE violation_id = ? ORDER BY id').all(v.id).map((s) => ({ ...s, kind_label: STEPS[s.kind] || s.kind }));
        out.settlements = db.prepare(`SELECT st.*, e.name_ar FROM hr_violation_settlements st JOIN hr_employees e ON e.id = st.employee_id WHERE st.violation_id = ? ORDER BY st.id`).all(v.id)
            .map((s) => ({ ...s, amount: omr(s.amount_bz), method_label: SETTLE_METHODS[s.method] || s.method, reversed: Boolean(s.reversed_at) }));
    }
    return out;
}

function list(db, { employeeId = null, status = '', nature = '', liability = '' } = {}) {
    ensureTables(db);
    const where = [];
    const args = [];
    if (employeeId) { where.push('v.id IN (SELECT violation_id FROM hr_violation_employees WHERE employee_id = ?)'); args.push(Number(employeeId)); }
    if (status) { where.push('v.status = ?'); args.push(String(status)); }
    if (nature) { where.push('v.nature = ?'); args.push(String(nature)); }
    if (liability) { where.push('v.liability = ?'); args.push(String(liability)); }
    return db.prepare(`SELECT v.* FROM hr_violations v ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY v.id DESC LIMIT 500`).all(...args).map((v) => view(db, v));
}

function get(db, id) {
    ensureTables(db);
    const v = db.prepare('SELECT * FROM hr_violations WHERE id = ?').get(Number(id));
    return v ? view(db, v, { detail: true }) : null;
}

/* ------------------------------ Recording ------------------------------ */

function nextNo(db) {
    const max = db.prepare("SELECT MAX(CAST(substr(internal_no, 5) AS INTEGER)) AS n FROM hr_violations WHERE internal_no GLOB 'VIO-[0-9]*'").get().n || 0;
    return `VIO-${String(max + 1).padStart(4, '0')}`;
}

function create(db, input, actor) {
    ensureTables(db);
    const type = db.prepare('SELECT * FROM hr_violation_types WHERE id = ? AND active = 1').get(Number(input.type_id));
    if (!type) throw err(400, 'اختر نوع المخالفة');
    if (!NATURES[input.nature]) throw err(400, 'اختر طبيعة المخالفة: غرامة جهة خارجية، جزاء تأديبي، تعويض تلف عهدة، أو دين مالي');
    const description = optText(input.description, 2000);
    if (!description) throw err(400, 'اكتب وصفاً واقعياً لما حدث');
    const ids = [...new Set((Array.isArray(input.employee_ids) ? input.employee_ids : [input.employee_ids]).filter(Boolean).map(Number))];
    if (!ids.length) throw err(400, 'اختر الموظف أو الموظفين المرتبطين');
    for (const id of ids) if (!db.prepare('SELECT 1 FROM hr_employees WHERE id = ?').get(id)) throw err(400, 'موظف غير موجود');
    const occurred = optDate(input.occurred_on, 'تاريخ الوقوع', true);
    const discovered = optDate(input.discovered_on, 'تاريخ الاكتشاف');
    if (discovered && discovered < occurred) throw err(400, 'الاكتشاف قبل الوقوع');
    if (occurred > today()) throw err(400, 'تاريخ الوقوع في المستقبل');
    const asset = input.asset_id ? db.prepare('SELECT id FROM hr_assets WHERE id = ?').get(Number(input.asset_id)) : null;
    if (input.asset_id && !asset) throw err(400, 'الأصل غير موجود');
    if (input.nature === 'asset_damage' && !asset) throw err(400, 'تعويض تلف العهدة يحتاج الأصل المعني');
    const claimed = input.claimed === undefined || input.claimed === null || input.claimed === '' ? null : toBz(input.claimed, 'المبلغ المطالب به');
    return tx(db, () => {
        const id = Number(db.prepare(`INSERT INTO hr_violations (internal_no, external_no, issuer, type_id, nature, occurred_on, discovered_on, asset_id, location, description, claimed_bz, created_by, created_by_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(nextNo(db), optText(input.external_no, 40), optText(input.issuer, 120), type.id, input.nature, occurred, discovered,
            asset ? asset.id : null, optText(input.location, 200), description, claimed, actor.name, actor.id ?? null).lastInsertRowid);
        const put = db.prepare('INSERT INTO hr_violation_employees (violation_id, employee_id) VALUES (?, ?)');
        for (const e of ids) put.run(id, e);
        return id;
    });
}

/* ------------------------------ The way to a decision ------------------------------ */

function act(db, id, action, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const v = db.prepare('SELECT * FROM hr_violations WHERE id = ?').get(Number(id));
        if (!v) throw err(404, 'المخالفة غير موجودة');
        const text = optText(input.text, 2000);
        const need = (states, what) => { if (!states.includes(v.status)) throw err(400, `${what} غير ممكن والمخالفة «${STATES[v.status]}»`); };
        const set = (fields) => { const k = Object.keys(fields); db.prepare(`UPDATE hr_violations SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...k.map((c) => fields[c]), v.id); };
        const people = db.prepare('SELECT employee_id FROM hr_violation_employees WHERE violation_id = ?').all(v.id).map((r) => r.employee_id);
        switch (action) {
        case 'notify': {
            need(['recorded'], 'الإخطار');
            const on = optDate(input.date, 'تاريخ الإخطار') || today();
            if (on < v.occurred_on) throw err(400, 'الإخطار قبل الوقوع');
            if (!text) throw err(400, 'اكتب كيف أُخطر الموظف (كتابياً، تسليم باليد، رسالة…)');
            set({ status: 'notified', notified_on: on });
            step(db, v.id, 'notice', `${on} — ${text}`, actor);
            break;
        }
        case 'defence':
        case 'investigation': {
            need(['notified', 'investigating'], action === 'defence' ? 'تسجيل الدفاع' : 'تسجيل التحقيق');
            if (!text) throw err(400, action === 'defence' ? 'اكتب دفاع الموظف كما قدّمه (أو أنه امتنع بعد إخطاره)' : 'اكتب نتيجة التحقيق');
            set({ status: 'investigating' });
            step(db, v.id, action, text, actor);
            break;
        }
        case 'decide': {
            need(['investigating', 'notified', 'recorded'], 'القرار');
            if (!LIABILITY[input.liability]) throw err(400, 'اختر من يتحمل: الشركة، الموظف، موزعة، أو لا مسؤولية مالية');
            const reason = optText(input.reason, 2000);
            if (!reason) throw err(400, 'اكتب مبررات القرار');
            const onEmployee = ['employee', 'split'].includes(input.liability);
            if (onEmployee) {
                // An employee bears nothing before being told and heard
                if (v.status !== 'investigating') throw err(400, 'تحميل الموظف يحتاج إخطاره وتسجيل دفاعه أو نتيجة التحقيق أولاً');
                if (!db.prepare("SELECT 1 FROM hr_violation_steps WHERE violation_id = ? AND kind = 'defence'").get(v.id)) throw err(400, 'سجّل دفاع الموظف (أو امتناعه بعد إخطاره) قبل تحميله');
            }
            const shares = {};
            let total = 0;
            if (onEmployee) {
                const given = input.shares && typeof input.shares === 'object' ? input.shares : {};
                if (input.liability === 'employee' && people.length === 1 && !Object.keys(given).length && input.amount !== undefined) given[people[0]] = input.amount;
                for (const [eid, amt] of Object.entries(given)) {
                    if (!people.includes(Number(eid))) throw err(400, 'التوزيع على موظف غير مرتبط بالمخالفة');
                    const bz = toBz(amt, 'حصة الموظف', { allowZero: true });
                    if (bz) { shares[Number(eid)] = bz; total += bz; }
                }
                if (!total) throw err(400, 'اكتب المبلغ على الموظف (أو حصة كل موظف)');
                if (input.liability === 'split' && Object.keys(shares).length < 1) throw err(400, 'اكتب حصة كل موظف');
                if (v.claimed_bz && total > v.claimed_bz && v.nature === 'external_fine') throw err(400, 'المبلغ أكبر من غرامة الجهة الخارجية');
            }
            for (const e of people) db.prepare('UPDATE hr_violation_employees SET share_bz = ? WHERE violation_id = ? AND employee_id = ?').run(shares[e] || 0, v.id, e);
            set({ status: 'decided', liability: input.liability, decided_bz: onEmployee ? total : 0, decision_reason: reason, decided_by: actor.name, decided_by_id: actor.id ?? null,
                decided_at: new Date().toISOString(), approved_by: null, approved_at: null });
            step(db, v.id, 'decision', `${LIABILITY[input.liability]}${onEmployee ? ` — ${(total / 1000).toFixed(3)} ر.ع` : ''} — ${reason}`, actor);
            break;
        }
        case 'approve': {
            if (!actor.manager) throw err(403, 'اعتماد القرار للإدارة');
            need(['decided'], 'الاعتماد');
            if (accountKey(v.decided_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد القرار مدير غير الذي أصدره');
            const close = ['company', 'none'].includes(v.liability);
            set({ status: close ? 'closed' : 'approved', approved_by: actor.name, approved_at: new Date().toISOString() });
            step(db, v.id, 'approval', text, actor);
            break;
        }
        case 'appeal': {
            need(['decided', 'approved'], 'الاعتراض');
            if (!text) throw err(400, 'اكتب نص اعتراض الموظف');
            if (db.prepare("SELECT 1 FROM hr_violation_settlements WHERE violation_id = ? AND reversed_at IS NULL").get(v.id)) throw err(400, 'بدأت التسوية — اعكسها أولاً إن قُبل الاعتراض');
            set({ status: 'appealed' });
            step(db, v.id, 'appeal', text, actor);
            break;
        }
        case 'rule_appeal': {
            if (!actor.manager) throw err(403, 'البت في الاعتراض للإدارة');
            need(['appealed'], 'البت في الاعتراض');
            const outcome = String(input.outcome || '');
            if (!text) throw err(400, 'اكتب مبررات البت في الاعتراض');
            if (outcome === 'upheld') {
                // The decision stands; it still needs its own independent approval if it had none
                set({ status: v.approved_by ? 'approved' : 'decided' });
            } else if (outcome === 'redecide') {
                set({ status: 'investigating', approved_by: null, approved_at: null });
            } else if (outcome === 'cancel') {
                for (const e of people) db.prepare('UPDATE hr_violation_employees SET share_bz = 0 WHERE violation_id = ? AND employee_id = ?').run(v.id, e);
                set({ status: 'closed', liability: 'none', decided_bz: 0 });
            } else throw err(400, 'اختر: تأييد القرار، أو إعادة القرار، أو إلغاء المسؤولية');
            step(db, v.id, 'appeal_ruling', `${outcome === 'upheld' ? 'تأييد' : outcome === 'redecide' ? 'إعادة القرار' : 'إلغاء المسؤولية'} — ${text}`, actor);
            break;
        }
        case 'external_paid': {
            if (v.nature !== 'external_fine') throw err(400, 'لغرامات الجهات الخارجية فقط');
            if (v.external_paid_on) throw err(400, 'سُجّل سداد الجهة الخارجية من قبل');
            set({ external_paid_on: optDate(input.date, 'تاريخ السداد') || today(), external_paid_ref: optText(input.reference, 60) });
            step(db, v.id, 'external_paid', optText(input.reference, 60), actor);
            break;
        }
        case 'cancel': {
            need(['recorded', 'notified', 'investigating', 'decided'], 'الإلغاء');
            if (!text) throw err(400, 'اكتب سبب الإلغاء');
            set({ status: 'cancelled' });
            step(db, v.id, 'cancel', text, actor);
            break;
        }
        case 'note': {
            if (!text) throw err(400, 'اكتب الملاحظة');
            step(db, v.id, 'note', text, actor);
            break;
        }
        default: throw err(400, 'إجراء غير معروف');
        }
        return v.id;
    });
}

/* ------------------------------ Deduction rules ------------------------------ */

function rules(db) {
    ensureTables(db);
    return db.prepare('SELECT * FROM hr_deduction_rules ORDER BY id DESC').all().map((r) => ({ ...r, nature_label: NATURES[r.nature] }));
}

function addRule(db, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'قواعد الاستقطاع للإدارة');
    if (!NATURES[input.nature]) throw err(400, 'اختر طبيعة الالتزام');
    const title = optText(input.title, 200);
    const legal = optText(input.legal_reference, 1000);
    if (!title || !legal) throw err(400, 'اكتب عنوان القاعدة ومرجعها القانوني (المادة والقرار)، بعد مراجعة مختص');
    const from = optDate(input.effective_from, 'تاريخ السريان', true);
    const to = optDate(input.effective_to, 'نهاية السريان');
    if (to && to < from) throw err(400, 'النهاية قبل البداية');
    const max = input.max_percent === undefined || input.max_percent === null || input.max_percent === '' ? null : Number(input.max_percent);
    if (max !== null && !(max > 0 && max <= 100)) throw err(400, 'الحد الأقصى نسبة من 0 إلى 100');
    return Number(db.prepare(`INSERT INTO hr_deduction_rules (nature, title, legal_reference, max_percent, effective_from, effective_to, created_by, created_by_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(input.nature, title, legal, max, from, to, actor.name, actor.id ?? null).lastInsertRowid);
}

function ruleAction(db, id, action, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'قواعد الاستقطاع للإدارة');
    const r = db.prepare('SELECT * FROM hr_deduction_rules WHERE id = ?').get(Number(id));
    if (!r) throw err(404, 'القاعدة غير موجودة');
    if (action === 'approve') {
        if (r.status !== 'draft') throw err(400, 'القاعدة ليست مسودة');
        if (accountKey(r.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد القاعدة مدير غير الذي كتبها');
        db.prepare("UPDATE hr_deduction_rules SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?").run(actor.name, r.id);
    } else if (action === 'retire') {
        db.prepare("UPDATE hr_deduction_rules SET status = 'retired' WHERE id = ?").run(r.id);
    } else throw err(400, 'إجراء غير معروف');
    return r.id;
}

const ruleFor = (db, nature, on) => db.prepare(`SELECT * FROM hr_deduction_rules WHERE status = 'approved' AND nature = ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)
    ORDER BY effective_from DESC, id DESC LIMIT 1`).get(nature, on, on) || null;

/* ------------------------------ Settling ------------------------------ */

function settle(db, id, input, actor) {
    ensureTables(db);
    return tx(db, () => {
        const v = db.prepare('SELECT * FROM hr_violations WHERE id = ?').get(Number(id));
        if (!v) throw err(404, 'المخالفة غير موجودة');
        if (v.status !== 'approved') throw err(400, 'تُسوّى المخالفة بعد اعتماد قرارها، ولا تُسوّى وهي معترض عليها');
        const p = db.prepare('SELECT * FROM hr_violation_employees WHERE violation_id = ? AND employee_id = ?').get(v.id, Number(input.employee_id));
        if (!p || !p.share_bz) throw err(400, 'لا شيء على هذا الموظف في القرار');
        if (!SETTLE_METHODS[input.method]) throw err(400, 'اختر طريقة التسوية');
        const amount = toBz(input.amount);
        const s = settledOf(db, v.id, p.employee_id);
        const left = p.share_bz - s.paid - s.authorized;
        if (amount > left) throw err(400, `المبلغ أكبر من المتبقي على الموظف (${(left / 1000).toFixed(3)} ر.ع) — لا يُحصّل المبلغ مرتين`);
        const on = optDate(input.paid_on, 'التاريخ') || today();
        let status = 'paid';
        let rule = null;
        if (input.method === 'payroll') {
            rule = ruleFor(db, v.nature, on);
            if (!rule) throw err(400, `لا توجد قاعدة استقطاع معتمدة وسارية لـ«${NATURES[v.nature]}» — لا يُستقطع من الراتب قبل أن تكتب الإدارة القاعدة بمرجعها القانوني ويعتمدها مدير آخر`);
            status = 'authorized'; // waits for the payroll (phase 5): not paid yet
        }
        db.prepare(`INSERT INTO hr_violation_settlements (violation_id, employee_id, amount_bz, method, status, rule_id, paid_on, reference, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(v.id, p.employee_id, amount, input.method, status, rule ? rule.id : null, status === 'paid' ? on : null, optText(input.reference, 60), actor.name);
        step(db, v.id, 'settlement', `${(amount / 1000).toFixed(3)} ر.ع — ${SETTLE_METHODS[input.method]}${rule ? ` (القاعدة: ${rule.title})` : ''}`, actor);
        // Every share paid in full → settled
        const open = db.prepare('SELECT employee_id, share_bz FROM hr_violation_employees WHERE violation_id = ? AND share_bz > 0').all(v.id)
            .some((x) => settledOf(db, v.id, x.employee_id).paid < x.share_bz);
        if (!open) db.prepare("UPDATE hr_violations SET status = 'settled' WHERE id = ?").run(v.id);
        return v.id;
    });
}

function reverseSettlement(db, id, settlementId, reason, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'عكس التسوية للإدارة');
    const why = optText(reason, 300);
    if (!why) throw err(400, 'اكتب سبب العكس');
    return tx(db, () => {
        const s = db.prepare('SELECT * FROM hr_violation_settlements WHERE id = ? AND violation_id = ?').get(Number(settlementId), Number(id));
        if (!s) throw err(404, 'التسوية غير موجودة');
        if (s.reversed_at) throw err(400, 'عُكست من قبل');
        // Reserved by an approved payroll run (phase 5) and not yet paid: the run deducts it — correct it with a supplementary run after payment
        if (s.status === 'authorized' && s.payroll_run_id) throw err(400, `الاستقطاع محجوز في مسير رواتب معتمد (#${s.payroll_run_id}) — لا يُعكس قبل دفع المسير، والتصحيح بعده بمسير تكميلي`);
        db.prepare("UPDATE hr_violation_settlements SET reversed_at = datetime('now'), reversed_by = ?, reverse_reason = ? WHERE id = ?").run(actor.name, why, s.id);
        db.prepare("UPDATE hr_violations SET status = 'approved' WHERE id = ? AND status = 'settled'").run(s.violation_id);
        step(db, s.violation_id, 'reversal', `${(s.amount_bz / 1000).toFixed(3)} ر.ع — ${why}`, actor);
        return s.violation_id;
    });
}

/* What an employee owes for violations (approved decisions only, after what was paid and authorized) */
function owedBy(db, employeeId) {
    ensureTables(db);
    const rows = db.prepare(`SELECT ve.violation_id, ve.share_bz FROM hr_violation_employees ve JOIN hr_violations v ON v.id = ve.violation_id
        WHERE ve.employee_id = ? AND v.status IN ('approved', 'settled') AND ve.share_bz > 0`).all(Number(employeeId));
    let owed = 0;
    let authorized = 0;
    for (const r of rows) { const s = settledOf(db, r.violation_id, Number(employeeId)); owed += r.share_bz - s.paid - s.authorized; authorized += s.authorized; }
    return { outstanding: omr(owed), authorized_for_payroll: omr(authorized) };
}

/* The employee's own: violations they were notified of (no investigation notes of others) */
function mine(db, employeeId) {
    ensureTables(db);
    return db.prepare(`SELECT v.* FROM hr_violations v JOIN hr_violation_employees ve ON ve.violation_id = v.id
        WHERE ve.employee_id = ? AND v.notified_on IS NOT NULL AND v.status != 'cancelled' ORDER BY v.id DESC`).all(Number(employeeId))
        .map((v) => { const x = view(db, v); return { id: x.id, internal_no: x.internal_no, type_name: x.type_name, nature_label: x.nature_label, occurred_on: x.occurred_on,
            notified_on: x.notified_on, description: x.description, status: x.status, status_label: x.status_label, liability_label: x.liability_label, decision_reason: x.status === 'decided' ? null : x.decision_reason,
            my_share: (x.employees.find((p) => p.employee_id === Number(employeeId)) || {}).share || 0 }; });
}

function summary(db) {
    ensureTables(db);
    const n = (s) => db.prepare(`SELECT COUNT(*) AS n FROM hr_violations WHERE status IN (${s.map(() => '?').join(', ')})`).get(...s).n;
    return { open: n(['recorded', 'notified', 'investigating']), awaiting_approval: n(['decided']), appealed: n(['appealed']), to_settle: n(['approved']),
        rules_approved: db.prepare("SELECT COUNT(*) AS n FROM hr_deduction_rules WHERE status = 'approved'").get().n };
}

module.exports = {
    CATEGORIES, NATURES, STATES, LIABILITY, STEPS, SETTLE_METHODS, ensureTables, list, get, create, act, rules, addRule, ruleAction, ruleFor,
    settle, reverseSettlement, owedBy, mine, summary, types: (db) => { ensureTables(db); return db.prepare('SELECT * FROM hr_violation_types ORDER BY id').all(); }
};
