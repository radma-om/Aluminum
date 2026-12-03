/* «المستخدمون والصلاحيات»: each employee's discount limit (their own, else the general one),
   shown in the list, and the general one set from the same page by a manager. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, getSettings } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');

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
    return { db, call, login };
}

test('each employee has their own discount limit, else the general one the manager sets from «المستخدمون»', async (t) => {
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'salem', display_name: 'سالم', password: 'pass-12345', permissions: ['quotes'], max_discount_percent: 25 });
    staff.create(db, { username: 'maryam', display_name: 'مريم', password: 'pass-12345', permissions: ['quotes'] });
    const limitOf = async (u) => (await call('GET', '/api/admin/quotes/catalog', null, await login(u))).body.discount_limit;

    // Above the general 10%: their own; none of their own: the general one
    assert.equal(await limitOf('salem'), 25);
    assert.equal(await limitOf('maryam'), 10);
    const users = (await call('GET', '/api/admin/users')).body;
    assert.equal(users.discount_default, 10);
    assert.equal(users.users.find((u) => u.username === 'salem').max_discount_percent, 25);
    assert.equal(users.users.find((u) => u.username === 'maryam').max_discount_percent, null);

    // The manager raises the general limit: Maryam follows it, Salem keeps his own
    assert.equal((await call('PUT', '/api/admin/settings', { staff_max_discount_percent: 15 })).status, 200);
    assert.equal((await call('GET', '/api/admin/users')).body.discount_default, 15);
    assert.equal(await limitOf('maryam'), 15);
    assert.equal(await limitOf('salem'), 25);
    assert.equal((await call('PUT', '/api/admin/settings', { staff_max_discount_percent: 120 })).status, 400);

    // Each one different, up to 100%; an employee cannot change the general one
    const id = db.prepare("SELECT id FROM staff_users WHERE username = 'maryam'").get().id;
    assert.equal((await call('PUT', `/api/admin/users/${id}`, { max_discount_percent: 40 })).status, 200);
    assert.equal(await limitOf('maryam'), 40);
    assert.equal((await call('PUT', `/api/admin/users/${id}`, { max_discount_percent: 101 })).status, 400);
    await call('PUT', '/api/admin/settings', { staff_max_discount_percent: 90 }, await login('salem'));
    assert.equal(getSettings(db).staff_max_discount_percent, 15, 'ignored from an employee');
});
