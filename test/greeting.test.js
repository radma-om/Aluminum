/* The greeting on the customer calculators: off by default; on with its wording until its last day; a new
   wording is a new greeting (its id changes); the preview shows it even when off; managers only set it. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp } = require('../src/server');

process.env.ADMIN_TOKEN = 'test-token-long-enough-1234';

test('the greeting: off, on, ended, a new wording, the preview, and the limits', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (q = '') => (await (await fetch(`${base}/api/public/greeting${q}`)).json()).greeting;

    assert.equal(await get(), null, 'off by default');
    const preview = await get('?preview=1');
    assert.equal(preview.title, 'كل عام وعُمان بخير', 'the preview shows the saved wording even when off');

    saveSettings(db, { greeting_enabled: true });
    const on = await get();
    assert.deepEqual([on.title, on.text], ['كل عام وعُمان بخير', 'ردما للبوابات الإلكترونية تهنئكم باليوم الوطني المجيد']);
    assert.match(on.id, /^[0-9a-f]{12}$/);
    assert.equal(on.style, 'national', 'national by default: the flag and fireworks');
    saveSettings(db, { greeting_style: 'religious' });
    const rel = await get();
    assert.equal(rel.style, 'religious', 'a religious greeting (Isra & Mi\'raj): a crescent and calm stars');
    assert.notEqual(rel.id, on.id, 'a new style: shown again');
    saveSettings(db, { greeting_style: 'isra' });
    assert.equal((await get()).style, 'isra', 'Isra & Mi\'raj: the night scene with the Kaaba and the Dome of the Rock');
    assert.throws(() => saveSettings(db, { greeting_style: 'party' }), /شكل التهنئة/);
    saveSettings(db, { greeting_style: 'national' });
    assert.equal((await get()).id, on.id, 'national keeps the ids of the greetings already seen');
    saveSettings(db, { greeting_text: 'نص آخر' });
    assert.notEqual((await get()).id, on.id, 'a new wording: shown again');

    saveSettings(db, { greeting_until: '2020-01-01' });
    assert.equal(await get(), null, 'its last day has passed');
    saveSettings(db, { greeting_until: '2099-12-31' });
    assert.ok(await get());

    assert.throws(() => saveSettings(db, { greeting_title: 'ع'.repeat(61) }), /60/);
    assert.throws(() => saveSettings(db, { greeting_until: '30-11-2026' }), /تاريخ/);
    // The calculators load it (and the fireworks) from calc-common.js
    const js = await (await fetch(`${base}/calc-common.js`)).text();
    assert.match(js, /\/api\/public\/greeting/);
    assert.match(js, /prefers-reduced-motion/);
    assert.match(js, /religious/);
    assert.match(js, /israScene/);
    assert.match(js, /gTwinkle/);
    assert.match(js, /g-bird/);
    assert.match(js, /aref-ruqaa-arabic-700\.woff2/);
    assert.equal((await fetch(`${base}/fonts/aref-ruqaa-arabic-700.woff2`)).status, 200, 'the calligraphy font is served with the app');
    // The calendar's «تهنئة» picks the religious style and wording for Isra & Mi'raj
    const admin = await (await fetch(`${base}/admin.js`)).text();
    assert.match(admin, /الإسراء\|الاسراء\|المعراج[\s\S]*?style: 'isra'/);
    // …and the accession style and a formal wording for the Sultan's accession day
    assert.match(admin, /تولّي\|تولي\|مقاليد[\s\S]*?style: 'accession'/);
    assert.match(js, /accessionScene/);
});

test('scheduled greetings: Isra & Mi\'raj and the accession day each on their own day', async (t) => {
    const occasions = require('../src/occasions');
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (q = '') => (await (await fetch(`${base}/api/public/greeting${q}`)).json()).greeting;

    saveSettings(db, { greeting_style: 'accession' });
    assert.equal((await get('?preview=1')).style, 'accession', 'the accession day style');
    const isra = { title: 'كل عام وأنتم بخير', text: 'بذكرى الإسراء والمعراج', from: '2027-01-05', until: '2027-01-05', style: 'isra' };
    const accession = { title: 'كل عام وعُمان بخير', text: 'بذكرى تولّي جلالة السلطان مقاليد الحكم', from: '2027-01-11', until: '2027-01-11', style: 'accession' };
    const st = saveSettings(db, { greeting_enabled: false, greeting_schedule: [accession, isra] });
    assert.deepEqual(st.greeting_schedule.map((g) => g.style), ['isra', 'accession'], 'kept by first day');
    assert.equal(occasions.greetingOn(st, '2027-01-05').style, 'isra');
    assert.equal(occasions.greetingOn(st, '2027-01-11').style, 'accession');
    assert.equal(occasions.greetingOn(st, '2027-01-08'), null, 'nothing between them');
    // The main greeting, when it runs, comes first
    assert.equal(occasions.greetingOn({ ...st, greeting_enabled: true, greeting_from: '2027-01-11', greeting_until: '2027-01-11', greeting_style: 'national' }, '2027-01-11').style, 'national');
    // The dashboard sees the accession day as covered
    assert.equal(occasions.upcoming(st, '2027-01-08').find((o) => o.date === '2027-01-11').greeting, true);
    // Preview of a scheduled greeting by its place
    assert.equal((await get('?preview=1&slot=1')).style, 'accession');
    assert.equal(await get('?preview=1&slot=7'), null);
    assert.equal(await get(), null, 'not today');
    // Today in the schedule: shown
    const today = occasions.localToday();
    saveSettings(db, { greeting_schedule: [{ ...accession, from: today, until: today }] });
    assert.equal((await get()).style, 'accession');

    assert.throws(() => saveSettings(db, { greeting_schedule: [{ ...isra, from: '' }] }), /أول وآخر يوم/);
    assert.throws(() => saveSettings(db, { greeting_schedule: [{ ...isra, from: '2027-01-06' }] }), /أول يوم بعد آخر يوم/);
    assert.throws(() => saveSettings(db, { greeting_schedule: [{ ...isra, title: '' }] }), /عنوان/);
    assert.throws(() => saveSettings(db, { greeting_schedule: 'x' }), /المجدولة/);
});

test('the accession day greeting\'s picture and sound: managers upload them, the greeting points to them', async (t) => {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = { Authorization: 'Bearer ' + process.env.ADMIN_TOKEN };
    const put = (kind, body) => fetch(`${base}/api/admin/greeting-media/${kind}`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 2)]);

    assert.equal((await put('image', Buffer.from('not a picture at all, just text'))).status, 400, 'checked by its first bytes');
    assert.equal((await put('video', png)).status, 400);
    assert.equal((await fetch(`${base}/api/admin/greeting-media/image`, { method: 'PUT', body: png })).status, 401, 'signed in only');
    const info = await (await put('image', png)).json();
    assert.match(info.image.url, /^\/api\/public\/greeting-media\/image\?v=[0-9a-f]{12}$/);
    assert.equal((await put('audio', mp3)).status, 200);

    const served = await fetch(`${base}/api/public/greeting-media/image`);
    assert.equal(served.headers.get('content-type').split(';')[0], 'image/png');
    assert.ok(Buffer.from(await served.arrayBuffer()).equals(png), 'served byte for byte');

    const get = async () => (await (await fetch(`${base}/api/public/greeting?preview=1`)).json()).greeting;
    assert.equal((await get()).image, null, 'not in the other styles');
    saveSettings(db, { greeting_style: 'accession' });
    const g = await get();
    assert.equal(g.image, info.image.url);
    assert.match(g.audio, /greeting-media\/audio/);

    await fetch(`${base}/api/admin/greeting-media/image`, { method: 'DELETE', headers: auth });
    assert.equal((await get()).image, null);
    assert.equal((await fetch(`${base}/api/public/greeting-media/image`)).status, 404);
});
