/* الموارد البشرية — المرحلة 8 (3.82.0): acceptance. One month through every phase, from entry to approval to
   payment to reports, and the books must agree with each other: payroll lines = nets, payments = nets, advance
   balance = principal − repayments, cost = earnings + employer share + attributed expenses (no double count).
   Plus the readiness list and a size check of the monthly calculation. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../src/db');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');
const vio = require('../src/hr-violations');
const pay = require('../src/hr-payroll');
const time = require('../src/hr-time');
const rep = require('../src/hr-reports');

const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };
const CLERK = { id: 5, name: 'الموارد', manager: false };
const MANAGER = { role: 'manager', permissions: [] };
const bz = (n) => Math.round(n * 1000);

test('a whole month, every phase, and the books agree', () => {
    const db = openDatabase(':memory:');
    rep.ensureTables(db);
    // Phase 1: people, documents
    const acc = staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'] });
    const salem = hr.create(db, { name_ar: 'سالم', user_id: acc.id, hire_date: '2025-01-01', department: 'التركيب', cost_center: 'CC-1' }, BOSS);
    const mariam = hr.create(db, { name_ar: 'مريم', hire_date: '2026-11-16', department: 'الإدارة', cost_center: 'CC-2' }, BOSS);
    hr.addDocument(db, salem, { type_id: hr.types(db)[0].id, doc_number: 'X1', expiry_date: '2027-06-01', renewal_cost: '20' }, CLERK);
    // Phase 5: structures (approved by another manager)
    for (const [e, lines] of [[salem, { BASIC: '150', HOUSING: '30', UTILITIES: '20' }], [mariam, { BASIC: '300' }]]) {
        const s = pay.addStructure(db, e, { effective_from: '2025-01-01', lines }, BOSS);
        pay.approveStructure(db, s, OTHER);
    }
    // Phase 4: an approved commission of 25
    const pol = db.prepare("INSERT INTO hr_incentive_policies (name, kind) VALUES ('عمولة', 'sales')").run().lastInsertRowid;
    const ver = db.prepare("INSERT INTO hr_incentive_versions (policy_id, version, basis, effective_from, status) VALUES (?, 1, 'sales_net', '2026-01', 'approved')").run(pol).lastInsertRowid;
    db.prepare("INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, amount_bz, status) VALUES (?, ?, 'inv:1', '2026-11', ?, 25000, 'approved')").run(pol, ver, acc.id);
    // Phase 2: an advance of 100 in 4 instalments, a company expense of 20 and a claim of 5
    const adv = fin.addAdvance(db, salem, { amount: '100', installments: 4, first_month: '2026-11', agreement: 'اتفاق' }, CLERK);
    fin.advanceAction(db, adv, 'approve', {}, BOSS);
    fin.advanceAction(db, adv, 'disburse', { method: 'cash' }, BOSS);
    const x1 = fin.addExpense(db, salem, { kind: 'company', category: 'تصاريح وتجديد وثائق', reason: 'تجديد', expense_date: '2026-11-04', amount: '20' }, CLERK);
    fin.expenseAction(db, x1, 'approve', {}, BOSS);
    const x2 = fin.addExpense(db, salem, { kind: 'claim', category: 'نقل ووقود', reason: 'وقود', expense_date: '2026-11-05', amount: '5' }, CLERK);
    fin.expenseAction(db, x2, 'approve', {}, BOSS);
    // Phase 3: a debt of 15, decided after notice and defence, deducted under an approved rule
    const v = vio.create(db, { type_id: vio.types(db)[0].id, nature: 'debt', employee_ids: [salem], occurred_on: '2026-11-01', description: 'دين' }, CLERK);
    vio.act(db, v, 'notify', { text: 'كتابياً' }, CLERK);
    vio.act(db, v, 'defence', { text: 'يقر' }, CLERK);
    vio.act(db, v, 'decide', { liability: 'employee', amount: '15', reason: 'ثبت' }, CLERK);
    vio.act(db, v, 'approve', {}, BOSS);
    const rule = vio.addRule(db, { nature: 'debt', title: 'استرداد', legal_reference: 'مرجع', effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, rule, 'approve', OTHER);
    vio.settle(db, v, { employee_id: salem, amount: '15', method: 'payroll' }, CLERK);
    // Phase 6: 2 days of unpaid leave for Mariam, 4 hours of overtime for Salem under an approved rule
    const lv = time.requestLeave(db, { employee_id: mariam, type_id: time.leaveTypes(db).find((t) => t.pay_percent === 0).id, from_date: '2026-11-20', to_date: '2026-11-21' }, CLERK);
    time.leaveAction(db, lv, 'approve', {}, OTHER);
    const otRule = time.addOvertimeRule(db, { kind: 'normal', multiplier: 1.25, base_components: ['BASIC'], hours_per_month: 200, legal_reference: 'مرجع', effective_from: '2026-01' }, BOSS);
    time.overtimeRuleAction(db, otRule, 'approve', OTHER);
    const ot = time.addOvertime(db, { employee_id: salem, work_date: '2026-11-04', hours: 4, reason: 'تركيب عاجل' }, CLERK);
    time.overtimeAction(db, ot, 'approve', BOSS);
    // Phase 5: the run, a manual bonus, approval by another manager
    const run = pay.createRun(db, { period: '2026-11', pay_date: '2026-11-28' }, BOSS);
    pay.addManualLine(db, run, { employee_id: salem, component: 'BONUS', amount: '35', reason: 'قرار 7' }, BOSS);
    const r = pay.getRun(db, run);
    const s = r.employees.find((e) => e.employee_id === salem);
    const m = r.employees.find((e) => e.employee_id === mariam);
    // Salem: 150 + 30 + 20 + 35 bonus + 25 commission + 150/200×1.25×4 = 3.75 overtime = 263.75; − 25 instalment − 15 debt = 223.75
    assert.equal(s.gross, 263.75);
    assert.equal(s.net, 223.75);
    // Mariam: hired on the 16th → 15/30 × 300 = 150; 2 unpaid days → 300 × 2/30 = 20 → 130
    assert.equal(m.net, 130);
    for (const e of r.employees) {
        assert.deepEqual(e.errors, []);
        assert.equal(bz(e.lines.reduce((t, l) => t + (l.category === 'employer_cost' ? 0 : l.amount), 0)), bz(e.net), 'the lines add up to the net');
    }
    pay.action(db, run, 'approve', {}, OTHER);
    // Payment: Salem in full, Mariam partly → partially paid; nothing settled for Mariam yet
    pay.pay(db, run, { employee_id: salem, reference: 'TRX-1' }, BOSS);
    pay.pay(db, run, { employee_id: mariam, amount: '100', reference: 'TRX-2' }, BOSS);
    assert.equal(pay.getRun(db, run).status, 'partially_paid');
    assert.equal(fin.getAdvance(db, adv).outstanding, 75, 'principal 100 − the instalment repaid with the salary');
    assert.equal(vio.get(db, v).status, 'settled');
    assert.equal(db.prepare('SELECT status FROM hr_incentive_txns').get().status, 'paid');
    assert.equal(time.overtime(db, {})[0].status, 'paid');
    pay.pay(db, run, { employee_id: mariam, reference: 'TRX-3' }, BOSS);
    assert.equal(pay.getRun(db, run).status, 'paid');
    assert.equal(db.prepare('SELECT SUM(amount_bz) AS s FROM hr_payroll_payments WHERE run_id = ?').get(run).s, bz(223.75 + 130), 'payments = nets');
    pay.action(db, run, 'close', {}, BOSS);
    // Phase 7: the cost (accrual) — earnings + attributed expenses; the instalment and the debt do not lower it
    const c = rep.cost(db, { month: '2026-11' }, MANAGER);
    const cs = c.employees.find((e) => e.employee_id === salem);
    assert.equal(cs.wages, 263.75);
    assert.equal(cs.expenses, 20);
    assert.equal(cs.claims, 5);
    assert.equal(cs.total, 288.75);
    assert.equal(c.employees.find((e) => e.employee_id === mariam).wages, 130, 'an unpaid leave lowers the wage owed (unlike an instalment)');
    assert.equal(c.total, 288.75 + 130);
    assert.equal(c.incomplete, false);
});

test('readiness: lists what the management must still decide; never turns a rule on', () => {
    const db = openDatabase(':memory:');
    rep.ensureTables(db);
    const e = hr.create(db, { name_ar: 'سالم', hire_date: '2025-01-01' }, BOSS);
    let r = rep.readiness(db);
    const get = (k) => r.items.find((i) => i.key === k);
    assert.equal(r.ready, false);
    assert.equal(get('structures').status, 'todo');
    assert.equal(get('wps').status, 'todo', 'the official bank template is never assumed');
    assert.equal(get('spf').status, 'ok', 'nobody covered: nothing to decide yet');
    const s2 = pay.addStructure(db, e, { effective_from: '2025-02-01', lines: { BASIC: '300' }, social_protection: true }, BOSS);
    pay.approveStructure(db, s2, OTHER);
    r = rep.readiness(db);
    assert.equal(get('structures').status, 'ok');
    assert.equal(get('spf').status, 'todo', 'covered without an approved rule');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_payroll_rules').get().n, 0, 'nothing was created by the check');
});

test('size: a run of 150 employees with leave and overtime is calculated in a few seconds', () => {
    const db = openDatabase(':memory:');
    rep.ensureTables(db);
    const otRule = time.addOvertimeRule(db, { kind: 'normal', multiplier: 1.25, base_components: ['BASIC'], hours_per_month: 200, legal_reference: 'مرجع', effective_from: '2026-01' }, BOSS);
    time.overtimeRuleAction(db, otRule, 'approve', OTHER);
    for (let i = 0; i < 150; i++) {
        const e = hr.create(db, { name_ar: `موظف ${i}`, hire_date: '2025-01-01' }, BOSS);
        const s = pay.addStructure(db, e, { effective_from: '2025-01-01', lines: { BASIC: String(200 + i), HOUSING: '40' } }, BOSS);
        pay.approveStructure(db, s, OTHER);
        const o = time.addOvertime(db, { employee_id: e, work_date: '2026-11-03', hours: 2, reason: 'عمل' }, CLERK);
        time.overtimeAction(db, o, 'approve', BOSS);
    }
    const run = pay.createRun(db, { period: '2026-11' }, BOSS);
    const t0 = Date.now();
    pay.calculate(db, run, BOSS);
    const ms = Date.now() - t0;
    assert.equal(pay.getRun(db, run).employees.length, 150);
    assert.ok(ms < 5000, `calculated in ${ms} ms`);
    const t1 = Date.now();
    rep.dashboard(db, { month: '2026-11' }, MANAGER);
    assert.ok(Date.now() - t1 < 3000);
});

test('Codex #276: a structure that starts in the future is not counted as ready today', () => {
    const db = openDatabase(':memory:');
    rep.ensureTables(db);
    const e = hr.create(db, { name_ar: 'مستقبلي', hire_date: '2025-01-01' }, BOSS);
    const s = pay.addStructure(db, e, { effective_from: '2099-01-01', lines: { BASIC: '300' }, social_protection: true }, BOSS);
    pay.approveStructure(db, s, OTHER);
    const r = rep.readiness(db);
    assert.equal(r.items.find((i) => i.key === 'structures').status, 'todo');
    assert.equal(r.items.find((i) => i.key === 'spf').status, 'ok', 'not covered today either');
});

test('Codex #279: an expired or future social-protection rule is not «ready» for this month', () => {
    const db = openDatabase(':memory:');
    rep.ensureTables(db);
    const e = hr.create(db, { name_ar: 'مشمول', hire_date: '2025-01-01' }, BOSS);
    const s = pay.addStructure(db, e, { effective_from: '2025-01-01', lines: { BASIC: '300' }, social_protection: true }, BOSS);
    pay.approveStructure(db, s, OTHER);
    for (const component of ['SPF_EMP', 'SPF_ER']) {
        const old = pay.addRule(db, { component, percent: 5, base_components: ['BASIC'], legal_reference: 'مرجع', effective_from: '2020-01', effective_to: '2020-12' }, BOSS);
        pay.ruleAction(db, old, 'approve', OTHER);
        const future = pay.addRule(db, { component, percent: 5, base_components: ['BASIC'], legal_reference: 'مرجع', effective_from: '2099-01' }, BOSS);
        pay.ruleAction(db, future, 'approve', OTHER);
    }
    assert.equal(rep.readiness(db).items.find((i) => i.key === 'spf').status, 'todo');
});
