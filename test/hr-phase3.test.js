/* الموارد البشرية — المرحلة 3 (3.77.0): violations. Recording proves nothing; an employee bears nothing before
   being notified and heard; a decision is approved by another manager; an appeal stops the settling; no salary
   deduction without an approved rule with its legal reference; no double collection; reversal kept. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const hr = require('../src/hr');
const vio = require('../src/hr-violations');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    staff.create(db, { username: 'investigator', display_name: 'المحقق', password: 'pass-12345', permissions: ['hr_violations'] });
    staff.create(db, { username: 'hronly', display_name: 'موارد فقط', password: 'pass-12345', permissions: ['hr'] });
    const inv = await login('investigator');
    const emp = (await call('POST', '/api/admin/hr/employees', { name_ar: 'سالم' })).body.employee;
    const meta = (await call('GET', '/api/admin/hr/violation-meta', null, inv)).body;
    return { db, call, login, inv, emp, meta };
}

const traffic = (meta, emp, extra = {}) => ({ type_id: meta.types.find((t) => t.category === 'traffic').id, nature: 'external_fine', employee_ids: [emp.id],
    occurred_on: '2026-12-01', issuer: 'شرطة عمان السلطانية', external_no: 'TR-55', description: 'تجاوز السرعة بسيارة الشركة', claimed: '50', ...extra });

test('the stricter section: «hr» alone does not open violations', async (t) => {
    const { call, login, meta, emp } = await start(t);
    const hrOnly = await login('hronly');
    assert.equal((await call('GET', '/api/admin/hr/violations', null, hrOnly)).status, 403);
    assert.equal((await call('POST', '/api/admin/hr/violations', traffic(meta, emp), hrOnly)).status, 403);
    assert.equal((await call('GET', '/api/admin/hr/employees', null, hrOnly)).status, 200);
});

test('the way: recorded → notified → defence → decision → approval by another manager → settled; no double collection', async (t) => {
    const { call, inv, meta, emp } = await start(t);
    assert.equal((await call('POST', '/api/admin/hr/violations', { ...traffic(meta, emp), description: '' }, inv)).status, 400);
    assert.equal((await call('POST', '/api/admin/hr/violations', { ...traffic(meta, emp), employee_ids: [] }, inv)).status, 400);
    assert.equal((await call('POST', '/api/admin/hr/violations', { ...traffic(meta, emp), nature: 'x' }, inv)).status, 400);
    let r = await call('POST', '/api/admin/hr/violations', traffic(meta, emp), inv);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const v = r.body.violation;
    assert.equal(v.internal_no, 'VIO-0001');
    assert.equal(v.status, 'recorded');
    const act = (a, body = {}, tok = inv) => call('POST', `/api/admin/hr/violations/${v.id}/${a}`, body, tok);
    // Recording alone: no settling, and the employee cannot be charged before being told and heard
    assert.equal((await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '50', method: 'cash' }, inv)).status, 400);
    assert.equal((await act('decide', { liability: 'employee', amount: '50', reason: 'ثبت التجاوز' })).status, 400, 'not before notice and defence');
    assert.equal((await act('notify', {})).status, 400, 'how they were told is required');
    r = await act('notify', { text: 'إخطار كتابي سُلّم باليد', date: '2026-12-03' });
    assert.equal(r.body.violation.status, 'notified');
    assert.equal((await act('decide', { liability: 'employee', amount: '50', reason: 'x' })).status, 400, 'still not heard');
    await act('investigation', { text: 'السيارة كانت مع سالم وقت المخالفة حسب سجل الحركة' });
    assert.equal((await act('decide', { liability: 'employee', amount: '50', reason: 'x' })).status, 400, 'the defence is required before charging the employee');
    await act('defence', { text: 'أقر بالسرعة، كنت متأخراً لموعد عميل' });
    assert.equal((await act('decide', { liability: 'employee', amount: '60', reason: 'x' })).status, 400, 'not more than the fine');
    r = await act('decide', { liability: 'employee', amount: '50', reason: 'ثبتت المخالفة باعترافه وسجل الحركة' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.violation.status, 'decided');
    // Not settled before approval; the investigator is not a manager; the general manager approves (another person)
    assert.equal((await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '50', method: 'cash' }, inv)).status, 400);
    assert.equal((await act('approve', {}, inv)).status, 403);
    r = await act('approve', { text: 'معتمد' }, OWNER);
    assert.equal(r.body.violation.status, 'approved');
    // The company pays the authority; the employee pays back 30 then 20; not one baisa more
    await act('external_paid', { reference: 'ROP-PAY-1' }, OWNER);
    r = await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '30', method: 'cash', reference: 'RCPT-1' }, inv);
    assert.equal(r.body.violation.employees[0].outstanding, 20);
    assert.equal((await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '25', method: 'cash' }, inv)).status, 400, 'no double collection');
    r = await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '20', method: 'bank' }, inv);
    assert.equal(r.body.violation.status, 'settled');
    assert.ok(r.body.violation.steps.map((s) => s.kind).join(',').startsWith('notice,investigation,defence,decision,approval'));
    // A reversal (a manager, with its reason) reopens it; the record stays
    const sid = r.body.violation.settlements[1].id;
    assert.equal((await call('POST', `/api/admin/hr/violations/${v.id}/settlements/${sid}/reverse`, { reason: 'شيك مرتد' }, inv)).status, 403);
    r = await call('POST', `/api/admin/hr/violations/${v.id}/settlements/${sid}/reverse`, { reason: 'شيك مرتد' });
    assert.equal(r.body.violation.status, 'approved');
    assert.equal(r.body.violation.settlements[1].reversed, true);
    assert.equal(r.body.violation.employees[0].outstanding, 20);
    // The employee's statement shows it (to whoever may see violations)
    const ledger = (await call('GET', `/api/admin/hr/employees/${emp.id}/ledger`)).body.ledger;
    assert.equal(ledger.owed_by_employee.violations.outstanding, 20);
});

test('the one who decides does not approve; an appeal stops settling until it is ruled on', async (t) => {
    const { call, inv, meta, emp } = await start(t);
    const v = (await call('POST', '/api/admin/hr/violations', traffic(meta, emp, { nature: 'disciplinary', claimed: '' }), inv)).body.violation;
    const act = (a, body = {}, tok = OWNER) => call('POST', `/api/admin/hr/violations/${v.id}/${a}`, body, tok);
    await act('notify', { text: 'إخطار' });
    await act('defence', { text: 'ينكر' });
    await act('decide', { liability: 'employee', amount: '10', reason: 'تأخر متكرر موثق' });
    assert.equal((await act('approve')).status, 403, 'the general manager decided: another manager approves');
    // The appeal before approval; then ruled: a new decision
    assert.equal((await act('appeal', { text: 'لم يُراعَ عذري الطبي' }, inv)).status, 200);
    assert.equal((await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '10', method: 'cash' }, inv)).status, 400);
    assert.equal((await act('rule_appeal', { outcome: 'redecide', text: 'يُعاد النظر مع العذر' }, inv)).status, 403, 'ruling: a manager');
    let r = await act('rule_appeal', { outcome: 'redecide', text: 'يُعاد النظر مع العذر' });
    assert.equal(r.body.violation.status, 'investigating');
    r = await act('decide', { liability: 'none', reason: 'العذر الطبي مقبول' }, inv);
    r = await act('approve', {});
    assert.equal(r.body.violation.status, 'closed', 'no financial liability: closed once approved');
    assert.equal(r.body.violation.employees[0].share, 0);
});

test('a salary deduction needs an approved rule with its legal reference; then it waits for the payroll', async (t) => {
    const { db, call, inv, meta, emp } = await start(t);
    const v = (await call('POST', '/api/admin/hr/violations', traffic(meta, emp), inv)).body.violation;
    const act = (a, body = {}, tok = inv) => call('POST', `/api/admin/hr/violations/${v.id}/${a}`, body, tok);
    await act('notify', { text: 'إخطار' });
    await act('defence', { text: 'يقر' });
    await act('decide', { liability: 'employee', amount: '50', reason: 'ثبت' });
    await act('approve', {}, OWNER);
    // No rule: refused (nothing set by default)
    let r = await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '20', method: 'payroll' }, inv);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /لا توجد قاعدة استقطاع معتمدة/);
    assert.equal(vio.rules(db).length, 0, 'no rule is seeded');
    // A rule: written by a manager with its legal reference, approved by another one
    assert.equal((await call('POST', '/api/admin/hr/deduction-rules', { nature: 'external_fine', title: 'x', effective_from: '2026-01-01' })).status, 400, 'the legal reference is required');
    r = await call('POST', '/api/admin/hr/deduction-rules', { nature: 'external_fine', title: 'استرداد الغرامات المرورية', legal_reference: 'قانون العمل — المادة (يُحددها المختص)', effective_from: '2026-01-01', max_percent: 10 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const ruleId = r.body.id;
    assert.equal((await call('POST', `/api/admin/hr/deduction-rules/${ruleId}/approve`)).status, 403, 'its author does not approve it');
    assert.equal((await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '20', method: 'payroll' }, inv)).status, 400, 'still a draft');
    vio.ruleAction(db, ruleId, 'approve', { id: 99, name: 'مدير ثانٍ', manager: true });
    r = await call('POST', `/api/admin/hr/violations/${v.id}/settle`, { employee_id: emp.id, amount: '20', method: 'payroll' }, inv);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = r.body.violation.settlements[0];
    assert.equal(s.status, 'authorized', 'not paid: waits for the payroll');
    assert.equal(r.body.violation.status, 'approved');
    assert.equal(r.body.violation.employees[0].outstanding, 30);
    assert.deepEqual(vio.owedBy(db, emp.id), { outstanding: 30, authorized_for_payroll: 20 });
});

test('the employee sees the violations they were told of, with their share only', async (t) => {
    const { db, call, login, inv, meta } = await start(t);
    const u = staff.create(db, { username: 'driver', display_name: 'سائق', password: 'pass-12345', permissions: ['quotes'] });
    const me = (await call('POST', '/api/admin/hr/employees', { name_ar: 'السائق', user_id: u.id })).body.employee;
    const v = (await call('POST', '/api/admin/hr/violations', traffic(meta, me), inv)).body.violation;
    const tok = await login('driver');
    assert.equal((await call('GET', '/api/admin/hr/me', null, tok)).body.file.violations.length, 0, 'not before being notified');
    await call('POST', `/api/admin/hr/violations/${v.id}/notify`, { text: 'إخطار' }, inv);
    await call('POST', `/api/admin/hr/violations/${v.id}/investigation`, { text: 'ملاحظة داخلية سرية' }, inv);
    const mine = (await call('GET', '/api/admin/hr/me', null, tok)).body.file.violations;
    assert.equal(mine.length, 1);
    assert.ok(!JSON.stringify(mine).includes('سرية'), 'no investigation notes');
    assert.equal((await call('GET', `/api/admin/hr/violations/${v.id}`, null, tok)).status, 403);
    void hr;
});

test('backup: the violation sheets go out and come back', async () => {
    const { exportWorkbook, restoreWorkbook } = require('../src/backup');
    const boss = { id: null, name: 'المدير العام', manager: true };
    const src = openDatabase(':memory:');
    vio.ensureTables(src);
    const e = hr.create(src, { name_ar: 'منى' }, boss);
    const id = vio.create(src, { type_id: vio.types(src)[0].id, nature: 'debt', employee_ids: [e], occurred_on: '2026-11-01', description: 'دين' }, boss);
    vio.act(src, id, 'notify', { text: 'إخطار' }, boss);
    const dst = openDatabase(':memory:');
    const counts = await restoreWorkbook(dst, await exportWorkbook(src));
    assert.equal(counts.hr_violations, 1);
    assert.equal(counts.hr_violation_steps, 1);
    assert.equal(vio.get(dst, id).status, 'notified');
});

test('an asset-damage violation names its asset; the violations section gets the assets list (Codex #265)', async (t) => {
    const { call, inv, emp } = await start(t);
    const meta0 = (await call('GET', '/api/admin/hr/violation-meta', null, inv)).body;
    assert.deepEqual(meta0.assets, []);
    const asset = (await call('POST', '/api/admin/hr/assets', { code: 'CAR-1', description: 'سيارة النقل' })).body.asset;
    const meta = (await call('GET', '/api/admin/hr/violation-meta', null, inv)).body;
    assert.deepEqual(meta.assets.map((a) => a.code), ['CAR-1']);
    const body = { type_id: meta.types[0].id, nature: 'asset_damage', employee_ids: [emp.id], occurred_on: '2026-12-01', description: 'صدمة في الباب' };
    assert.equal((await call('POST', '/api/admin/hr/violations', body, inv)).status, 400, 'the asset is required');
    const r = await call('POST', '/api/admin/hr/violations', { ...body, asset_id: asset.id }, inv);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.violation.asset_id, asset.id);
});
