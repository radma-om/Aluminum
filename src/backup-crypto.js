/* =============================================================
   Encryption of the backup copy sent by email (security audit 2026-12-01, finding 6).
   With BACKUP_ENCRYPTION_KEY set (a passphrase, 20+ characters), the emailed file is
   «radma-backup-YYYY-MM-DD.xlsx.enc»: whoever reaches the mailbox without the
   passphrase reads nothing.
   Format: "RADMABK1" (8 bytes) · salt (16) · IV (12) · GCM tag (16) · ciphertext.
   Key: scrypt(passphrase, salt, 32 bytes); cipher: AES-256-GCM (tampering is detected).
   Restore: the admin panel's «استعادة من ملف…» takes the .enc file as is (the server
   decrypts it with the same variable). Without the server: scripts/decrypt-backup.js.
   Keep the passphrase somewhere safe outside the server too: without it, the emailed
   copies cannot be opened.
   ============================================================= */
const crypto = require('node:crypto');

const MAGIC = Buffer.from('RADMABK1');
const MIN_KEY = 20;
const err400 = (message) => Object.assign(new Error(message), { status: 400 });

/* The passphrase from the environment, or null when unset / too short */
function keyFromEnv() {
    const k = String(process.env.BACKUP_ENCRYPTION_KEY || '').trim();
    return k.length >= MIN_KEY ? k : null;
}
const keyTooShort = () => {
    const k = String(process.env.BACKUP_ENCRYPTION_KEY || '').trim();
    return k.length > 0 && k.length < MIN_KEY;
};

const isEncrypted = (buf) => Buffer.isBuffer(buf) && buf.length > MAGIC.length + 44 && buf.subarray(0, MAGIC.length).equals(MAGIC);

function encrypt(plain, passphrase) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(passphrase, salt, 32);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

function decrypt(file, passphrase) {
    if (!isEncrypted(file)) throw err400('الملف ليس نسخة احتياطية مشفّرة من النظام');
    if (!passphrase) throw err400('هذه نسخة مشفّرة — اضبط BACKUP_ENCRYPTION_KEY على الخادم بنفس العبارة التي شُفّرت بها');
    let o = MAGIC.length;
    const salt = file.subarray(o, o += 16);
    const iv = file.subarray(o, o += 12);
    const tag = file.subarray(o, o += 16);
    const key = crypto.scryptSync(passphrase, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    try {
        return Buffer.concat([decipher.update(file.subarray(o)), decipher.final()]);
    } catch {
        throw err400('تعذر فك تشفير النسخة: عبارة BACKUP_ENCRYPTION_KEY مختلفة عن التي شُفّرت بها، أو الملف تالف');
    }
}

module.exports = { MAGIC, MIN_KEY, keyFromEnv, keyTooShort, isEncrypted, encrypt, decrypt };
