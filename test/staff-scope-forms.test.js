/* Security audit 2026-12-01, findings 4 and 12: an employee limited to their own customers
   («عملائي فقط») sees and handles only theirs — in the WhatsApp form requests and in the
   work-order customer lookup and service visit, as everywhere else in the panel. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const customers = require('../src/customers');
const forms = require('../src/whatsapp-forms');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, {
            method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: body ? JSON.stringify(body) : undefined
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async (u) => (await call('POST', '/api/auth/login', { username: u, password: 'pass-12345' }, '')).body.token;
    // Two salespeople, each with their own customers only; each customer is a lead assigned to one of them
    staff.create(db, { username: 'ali', display_name: 'علي', password: 'pass-12345', permissions: ['leads', 'work_orders'], leads_scope: 'mine' });
    staff.create(db, { username: 'sara', display_name: 'سارة', password: 'pass-12345', permissions: ['leads', 'work_orders'], leads_scope: 'mine' });
    staff.create(db, { username: 'tech', display_name: 'أحمد الفني', password: 'pass-12345', role: 'technician' });
    const lead = db.prepare("INSERT INTO leads (contact_key, channel, name, phone, assigned_to) VALUES (?, 'whatsapp', ?, ?, ?)");
    lead.run('p:96891111111', 'عميل علي', '96891111111', 'علي');
    lead.run('p:96892222222', 'عميل سارة', '96892222222', 'سارة');
    const c = customers.ensure(db, { phone: '96892222222', name: 'عميل سارة' });
    db.prepare("UPDATE customers SET city = 'نزوى', address = 'حي سارة' WHERE id = ?").run(c.id);
    return { db, call, login };
}

function submission(db, n, phone) {
    forms.ensureTable(db);
    return Number(db.prepare("INSERT INTO whatsapp_form_submissions (event_id, raw_json, name, phone) VALUES (?, '{}', ?, ?)")
        .run('ev-' + n, 'طلب ' + n, phone).lastInsertRowid);
}

test('WhatsApp form requests: an employee with «own customers» sees only theirs', async (t) => {
    const { db, call, login } = await start(t);
    const mine = submission(db, 1, '96891111111');
    const hers = submission(db, 2, '96892222222');
    const ali = await login('ali');

    const list = (await call('GET', '/api/admin/whatsapp-forms', null, ali)).body;
    assert.deepEqual(list.submissions.map((s) => s.id), [mine]);
    assert.deepEqual(list.counts, { new: 1 }, 'the counts are of what they see');
    assert.equal((await call('GET', `/api/admin/whatsapp-forms/${mine}`, null, ali)).status, 200);
    // Another employee's request: as if it did not exist — read, status, reprocess
    assert.equal((await call('GET', `/api/admin/whatsapp-forms/${hers}`, null, ali)).status, 404);
    assert.equal((await call('PATCH', `/api/admin/whatsapp-forms/${hers}`, { status: 'contacted' }, ali)).status, 404);
    assert.equal((await call('POST', `/api/admin/whatsapp-forms/${hers}/reprocess`, {}, ali)).status, 404);
    assert.equal(db.prepare('SELECT status FROM whatsapp_form_submissions WHERE id = ?').get(hers).status, 'new');

    // A manager still sees everything
    assert.equal((await call('GET', '/api/admin/whatsapp-forms')).body.submissions.length, 2);
});

test('work orders: the customer lookup and the service visit respect «own customers»', async (t) => {
    const { db, call, login } = await start(t);
    const ali = await login('ali');
    const services = [{ title: 'صيانة', description: 'تشحيم', unit_price: 15 }];

    // Another employee's customer: named as such, without their details; no visit opened for them
    assert.deepEqual((await call('GET', '/api/admin/work-orders/customer-lookup?phone=92222222', null, ali)).body, { found: true, other_employee: true });
    const refused = await call('POST', '/api/admin/work-orders/service-visit', { customer: { phone: '92222222' }, services }, ali);
    assert.equal(refused.status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM work_orders').get().n, 0, 'nothing written');

    // Their own customer and a new one: as before
    assert.equal((await call('POST', '/api/admin/work-orders/service-visit', { customer: { phone: '91111111', name: 'عميل علي' }, services }, ali)).status, 201);
    assert.equal((await call('POST', '/api/admin/work-orders/service-visit', { customer: { phone: '93333333', name: 'عميل جديد' }, services }, ali)).status, 201);

    // The manager and the technician on site: as before
    const known = (await call('GET', '/api/admin/work-orders/customer-lookup?phone=92222222')).body;
    assert.deepEqual([known.found, known.name, known.address], [true, 'عميل سارة', 'حي سارة']);
    const tech = await login('tech');
    assert.equal((await call('GET', '/api/admin/work-orders/customer-lookup?phone=92222222', null, tech)).body.address, 'حي سارة');
    assert.equal((await call('POST', '/api/admin/work-orders/service-visit', { customer: { phone: '92222222' }, services }, tech)).status, 201);
});

test('WhatsApp form requests: older requests of their own still show behind many others', async (t) => {
    const { db, call, login } = await start(t);
    const old = submission(db, 0, '96891111111');
    db.prepare("UPDATE whatsapp_form_submissions SET status = 'priced' WHERE id = ?").run(old);
    const many = db.prepare("INSERT INTO whatsapp_form_submissions (event_id, raw_json, name, phone) VALUES (?, '{}', 'x', '96892222222')");
    for (let i = 1; i <= 2100; i++) many.run('other-' + i);
    const ali = await login('ali');
    const list = (await call('GET', '/api/admin/whatsapp-forms?status=priced', null, ali)).body;
    assert.deepEqual(list.submissions.map((s) => s.id), [old]);
    assert.deepEqual(list.counts, { priced: 1 });
});
