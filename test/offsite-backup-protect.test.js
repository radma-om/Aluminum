/* Security audit 2026-12-01, finding 6: the backup copy sent by email
   - never carries the staff password hashes (restoring it keeps each account's password);
   - is encrypted with BACKUP_ENCRYPTION_KEY when set (restored from the panel as is,
     or decrypted with scripts/decrypt-backup.js). No real email is sent. */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ExcelJS = require('exceljs');
const { openDatabase } = require('../src/db');
const { createApp } = require('../src/server');
const staff = require('../src/staff');
const offsite = require('../src/offsite');
const backupCrypto = require('../src/backup-crypto');

const OWNER = 'test-token-long-enough-1234';
process.env.ADMIN_TOKEN = OWNER;
const SMTP_VARS = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465', SMTP_USER: 'backup@example.com', SMTP_PASS: 'mail-pass', BACKUP_EMAIL_TO: 'owner@example.com' };
const KEY = 'a-long-backup-passphrase-for-tests';

async function start(t) {
    const db = openDatabase(':memory:');
    const server = http.createServer(createApp(db));
    await new Promise((r) => server.listen(0, r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, url, body, headers = {}) => {
        const res = await fetch(base + url, {
            method, headers: { Authorization: 'Bearer ' + OWNER, ...(Buffer.isBuffer(body) ? {} : { 'Content-Type': 'application/json' }), ...headers },
            body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined
        });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async (username, password) => (await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
    })).status;
    return { db, call, login };
}

function mailbox(t, env = {}) {
    const sent = [];
    Object.assign(process.env, SMTP_VARS, env);
    offsite.setTransportForTests(() => ({ sendMail: async (mail) => { sent.push(mail); return { messageId: 'x' }; } }));
    t.after(() => { for (const k of [...Object.keys(SMTP_VARS), ...Object.keys(env)]) delete process.env[k]; });
    return sent;
}

const sheetText = async (buf) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const users = wb.getWorksheet('حسابات الموظفين') || wb.worksheets.find((w) => w.getRow(1).values.includes('username'));
    return { wb, header: users ? users.getRow(1).values.filter(Boolean) : [] };
};

test('the emailed copy has no password hashes; restoring it keeps each account\'s password', async (t) => {
    const sent = mailbox(t);
    const { db, call, login } = await start(t);
    staff.create(db, { username: 'salem', display_name: 'سالم', password: 'salem-pass-1', permissions: ['leads'] });
    const hash = db.prepare("SELECT password_hash FROM staff_users WHERE username = 'salem'").get().password_hash;

    assert.equal((await call('POST', '/api/admin/offsite-backup')).status, 200);
    const file = sent[0].attachments[0];
    assert.match(file.filename, /^radma-backup-\d{4}-\d{2}-\d{2}\.xlsx$/, 'no key: a plain Excel file');
    assert.ok(!file.content.toString('latin1').includes(hash.slice(7, 40)), 'the hash is nowhere in the file');
    const { header } = await sheetText(file.content);
    assert.ok(header.includes('username') && !header.includes('password_hash'));
    assert.match(sent[0].text, /دون كلمات مرور الموظفين/);

    // The password changes after the copy; restoring the copy keeps the current one
    staff.update(db, db.prepare("SELECT id FROM staff_users WHERE username = 'salem'").get().id, { password: 'new-pass-123' });
    const r = await call('POST', '/api/admin/restore', file.content, { 'X-Confirm-Restore': 'yes', 'Content-Type': 'application/octet-stream' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await login('salem', 'new-pass-123'), 200, 'the live password stays');
    assert.equal(await login('salem', 'salem-pass-1'), 401);

    // An account in the file that no longer exists comes back with no usable password (reset link)
    staff.remove(db, db.prepare("SELECT id FROM staff_users WHERE username = 'salem'").get().id);
    assert.equal((await call('POST', '/api/admin/restore', file.content, { 'X-Confirm-Restore': 'yes', 'Content-Type': 'application/octet-stream' })).status, 200);
    const back = db.prepare("SELECT password_hash FROM staff_users WHERE username = 'salem'").get();
    assert.match(back.password_hash, /^scrypt\$/);
    assert.equal(await login('salem', 'salem-pass-1'), 401);
    assert.equal(await login('salem', 'new-pass-123'), 401);

    // The panel says the copy is not encrypted
    const warn = (await call('GET', '/api/admin/system-status')).body.warnings.map((w) => w.text).join('\n');
    assert.match(warn, /غير مشفّرة/);
    assert.equal((await call('GET', '/api/admin/offsite-backup')).body.encrypted, false);
});

test('with BACKUP_ENCRYPTION_KEY the copy is encrypted and restores from the panel as is', async (t) => {
    const sent = mailbox(t, { BACKUP_ENCRYPTION_KEY: KEY });
    const { db, call } = await start(t);
    db.prepare("INSERT INTO customers (phone, name) VALUES ('96891234567', 'عميل سري')").run();

    assert.equal((await call('POST', '/api/admin/offsite-backup')).status, 200);
    const file = sent[0].attachments[0];
    assert.match(file.filename, /\.xlsx\.enc$/);
    assert.ok(backupCrypto.isEncrypted(file.content));
    assert.ok(!file.content.includes(Buffer.from('عميل سري')) && !file.content.includes(Buffer.from('96891234567')), 'nothing readable');
    await assert.rejects(new ExcelJS.Workbook().xlsx.load(file.content), 'not an Excel file without the key');
    assert.equal((await call('GET', '/api/admin/offsite-backup')).body.encrypted, true);
    const warn = (await call('GET', '/api/admin/system-status')).body.warnings.map((w) => w.text).join('\n');
    assert.doesNotMatch(warn, /غير مشفّرة/);

    // Restore from the panel: the server decrypts it
    db.prepare('DELETE FROM customers').run();
    const r = await call('POST', '/api/admin/restore', file.content, { 'X-Confirm-Restore': 'yes', 'Content-Type': 'application/octet-stream' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(db.prepare("SELECT name FROM customers WHERE phone = '96891234567'").get().name, 'عميل سري');

    // Another key, a changed byte, or no key: refused before anything is touched
    process.env.BACKUP_ENCRYPTION_KEY = 'a-different-passphrase-entirely';
    const wrong = await call('POST', '/api/admin/restore', file.content, { 'X-Confirm-Restore': 'yes', 'Content-Type': 'application/octet-stream' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.error, /عبارة BACKUP_ENCRYPTION_KEY مختلفة/);
    process.env.BACKUP_ENCRYPTION_KEY = KEY;
    const tampered = Buffer.from(file.content); tampered[tampered.length - 1] ^= 1;
    assert.equal((await call('POST', '/api/admin/restore', tampered, { 'X-Confirm-Restore': 'yes', 'Content-Type': 'application/octet-stream' })).status, 400);
    delete process.env.BACKUP_ENCRYPTION_KEY;
    const none = await call('POST', '/api/admin/restore', file.content, { 'X-Confirm-Restore': 'yes', 'Content-Type': 'application/octet-stream' });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /اضبط BACKUP_ENCRYPTION_KEY/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, 1, 'data untouched by refused restores');
});

test('a key shorter than 20 characters is not used, and the panel says so', async (t) => {
    const sent = mailbox(t, { BACKUP_ENCRYPTION_KEY: 'short-key' });
    const { call } = await start(t);
    assert.equal((await call('POST', '/api/admin/offsite-backup')).status, 200);
    assert.match(sent[0].attachments[0].filename, /\.xlsx$/);
    const warn = (await call('GET', '/api/admin/system-status')).body.warnings;
    assert.ok(warn.some((w) => w.level === 'danger' && /أقصر من 20 حرفاً/.test(w.text)));
});

test('scripts/decrypt-backup.js opens the emailed copy without the server', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radma-backup-'));
    const plain = Buffer.from('PK fake xlsx bytes');
    const enc = path.join(dir, 'radma-backup-2026-12-02.xlsx.enc');
    fs.writeFileSync(enc, backupCrypto.encrypt(plain, KEY));
    const script = path.join(__dirname, '..', 'scripts', 'decrypt-backup.js');
    execFileSync(process.execPath, [script, enc], { env: { ...process.env, BACKUP_ENCRYPTION_KEY: KEY }, stdio: 'pipe' });
    assert.deepEqual(fs.readFileSync(path.join(dir, 'radma-backup-2026-12-02.xlsx')), plain);
    // A wrong key: an error, nothing written
    fs.rmSync(path.join(dir, 'radma-backup-2026-12-02.xlsx'));
    assert.throws(() => execFileSync(process.execPath, [script, enc], { env: { ...process.env, BACKUP_ENCRYPTION_KEY: 'wrong-passphrase-for-this-file' }, stdio: 'pipe' }));
    assert.ok(!fs.existsSync(path.join(dir, 'radma-backup-2026-12-02.xlsx')));
    fs.rmSync(dir, { recursive: true, force: true });
});
