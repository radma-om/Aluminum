/* =============================================================
   الموارد البشرية — المرحلة 4 (3.78.0): محرك المكافآت والعمولات بسياسات وإصدارات.
   الخطة: docs/hr/2026-12-17-hr-payroll-plan.md (القسم 4د). للمديرين فقط.
   - A policy has dated versions (basis, rate or fixed amount, threshold / tiers, cap, who it applies to,
     a team split). A version is written as a draft and approved by a manager other than its author; an
     approved version is never edited — a new one is added. No rate is set by default.
   - Calculating a month turns the business events into transactions, ONE per policy, event and
     beneficiary (a unique index): running it again, or a new version, never pays an event twice, and a
     new rate never touches what was counted before. Each transaction keeps a copy of the version, the
     basis and the sources it was computed from.
   - Bases, read from the existing data (src/bonuses.js and src/costs.js — not copied):
       sales_net        an invoice once half of it is paid (as «المكافآت»): before VAT, without installation,
                        delivery and services — to the quote's owner
       gross_profit     the same invoice, its price before VAT less its recorded cost. A missing cost is never
                        taken as zero: the transaction waits «بانتظار التكلفة»
       collection       each payment received (before VAT) — to the invoice's owner; never more than the invoice
       installation_fee each installation order completed — to its technician (as «المكافآت»)
       fixed_per_job    a fixed amount per installation order completed
       monthly_sales / monthly_installation   the month's total of the above per person, over a target, with
                        tiers (marginal or on the whole) — what «المكافآت والعمولات» does today
   - Status: pending_cost → calculated → approved (a manager other than the one who calculated) →
     posted (to the payroll, phase 5) → paid. Before approval a figure follows its source; after it, a
     change becomes a reversal transaction (approved again), never an edit or a deletion.
   - A split (60:40…) is shared in whole baisa; the baisa left by rounding goes to the largest shares first
     (then in the order written), so the shares always add up to the commission.
   ============================================================= */
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const optText = (v, n) => (v === undefined || v === null || String(v).trim() === '' ? null : clip(v, n));
const { toBz, omr } = require('./hr-finance');
const bonuses = require('./bonuses');
const accountKey = (id) => (id === null || id === undefined ? 'owner' : `u:${Number(id)}`);
const parse = (s, f) => { try { return JSON.parse(s) ?? f; } catch { return f; } };
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const toBzNum = (n) => Math.round(Number(n || 0) * 1000);

const KINDS = { sales: 'عمولة مبيعات', collection: 'عمولة تحصيل', installation: 'مكافأة تركيب', maintenance: 'مكافأة صيانة', production: 'مكافأة إنتاج', performance: 'مكافأة أداء', exceptional: 'مكافأة استثنائية' };
const BASES = {
    sales_net: 'صافي المبيعات المؤهلة (قبل الضريبة، بدون التركيب والتوصيل والخدمات) — لكل فاتورة',
    gross_profit: 'الربح الإجمالي للفاتورة (السعر قبل الضريبة − التكلفة المسجلة)',
    collection: 'المبلغ المحصل فعلاً (قبل الضريبة) — لكل دفعة',
    installation_fee: 'مبلغ التركيب لكل أمر تركيب مكتمل',
    fixed_per_job: 'مبلغ ثابت لكل أمر تركيب مكتمل',
    monthly_sales: 'مجموع مبيعات الشهر فوق الهدف (بالشرائح)',
    monthly_installation: 'مجموع مبالغ التركيب في الشهر (بالشرائح)'
};
const STATES = { pending_cost: 'بانتظار التكلفة', calculated: 'محسوبة — بانتظار الاعتماد', approved: 'معتمدة', posted: 'مُرحّلة للمسير', paid: 'مدفوعة', void: 'لاغية' };

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function ensureTables(db) {
    require('./hr').ensureTables(db);
    db.exec(`
        CREATE TABLE IF NOT EXISTS hr_incentive_policies (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL,
            kind        TEXT NOT NULL,
            source      TEXT,
            notes       TEXT,
            created_by  TEXT, created_by_id INTEGER,
            created_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS hr_incentive_source ON hr_incentive_policies(source) WHERE source IS NOT NULL;
        CREATE TABLE IF NOT EXISTS hr_incentive_versions (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            policy_id       INTEGER NOT NULL REFERENCES hr_incentive_policies(id),
            version         INTEGER NOT NULL,
            basis           TEXT NOT NULL,
            rate_percent    REAL,
            fixed_bz        INTEGER,
            threshold_bz    INTEGER NOT NULL DEFAULT 0,
            tiers_json      TEXT,
            tier_mode       TEXT NOT NULL DEFAULT 'marginal',
            cap_bz          INTEGER,
            scope_json      TEXT NOT NULL DEFAULT '{}',
            split_json      TEXT,
            effective_from  TEXT NOT NULL,
            effective_to    TEXT,
            status          TEXT NOT NULL DEFAULT 'draft',
            created_by      TEXT, created_by_id INTEGER,
            approved_by     TEXT, approved_at TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (policy_id, version)
        );
        CREATE TABLE IF NOT EXISTS hr_incentive_txns (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            policy_id       INTEGER NOT NULL REFERENCES hr_incentive_policies(id),
            version_id      INTEGER NOT NULL REFERENCES hr_incentive_versions(id),
            event_key       TEXT NOT NULL,
            period          TEXT NOT NULL,
            user_id         INTEGER,
            is_reversal     INTEGER NOT NULL DEFAULT 0,
            reversal_of     INTEGER REFERENCES hr_incentive_txns(id),
            basis_bz        INTEGER NOT NULL DEFAULT 0,
            amount_bz       INTEGER NOT NULL DEFAULT 0,
            status          TEXT NOT NULL,
            detail_json     TEXT NOT NULL DEFAULT '{}',
            note            TEXT,
            calculated_by   TEXT, calculated_by_id INTEGER,
            approved_by     TEXT, approved_at TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        -- One transaction per policy, event and beneficiary (and one reversal of it): never counted twice
        CREATE UNIQUE INDEX IF NOT EXISTS hr_incentive_once ON hr_incentive_txns(policy_id, event_key, IFNULL(user_id, 0), is_reversal);
        -- 3.82.1: settings (the cutover from «المكافآت والعمولات»), and conflicts left for the management (HR-F07/F08)
        CREATE TABLE IF NOT EXISTS hr_incentive_settings (
            key   TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS hr_incentive_conflicts (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            period      TEXT NOT NULL,
            event_key   TEXT NOT NULL,
            user_id     INTEGER,
            group_key   TEXT NOT NULL,
            policies    TEXT NOT NULL,
            created_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS hr_incentive_conflicts_period ON hr_incentive_conflicts(period);
    `);
    // Conflict group and «may be added on top» of a version (approved with it, HR-F08)
    const vcols = db.prepare('PRAGMA table_info(hr_incentive_versions)').all().map((c) => c.name);
    if (!vcols.includes('conflict_group')) db.exec('ALTER TABLE hr_incentive_versions ADD COLUMN conflict_group TEXT');
    if (!vcols.includes('stackable')) db.exec('ALTER TABLE hr_incentive_versions ADD COLUMN stackable INTEGER NOT NULL DEFAULT 0');
}

/* ------------------------------ Policies and versions ------------------------------ */

function cleanVersion(db, input) {
    if (!BASES[input.basis]) throw err(400, 'اختر أساس الاحتساب');
    const monthly = input.basis.startsWith('monthly_');
    const rate = input.rate_percent === undefined || input.rate_percent === null || input.rate_percent === '' ? null : Number(input.rate_percent);
    if (rate !== null && !(rate >= 0 && rate <= 100)) throw err(400, 'النسبة من 0 إلى 100');
    const fixed = input.fixed === undefined || input.fixed === null || input.fixed === '' ? null : toBz(input.fixed, 'المبلغ الثابت');
    if (input.basis === 'fixed_per_job' ? !fixed : rate === null && !(Array.isArray(input.tiers) && input.tiers.length)) throw err(400, input.basis === 'fixed_per_job' ? 'اكتب المبلغ الثابت' : 'اكتب النسبة (أو الشرائح)');
    const tiers = Array.isArray(input.tiers) && input.tiers.length ? input.tiers.map((t) => {
        const pct = Number(t.percent);
        if (!(pct >= 0 && pct <= 100)) throw err(400, 'نسبة الشريحة من 0 إلى 100');
        return { from_bz: toBz(t.from ?? 0, 'بداية الشريحة', { allowZero: true }), percent: pct };
    }).sort((a, b) => a.from_bz - b.from_bz) : null;
    if (tiers && !monthly) throw err(400, 'الشرائح للأسس الشهرية فقط');
    if (tiers && tiers[0].from_bz !== 0) throw err(400, 'أول شريحة تبدأ من 0 (فوق الهدف)');
    if (!['marginal', 'whole'].includes(input.tier_mode || 'marginal')) throw err(400, 'طريقة الشرائح: هامشية أو على الإجمالي');
    const scope = { user_ids: Array.isArray(input.user_ids) ? [...new Set(input.user_ids.map(Number).filter(Boolean))] : [], roles: Array.isArray(input.roles) ? input.roles.filter((r) => ['staff', 'marketer', 'technician', 'manager'].includes(r)) : [] };
    for (const u of scope.user_ids) if (!db.prepare('SELECT 1 FROM staff_users WHERE id = ?').get(u)) throw err(400, 'حساب غير موجود في النطاق');
    if (!scope.user_ids.length && !scope.roles.length) throw err(400, 'حدد على من تنطبق السياسة (موظفون أو أدوار)');
    let split = null;
    if (Array.isArray(input.split) && input.split.length) {
        if (monthly) throw err(400, 'التوزيع على فريق للأسس لكل حدث فقط');
        split = input.split.map((s) => ({ user_id: Number(s.user_id), percent: Number(s.percent) }));
        if (split.some((s) => !db.prepare('SELECT 1 FROM staff_users WHERE id = ?').get(s.user_id) || !(s.percent > 0))) throw err(400, 'توزيع الفريق: حساب ونسبة أكبر من صفر لكل فرد');
        if (Math.abs(split.reduce((s, x) => s + x.percent, 0) - 100) > 0.001) throw err(400, 'مجموع نسب التوزيع يجب أن يكون 100%');
    }
    const from = String(input.effective_from || '');
    if (!isMonth(from)) throw err(400, 'شهر بداية السريان بصيغة YYYY-MM');
    const to = input.effective_to ? String(input.effective_to) : null;
    if (to && (!isMonth(to) || to < from)) throw err(400, 'شهر نهاية السريان غير صالح');
    return {
        basis: input.basis, rate_percent: rate, fixed_bz: fixed, threshold_bz: input.threshold ? toBz(input.threshold, 'الهدف / الحد الأدنى', { allowZero: true }) : 0,
        tiers_json: tiers ? JSON.stringify(tiers) : null, tier_mode: input.tier_mode || 'marginal',
        cap_bz: input.cap ? toBz(input.cap, 'السقف') : null, scope_json: JSON.stringify(scope), split_json: split ? JSON.stringify(split) : null,
        effective_from: from, effective_to: to,
        // HR-F08: policies of one group are exclusive on an event (the most specific wins) unless a version allows stacking
        conflict_group: optText(input.conflict_group, 40), stackable: input.stackable ? 1 : 0
    };
}

function createPolicy(db, input, actor, { source = null } = {}) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'سياسات العمولات للإدارة');
    const name = optText(input.name, 120);
    if (!name) throw err(400, 'اكتب اسم السياسة');
    if (!KINDS[input.kind]) throw err(400, 'اختر نوع السياسة');
    return tx(db, () => {
        const v = cleanVersion(db, input);
        const id = Number(db.prepare('INSERT INTO hr_incentive_policies (name, kind, source, notes, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?)')
            .run(name, input.kind, source, optText(input.notes, 1000), actor.name, actor.id ?? null).lastInsertRowid);
        addVersionRow(db, id, 1, v, actor);
        return id;
    });
}

function addVersionRow(db, policyId, version, v, actor) {
    const cols = Object.keys(v);
    db.prepare(`INSERT INTO hr_incentive_versions (policy_id, version, ${cols.join(', ')}, created_by, created_by_id) VALUES (?, ?, ${cols.map(() => '?').join(', ')}, ?, ?)`)
        .run(policyId, version, ...cols.map((c) => v[c]), actor.name, actor.id ?? null);
}

function addVersion(db, policyId, input, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'سياسات العمولات للإدارة');
    return tx(db, () => {
        if (!db.prepare('SELECT 1 FROM hr_incentive_policies WHERE id = ?').get(Number(policyId))) throw err(404, 'السياسة غير موجودة');
        const v = cleanVersion(db, input);
        const last = db.prepare('SELECT MAX(version) AS v FROM hr_incentive_versions WHERE policy_id = ?').get(Number(policyId)).v || 0;
        addVersionRow(db, Number(policyId), last + 1, v, actor);
        return Number(policyId);
    });
}

const overlaps = (a, b) => a.effective_from <= (b.effective_to || '9999-12') && b.effective_from <= (a.effective_to || '9999-12');

function versionAction(db, versionId, action, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'سياسات العمولات للإدارة');
    return tx(db, () => {
        const v = db.prepare('SELECT * FROM hr_incentive_versions WHERE id = ?').get(Number(versionId));
        if (!v) throw err(404, 'الإصدار غير موجود');
        if (action === 'approve') {
            if (v.status !== 'draft') throw err(400, 'الإصدار ليس مسودة');
            if (accountKey(v.created_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد الإصدار مدير غير الذي كتبه');
            // An earlier approved version open-ended: it ends the month before this one starts
            for (const o of db.prepare("SELECT * FROM hr_incentive_versions WHERE policy_id = ? AND status = 'approved' AND id != ?").all(v.policy_id, v.id)) {
                if (!overlaps(o, v)) continue;
                if (o.effective_from < v.effective_from && !o.effective_to) {
                    const [y, m] = v.effective_from.split('-').map(Number);
                    db.prepare('UPDATE hr_incentive_versions SET effective_to = ? WHERE id = ?').run(new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7), o.id);
                } else throw err(400, `يتداخل مع الإصدار ${o.version} المعتمد`);
            }
            db.prepare("UPDATE hr_incentive_versions SET status = 'approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?").run(actor.name, v.id);
        } else if (action === 'retire') {
            db.prepare("UPDATE hr_incentive_versions SET status = 'retired' WHERE id = ?").run(v.id);
        } else throw err(400, 'إجراء غير معروف');
        return v.policy_id;
    });
}

function policies(db) {
    ensureTables(db);
    const users = new Map(db.prepare('SELECT id, display_name FROM staff_users').all().map((u) => [u.id, u.display_name]));
    return db.prepare('SELECT * FROM hr_incentive_policies ORDER BY id DESC').all().map((p) => ({
        ...p, kind_label: KINDS[p.kind],
        versions: db.prepare('SELECT * FROM hr_incentive_versions WHERE policy_id = ? ORDER BY version DESC').all(p.id).map((v) => {
            const scope = parse(v.scope_json, {});
            return { ...v, basis_label: BASES[v.basis], fixed: v.fixed_bz == null ? null : omr(v.fixed_bz), threshold: omr(v.threshold_bz), cap: v.cap_bz == null ? null : omr(v.cap_bz),
                tiers: parse(v.tiers_json, null), scope, scope_names: (scope.user_ids || []).map((id) => users.get(id) || `#${id}`), split: parse(v.split_json, null),
                conflict_group: v.conflict_group || `${p.kind}:${v.basis}`, stackable: Boolean(v.stackable), priority: (scope.user_ids || []).length ? 'موظف محدد (أعلى)' : 'دور (عامة)',
                overlaps: v.status === 'retired' ? [] : overlapsOf(db, v) };
        })
    }));
}

/* ------------------------------ One source of commissions (HR-F07) ------------------------------ */
/* Before the cutover month the legacy «المكافآت والعمولات» statement is the source (it is approved and paid
   there); from it on, only these policies. The month is proposed by a manager and approved by another; until then
   the policies are not calculated (no two parallel sources). */
const setting = (db, key) => { const r = db.prepare('SELECT value FROM hr_incentive_settings WHERE key = ?').get(key); return r ? parse(r.value, null) : null; };
const putSetting = (db, key, value) => db.prepare('INSERT INTO hr_incentive_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

function cutover(db) { ensureTables(db); return setting(db, 'cutover'); }

function proposeCutover(db, month, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'شهر الانتقال للإدارة');
    if (!isMonth(month)) throw err(400, 'شهر الانتقال بصيغة YYYY-MM');
    const cur = cutover(db);
    if (cur && cur.status === 'approved') throw err(400, `شهر الانتقال معتمد (${cur.month}) — لا يُغيَّر بعد الاعتماد`);
    // Not a month already approved in the legacy statement (it is paid there)
    const closed = db.prepare("SELECT month FROM bonus_months WHERE month >= ? ORDER BY month LIMIT 1").get(month);
    if (closed) throw err(400, `كشف ${closed.month} معتمد في «المكافآت والعمولات» — اختر شهراً بعده`);
    putSetting(db, 'cutover', { month, status: 'proposed', proposed_by: actor.name, proposed_by_id: actor.id ?? null, at: new Date().toISOString() });
    return cutover(db);
}

function approveCutover(db, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'شهر الانتقال للإدارة');
    const cur = cutover(db);
    if (!cur || cur.status !== 'proposed') throw err(400, 'لا يوجد شهر انتقال مقترح');
    if (accountKey(cur.proposed_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد شهر الانتقال مدير غير الذي اقترحه');
    putSetting(db, 'cutover', { ...cur, status: 'approved', approved_by: actor.name, approved_at: new Date().toISOString() });
    return cutover(db);
}

/* The plans of «المكافآت والعمولات» (target and % per account) as draft policies — safe to run again: one policy
   per account (its source); a plan changed since becomes a NEW draft version (never an edit of an approved one);
   an unchanged one adds nothing. Returns the comparison. */
function importPlans(db, actor, month) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'سياسات العمولات للإدارة');
    if (!isMonth(month)) throw err(400, 'شهر بداية السريان بصيغة YYYY-MM');
    const report = [];
    let made = 0;
    let drafted = 0;
    for (const u of db.prepare('SELECT id, display_name, role, bonus_target, bonus_percent FROM staff_users WHERE bonus_percent > 0').all()) {
        const source = `bonuses:user:${u.id}`;
        const tech = u.role === 'technician';
        const plan = { rate_percent: Number(u.bonus_percent), threshold_bz: tech ? 0 : Math.round(Number(u.bonus_target || 0) * 1000) };
        const p = db.prepare('SELECT * FROM hr_incentive_policies WHERE source = ?').get(source);
        if (!p) {
            createPolicy(db, {
                name: `${tech ? 'مكافأة التركيب' : 'عمولة المبيعات'} الشهرية — ${u.display_name} (منقولة من «المكافآت والعمولات»)`, kind: tech ? 'installation' : 'sales',
                basis: tech ? 'monthly_installation' : 'monthly_sales', rate_percent: u.bonus_percent, threshold: tech ? 0 : String(Number(u.bonus_target || 0).toFixed(3)),
                user_ids: [u.id], effective_from: month, notes: 'نُقلت كما هي: تحتاج اعتماد مدير قبل أن تُحتسب'
            }, actor, { source });
            made++;
            report.push({ user: u.display_name, change: 'new', legacy: plan });
            continue;
        }
        const latest = db.prepare("SELECT * FROM hr_incentive_versions WHERE policy_id = ? AND status != 'retired' ORDER BY version DESC LIMIT 1").get(p.id);
        const same = latest && latest.rate_percent === plan.rate_percent && latest.threshold_bz === plan.threshold_bz;
        if (same) { report.push({ user: u.display_name, change: 'none', legacy: plan }); continue; }
        // Changed in the legacy screen: a new version to approve, dated — what was counted keeps its version
        addVersion(db, p.id, { basis: latest ? latest.basis : (tech ? 'monthly_installation' : 'monthly_sales'), rate_percent: plan.rate_percent,
            threshold: (plan.threshold_bz / 1000).toFixed(3), user_ids: [u.id], effective_from: month }, actor);
        drafted++;
        report.push({ user: u.display_name, change: 'new_version', legacy: plan, current: latest ? { rate_percent: latest.rate_percent, threshold_bz: latest.threshold_bz, status: latest.status } : null });
    }
    return { made, drafted, report };
}

/* After the cutover a change made in the legacy screen is a draft version of the policy — not an edit of a rate */
function draftFromLegacy(db, userId, { target, percent, effective_from }, actor) {
    ensureTables(db);
    const cut = cutover(db);
    const u = db.prepare('SELECT id, display_name, role FROM staff_users WHERE id = ?').get(Number(userId));
    if (!u) throw err(404, 'الموظف غير موجود');
    const p = db.prepare('SELECT * FROM hr_incentive_policies WHERE source = ?').get(`bonuses:user:${u.id}`);
    const from = isMonth(effective_from) ? effective_from : cut.month;
    if (from < cut.month) throw err(400, 'السريان لا يسبق شهر الانتقال');
    const tech = u.role === 'technician';
    const input = { basis: tech ? 'monthly_installation' : 'monthly_sales', rate_percent: percent, threshold: tech ? 0 : String(Number(target || 0).toFixed(3)), user_ids: [u.id], effective_from: from };
    if (!p) return { policy_id: createPolicy(db, { ...input, name: `${tech ? 'مكافأة التركيب' : 'عمولة المبيعات'} الشهرية — ${u.display_name}`, kind: tech ? 'installation' : 'sales', notes: 'من «المكافآت والعمولات» بعد الانتقال' }, actor, { source: `bonuses:user:${u.id}` }), draft: true };
    addVersion(db, p.id, input, actor);
    return { policy_id: p.id, draft: true };
}

/* Approved versions of the same group whose scope and months overlap this one (shown before approving it) */
function overlapsOf(db, v) {
    const scope = parse(v.scope_json, {});
    const kind = (db.prepare('SELECT kind FROM hr_incentive_policies WHERE id = ?').get(v.policy_id) || {}).kind;
    return db.prepare(`SELECT o.*, p.name, p.kind FROM hr_incentive_versions o JOIN hr_incentive_policies p ON p.id = o.policy_id
        WHERE o.status = 'approved' AND o.policy_id != ? AND o.effective_from <= ? AND (o.effective_to IS NULL OR o.effective_to >= ?)`).all(v.policy_id, v.effective_to || '9999-12', v.effective_from)
        .filter((o) => (o.conflict_group || `${o.kind}:${o.basis}`) === (v.conflict_group || `${kind}:${v.basis}`))
        .filter((o) => { const s = parse(o.scope_json, {}); return (s.user_ids || []).some((x) => (scope.user_ids || []).includes(x)) || (s.roles || []).some((x) => (scope.roles || []).includes(x))
            || (scope.user_ids || []).length > 0 || (s.user_ids || []).length > 0; })
        .map((o) => ({ policy_id: o.policy_id, name: o.name, version: o.version, stackable: Boolean(o.stackable) }));
}

function conflicts(db, period) { ensureTables(db); return db.prepare('SELECT * FROM hr_incentive_conflicts WHERE period = ? ORDER BY id').all(String(period)).map((c) => ({ ...c, policies: parse(c.policies, []) })); }

/* ------------------------------ Calculation ------------------------------ */

/* The beneficiaries of an amount: the event's own person, or the team split (whole baisa; the rounding baisa
   to the largest shares first, then in the order written — the shares always add up to the amount) */
function distribute(amountBz, split, ownUserId) {
    if (!split) return ownUserId ? [{ user_id: ownUserId, amount_bz: amountBz, share: 100 }] : [];
    const raw = split.map((s, i) => ({ ...s, i, exact: amountBz * s.percent / 100 }));
    raw.forEach((r) => { r.amount_bz = Math.floor(r.exact); r.rest = r.exact - r.amount_bz; });
    let left = amountBz - raw.reduce((s, r) => s + r.amount_bz, 0);
    for (const r of [...raw].sort((a, b) => b.rest - a.rest || b.percent - a.percent || a.i - b.i)) { if (left <= 0) break; r.amount_bz += 1; left -= 1; }
    return raw.map((r) => ({ user_id: r.user_id, amount_bz: r.amount_bz, share: r.percent }));
}

/* The commission on a month's total over the target: tiers marginal (each slice at its own %) or whole (the % of the
   tier reached on all of it) */
function tiered(baseBz, v) {
    const over = Math.max(0, baseBz - v.threshold_bz);
    const tiers = parse(v.tiers_json, null);
    if (!tiers) return Math.round(over * (v.rate_percent || 0) / 100);
    if (v.tier_mode === 'whole') {
        const t = [...tiers].reverse().find((x) => over >= x.from_bz) || tiers[0];
        return Math.round(over * t.percent / 100);
    }
    let total = 0;
    tiers.forEach((t, i) => {
        const end = i + 1 < tiers.length ? tiers[i + 1].from_bz : Infinity;
        if (over > t.from_bz) total += (Math.min(over, end) - t.from_bz) * t.percent / 100;
    });
    return Math.round(total);
}

const userByName = (db) => {
    const m = new Map();
    for (const u of db.prepare('SELECT id, display_name FROM staff_users').all()) if (!m.has(u.display_name)) m.set(u.display_name, u.id);
    return m;
};

/* The business events of a month for a basis: [{ key, user_id, basis_bz, detail, pending_cost? }] */
function eventsFor(db, basis, month, settings, cache) {
    const names = cache.names || (cache.names = userByName(db));
    const sales = () => {
        if (cache.sales) return cache.sales;
        const all = cache.all || (cache.all = bonuses.invoicesWithPayments(db));
        const done = new Map();
        cache.sales = all.filter((i) => i.qualified_on && i.qualified_on.slice(0, 7) === month).map((i) => {
            const inv = bonuses.withBase(db, i, done);
            const row = db.prepare('SELECT details_json FROM invoices WHERE id = ?').get(i.id);
            const d = parse(row && row.details_json, {}) || {};
            return { ...inv, owner_id: d.created_by_id != null ? Number(d.created_by_id) : names.get(inv.owner) ?? null };
        });
        return cache.sales;
    };
    if (basis === 'sales_net') return sales().map((i) => ({ key: `inv:${i.id}`, user_id: i.owner_id, basis_bz: toBzNum(i.base), detail: { invoice: i.number, customer: i.customer_name, qualified_on: i.qualified_on } }));
    if (basis === 'gross_profit') {
        return sales().map((i) => {
            const inv = require('./invoices').get(db, i.id);
            const c = require('./costs').recordCost(db, inv, settings);
            const detail = { invoice: i.number, customer: i.customer_name, subtotal: inv.subtotal, cost: c.cost, missing: c.missing };
            // A cost not recorded is never zero: the commission waits until it is
            if (c.missing.length) return { key: `inv:${i.id}`, user_id: i.owner_id, basis_bz: 0, detail, pending_cost: true };
            return { key: `inv:${i.id}`, user_id: i.owner_id, basis_bz: Math.max(0, toBzNum(inv.subtotal) - toBzNum(c.cost)), detail };
        });
    }
    if (basis === 'collection') {
        return db.prepare(`SELECT p.id, p.amount, p.paid_on, i.id AS invoice_id, i.number, i.vat_percent, i.details_json, i.created_by FROM payments p JOIN invoices i ON i.id = p.invoice_id
            WHERE i.status = 'issued' AND substr(p.paid_on, 1, 7) = ?`).all(month).map((p) => {
            const d = parse(p.details_json, {}) || {};
            const owner = d.created_by_id != null ? Number(d.created_by_id) : names.get(d.created_by || p.created_by) ?? null;
            const before = Math.round(toBzNum(p.amount) * 100 / (100 + (Number(p.vat_percent) || 0)));
            return { key: `pay:${p.id}`, user_id: owner, basis_bz: before, detail: { invoice: p.number, paid_on: p.paid_on, amount: Number(p.amount) } };
        });
    }
    if (basis === 'installation_fee' || basis === 'fixed_per_job') {
        const orders = cache.orders || (cache.orders = bonuses.installationsOf(db, month));
        // An order counted before, or on a cancelled invoice, earns nothing
        return orders.filter((o) => (basis === 'installation_fee' ? o.fee > 0 : !/ملغاة|احتُسب/.test(o.note || '')))
            .map((o) => ({ key: `wo:${o.id}`, user_id: o.technician_id, basis_bz: toBzNum(o.fee), detail: { order: o.number, customer: o.customer_name, date: o.date } }));
    }
    if (basis === 'monthly_sales' || basis === 'monthly_installation') {
        const s = cache.statement || (cache.statement = bonuses.compute(db, month));
        return s.people.filter((p) => p.kind === (basis === 'monthly_sales' ? 'sales' : 'technician'))
            .map((p) => ({ key: `month:${month}`, user_id: p.user_id, basis_bz: toBzNum(p.base), detail: { month, count: p.count } }));
    }
    return [];
}

function inScope(db, v, userId) {
    if (!userId) return false;
    const scope = parse(v.scope_json, {});
    if ((scope.user_ids || []).includes(userId)) return true;
    const u = db.prepare('SELECT role FROM staff_users WHERE id = ?').get(userId);
    return Boolean(u && (scope.roles || []).includes(u.role));
}

/* The amount of an event under a version (its rate, fixed amount, target and tiers) */
function amountFor(v, ev) {
    if (ev.pending_cost) return 0;
    if (v.basis === 'fixed_per_job') return v.fixed_bz;
    if (v.basis.startsWith('monthly_')) return tiered(ev.basis_bz, v);
    return Math.round(ev.basis_bz * (v.rate_percent || 0) / 100);
}

/* Turn the month's events into transactions — safe to run again: it never adds an event twice.
   - Not approved yet: the transaction follows its source (amount, cost recorded, gone → void, back → live again),
     and whoever recalculated it is recorded (they do not approve it then).
   - Approved: never edited. When its source changes (an invoice cancelled, a month's total lower, a payment
     deleted) an adjustment transaction for the difference is added, to be approved; the original stays.
   - The amount of an approved event is always computed with the version it was counted under: a new rate
     never changes it. */
function calculate(db, month, actor, { settings = require('./db').getSettings(db) } = {}) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'احتساب العمولات للإدارة');
    if (!isMonth(month)) throw err(400, 'الشهر بصيغة YYYY-MM');
    // HR-F07: one source of commissions per month — the cutover approved by the management
    const cut = cutover(db);
    if (!cut || cut.status !== 'approved') throw err(400, 'لم يُعتمد شهر الانتقال من «المكافآت والعمولات» — قرار الإدارة قبل احتساب السياسات (منع الازدواج)');
    if (month < cut.month) throw err(400, `${month} قبل شهر الانتقال (${cut.month}) — عمولته في «المكافآت والعمولات»`);
    const out = { added: 0, updated: 0, pending_cost: 0, reversals: 0, voided: 0, conflicts: 0 };
    const cache = {};
    const by = [actor.name, actor.id ?? null];
    const versionOf = (id) => db.prepare('SELECT v.*, p.name FROM hr_incentive_versions v JOIN hr_incentive_policies p ON p.id = v.policy_id WHERE v.id = ?').get(id);
    const snapshot = (v, ev, share, amount) => JSON.stringify({ ...ev.detail, policy: v.name, version: v.version, basis: v.basis, rate_percent: v.rate_percent, fixed_bz: v.fixed_bz,
        threshold_bz: v.threshold_bz, tiers: parse(v.tiers_json, null), tier_mode: v.tier_mode, share_percent: share.share, event_amount_bz: amount });
    // The cap of the period, per person and policy (what else this person earned of it this month)
    const capped = (v, userId, eventKey, amt) => {
        if (v.cap_bz == null) return [amt, null];
        const soFar = db.prepare(`SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_incentive_txns WHERE policy_id = ? AND period = ? AND IFNULL(user_id, 0) = ? AND status != 'void'
            AND event_key != ?`).get(v.policy_id, month, userId || 0, eventKey).s;
        return soFar + amt > v.cap_bz ? [Math.max(0, v.cap_bz - soFar), `السقف ${(v.cap_bz / 1000).toFixed(3)} ر.ع`] : [amt, null];
    };
    /* An approved original: bring the approved + pending adjustments to what it should be now */
    const reconcileApproved = (orig, desired, why) => {
        const adjs = db.prepare("SELECT * FROM hr_incentive_txns WHERE policy_id = ? AND event_key = ? AND IFNULL(user_id, 0) = ? AND is_reversal > 0 AND status != 'void' ORDER BY is_reversal")
            .all(orig.policy_id, orig.event_key, orig.user_id || 0);
        const open = adjs.find((a) => a.status === 'calculated');
        const settled = orig.amount_bz + adjs.filter((a) => a !== open).reduce((s, a) => s + a.amount_bz, 0);
        const diff = desired - settled;
        if (open) {
            if (diff === 0) { db.prepare("UPDATE hr_incentive_txns SET status = 'void', note = 'لم يعد الفرق قائماً', updated_at = datetime('now') WHERE id = ?").run(open.id); out.voided++; }
            else if (diff !== open.amount_bz) {
                db.prepare("UPDATE hr_incentive_txns SET amount_bz = ?, basis_bz = ?, note = ?, calculated_by = ?, calculated_by_id = ?, updated_at = datetime('now') WHERE id = ?").run(diff, diff, why, ...by, open.id);
                out.updated++;
            }
            return;
        }
        if (diff === 0) return;
        const seq = (db.prepare('SELECT MAX(is_reversal) AS m FROM hr_incentive_txns WHERE policy_id = ? AND event_key = ? AND IFNULL(user_id, 0) = ?').get(orig.policy_id, orig.event_key, orig.user_id || 0).m || 0) + 1;
        db.prepare(`INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, is_reversal, reversal_of, basis_bz, amount_bz, status, detail_json, note, calculated_by, calculated_by_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'calculated', ?, ?, ?, ?)`).run(orig.policy_id, orig.version_id, orig.event_key, orig.period, orig.user_id, seq, orig.id, diff, diff, orig.detail_json, why, ...by);
        out.reversals++;
    };
    return tx(db, () => {
        const versions = db.prepare(`SELECT v.*, p.name FROM hr_incentive_versions v JOIN hr_incentive_policies p ON p.id = v.policy_id
            WHERE v.status = 'approved' AND v.effective_from <= ? AND (v.effective_to IS NULL OR v.effective_to >= ?)`).all(month, month);
        const seen = new Set();
        // HR-F08: gather every (version, event, beneficiary), then keep per conflict group only the most specific
        // policy (a policy naming the person before one for their role); stacking only where a version allows it;
        // a tie at the top is a conflict left to the management (no transaction, approval of the month blocked)
        db.prepare('DELETE FROM hr_incentive_conflicts WHERE period = ?').run(month);
        const candidates = [];
        for (const v of versions) {
            const split = parse(v.split_json, null);
            for (const ev of eventsFor(db, v.basis, month, settings, cache)) {
                if (!inScope(db, v, ev.user_id)) continue;
                for (const share of distribute(amountFor(v, ev), split, ev.user_id)) candidates.push({ v, ev, share });
            }
        }
        const kinds = new Map(db.prepare('SELECT id, kind FROM hr_incentive_policies').all().map((p) => [p.id, p.kind]));
        const priority = (v, userId) => ((parse(v.scope_json, {}).user_ids || []).includes(userId) ? 2 : 1);
        const groups = new Map();
        for (const c of candidates) {
            // Default group: same kind and basis (a sales commission and a profit commission are distinct, both kept)
            const g = `${c.ev.key}|${c.share.user_id}|${c.v.conflict_group || `${kinds.get(c.v.policy_id)}:${c.v.basis}`}`;
            if (!groups.has(g)) groups.set(g, []);
            groups.get(g).push(c);
        }
        const chosen = [];
        const excluded = new Set();
        for (const [g, list] of groups) {
            const exclusive = list.filter((c) => !c.v.stackable);
            chosen.push(...list.filter((c) => c.v.stackable));
            if (!exclusive.length) continue;
            const top = Math.max(...exclusive.map((c) => priority(c.v, c.share.user_id)));
            const best = exclusive.filter((c) => priority(c.v, c.share.user_id) === top);
            const policies = [...new Set(best.map((c) => c.v.policy_id))];
            if (policies.length > 1) {
                db.prepare('INSERT INTO hr_incentive_conflicts (period, event_key, user_id, group_key, policies) VALUES (?, ?, ?, ?, ?)')
                    .run(month, best[0].ev.key, best[0].share.user_id || null, g.split('|')[2], JSON.stringify(best.map((c) => ({ policy_id: c.v.policy_id, name: c.v.name }))));
                out.conflicts++;
                for (const c of exclusive) excluded.add(`${c.v.policy_id}|${c.ev.key}|${c.share.user_id}`);
                continue;
            }
            chosen.push(best[0]);
            for (const c of exclusive) if (c !== best[0]) excluded.add(`${c.v.policy_id}|${c.ev.key}|${c.share.user_id}`);
        }
        for (const { v, ev, share } of chosen) {
            {
                {
                    const k = `${v.policy_id}|${ev.key}|${share.user_id}`;
                    if (seen.has(k)) continue;
                    seen.add(k);
                    const had = db.prepare('SELECT * FROM hr_incentive_txns WHERE policy_id = ? AND event_key = ? AND IFNULL(user_id, 0) = ? AND is_reversal = 0').get(v.policy_id, ev.key, share.user_id || 0);
                    // An event counted before keeps the version it was counted under (a new rate never changes it)
                    const vv = had ? versionOf(had.version_id) : v;
                    const shares = had && vv.id !== v.id ? distribute(amountFor(vv, ev), parse(vv.split_json, null), ev.user_id) : null;
                    const mine = shares ? (shares.find((x) => x.user_id === share.user_id) || { amount_bz: 0, share: share.share }) : share;
                    const [amt, note] = ev.pending_cost ? [0, null] : capped(vv, share.user_id, ev.key, mine.amount_bz);
                    const status = ev.pending_cost ? 'pending_cost' : 'calculated';
                    const detail = snapshot(vv, ev, mine, amountFor(vv, ev));
                    if (!had) {
                        db.prepare(`INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, basis_bz, amount_bz, status, detail_json, note, calculated_by, calculated_by_id)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(v.policy_id, v.id, ev.key, month, share.user_id, ev.basis_bz, amt, status, detail, note, ...by);
                        out.added++;
                        if (status === 'pending_cost') out.pending_cost++;
                    } else if (['calculated', 'pending_cost', 'void'].includes(had.status)) {
                        // Not approved: it follows its source — eligible again after being void, too
                        if (had.status === 'void' || had.amount_bz !== amt || had.status !== status || had.basis_bz !== ev.basis_bz) {
                            db.prepare("UPDATE hr_incentive_txns SET basis_bz = ?, amount_bz = ?, status = ?, detail_json = ?, note = ?, calculated_by = ?, calculated_by_id = ?, updated_at = datetime('now') WHERE id = ?")
                                .run(ev.basis_bz, amt, status, detail, note, ...by, had.id);
                            out.updated++;
                            if (status === 'pending_cost') out.pending_cost++;
                        }
                    } else if (!ev.pending_cost) {
                        reconcileApproved(had, amt, 'تعديل: تغيّر مصدر العمولة بعد اعتمادها');
                    }
                }
            }
        }
        // Transactions of this month whose event is gone (an invoice cancelled, a payment deleted, an order reopened).
        // Checked against the events of the basis it was counted on — a policy ended later does not undo what it earned.
        const present = new Map();
        const eventsOf = (basis) => {
            if (!present.has(basis)) present.set(basis, new Set(eventsFor(db, basis, month, settings, cache).map((e) => e.key)));
            return present.get(basis);
        };
        for (const t of db.prepare("SELECT * FROM hr_incentive_txns WHERE period = ? AND is_reversal = 0 AND status != 'void'").all(month)) {
            if (seen.has(`${t.policy_id}|${t.event_key}|${t.user_id}`)) continue;
            if (excluded.has(`${t.policy_id}|${t.event_key}|${t.user_id}`)) {
                // Lost to a more specific policy of its group (or a conflict): an unapproved one is void; an approved one
                // stays as history and is listed in the integrity report — never reversed by itself
                if (['calculated', 'pending_cost'].includes(t.status)) {
                    db.prepare("UPDATE hr_incentive_txns SET status = 'void', note = 'استُبعدت: سياسة أعلى أولوية (أو تعارض) في مجموعة التعارض', calculated_by = ?, calculated_by_id = ?, updated_at = datetime('now') WHERE id = ?").run(...by, t.id);
                    out.voided++;
                }
                continue;
            }
            const v = db.prepare('SELECT basis FROM hr_incentive_versions WHERE id = ?').get(t.version_id);
            if (!v || eventsOf(v.basis).has(t.event_key)) continue;
            if (['calculated', 'pending_cost'].includes(t.status)) {
                db.prepare("UPDATE hr_incentive_txns SET status = 'void', note = 'زال سببها قبل الاعتماد', calculated_by = ?, calculated_by_id = ?, updated_at = datetime('now') WHERE id = ?").run(...by, t.id);
                out.voided++;
            } else {
                reconcileApproved(t, 0, 'عكس: زال سبب العمولة بعد اعتمادها (فاتورة ملغاة أو دفعة محذوفة)');
            }
        }
        return out;
    });
}

function txnView(t, names) {
    const d = parse(t.detail_json, {});
    return { ...t, amount: omr(t.amount_bz), basis: omr(t.basis_bz), status_label: STATES[t.status] || t.status, user_name: names.get(t.user_id) || '—', detail: d };
}

function transactions(db, { period = '', status = '', userId = null } = {}) {
    ensureTables(db);
    const names = new Map(db.prepare('SELECT id, display_name FROM staff_users').all().map((u) => [u.id, u.display_name]));
    const where = [];
    const args = [];
    if (period) { where.push('t.period = ?'); args.push(String(period)); }
    if (status) { where.push('t.status = ?'); args.push(String(status)); }
    if (userId) { where.push('t.user_id = ?'); args.push(Number(userId)); }
    return db.prepare(`SELECT t.*, p.name AS policy_name FROM hr_incentive_txns t JOIN hr_incentive_policies p ON p.id = t.policy_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.period DESC, t.id DESC LIMIT 1000`).all(...args).map((t) => txnView(t, names));
}

/* Approve (a manager other than the one who calculated), one by one or a month's at once */
function approveTxns(db, ids, actor) {
    ensureTables(db);
    if (!actor.manager) throw err(403, 'الاعتماد للإدارة');
    return tx(db, () => {
        let n = 0;
        for (const id of ids) {
            const t = db.prepare('SELECT * FROM hr_incentive_txns WHERE id = ?').get(Number(id));
            if (!t) throw err(404, 'المعاملة غير موجودة');
            if (t.status === 'pending_cost') throw err(400, 'معاملة بانتظار التكلفة — سجّل التكلفة ثم أعد الاحتساب');
            if (t.status !== 'calculated') continue;
            if (accountKey(t.calculated_by_id) === accountKey(actor.id)) throw err(403, 'يعتمد العمولة مدير غير الذي احتسبها');
            // HR-F08: a month with a conflict between policies of equal priority waits for the management's choice
            if (db.prepare('SELECT 1 FROM hr_incentive_conflicts WHERE period = ?').get(t.period)) throw err(409, `تعارض سياسات غير محسوم في ${t.period} — تُحسم السياسة (أو يُسمح بالجمع صراحة) ثم يُعاد الاحتساب`);
            db.prepare("UPDATE hr_incentive_txns SET status = 'approved', approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(actor.name, t.id);
            n++;
        }
        return n;
    });
}

function summary(db, period) {
    ensureTables(db);
    const one = (sql, ...a) => db.prepare(sql).get(...a).n;
    return {
        policies: one('SELECT COUNT(*) AS n FROM hr_incentive_policies'),
        versions_draft: one("SELECT COUNT(*) AS n FROM hr_incentive_versions WHERE status = 'draft'"),
        to_approve: one("SELECT COUNT(*) AS n FROM hr_incentive_txns WHERE status = 'calculated' AND period = ?", period),
        pending_cost: one("SELECT COUNT(*) AS n FROM hr_incentive_txns WHERE status = 'pending_cost' AND period = ?", period),
        approved_bz: one("SELECT IFNULL(SUM(amount_bz), 0) AS n FROM hr_incentive_txns WHERE status IN ('approved', 'posted', 'paid') AND period = ?", period)
    };
}

module.exports = { KINDS, BASES, STATES, ensureTables, createPolicy, addVersion, versionAction, policies, importPlans, distribute, tiered, calculate, transactions, approveTxns, summary,
    cutover, proposeCutover, approveCutover, draftFromLegacy, overlapsOf, conflicts };
