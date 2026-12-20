/* The invoice PDF of a gate with a few extra lines, a deposit and a payment came out as 5 pages: the totals, the
   deposit and the payments ran past the bottom margin and PDFKit opened a page for each stray amount. Each block
   now moves whole to a new page, and the terms and conditions are printed on the invoice as on the quote. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openDatabase, saveSettings } = require('../src/db');
const { createApp } = require('../src/server');
const { RtlWriter } = require('../src/pdf');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;

const pages = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;

test('a gate + extra lines + deposit + payment: 2 pages, nothing scattered, with the terms', async (t) => {
    const db = openDatabase(':memory:');
    saveSettings(db, { quote_terms: 'العربون 50% عند التوقيع\nمدة التنفيذ 14 يوم عمل\nالضمان سنتان' });
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body) => {
        const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OWNER }, body: body ? JSON.stringify(body) : undefined });
        return (res.headers.get('content-type') || '').includes('json') ? res.json() : Buffer.from(await res.arrayBuffer());
    };
    const cat = await call('GET', '/api/admin/quotes/catalog');
    const region = cat.locations.flatMap((g) => g.wilayat).find((w) => w.name === 'نزوى');
    const rs = cat.calculators.rolling_shutter;
    const ty = rs.shutter_types[0];
    const v = ty.variants[0];
    const params = { shutter_type_id: ty.id, variant_id: v.id, color_id: v.colors[0] ? v.colors[0].id : null, width_cm: 300, height_cm: 250, count: 1,
        option_ids: rs.accessory_groups.filter((g) => !g.allow_none).map((g) => g.options[0].id) };
    const lines = [];
    const original = RtlWriter.prototype.line;
    RtlWriter.prototype.line = function (text, ...rest) { lines.push(String(text)); return original.call(this, text, ...rest); };
    t.after(() => { RtlWriter.prototype.line = original; });
    for (const extra of [0, 2, 4, 6, 8]) {
        const q = await call('POST', '/api/admin/quotes', { customer_name: 'علي', customer_phone: '91234567', region_id: region.id,
            items: [{ calc: 'rolling_shutter', params }, ...Array.from({ length: extra }, (_, i) => ({ cost_price: 0.1, name: `قطعة ${i + 1}`, unit: 'piece', quantity: 1, unit_price: 5 }))],
            discount: { type: 'amount', value: 10 } });
        assert.ok(q.id, JSON.stringify(q));
        const inv = await call('POST', `/api/admin/quotes/${q.id}/invoice`, { deposit_required: { type: 'percent', value: 50 }, deposit: { amount: 50, method: 'cash' } });
        lines.length = 0;
        const pdf = await call('GET', `/api/admin/invoices/${inv.id}/pdf`);
        assert.equal(pages(pdf), 2, `${extra} extra lines: ${pages(pdf)} pages`);
        assert.ok(lines.includes('الشروط والأحكام:'), 'the terms are on the invoice');
        assert.ok(lines.includes('مدة التنفيذ 14 يوم عمل'));
    }
});

test('a term longer than the page continues on the next pages, every line inside the page', async (t) => {
    const db = openDatabase(':memory:');
    const long = Array.from({ length: 400 }, (_, i) => `كلمة${i}`).join(' ');
    saveSettings(db, { quote_terms: `شرط قصير\n${long}` });
    const { saveQuote } = require('../src/server');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const q = saveQuote(db, { customer_name: 'علي', customer_phone: '96891234567', source: 'web',
        priced: { items: [{ name: 'بوابة', quantity: 1, unit: 'piece', unit_price: 100, line_total: 100 }], subtotal: 100, vat_percent: 5, vat: 5, total: 105 } });
    const inv = await (await fetch(base + `/api/admin/quotes/${q.id}/invoice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OWNER }, body: '{}' })).json();
    const ys = [];
    const original = RtlWriter.prototype.line;
    RtlWriter.prototype.line = function (text, x, y, ...rest) { if (/كلمة\d/.test(String(text))) ys.push(y); return original.call(this, text, x, y, ...rest); };
    t.after(() => { RtlWriter.prototype.line = original; });
    const pdf = Buffer.from(await (await fetch(base + `/api/admin/invoices/${inv.id}/pdf`, { headers: { Authorization: 'Bearer ' + OWNER } })).arrayBuffer());
    assert.ok(pages(pdf) >= 2, 'the long term runs onto another page');
    assert.ok(ys.length > 20);
    assert.ok(ys.every((y) => y >= 40 && y + 9.5 * 1.9 <= 841.89 - 50 + 0.5), 'every line within the page');
});
