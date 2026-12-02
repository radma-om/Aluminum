/* Confirming the customer's mobile before a calculator request: the company sends a 6-digit code on WhatsApp
   (an approved MazBot template through the templates account), the customer types it in the page, the request
   goes through with the token — 30 days for that number. Off by default, and never on without the template. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp } = require('../src/server');
const phoneVerify = require('../src/phone-verify');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const ENV = { MAZBOT_VERIFY_TEMPLATE_ID: '4001', MAZBOT_TEMPLATES_API_KEY: 'k', MAZBOT_TEMPLATES_STAFF_EMAIL: 'e@x', MAZBOT_TEMPLATES_STAFF_PASSWORD: 'p' };

async function start(t, { fail = false } = {}) {
    Object.assign(process.env, ENV);
    const sent = [];
    phoneVerify.setSenderForTests(async (mobile, values) => { sent.push({ mobile, values }); return fail ? { ok: false, error: 'x' } : { ok: true }; });
    t.after(() => { for (const k of Object.keys(ENV)) delete process.env[k]; phoneVerify.setSenderForTests(null); });
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const conf = (await call('GET', '/api/public/configurator')).body;
    const type = conf.shutter_types.find((x) => x.variants.length === 1) || conf.shutter_types[0];
    const door = { width_cm: 300, height_cm: 250, count: 1, shutter_type_id: type.id, color_id: type.variants[0].colors[0].id,
        option_ids: conf.accessory_groups.map((g) => g.options[0].id), region_id: conf.locations[0].wilayat[0].id };
    return { db, call, door, sent };
}

test('off by default: a calculator request goes through without confirmation', async (t) => {
    const { call, door } = await start(t);
    assert.equal((await call('GET', '/api/public/verify/config')).body.required, false);
    assert.equal((await call('POST', '/api/public/door-quotes', { ...door, customer_name: 'أحمد', customer_phone: '99123456' })).status, 201);
    assert.equal((await call('POST', '/api/public/verify/start', { phone: '99123456' })).status, 400);
});

test('on: the code goes by template to the number → typed in the page → the request goes through for 30 days', async (t) => {
    const { db, call, door, sent } = await start(t);
    saveSettings(db, { calculator_verify_phone: true });
    assert.equal((await call('GET', '/api/public/verify/config')).body.required, true);

    let r = await call('POST', '/api/public/door-quotes', { ...door, customer_name: 'أحمد', customer_phone: '99123456' });
    assert.equal(r.status, 403);
    assert.equal(r.body.need_verification, true);

    const s = (await call('POST', '/api/public/verify/start', { phone: '99123456' })).body;
    assert.equal(s.code, undefined, 'the page never gets the code');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].mobile, '96899123456');
    const code = sent[0].values[0];
    assert.match(code, /^\d{6}$/);

    // A wrong code: refused, tries counted
    const wrong = code === '123456' ? '654321' : '123456';
    r = await call('POST', '/api/public/verify/confirm', { token: s.token, code: wrong });
    assert.equal(r.status, 400);
    assert.equal(r.body.verify, 'wrong');
    assert.equal((await call('POST', '/api/public/door-quotes', { ...door, customer_name: 'أحمد', customer_phone: '99123456', verify_token: s.token })).status, 403);

    // The right one (Arabic digits work too)
    r = await call('POST', '/api/public/verify/confirm', { token: s.token, code: code.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'verified');
    assert.ok(r.body.until > new Date(Date.now() + 29 * 86400_000).toISOString().slice(0, 10));

    r = await call('POST', '/api/public/door-quotes', { ...door, customer_name: 'أحمد', customer_phone: '99123456', verify_token: s.token });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // The same token for another number: refused
    assert.equal((await call('POST', '/api/public/door-quotes', { ...door, customer_name: 'أحمد', customer_phone: '99887766', verify_token: s.token })).status, 403);
    // 30 days later: asked again
    db.prepare("UPDATE phone_verifications SET verified_until = datetime('now', '-1 minute')").run();
    assert.equal((await call('POST', '/api/public/door-quotes', { ...door, customer_name: 'أحمد', customer_phone: '99123456', verify_token: s.token })).status, 403);
});

test('5 wrong tries end the code; an expired code; a non-Omani number; 5 codes an hour; never on without the template', async (t) => {
    const { db, call, sent } = await start(t);
    saveSettings(db, { calculator_verify_phone: true });
    let s = (await call('POST', '/api/public/verify/start', { phone: '99123456' })).body;
    const wrong = sent[0].values[0] === '1111' ? '2222' : '1111';
    let last;
    for (let i = 0; i < 5; i++) last = await call('POST', '/api/public/verify/confirm', { token: s.token, code: wrong });
    assert.equal(last.body.verify, 'expired');
    assert.equal((await call('POST', '/api/public/verify/confirm', { token: s.token, code: sent[0].values[0] })).body.verify, 'expired', 'not even the right one after');

    s = (await call('POST', '/api/public/verify/start', { phone: '99123456' })).body;
    db.prepare("UPDATE phone_verifications SET expires_at = datetime('now', '-1 minute')").run();
    assert.equal((await call('POST', '/api/public/verify/confirm', { token: s.token, code: sent[1].values[0] })).body.verify, 'expired');

    assert.equal((await call('POST', '/api/public/verify/start', { phone: '12345' })).status, 400);
    for (let i = 0; i < 3; i++) await call('POST', '/api/public/verify/start', { phone: '99123456' });
    assert.equal((await call('POST', '/api/public/verify/start', { phone: '99123456' })).status, 429, '5 codes an hour');

    delete process.env.MAZBOT_VERIFY_TEMPLATE_ID;
    assert.equal((await call('GET', '/api/public/verify/config')).body.required, false, 'no template: never asked (it would stop every request)');
});

test('the template could not be sent: the page is told, and that code never confirms', async (t) => {
    const { db, call, sent } = await start(t, { fail: true });
    saveSettings(db, { calculator_verify_phone: true });
    const r = await call('POST', '/api/public/verify/start', { phone: '99123456' });
    assert.equal(r.status, 502);
    assert.match(r.body.error, /تعذر إرسال رمز التحقق/);
    const row = db.prepare('SELECT token, status FROM phone_verifications').get();
    assert.equal(row.status, 'failed');
    assert.equal((await call('POST', '/api/public/verify/confirm', { token: row.token, code: sent[0].values[0] })).body.verify, 'unknown');
});

test('«الربط» shows the last 24 hours and MazBot\'s words for the latest failed send', async (t) => {
    const { db, call } = await start(t, { fail: true });
    saveSettings(db, { calculator_verify_phone: true });
    await call('POST', '/api/public/verify/start', { phone: '99123456' });
    const r = phoneVerify.recent(db);
    assert.deepEqual(r.last_24h, { sent: 0, verified: 0, failed: 1 });
    assert.equal(r.last_error.error, 'x');
    // The public config never shows it
    assert.deepEqual(Object.keys((await call('GET', '/api/public/verify/config')).body).sort(), ['required', 'valid_days']);
});

test('the Authentication template gets the code twice: body_values[1] and button_values[1] (numbered from 1)', async (t) => {
    // A local stand-in of MazBot (no real message): it records the send-template form fields
    const forms = [];
    const srv = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (d) => { raw += d; }).on('end', () => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/login') return res.end(JSON.stringify({ data: { token: 'jwt' } }));
            const fields = {};
            for (const m of raw.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)) fields[m[1]] = m[2];
            forms.push(fields);
            res.end(JSON.stringify({ success: true }));
        });
    });
    await new Promise((r) => srv.listen(0, r));
    const env = { MAZBOT_TEMPLATES_BASE_URL: `http://127.0.0.1:${srv.address().port}`, MAZBOT_TEMPLATES_API_KEY: 'k', MAZBOT_TEMPLATES_STAFF_EMAIL: 'e@x', MAZBOT_TEMPLATES_STAFF_PASSWORD: 'p', MAZBOT_VERIFY_TEMPLATE_ID: '3396' };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    phoneVerify.setSenderForTests(null);
    require('../src/mazbot')._reset();
    t.after(() => { srv.close(); for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

    const db = openDatabase(':memory:');
    saveSettings(db, { calculator_verify_phone: true });
    const s = await phoneVerify.start(db, '99887897');
    const code = db.prepare('SELECT code FROM phone_verifications WHERE token = ?').get(s.token).code;
    const f = forms.at(-1);
    assert.equal(f.template_id, '3396');
    assert.equal(f.mobile, '96899887897');
    assert.deepEqual([f['body_matchs[1]'], f['button_matchs[1]']], ['input_value', 'input_value']);
    assert.equal(f['body_values[1]'], code);
    assert.equal(f['button_values[1]'], f['body_values[1]'], 'the button gets the same code as the text');
    assert.match(f['button_values[1]'], /^\d{6}$/, 'the raw code: digits only, no «otp», no link');
    assert.equal(Object.keys(f).some((k) => /\[0\]/.test(k)), false, 'nothing numbered from 0');
});

test('other templates send no button fields; a refused send is kept without the code', async (t) => {
    const forms = [];
    let reply = { success: true };
    const srv = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (d) => { raw += d; }).on('end', () => {
            res.setHeader('Content-Type', 'application/json');
            if (req.url === '/login') return res.end(JSON.stringify({ data: { token: 'jwt' } }));
            const fields = {};
            for (const m of raw.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)) fields[m[1]] = m[2];
            forms.push(fields);
            // MazBot may answer HTTP 200 with success:false, echoing the values
            res.end(JSON.stringify(typeof reply === 'function' ? reply(fields) : reply));
        });
    });
    await new Promise((r) => srv.listen(0, r));
    const env = { MAZBOT_TEMPLATES_BASE_URL: `http://127.0.0.1:${srv.address().port}`, MAZBOT_TEMPLATES_API_KEY: 'k', MAZBOT_TEMPLATES_STAFF_EMAIL: 'e@x', MAZBOT_TEMPLATES_STAFF_PASSWORD: 'p', MAZBOT_VERIFY_TEMPLATE_ID: '3396' };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    phoneVerify.setSenderForTests(null);
    const mazbot = require('../src/mazbot');
    mazbot._reset();
    t.after(() => { srv.close(); for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

    assert.equal((await mazbot.sendTemplateTo('96891234567', ['خالد', 'INV-1'], '3362')).ok, true);
    assert.equal(Object.keys(forms.at(-1)).some((k) => k.startsWith('button_')), false, 'no button fields for an ordinary template');

    reply = (f) => ({ success: false, message: `(#131008) Required parameter is missing — got ${f['body_values[1]']}` });
    const db = openDatabase(':memory:');
    saveSettings(db, { calculator_verify_phone: true });
    await assert.rejects(phoneVerify.start(db, '99887897'), /تعذر إرسال رمز التحقق/);
    const row = db.prepare("SELECT code, send_error FROM phone_verifications WHERE status = 'failed'").get();
    assert.match(row.send_error, /131008/);
    assert.ok(!row.send_error.includes(row.code), 'the code is never kept in the error');
    assert.match(row.send_error, /\*\*\*\*/);
});

/* ---------------- Audit 2026-12-01, finding 9: 6 digits, a daily cap per number and for all ---------------- */

test('codes are 6 digits; a number gets at most 10 a day; all numbers together the daily cap', async (t) => {
    const { db, sent } = await start(t);
    saveSettings(db, { calculator_verify_phone: true, public_verify_daily_max: 12 });
    // The module directly: the per-address limit of the route (8 in 10 minutes) is tested elsewhere
    const ask = async (phone) => { try { await phoneVerify.start(db, phone); return { status: 201 }; } catch (e) { return { status: e.status, error: e.message }; } };

    // One number: 5 an hour (as before), then 10 a day
    for (let i = 0; i < 5; i++) assert.equal((await ask('99123456')).status, 201);
    let r = await ask('99123456');
    assert.equal(r.status, 429);
    assert.match(r.error, /حاول بعد ساعة/);
    db.prepare("UPDATE phone_verifications SET created_at = datetime('now', '-2 hours')").run();
    for (let i = 0; i < 5; i++) assert.equal((await ask('99123456')).status, 201);
    db.prepare("UPDATE phone_verifications SET created_at = datetime('now', '-2 hours')").run();
    r = await ask('99123456');
    assert.equal(r.status, 429);
    assert.match(r.error, /اليوم/);
    assert.equal(sent.length, 10);
    assert.ok(sent.every((m) => /^\d{6}$/.test(m.values[0])), 'every code sent is 6 digits');

    // All numbers: 12 a day here (10 already sent) — then no template goes out, and the manager is alerted
    assert.equal((await ask('91111111')).status, 201);
    assert.equal((await ask('92222222')).status, 201);
    r = await ask('93333333');
    assert.equal(r.status, 429);
    assert.match(r.error, /متوقف مؤقتاً/);
    assert.equal(sent.length, 12, 'no template sent above the cap');
    assert.equal(db.prepare("SELECT state FROM system_alerts WHERE key = 'public_caps:verify_codes'").get().state, 'failing');
});

test('a 4-digit guess no longer matches a 6-digit code', async (t) => {
    const { db, call, sent } = await start(t);
    saveSettings(db, { calculator_verify_phone: true });
    const s = (await call('POST', '/api/public/verify/start', { phone: '99123456' })).body;
    const code = sent[0].values[0];
    const r = await call('POST', '/api/public/verify/confirm', { token: s.token, code: code.slice(0, 4) });
    assert.equal(r.status, 400);
    assert.equal(r.body.verify, 'wrong');
});
