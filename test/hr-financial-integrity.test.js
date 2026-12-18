/* 3.82.1 — financial integrity (docs/tasks/2026-12-18-hr-financial-integrity.md): the eight findings HR-F01…F08
   reproduced and checked. Synthetic data only, in memory; amounts and percentages are test settings, not legal values. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase } = require('../src/db');
const staff = require('../src/staff');
const hr = require('../src/hr');
const fin = require('../src/hr-finance');
const vio = require('../src/hr-violations');
const pay = require('../src/hr-payroll');
const time = require('../src/hr-time');
const inc = require('../src/hr-incentives');

const BOSS = { id: null, name: 'المدير العام', manager: true };
const OTHER = { id: 999, name: 'مدير ثانٍ', manager: true };
const THIRD = { id: 998, name: 'مدير ثالث', manager: true };
const CLERK = { id: 5, name: 'الموارد', manager: false };
const A = 'OM610270368024675120017';
const B = 'OM610270368024675120099';
const C = 'OM610270368024675120055';

function setup({ basic = '200', bank = A } = {}) {
    const db = openDatabase(':memory:');
    require('../src/hr-reports').ensureTables(db);
    const emp = hr.create(db, { name_ar: 'سالم', hire_date: '2026-01-01' }, BOSS);
    const s = pay.addStructure(db, emp, { effective_from: '2026-01-01', lines: { BASIC: basic } }, BOSS);
    pay.approveStructure(db, s, OTHER);
    if (bank) { hr.requestBank(db, emp, { bank_name: 'بنك', bank_holder: 'Salem', bank_account: bank }, CLERK); hr.reviewBank(db, emp, true, BOSS); }
    const run = (period = '2026-12', kind = 'regular') => { const r = pay.createRun(db, { period, kind }, BOSS); pay.calculate(db, r, BOSS); return r; };
    const get = (r) => pay.getRun(db, r);
    return { db, emp, run, get };
}
const net = (r) => r.employees[0].net;

/* ------------------------------ HR-F01: no approval of a stale payroll ------------------------------ */

test('F01-A: a structure approved after the calculation sends the run back; approval refused; recalculated to 400', () => {
    const { db, emp, run, get } = setup();
    const r = run();
    assert.equal(net(get(r)), 200);
    const s = pay.addStructure(db, emp, { effective_from: '2026-12-01', lines: { BASIC: '400' } }, BOSS);
    pay.approveStructure(db, s, OTHER);
    const after = get(r);
    assert.equal(after.status, 'draft');
    assert.match(after.stale_reason, /هيكل راتب جديد/);
    assert.throws(() => pay.action(db, r, 'approve', {}, OTHER), /المحسوب/);
    pay.calculate(db, r, BOSS);
    assert.equal(net(get(r)), 400);
    pay.action(db, r, 'approve', {}, OTHER);
    assert.equal(get(r).status, 'approved');
});

test('F01-B/D: a change dated later leaves this month alone; a locked month never changes', () => {
    const { db, emp, run, get } = setup();
    const nov = run('2026-11');
    pay.action(db, nov, 'approve', {}, OTHER);
    const dec = run('2026-12');
    const s = pay.addStructure(db, emp, { effective_from: '2027-01-01', lines: { BASIC: '500' } }, BOSS);
    pay.approveStructure(db, s, OTHER);
    assert.equal(get(dec).status, 'calculated', 'January structure: December not invalidated');
    assert.equal(net(get(nov)), 200, 'the approved November stays');
    assert.equal(get(nov).status, 'approved');
});

test('F01-C: a source changed without an explicit invalidation (overtime approved during review) — approval refuses the stale result', () => {
    const { db, emp, run, get } = setup();
    const rule = time.addOvertimeRule(db, { kind: 'normal', multiplier: 1.25, base_components: ['BASIC'], hours_per_month: 200, legal_reference: 'مرجع', effective_from: '2026-01' }, BOSS);
    time.overtimeRuleAction(db, rule, 'approve', OTHER);
    const r = run();
    pay.action(db, r, 'submit', {}, BOSS);
    const o = time.addOvertime(db, { employee_id: emp, work_date: '2026-12-02', hours: 4, reason: 'عمل' }, CLERK);
    time.overtimeAction(db, o, 'approve', OTHER);
    assert.throws(() => pay.action(db, r, 'approve', {}, OTHER), /تغيّرت بيانات مؤثرة؛ أعد الاحتساب قبل الاعتماد/);
    const x = get(r);
    assert.equal(x.status, 'draft', 'marked: needs a new calculation');
    assert.match(x.stale_reason, /تغيّرت بيانات مؤثرة/);
    assert.equal(net(x), 200, 'no silent recalculation');
    pay.calculate(db, r, BOSS);
    assert.equal(net(get(r)), 205);
    pay.action(db, r, 'approve', {}, OTHER);
});

/* ------------------------------ HR-F02: bank batches pay what is left, once ------------------------------ */

test('F02-A/B/C: the batch holds what is left (150 of 200); none while one awaits the bank; none once paid; history kept', () => {
    const { db, emp, run, get } = setup();
    const r = run();
    pay.action(db, r, 'approve', {}, OTHER);
    pay.pay(db, r, { employee_id: emp, amount: '50', reference: 'CASH-1' }, BOSS);
    const b1 = pay.createBatch(db, r, BOSS);
    assert.match(b1.csv, /,150\.000,/);
    assert.ok(!/,200\.000,/.test(b1.csv), 'never the original net again');
    assert.throws(() => pay.createBatch(db, r, BOSS), /بانتظار مطابقة البنك/, 'F02-C: no second order for the same amount');
    assert.throws(() => pay.pay(db, r, { employee_id: emp, amount: '150', reference: 'X' }, BOSS), /بانتظار المطابقة/, 'not paid by hand while in a batch');
    pay.reconcileBatch(db, r, b1.id, [{ employee_id: emp, status: 'paid', reference: 'BANK-77' }], BOSS);
    assert.equal(get(r).status, 'paid');
    assert.equal(get(r).employees[0].paid, 200);
    assert.throws(() => pay.createBatch(db, r, BOSS), /مدفوع — لا دفعة جديدة/);
    assert.match(pay.batchFile(db, r, b1.id, BOSS).csv, /150\.000/, 'the historical copy stays for audit');
    // Reconciling twice records nothing more
    assert.throws(() => pay.reconcileBatch(db, r, b1.id, [{ employee_id: emp, status: 'paid', reference: 'BANK-77' }], BOSS), /ليست بانتظار المطابقة/);
    assert.equal(db.prepare('SELECT SUM(amount_bz) AS s FROM hr_payroll_payments WHERE run_id = ?').get(r).s, 200000);
});

test('F02: a failed transfer is owed again; a missing account is listed, never dropped', () => {
    const { db, run, get } = setup();
    const e2 = hr.create(db, { name_ar: 'بلا حساب', hire_date: '2026-01-01' }, BOSS);
    const s = pay.addStructure(db, e2, { effective_from: '2026-01-01', lines: { BASIC: '100' } }, BOSS);
    pay.approveStructure(db, s, OTHER);
    const r = run();
    pay.action(db, r, 'approve', {}, OTHER);
    const b = pay.createBatch(db, r, BOSS);
    assert.equal(b.exceptions.length, 1);
    assert.match(b.exceptions[0].reason, /لا يوجد حساب بنكي معتمد/);
    const emp = get(r).employees.find((x) => x.employee_id !== e2).employee_id;
    pay.reconcileBatch(db, r, b.id, [{ employee_id: emp, status: 'failed', reference: 'REJ' }], BOSS);
    const b2 = pay.createBatch(db, r, BOSS);
    assert.match(b2.csv, /,200\.000,/, 'owed again after the failure');
});

/* ------------------------------ HR-F03: one payment per transaction ------------------------------ */

test('F03-A/B/C: the same payment sent twice is one; same key other amount is a conflict; a new key is a new payment; a bulk reference pays each once', () => {
    const { db, emp, run, get } = setup();
    const e2 = hr.create(db, { name_ar: 'ثانٍ', hire_date: '2026-01-01' }, BOSS);
    const s = pay.addStructure(db, e2, { effective_from: '2026-01-01', lines: { BASIC: '100' } }, BOSS);
    pay.approveStructure(db, s, OTHER);
    const r = run();
    pay.action(db, r, 'approve', {}, OTHER);
    pay.pay(db, r, { employee_id: emp, amount: '50', reference: 'TRX-1' }, BOSS);
    pay.pay(db, r, { employee_id: emp, amount: '50', reference: 'TRX-1' }, BOSS);
    const paidOf = (id) => get(r).employees.find((x) => x.employee_id === id).paid;
    assert.equal(paidOf(emp), 50);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_payroll_payments WHERE run_id = ? AND employee_id = ?').get(r, emp).n, 1);
    assert.throws(() => pay.pay(db, r, { employee_id: emp, amount: '60', reference: 'TRX-1' }, BOSS), /لا يُعاد بمبلغ مختلف/);
    pay.pay(db, r, { employee_id: emp, amount: '50', reference: 'TRX-2' }, BOSS);
    assert.equal(paidOf(emp), 100);
    assert.throws(() => pay.pay(db, r, { employee_id: emp, amount: '150', reference: 'TRX-3' }, BOSS), /أكبر من المتبقي/);
    // One bulk transfer reference for everyone left: each employee paid once, sent twice
    pay.pay(db, r, { reference: 'BULK-9' }, BOSS);
    pay.pay(db, r, { reference: 'BULK-9' }, BOSS);
    assert.equal(paidOf(emp), 200);
    assert.equal(paidOf(e2), 100);
    assert.equal(get(r).status, 'paid');
    // A wrong payment is reversed (never deleted) — only before the sources were settled
    const p = db.prepare("SELECT id FROM hr_payroll_payments WHERE run_id = ? AND reference = 'TRX-1'").get(r).id;
    assert.throws(() => pay.reversePayment(db, r, p, 'خطأ', BOSS), /مسير تكميلي/);
});

/* ------------------------------ HR-F04: no deduction without an eligible source ------------------------------ */

test('F04-A/B: a manual deduction needs an approved rule in force and its document; its adder never approves the run', () => {
    const { db, emp, run, get } = setup();
    const r = run();
    assert.throws(() => pay.addManualLine(db, r, { employee_id: emp, component: 'OTHER_DED', amount: '150', reason: 'نص' }, BOSS), /قاعدة استقطاع معتمدة/);
    // A line from before the fix (inserted as it could be then): blocking at calculation
    db.prepare("INSERT INTO hr_payroll_lines (run_id, employee_id, component, name, category, amount_bz, source_type, note, manual, added_by) VALUES (?, ?, 'OTHER_DED', 'استقطاع', 'deduction', -150000, 'manual', 'نص', 1, 'x')").run(r, emp);
    pay.calculate(db, r, BOSS);
    assert.match(get(r).employees[0].errors.join(' '), /بلا قاعدة استقطاع معتمدة/);
    assert.throws(() => pay.action(db, r, 'approve', {}, OTHER), /أخطاء مانعة/);
    db.prepare("DELETE FROM hr_payroll_lines WHERE run_id = ? AND manual = 1").run(r);
    const expired = vio.addRule(db, { nature: 'debt', title: 'قديمة', legal_reference: 'مرجع', effective_from: '2025-01-01' }, BOSS);
    vio.ruleAction(db, expired, 'approve', OTHER);
    db.prepare("UPDATE hr_deduction_rules SET effective_to = '2025-12-31' WHERE id = ?").run(expired);
    assert.throws(() => pay.addManualLine(db, r, { employee_id: emp, component: 'OTHER_DED', amount: '10', reason: 'x', rule_id: expired, document_ref: 'd' }, BOSS), /غير سارية/);
    const rule = vio.addRule(db, { nature: 'debt', title: 'استرداد موثق', legal_reference: 'مرجع', max_percent: 25, effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, rule, 'approve', OTHER);
    assert.throws(() => pay.addManualLine(db, r, { employee_id: emp, component: 'OTHER_DED', amount: '10', reason: 'x', rule_id: rule }, BOSS), /مرجع المستند/);
    pay.addManualLine(db, r, { employee_id: emp, component: 'OTHER_DED', amount: '60', reason: 'استرداد', rule_id: rule, document_ref: 'قرار 3' }, BOSS);
    assert.match(get(r).employees[0].errors.join(' '), /تتجاوز الحد/, 'above the rule\'s limit (25% of 200 = 50)');
    db.prepare("DELETE FROM hr_payroll_lines WHERE run_id = ? AND manual = 1").run(r);
    pay.addManualLine(db, r, { employee_id: emp, component: 'OTHER_DED', amount: '40', reason: 'استرداد', rule_id: rule, document_ref: 'قرار 3' }, BOSS);
    assert.deepEqual(get(r).employees[0].errors, []);
    assert.equal(net(get(r)), 160);
    assert.throws(() => pay.action(db, r, 'approve', {}, { ...BOSS }), /بنوداً يدوية أضفتها|بنود يدوية أضفتها|غير الذي احتسبه/);
    pay.action(db, r, 'approve', {}, OTHER);
});

test('F04-C: a reversal of a commission already paid is never a silent cut in the next wage', () => {
    const { db, emp, run, get } = setup();
    const acc = staff.create(db, { username: 'seller', display_name: 'بائع', password: 'pass-12345', permissions: ['quotes'] });
    hr.update(db, emp, { user_id: acc.id }, BOSS);
    const pol = db.prepare("INSERT INTO hr_incentive_policies (name, kind) VALUES ('عمولة', 'sales')").run().lastInsertRowid;
    const ver = db.prepare("INSERT INTO hr_incentive_versions (policy_id, version, basis, effective_from, status) VALUES (?, 1, 'sales_net', '2026-01', 'approved')").run(pol).lastInsertRowid;
    const orig = db.prepare("INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, amount_bz, status) VALUES (?, ?, 'inv:1', '2026-11', ?, 30000, 'paid')").run(pol, ver, acc.id).lastInsertRowid;
    db.prepare("INSERT INTO hr_incentive_txns (policy_id, version_id, event_key, period, user_id, is_reversal, reversal_of, amount_bz, status) VALUES (?, ?, 'inv:1', '2026-12', ?, 1, ?, -30000, 'approved')").run(pol, ver, acc.id, orig);
    const r = run();
    const e = get(r).employees[0];
    assert.equal(e.net, 200, 'not deducted');
    assert.match(e.warnings.join(' '), /بانتظار تسوية مستقلة/);
});

/* ------------------------------ HR-F05: the approved account, reviewed before approval ------------------------------ */

test('F05-A/B/C: a new approved account invalidates the run; an unreviewed one is never used; after approval only an approved instruction change', () => {
    const { db, emp, run, get } = setup();
    const r = run();
    // B requested but not reviewed: never used
    hr.requestBank(db, emp, { bank_name: 'بنك', bank_holder: 'Salem', bank_account: B }, CLERK);
    pay.calculate(db, r, BOSS);
    assert.equal(get(r).employees[0].bank.account, `••••${A.slice(-4)}`);
    // B approved by another account: the run goes back
    hr.reviewBank(db, emp, true, BOSS);
    assert.equal(get(r).status, 'draft');
    assert.match(get(r).stale_reason, /حساب بنكي جديد/);
    pay.calculate(db, r, BOSS);
    pay.action(db, r, 'approve', {}, OTHER);
    let b = pay.createBatch(db, r, BOSS);
    assert.ok(b.csv.includes(B) && !b.csv.includes(A));
    pay.cancelBatch(db, r, b.id, 'لم يُرسل', BOSS);
    // C approved after the run was approved: not exported to B silently, not to C without an approved instruction
    hr.requestBank(db, emp, { bank_name: 'بنك', bank_holder: 'Salem', bank_account: C }, CLERK);
    hr.reviewBank(db, emp, true, BOSS);
    assert.throws(() => pay.createBatch(db, r, BOSS), /راجع الاستثناءات/);
    const ch = pay.requestInstruction(db, r, emp, 'تغيّر حساب الموظف', BOSS);
    assert.throws(() => pay.decideInstruction(db, ch, true, BOSS), /غير الذي طلبه/);
    pay.decideInstruction(db, ch, true, OTHER);
    b = pay.createBatch(db, r, BOSS);
    assert.ok(b.csv.includes(C));
    assert.equal(get(r).employees[0].net, 200, 'the amounts never change');
    pay.reconcileBatch(db, r, b.id, [{ employee_id: emp, status: 'paid', reference: 'BANK-1' }], BOSS);
    // Paid: a later change keeps the operation as it was
    hr.requestBank(db, emp, { bank_name: 'بنك', bank_holder: 'Salem', bank_account: A }, CLERK);
    hr.reviewBank(db, emp, true, BOSS);
    assert.ok(pay.batchFile(db, r, b.id, BOSS).csv.includes(C));
    assert.throws(() => pay.requestInstruction(db, r, emp, 'x', BOSS), /تُعدَّل تعليمات الدفع لمسير معتمد غير مدفوع|مدفوع/);
});

/* ------------------------------ HR-F06: cumulative deduction caps ------------------------------ */

function violationWith(db, emp, { decided = '60', rulePercent = 25 } = {}) {
    const v = vio.create(db, { type_id: vio.types(db)[0].id, nature: 'debt', employee_ids: [emp], occurred_on: '2026-11-01', description: 'دين' }, CLERK);
    vio.act(db, v, 'notify', { text: 'كتابياً' }, CLERK);
    vio.act(db, v, 'defence', { text: 'يقر' }, CLERK);
    vio.act(db, v, 'decide', { liability: 'employee', amount: decided, reason: 'ثبت' }, CLERK);
    vio.act(db, v, 'approve', {}, BOSS);
    const rule = vio.addRule(db, { nature: 'debt', title: 'استرداد الديون', legal_reference: 'مرجع', max_percent: rulePercent, effective_from: '2026-01-01' }, BOSS);
    vio.ruleAction(db, rule, 'approve', OTHER);
    return { v, rule };
}

test('F06-A: two deductions of 30 under a 25% rule (limit 50 of 200) cannot pass as 60', () => {
    const { db, emp, run, get } = setup();
    const { v } = violationWith(db, emp);
    vio.settle(db, v, { employee_id: emp, amount: '30', method: 'payroll' }, CLERK);
    vio.settle(db, v, { employee_id: emp, amount: '30', method: 'payroll' }, CLERK);
    const r = run();
    const e = get(r).employees[0];
    assert.match(e.errors.join(' '), /تتجاوز الحد: 60\.000 من 50\.000/);
    assert.match(e.warnings.join(' '), /الحد 50\.000، المستخدم 60\.000/);
    assert.throws(() => pay.action(db, r, 'approve', {}, OTHER), /أخطاء مانعة/);
});

test('F06-B: split between the regular and a supplementary run — the limit is the period\'s', () => {
    const { db, emp, run, get } = setup();
    const { v } = violationWith(db, emp);
    vio.settle(db, v, { employee_id: emp, amount: '30', method: 'payroll' }, CLERK);
    const r = run();
    assert.deepEqual(get(r).employees[0].errors, []);
    pay.action(db, r, 'approve', {}, OTHER);
    vio.settle(db, v, { employee_id: emp, amount: '30', method: 'payroll' }, CLERK);
    const sup = run('2026-12', 'supplementary');
    assert.match(get(sup).employees[0].errors.join(' '), /تتجاوز الحد: 60\.000 من 50\.000/);
});

test('F06-C: a rule no longer in force — the deduction is held, not posted', () => {
    const { db, emp, run, get } = setup();
    const { v, rule } = violationWith(db, emp, { decided: '20' });
    vio.settle(db, v, { employee_id: emp, amount: '20', method: 'payroll' }, CLERK);
    db.prepare("UPDATE hr_deduction_rules SET effective_to = '2026-10-31' WHERE id = ?").run(rule);
    const r = run();
    const e = get(r).employees[0];
    assert.equal(e.net, 200);
    assert.match(e.warnings.join(' '), /القاعدة غير سارية في الفترة — لا يُرحَّل/);
});

/* ------------------------------ HR-F07: one source of commission rates ------------------------------ */

test('F07-A/B: re-importing never duplicates; a legacy change becomes a new draft version; approved history unchanged; after the cutover the legacy screen drafts, never edits', () => {
    const db = openDatabase(':memory:');
    inc.ensureTables(db);
    const bonuses = require('../src/bonuses');
    const u = staff.create(db, { username: 'seller', display_name: 'بائع', password: 'pass-12345', permissions: ['quotes'] });
    bonuses.setPlan(db, u.id, { target: 1000, percent: 5 });
    let r = inc.importPlans(db, BOSS, '2026-11');
    assert.equal(r.made, 1);
    const policyId = db.prepare('SELECT id FROM hr_incentive_policies').get().id;
    const v1 = db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ?').get(policyId).id;
    inc.versionAction(db, v1, 'approve', OTHER);
    r = inc.importPlans(db, BOSS, '2026-12');
    assert.deepEqual([r.made, r.drafted], [0, 0], 'unchanged: nothing new');
    bonuses.setPlan(db, u.id, { target: 1000, percent: 10 });
    r = inc.importPlans(db, BOSS, '2027-01');
    assert.deepEqual([r.made, r.drafted], [0, 1]);
    assert.equal(r.report[0].change, 'new_version');
    r = inc.importPlans(db, BOSS, '2027-01');
    assert.deepEqual([r.made, r.drafted], [0, 0], 'again: no duplicate');
    const vs = db.prepare('SELECT version, rate_percent, status, effective_from FROM hr_incentive_versions WHERE policy_id = ? ORDER BY version').all(policyId);
    assert.deepEqual(vs.map((v) => [v.version, v.rate_percent, v.status]), [[1, 5, 'approved'], [2, 10, 'draft']], '5% stays until 10% is approved');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_incentive_policies').get().n, 1);
    // The cutover: proposed and approved by two managers; then a legacy edit is a draft version, the legacy rate unchanged
    assert.throws(() => inc.calculate(db, '2027-01', BOSS), /لم يُعتمد شهر الانتقال/);
    inc.proposeCutover(db, '2027-01', BOSS);
    assert.throws(() => inc.approveCutover(db, BOSS), /غير الذي اقترحه/);
    inc.approveCutover(db, OTHER);
    const res = bonuses.setPlan(db, u.id, { target: 1000, percent: 12, effective_from: '2027-03' }, BOSS);
    assert.equal(res.draft, true);
    assert.equal(db.prepare('SELECT bonus_percent FROM staff_users WHERE id = ?').get(u.id).bonus_percent, 10, 'no parallel rate edited');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM hr_incentive_versions WHERE policy_id = ? AND status = 'draft'").get(policyId).n, 2);
});

test('F07-C: a month paid in the legacy statement is never paid again by the policies', () => {
    const db = openDatabase(':memory:');
    inc.ensureTables(db);
    const bonuses = require('../src/bonuses');
    db.prepare("INSERT INTO bonus_months (month, data_json, approved_by, approved_at) VALUES ('2026-09', '{}', 'x', datetime('now'))").run();
    assert.throws(() => inc.proposeCutover(db, '2026-09', BOSS), /معتمد في «المكافآت والعمولات»/);
    inc.proposeCutover(db, '2026-10', BOSS);
    inc.approveCutover(db, OTHER);
    assert.throws(() => inc.calculate(db, '2026-09', BOSS), /قبل شهر الانتقال/, 'the legacy month stays the legacy\'s');
    assert.throws(() => bonuses.approve(db, '2026-10', 'x'), /سياسات العمولات/, 'and the legacy no longer approves months after it');
    assert.equal(bonuses.closeEndedMonth(db, Date.parse('2026-11-05T00:00:00Z')), null, 'no automatic legacy close after the cutover');
});

/* ------------------------------ HR-F08: one exclusive policy per event ------------------------------ */

function collectionCase({ userStackable = false, twoUserPolicies = false } = {}) {
    const db = openDatabase(':memory:');
    inc.ensureTables(db);
    const u = staff.create(db, { username: 'seller', display_name: 'بائع', password: 'pass-12345', permissions: ['quotes'] });
    db.exec(`INSERT INTO invoices (number, access_key, customer_name, customer_phone, items_json, quote_subtotal, subtotal, vat_percent, vat, total, issue_date, status, created_by)
             VALUES ('INV-1', 'k1', 'عميل', '96891111111', '[]', 1000, 1000, 0, 0, 1000, '2026-11-03', 'issued', 'بائع')`);
    db.exec("INSERT INTO payments (invoice_id, amount, method, paid_on) VALUES ((SELECT id FROM invoices WHERE number = 'INV-1'), 1000, 'cash', '2026-11-10')");
    inc.proposeCutover(db, '2020-01', BOSS);
    inc.approveCutover(db, OTHER);
    const base = { kind: 'collection', basis: 'collection', rate_percent: 5, effective_from: '2026-01' };
    const mk = (name, extra) => {
        const p = inc.createPolicy(db, { ...base, name, ...extra }, BOSS);
        const v = db.prepare('SELECT id FROM hr_incentive_versions WHERE policy_id = ?').get(p).id;
        inc.versionAction(db, v, 'approve', OTHER);
        return p;
    };
    const rolePolicy = mk('دور الموظفين 5%', { roles: ['staff'] });
    const userPolicy = mk('الموظف 5%', { user_ids: [u.id], stackable: userStackable });
    const other = twoUserPolicies ? mk('الموظف 5% (أخرى)', { user_ids: [u.id] }) : null;
    return { db, u, rolePolicy, userPolicy, other };
}
const sum = (db) => db.prepare("SELECT IFNULL(SUM(amount_bz), 0) AS s FROM hr_incentive_txns WHERE status != 'void'").get().s;

test('F08-A/D: a role policy and a personal policy in one exclusive group — 50, the personal one; again: still 50', () => {
    const { db, userPolicy } = collectionCase();
    const r = inc.calculate(db, '2026-11', BOSS);
    assert.equal(sum(db), 50000, '50 not 100');
    assert.deepEqual(db.prepare("SELECT DISTINCT policy_id FROM hr_incentive_txns WHERE status != 'void'").all().map((x) => x.policy_id), [userPolicy], 'the more specific policy');
    assert.equal(r.conflicts, 0);
    inc.calculate(db, '2026-11', BOSS);
    inc.calculate(db, '2026-11', OTHER);
    assert.equal(sum(db), 50000, 'recalculated: never more');
    const pol = inc.policies(db).find((p) => p.id === userPolicy).versions[0];
    assert.ok(pol.overlaps.length >= 1, 'the overlap is shown on the version');
});

test('F08-B: stacking explicitly approved on a version — both count (100)', () => {
    const { db } = collectionCase({ userStackable: true });
    inc.calculate(db, '2026-11', BOSS);
    assert.equal(sum(db), 100000);
});

test('F08-C: two policies of equal priority in one group — a blocking conflict, nothing counted, approval refused', () => {
    const { db } = collectionCase({ twoUserPolicies: true });
    const r = inc.calculate(db, '2026-11', BOSS);
    assert.equal(r.conflicts, 1);
    assert.equal(inc.conflicts(db, '2026-11')[0].policies.length, 2);
    const t = db.prepare("SELECT id FROM hr_incentive_txns WHERE status = 'calculated'").all();
    assert.equal(sum(db), 0, 'nothing from the exclusive group until decided');
    if (t.length) assert.throws(() => inc.approveTxns(db, t.map((x) => x.id), OTHER), /تعارض سياسات/);
});

/* ------------------------------ Diagnosis and backup ------------------------------ */

test('integrity report: read-only; finds an over-payment kept from before 3.82.1, an unapproved cutover and a conflict; changes nothing', () => {
    const { db, emp, run } = setup();
    const r = run();
    pay.action(db, r, 'approve', {}, OTHER);
    // A historical double payment recorded before the fix (direct rows, as an old database would hold them)
    const ins = db.prepare("INSERT INTO hr_payroll_payments (run_id, employee_id, amount_bz, paid_on, reference, recorded_by) VALUES (?, ?, ?, '2026-12-28', 'TRX-1', 'قديم')");
    ins.run(r, emp, 150000); ins.run(r, emp, 150000);
    const rep = require('../src/hr-reports');
    const before = db.prepare('SELECT COUNT(*) AS n FROM hr_payroll_payments').get().n;
    const x = rep.integrity(db);
    const f = (k) => x.findings.find((i) => i.key === k);
    assert.equal(f('overpaid').count, 1);
    assert.equal(f('overpaid').rows[0].paid_bz, 300000);
    assert.equal(f('duplicate_refs').count, 1);
    assert.equal(f('cutover').level, 'review');
    assert.ok(x.blockers >= 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hr_payroll_payments').get().n, before, 'nothing reversed or deleted');
    const ready = rep.readiness(db).items.map((i) => i.key);
    for (const k of ['cutover', 'conflicts', 'batches', 'bank_pending']) assert.ok(ready.includes(k), k);
});

test('backup: bank batches, instruction changes, the cutover and conflicts go out and come back', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const { db, run } = setup();
    const r = run();
    pay.action(db, r, 'approve', {}, OTHER);
    pay.createBatch(db, r, BOSS);
    inc.proposeCutover(db, '2026-12', BOSS);
    inc.approveCutover(db, OTHER);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, await exportWorkbook(db));
    assert.equal(counts.hr_payroll_export_batches, 1);
    assert.equal(counts.hr_payroll_export_items, 1);
    assert.equal(inc.cutover(dst).month, '2026-12');
    assert.equal(pay.batches(dst, r)[0].total_bz, 200000);
});
