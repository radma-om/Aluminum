/* Times are stored in UTC (SQLite datetime('now')) and shown in Muscat time (UTC+4): the invoice's WhatsApp log
   showed 06:42 for a message sent at 10:42 (3.74.2). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { muscatTime } = require('../src/leads');

test('server: a stored UTC time → Muscat time and day', () => {
    assert.equal(muscatTime('2026-12-17 06:42:10'), '2026-12-17 10:42');
    assert.equal(muscatTime('2026-12-16 21:30:00', 10), '2026-12-17', 'after 20:00 UTC it is already the next day');
    assert.equal(muscatTime('2026-12-17T06:42:10.000Z'), '2026-12-17 10:42');
    assert.equal(muscatTime('2026-12-17T10:42:00+04:00'), '2026-12-17 10:42');
    assert.equal(muscatTime(''), '');
    assert.equal(muscatTime(null), '');
});

test('admin page: the same helper, and no time shown raw from the database', () => {
    const src = fs.readFileSync(path.join(__dirname, '../public/admin.js'), 'utf8');
    const fn = src.slice(src.indexOf('const muscatTime = '), src.indexOf('};', src.indexOf('const muscatTime = ')) + 2);
    const ctx = {};
    vm.runInNewContext(fn + '; this.muscatTime = muscatTime;', ctx);
    assert.equal(ctx.muscatTime('2026-12-17 06:42:10'), '2026-12-17 10:42');
    assert.equal(ctx.muscatTime('2026-12-17T06:42:10Z'), '2026-12-17 10:42');
    for (const f of fs.readdirSync(path.join(__dirname, '../public')).filter((n) => /^admin.*\.js$/.test(n))) {
        const text = fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
        assert.doesNotMatch(text, /String\([\w.]+_at\)\.slice\(0, 1[06]\)/, `${f} shows a stored time without muscatTime`);
    }
});

test('the quote PDF\'s date is the Muscat day', async () => {
    const { RtlWriter, renderQuotePdf } = require('../src/pdf');
    const { PassThrough } = require('node:stream');
    const seen = [];
    const PDFDocument = require('pdfkit');
    const original = PDFDocument.prototype.text;
    PDFDocument.prototype.text = function (t, ...rest) { seen.push(String(t)); return original.call(this, t, ...rest); };
    try {
        const out = new PassThrough();
        out.resume();
        const done = new Promise((r) => out.on('end', r));
        renderQuotePdf({ ref: 'Q1', created_at: '2026-12-16 21:30:00', customer_name: 'علي', customer_phone: '968', items: [], subtotal: 0, vat_percent: 5, vat: 0, total: 0 },
            { company_name: 'ردما', quote_terms: '' }, out);
        await done;
    } finally { PDFDocument.prototype.text = original; }
    assert.ok(seen.includes('2026-12-17'), 'the next day in Muscat');
    assert.ok(RtlWriter);
});
