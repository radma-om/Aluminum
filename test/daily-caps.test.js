/* Security audit 2026-12-01, findings 1 and 5: daily caps on what the public website can trigger
   and that costs money — the website chat's AI replies, and WhatsApp alerts to the sales numbers. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings, getSettings } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const dailyCaps = require('../src/daily-caps');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t, agentClient) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db, { agentClient }));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, token = OWNER) => {
        const res = await fetch(base + url, {
            method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
            body: body ? JSON.stringify(body) : undefined
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { db, base, call };
}

function withOpenAI(t) {
    const saved = { a: process.env.ANTHROPIC_API_KEY, o: process.env.OPENAI_API_KEY };
    delete process.env.ANTHROPIC_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-test';
    t.after(() => {
        if (saved.o) process.env.OPENAI_API_KEY = saved.o; else delete process.env.OPENAI_API_KEY;
        if (saved.a) process.env.ANTHROPIC_API_KEY = saved.a;
    });
}

const session = (n) => `sess-${String(n).padStart(4, '0')}-0000-0000-000000000000`;

test('defaults: 300 chat replies a day, 40 per chat, 60 sales alerts; managers only; 0 = no limit', async (t) => {
    const { db, call } = await start(t);
    const s = getSettings(db);
    assert.deepEqual([s.public_chat_daily_max, s.public_chat_session_daily_max, s.public_sales_alerts_daily_max], [300, 40, 60]);
    assert.equal((await call('PUT', '/api/admin/settings', { public_chat_daily_max: -1 })).status, 400);
    assert.equal((await call('PUT', '/api/admin/settings', { public_chat_daily_max: 2.5 })).status, 400);
    assert.equal((await call('PUT', '/api/admin/settings', { public_chat_daily_max: 0 })).status, 200);
    assert.equal(getSettings(db).public_chat_daily_max, 0);
    // An integrations employee cannot change them, nor see today's use
    staff.create(db, { username: 'int', display_name: 'الربط', password: 'pass-12345', permissions: ['integrations'] });
    const token = (await call('POST', '/api/auth/login', { username: 'int', password: 'pass-12345' }, null)).body.token;
    await call('PUT', '/api/admin/settings', { public_chat_daily_max: 99999, website_chat_greeting: 'أهلاً' }, token);
    assert.equal(getSettings(db).public_chat_daily_max, 0, 'ignored from a non-manager');
    assert.equal(getSettings(db).website_chat_greeting, 'أهلاً');
    assert.equal((await call('GET', '/api/admin/public-caps', null, token)).status, 403);
    assert.deepEqual((await call('GET', '/api/admin/public-caps')).body, { chat: { used: 0, limit: 0 }, sales_alerts: { used: 0, limit: 60 }, verify_codes: { used: 0, limit: 200 } });
});

test('website chat: above the daily cap the AI is not called, the message is kept, the manager is alerted once', async (t) => {
    withOpenAI(t);
    let aiCalls = 0;
    const client = { responses: { create: async () => {
        aiCalls++;
        return { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'أهلاً بك' }] }] };
    } } };
    const { db, call } = await start(t, client);
    saveSettings(db, { website_chat_enabled: true, public_chat_daily_max: 3, public_chat_session_daily_max: 2 });
    const chat = (s, message) => call('POST', '/api/public/chat', { session_id: s, message }, null);

    // One chat: 2 replies, then the per-chat cap (no email for one talkative visitor)
    assert.equal((await chat(session(1), 'مرحبا')).body.reply, 'أهلاً بك');
    assert.equal((await chat(session(1), 'كم السعر؟')).body.reply, 'أهلاً بك');
    const third = (await chat(session(1), 'ومع التركيب؟')).body;
    assert.equal(third.limited, true);
    assert.match(third.reply, /متوقف عن الرد لبقية اليوم/);
    assert.equal(aiCalls, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM system_alerts WHERE key LIKE 'public_caps%'").get().n, 0);

    // All visitors: 3 replies a day, then nobody gets one until tomorrow
    assert.equal((await chat(session(2), 'مرحبا')).body.reply, 'أهلاً بك');
    assert.equal((await chat(session(3), 'مرحبا')).body.limited, true);
    assert.equal(aiCalls, 3);
    // The visitor's message is still on the lead for the team
    const lead = db.prepare("SELECT id FROM leads WHERE contact_key = ?").get('web:' + session(3));
    assert.ok(lead, 'the visitor is in follow-up');
    const msgs = db.prepare('SELECT text FROM lead_messages WHERE lead_id = ? ORDER BY id').all(lead.id).map((m) => m.text);
    assert.ok(msgs.includes('مرحبا'));
    assert.ok(msgs.some((m) => /الحد اليومي/.test(m)));
    // A fault alert for the manager
    const alert = db.prepare("SELECT * FROM system_alerts WHERE key = 'public_caps:chat'").get();
    assert.equal(alert.state, 'failing');
    assert.match(alert.last_error, /الحد اليومي \(3\)/);
    assert.deepEqual((await call('GET', '/api/admin/public-caps')).body.chat, { used: 3, limit: 3 });

    // Tomorrow (Muscat): the counts start again and the fault closes
    db.prepare("UPDATE daily_counters SET day = '2000-01-01'").run();
    assert.equal((await chat(session(4), 'مرحبا')).body.reply, 'أهلاً بك');
    assert.equal(db.prepare("SELECT state FROM system_alerts WHERE key = 'public_caps:chat'").get().state, 'ok');
    dailyCaps.prune(db);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM daily_counters WHERE day = '2000-01-01'").get().n, 0, 'old days removed');
});

test('calculator quotes: above the daily cap of sales alerts the quote is kept and says why none went out', async (t) => {
    const { db, base } = await start(t);
    saveSettings(db, { public_sales_alerts_daily_max: 2 });
    const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const conf = await (await fetch(base + '/api/public/configurator')).json();
    const type = conf.shutter_types.find((x) => x.variants.length === 1);
    const door = { width_cm: 300, height_cm: 250, count: 1, shutter_type_id: type.id, color_id: type.variants[0].colors[0].id,
        option_ids: conf.accessory_groups.map((g) => g.options[0].id), region_id: conf.locations[0].wilayat[0].id };
    for (const phone of ['91111111', '92222222', '93333333']) {
        assert.equal((await post('/api/public/door-quotes', { ...door, customer_name: 'زائر', customer_phone: phone })).status, 201);
    }
    const rows = db.prepare('SELECT customer_phone, notify_status FROM quotes ORDER BY id').all();
    assert.equal(rows.length, 3, 'every quote is kept');
    assert.notEqual(rows[0].notify_status, 'لم يُرسل: بلغ الحد اليومي لتنبيهات الموقع');
    assert.notEqual(rows[1].notify_status, 'لم يُرسل: بلغ الحد اليومي لتنبيهات الموقع');
    assert.equal(rows[2].notify_status, 'لم يُرسل: بلغ الحد اليومي لتنبيهات الموقع');
    assert.equal(db.prepare("SELECT state FROM system_alerts WHERE key = 'public_caps:sales_alerts'").get().state, 'failing');
});

test('website chat: an appointment request above the cap is kept, without the staff alert', async (t) => {
    withOpenAI(t);
    let db;
    let step = 0;
    const client = { responses: { create: async (params) => {
        const last = params.input.at(-1);
        if (last.type === 'function_call_output') {
            return { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'وصل طلبك' }] }] };
        }
        step++;
        return { output: [{ type: 'function_call', call_id: 'c' + step, name: 'request_appointment', arguments: JSON.stringify({
            kind: 'maintenance', customer_name: 'زائر', customer_phone: '9' + String(1000000 + step).slice(-7), city: 'نزوى',
            description: 'صيانة بوابة', preferred_date: null, preferred_time: null
        }) }] };
    } } };
    const app = await start(t, client);
    db = app.db;
    saveSettings(db, { website_chat_enabled: true, public_sales_alerts_daily_max: 1 });
    const notified = [];
    const requests = require('../src/servicerequests');
    const original = requests.notifyStaff;
    requests.notifyStaff = async (d, r) => { notified.push(r.ref); };
    t.after(() => { requests.notifyStaff = original; });

    await app.call('POST', '/api/public/chat', { session_id: session(10), message: 'أريد موعد صيانة' }, null);
    await app.call('POST', '/api/public/chat', { session_id: session(11), message: 'أريد موعد صيانة' }, null);
    const made = db.prepare('SELECT ref FROM service_requests ORDER BY id').all().map((r) => r.ref);
    assert.equal(made.length, 2, 'both requests are kept for the team');
    assert.deepEqual(notified, [made[0]], 'only the first alert went out');
});
