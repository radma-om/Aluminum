/* nodemailer itself (not a stub): the message the backup e-mail builds — sender, recipient, subject,
   an Arabic body and an attachment — goes through the real library unchanged (kept when it is updated). */
const test = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');

test('nodemailer builds the backup message: Arabic text and the attached file intact, nothing sent', async () => {
    // streamTransport: the raw message is built and returned, no network
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const file = Buffer.from('محتوى تجريبي للنسخة');
    const info = await t.sendMail({
        from: 'Radma <backup@example.com>', to: 'owner@example.com', subject: 'نسخة احتياطية — 2026-12-19',
        text: 'مرفق النسخة الاحتياطية اليومية.', attachments: [{ filename: 'backup.xlsx.enc', content: file }]
    });
    const raw = info.message.toString();
    assert.deepEqual(info.envelope, { from: 'backup@example.com', to: ['owner@example.com'] });
    assert.match(raw, /filename="?backup\.xlsx\.enc"?/);
    assert.match(raw, new RegExp(file.toString('base64')));
    assert.match(raw, /Subject: =\?UTF-8\?/);
    assert.equal(require('nodemailer/package.json').version, '10.6.10', 'the version with the December 2026 advisories fixed (10.6.8 on Dec 19, address-parser fixes in 10.6.9 and 10.6.10 on Dec 21)');
});
