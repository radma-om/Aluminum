/* =============================================================
   The greeting's own picture and sound (3.95.0): a manager uploads them
   in «العروض والهدايا» (e.g. a portrait for the accession day and the
   opening of the anthem), so no picture or recording sits in the public
   code. The type is read from the file's first bytes, not its name.
   ============================================================= */
const crypto = require('node:crypto');

const KINDS = {
    image: { max: 3 * 1024 * 1024, label: 'الصورة', types: [
        ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
        ['image/png', (b) => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
        ['image/webp', (b) => b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP']] },
    audio: { max: 2 * 1024 * 1024, label: 'الصوت', types: [
        ['audio/mpeg', (b) => b.slice(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)],
        ['audio/ogg', (b) => b.slice(0, 4).toString('latin1') === 'OggS'],
        ['audio/mp4', (b) => b.slice(4, 8).toString('latin1') === 'ftyp']] }
};

const fail = (message) => Object.assign(new Error(message), { status: 400 });

function save(db, kind, buf) {
    const k = KINDS[kind];
    if (!k) throw fail('نوع الملف غير صالح');
    if (!Buffer.isBuffer(buf) || buf.length < 16) throw fail('اختر ملفاً');
    if (buf.length > k.max) throw fail(`${k.label} كبيرة (${Math.round(k.max / 1048576)} ميجابايت كحد أقصى)`);
    const type = k.types.find(([, is]) => is(buf));
    if (!type) throw fail(kind === 'image' ? 'الصورة يجب أن تكون JPG أو PNG أو WebP' : 'الصوت يجب أن يكون MP3 أو OGG أو M4A');
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
    db.prepare(`INSERT INTO greeting_media (kind, mime, data, hash, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(kind) DO UPDATE SET mime = excluded.mime, data = excluded.data, hash = excluded.hash, updated_at = excluded.updated_at`)
        .run(kind, type[0], buf, hash, new Date().toISOString());
    return info(db);
}

const remove = (db, kind) => { db.prepare('DELETE FROM greeting_media WHERE kind = ?').run(String(kind)); return info(db); };
const get = (db, kind) => db.prepare('SELECT mime, data, hash FROM greeting_media WHERE kind = ?').get(String(kind)) || null;

/* What is uploaded: { image: { url, bytes, updated_at } | null, audio: … } */
function info(db) {
    const rows = db.prepare('SELECT kind, hash, length(data) AS bytes, updated_at FROM greeting_media').all();
    const out = { image: null, audio: null };
    for (const r of rows) if (r.kind in out) out[r.kind] = { url: `/api/public/greeting-media/${r.kind}?v=${r.hash}`, bytes: r.bytes, updated_at: r.updated_at };
    return out;
}

module.exports = { KINDS, save, remove, get, info };
