/* The invoice PDF prints the company's commercial registration, tax number and bank account beside the customer
   (3.74.0) — from the settings, editable; a quote's PDF does not; an empty one is left out. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp, saveQuote } = require('../src/server');
const { RtlWriter } = require('../src/pdf');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OWNER }, body: body ? JSON.stringify(body) : undefined });
        const type = res.headers.get('content-type') || '';
        return { status: res.status, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    return { db, call };
}

// Every text the PDF writes through its right-to-left writer
function capture(t) {
    const lines = [];
    const original = RtlWriter.prototype.line;
    RtlWriter.prototype.line = function (text, ...rest) { lines.push(String(text)); return original.call(this, text, ...rest); };
    t.after(() => { RtlWriter.prototype.line = original; });
    return lines;
}

const priced = { items: [{ name: 'بوابة شتر', quantity: 1, unit: 'piece', unit_price: 100, line_total: 100 }], subtotal: 100, vat_percent: 5, vat: 5, total: 105 };

test('the invoice PDF shows the registration, tax number and bank account; the quote PDF does not', async (t) => {
    const { db, call } = await start(t);
    const q = saveQuote(db, { customer_name: 'خالد', customer_phone: '96891234567', source: 'web', priced });
    const inv = (await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).body;
    const lines = capture(t);
    const pdf = await call('GET', `/api/admin/invoices/${inv.id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
    for (const text of ['رقم السجل التجاري:', '1160083', 'الرقم التعريفي الضريبي:', 'OM1100072515', 'تفاصيل الحساب البنكي:',
        'اسم الحساب:', 'TECHNOLOGICAL PANORAMA TRAD', 'رقم الحساب:', '0368024675120017', 'IBAN:', 'OM610270368024675120017']) {
        assert.ok(lines.includes(text), `missing «${text}»`);
    }
    lines.length = 0;
    await call('GET', `/api/admin/quotes/${q.id}/pdf`);
    assert.ok(lines.length > 0);
    assert.ok(!lines.includes('OM610270368024675120017') && !lines.includes('1160083'), 'not on a quote');
});

test('the details come from the settings: changed, or emptied and left out', async (t) => {
    const { db, call } = await start(t);
    assert.equal((await call('PUT', '/api/admin/settings', { bank_iban: 'X'.repeat(41) })).status, 400);
    const saved = await call('PUT', '/api/admin/settings', { bank_iban: 'OM000000000000000000001', company_vat_number: '' });
    assert.equal(saved.status, 200);
    saveSettings(db, { bank_account_name: '', bank_account_number: '' });
    const q = saveQuote(db, { customer_name: 'خالد', customer_phone: '96891234567', source: 'web', priced });
    const inv = (await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).body;
    const lines = capture(t);
    await call('GET', `/api/admin/invoices/${inv.id}/pdf`);
    assert.ok(lines.includes('OM000000000000000000001'));
    assert.ok(lines.includes('1160083'));
    assert.ok(!lines.includes('الرقم التعريفي الضريبي:'));
    assert.ok(!lines.includes('اسم الحساب:') && !lines.includes('رقم الحساب:'));
});

test('a long bank account name wraps inside its column instead of running off the page (Codex #254)', async (t) => {
    const { db, call } = await start(t);
    const long = 'TECHNOLOGICAL PANORAMA TRADING AND CONTRACTING COMPANY LIMITED';
    saveSettings(db, { bank_account_name: long });
    const q = saveQuote(db, { customer_name: 'خالد', customer_phone: '96891234567', source: 'web', priced });
    const inv = (await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).body;
    const calls = [];
    const original = RtlWriter.prototype.line;
    RtlWriter.prototype.line = function (text, x, y, width, opts = {}) { calls.push({ text: String(text), x, width, size: this.width(String(text), opts) }); return original.call(this, text, x, y, width, opts); };
    t.after(() => { RtlWriter.prototype.line = original; });
    assert.equal((await call('GET', `/api/admin/invoices/${inv.id}/pdf`)).status, 200);
    const parts = calls.filter((c) => long.includes(c.text) && c.text.length > 3);
    assert.ok(parts.length >= 2, 'on two lines or more');
    assert.equal(parts.map((c) => c.text).join(' '), long, 'nothing lost');
    for (const c of parts) assert.ok(c.x >= 40 && c.size <= c.width + 0.5, `«${c.text}» fits its column`);
});

test('the invoice PDF puts the gate\'s details in their own box «تفاصيل البوابة»; a quote keeps them beside the customer', async (t) => {
    const { db, call } = await start(t);
    const details = { shutter_type: 'رول شتر', variant: '0.8 مم', width_cm: 300, height_cm: 250, count: 1 };
    const q = saveQuote(db, { customer_name: 'خالد', customer_phone: '96891234567', source: 'web', priced, details });
    const inv = (await call('POST', `/api/admin/quotes/${q.id}/invoice`, {})).body;
    const lines = capture(t);
    await call('GET', `/api/admin/invoices/${inv.id}/pdf`);
    const title = lines.indexOf('تفاصيل البوابة');
    assert.ok(title > lines.indexOf('IBAN:'), 'below the customer and the company');
    assert.ok(lines.indexOf('نوع البوابة:') > title && lines.indexOf('المقاس:') > title);
    lines.length = 0;
    await call('GET', `/api/admin/quotes/${q.id}/pdf`);
    assert.ok(!lines.includes('تفاصيل البوابة') && lines.includes('نوع البوابة:'));
});
