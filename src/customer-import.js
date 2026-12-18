/* =============================================================
   Customer import (Daftra first): ZIP or CSV → preview → review → apply → rollback.
   docs/tasks/2026-12-18-erp-sales-purchases-inventory.md (section 5).

   - Nothing live changes before «apply»: the preview stores each row with one of
     seven decisions — new, link, update, same, conflict, incomplete, excluded —
     and rows read = the sum of the seven.
   - Identity: the source's customer number in its account (customer_external_refs,
     system «daftra:<account>»); then the phone (phone or phone2) — never the name
     or the e-mail alone. Two customers for one row, a number shared in the file,
     a customer already tied to another source record, or a different name: «conflict»,
     decided one by one. A row without a valid phone stays for review («incomplete»):
     no number is ever invented.
   - Apply fills empty fields only (a name typed by an employee, an e-mail or a phone
     are never replaced), runs in small atomic chunks that resume after a failure,
     re-checks every row against the live data first («stale» when it changed), and
     sends nothing: no WhatsApp, no webhook, no lead, no commission.
   - Rollback removes the batch's links and contacts and puts back the values it filled,
     only where nothing changed since; a created customer with documents or later edits stays.
   ============================================================= */

const crypto = require('node:crypto');
const csv = require('./csv');
const { cleanPhone } = require('./customers');

const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim().slice(0, n);
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const DECISIONS = ['new', 'link', 'update', 'same', 'conflict', 'incomplete', 'excluded'];
const DECISION_LABELS = { new: 'جديد', link: 'ربط بعميل قائم', update: 'تحديث معتمد', same: 'مطابق بلا تغيير', conflict: 'تعارض', incomplete: 'ناقص', excluded: 'مستبعد' };
const FLAG_LABELS = {
    phone_bad: 'رقم غير صالح', phone_short: 'رقم ناقص', phone_placeholder: 'رقم وهمي', phone_foreign: 'رقم دولي', phone_differs: 'رقم مختلف عن المربوط — لم يُستبدل',
    shared_in_file: 'الرقم مكرر في الملف', email_bad: 'بريد غير صالح — لم يُستورد', name_differs: 'الاسم مختلف', city_unknown: 'الولاية غير معروفة',
    state_differs: 'المحافظة لا تطابق الولاية', name_long: 'اسم طويل اختُصر', no_external_id: 'بلا رقم عميل في المصدر', map_bad: 'موقع غير صالح',
    contacts: 'جهات اتصال مرتبطة'
};
const MAX_ZIP = 10 * 1024 * 1024;
const MAX_ENTRY = 15 * 1024 * 1024;
const CHUNK = 200;

/* The fields an import may fill, and the source columns that usually hold them (Daftra first) */
const FIELDS = {
    external_id: ['ClientNumber', 'Client Number', 'رقم العميل', 'كود العميل'],
    name: ['BusinessName', 'Business Name', 'الاسم التجاري', 'اسم العميل', 'الاسم', 'Name'],
    first_name: ['FirstName', 'First Name', 'الاسم الأول'],
    last_name: ['LastName', 'Last Name', 'اسم العائلة'],
    email: ['Email', 'E-mail', 'البريد الإلكتروني'],
    address1: ['Address1', 'Address', 'العنوان'],
    address2: ['Address2'],
    city: ['City', 'المدينة'],
    state: ['State', 'المنطقة', 'المحافظة'],
    mobile: ['Phone2', 'Mobile', 'mobile', 'الجوال', 'رقم الجوال'],
    phone: ['Phone1', 'Phone', 'HomePhone', 'الهاتف'],
    country: ['CountryCode', 'Country', 'الدولة'],
    map: ['MapLocation', 'Map Location', 'الموقع'],
    category: ['Category', 'التصنيف'],
    staff: ['StaffID', 'Staff ID', 'الموظف']
};
const CONTACT_FIELDS = {
    external_id: ['ClientNumber', 'Client Number', 'رقم العميل'], name: ['BusinessName', 'Business Name', 'الاسم التجاري'],
    first_name: ['FirstName', 'First Name'], last_name: ['LastName', 'Last Name'], email: ['Email'], mobile: ['mobile', 'Mobile', 'الجوال'], phone: ['HomePhone', 'Phone', 'الهاتف']
};

function ensureTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS import_batches (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            kind            TEXT NOT NULL DEFAULT 'customers',
            source_system   TEXT NOT NULL,
            source_account  TEXT NOT NULL,
            file_name       TEXT,
            file_sha256     TEXT NOT NULL,
            mapping_json    TEXT NOT NULL,
            scope_json      TEXT,
            status          TEXT NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'applying', 'applied', 'rolled_back', 'discarded')),
            counts_json     TEXT,
            contacts_json   TEXT,
            created_by      TEXT, created_by_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
            applied_by      TEXT, applied_at TEXT,
            rolled_back_by  TEXT, rolled_back_at TEXT
        );
        CREATE TABLE IF NOT EXISTS import_rows (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            batch_id       INTEGER NOT NULL REFERENCES import_batches(id),
            row_no         INTEGER NOT NULL,
            row_key        TEXT NOT NULL,
            external_id    TEXT,
            data_json      TEXT NOT NULL,
            flags_json     TEXT NOT NULL DEFAULT '[]',
            decision       TEXT NOT NULL,
            reason         TEXT,
            customer_id    INTEGER,
            candidates     TEXT,
            proposed_json  TEXT,
            resolution     TEXT,
            resolved_by    TEXT, resolved_at TEXT,
            result         TEXT,
            result_note    TEXT,
            before_json    TEXT,
            after_json     TEXT,
            applied_at     TEXT,
            UNIQUE (batch_id, row_key)
        );
        CREATE INDEX IF NOT EXISTS import_rows_batch ON import_rows (batch_id, decision);
        -- People at a customer (a company's contacts): never customers of their own
        CREATE TABLE IF NOT EXISTS customer_contacts (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_id     INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
            name            TEXT,
            phone           TEXT,
            email           TEXT,
            role            TEXT,
            source_system   TEXT,
            source_ref      TEXT,
            import_batch_id INTEGER,
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS customer_contacts_customer ON customer_contacts (customer_id);
    `);
    const add = (table, col, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
    add('customer_external_refs', 'import_batch_id', 'INTEGER');
    add('customers', 'governorate', 'TEXT');
    add('customers', 'source', 'TEXT');
}

/* ------------------------------ Reading the upload ------------------------------ */

async function readUpload(buffer, fileName = '') {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw err(400, 'لم يصل ملف');
    if (buffer.length > MAX_ZIP) throw err(413, 'الملف أكبر من 10MB');
    const files = {};
    if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
        const JSZip = require('jszip');
        let zip;
        try { zip = await JSZip.loadAsync(buffer); } catch { throw err(400, 'ملف ZIP غير صالح'); }
        const entries = Object.values(zip.files).filter((f) => !f.dir);
        if (entries.length > 20) throw err(400, 'الملف المضغوط يحتوي ملفات كثيرة — صدّر العملاء وجهات الاتصال فقط');
        for (const f of entries) {
            const base = f.name.split('/').pop();
            if (!/\.csv$/i.test(base)) continue;
            const size = f._data && f._data.uncompressedSize;
            if (size > MAX_ENTRY) throw err(413, `«${base}» أكبر من 15MB`);
            const text = await f.async('string');
            if (text.length > MAX_ENTRY) throw err(413, `«${base}» أكبر من 15MB`);
            if (/contact/i.test(base) || /جهات/.test(base)) files.contacts = { name: base, text };
            else if (!files.customers) files.customers = { name: base, text };
        }
    } else {
        files.customers = { name: fileName || 'customers.csv', text: buffer.toString('utf8') };
    }
    if (!files.customers) throw err(400, 'لم يُعثر على ملف العملاء (CSV) في الملف المضغوط');
    return { files, sha256: crypto.createHash('sha256').update(buffer).digest('hex'), account: (String(fileName).match(/backup_(\d+)/) || [])[1] || null };
}

/* The column for each field: the given mapping first, then the usual names */
function mapColumns(header, given = {}, fields = FIELDS) {
    const out = {};
    const lower = header.map((h) => h.toLowerCase().replace(/\s+/g, ''));
    for (const [field, names] of Object.entries(fields)) {
        if (given[field] !== undefined) { const i = header.indexOf(given[field]); out[field] = i >= 0 ? i : -1; continue; }
        out[field] = -1;
        for (const n of names) { const i = lower.indexOf(n.toLowerCase().replace(/\s+/g, '')); if (i >= 0) { out[field] = i; break; } }
    }
    return out;
}

/* ------------------------------ Cleaning ------------------------------ */

const arNorm = (s) => String(s || '').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ء$/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
let WILAYAH_INDEX = null;
function wilayahIndex() {
    if (WILAYAH_INDEX) return WILAYAH_INDEX;
    const { WILAYAT } = require('./db');
    const map = new Map();
    for (const [gov, list] of Object.entries(WILAYAT)) for (const w of list) map.set(arNorm(w), { wilayah: w, governorate: gov });
    const govs = new Map(Object.keys(WILAYAT).map((g) => [arNorm(g), g]));
    // Usual spellings of a governorate written the other way round
    for (const [g, canon] of [...govs]) { const parts = g.split(' '); if (parts.length === 2) govs.set(`${parts[1]} ${parts[0]}`, canon); }
    WILAYAH_INDEX = { map, govs };
    return WILAYAH_INDEX;
}
function place(cityRaw, stateRaw) {
    const { map, govs } = wilayahIndex();
    const parts = clip(cityRaw, 200).split('|').map((p) => p.trim()).filter(Boolean);
    const flags = [];
    let wilayah = null, locality = null, governorate = null;
    const tryW = (s) => map.get(arNorm(s)) || map.get(arNorm(s).replace(/^ال/, '')) || null;
    if (parts.length) {
        const last = tryW(parts[parts.length - 1]);
        if (last) { wilayah = last.wilayah; governorate = last.governorate; locality = parts.slice(0, -1).join('، ') || null; }
        else { const first = tryW(parts[0]); if (first) { wilayah = first.wilayah; governorate = first.governorate; locality = parts.slice(1).join('، ') || null; } else { locality = parts.join('، '); flags.push('city_unknown'); } }
    }
    const st = clip(stateRaw, 80);
    if (st) {
        const g = govs.get(arNorm(st)) || govs.get(arNorm(st.replace(/^محافظة\s*/, ''))) || (arNorm(st) === 'muscat' ? 'مسقط' : null);
        const asW = g ? null : tryW(st.replace(/^ولاية\s*/, ''));
        if (g && governorate && g !== governorate) flags.push('state_differs');
        if (!governorate) governorate = g || (asW && asW.governorate) || null;
        if (!wilayah && asW) wilayah = asW.wilayah;
    }
    return { city: wilayah || (parts.length ? parts[parts.length - 1] : null), locality, governorate, flags };
}

function cleanMap(v) {
    const m = clip(v, 120).match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/);
    if (!m) return { url: null, bad: Boolean(clip(v, 5)) };
    const lat = Number(m[1]), lng = Number(m[2]);
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { url: null, bad: true };
    return { url: `https://www.google.com/maps?q=${lat},${lng}`, bad: false };
}

/* One source row → the clean values and their flags (no database access) */
function cleanRow(cells, cols, { country = 'OM' } = {}) {
    const get = (f) => (cols[f] >= 0 ? clip(cells[cols[f]], 2000) : '');
    const flags = [];
    let name = get('name');
    const person = [get('first_name'), get('last_name')].filter(Boolean).join(' ');
    if (!name) name = person;
    if (name.length > 120) { flags.push('name_long'); name = name.slice(0, 120); }
    const ctry = (get('country') || country).toUpperCase();
    const phones = [];
    for (const [field, raw] of [['mobile', get('mobile')], ['phone', get('phone')]]) {
        if (!raw) continue;
        const p = cleanPhone(raw, ctry);
        phones.push({ field, raw: raw.slice(0, 40), value: p.value, issue: p.issue, foreign: p.foreign });
        if (p.issue) flags.push(`phone_${p.issue}`);
        else if (p.foreign) flags.push('phone_foreign');
    }
    let email = get('email').toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { flags.push('email_bad'); email = ''; }
    const pl = place(get('city'), get('state'));
    flags.push(...pl.flags);
    const map = cleanMap(get('map'));
    if (map.bad) flags.push('map_bad');
    const external_id = get('external_id') || null;
    if (!external_id) flags.push('no_external_id');
    const address = [pl.locality, get('address1'), get('address2')].filter(Boolean).join(' — ').slice(0, 200) || null;
    return {
        data: {
            external_id, name: name || null, person: person && person !== name ? person.slice(0, 120) : null, email: email || null,
            phones, city: pl.city, governorate: pl.governorate, address, map_url: map.url,
            category: get('category') || null, staff: get('staff') || null, country: ctry
        },
        flags: [...new Set(flags)]
    };
}

const validPhones = (d) => [...new Set(d.phones.filter((p) => p.value && !p.issue).map((p) => p.value))];
const rowKey = (d) => (d.external_id ? `id:${d.external_id}` : `h:${crypto.createHash('sha1').update([arNorm(d.name), ...validPhones(d)].join('|')).digest('hex').slice(0, 20)}`);

/* ------------------------------ Deciding ------------------------------ */

const nameTokens = (s) => arNorm(s).replace(/^ال/, '').split(/[\s\-_.،,]+/).map((t) => t.replace(/^ال/, '')).filter((t) => t.length >= 3);
function namesCompatible(a, b) {
    if (!a || !b) return true;
    const x = arNorm(a), y = arNorm(b);
    if (x === y || x.includes(y) || y.includes(x)) return true;
    const tx = nameTokens(a), ty = new Set(nameTokens(b));
    return tx.some((t) => ty.has(t));
}

const ownersOf = (db, phones) => {
    if (!phones.length) return [];
    const locals = phones.map((p) => (p.startsWith('968') && p.length === 11 ? p.slice(3) : p));
    const all = [...new Set([...phones, ...locals])];
    const marks = all.map(() => '?').join(', ');
    return db.prepare(`SELECT * FROM customers WHERE phone IN (${marks}) OR phone2 IN (${marks})`).all(...all, ...all);
};
const refOf = (db, system, externalId) => (externalId ? db.prepare('SELECT * FROM customer_external_refs WHERE system = ? AND ref = ?').get(system, externalId) : null);

/* Only the empty fields of the customer, from the row */
function fillOf(c, d) {
    const fill = {};
    for (const k of ['name', 'email', 'city', 'governorate', 'address', 'map_url']) if (d[k] && !clip(c[k], 500)) fill[k] = d[k];
    return fill;
}

/* The decision for one row against the live data (used by the preview and again before applying) */
function decide(db, system, d, flags, { sharedInFile = false, resolution = null } = {}) {
    const phones = validPhones(d);
    const f = new Set(flags);
    const out = (decision, reason, extra = {}) => ({ decision, reason, flags: [...f], ...extra });
    if (resolution === 'exclude') return out('excluded', 'استبعده المراجع');
    if (!d.name && !phones.length && !d.external_id) return out('excluded', 'سطر بلا اسم ولا هاتف ولا رقم');
    const ref = refOf(db, system, d.external_id);
    const linked = ref ? db.prepare('SELECT * FROM customers WHERE id = ?').get(ref.customer_id) : null;
    const owners = ownersOf(db, phones);
    if (sharedInFile) f.add('shared_in_file');
    // A reviewer's choice for a conflict: link to one of the candidates
    if (resolution && resolution.startsWith('link:')) {
        const id = Number(resolution.slice(5));
        const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
        if (!c) return out('conflict', 'العميل المختار لم يعد موجوداً', { candidates: owners.map((o) => o.id) });
        const other = db.prepare('SELECT ref FROM customer_external_refs WHERE customer_id = ? AND system = ? AND ref != ?').get(c.id, system, d.external_id || '');
        if (other) return out('conflict', `العميل مربوط بسجل آخر في المصدر (${other.ref})`, { candidates: [c.id] });
        const fill = fillOf(c, d);
        return out(linked && linked.id === c.id ? (Object.keys(fill).length ? 'update' : 'same') : 'link', 'باختيار المراجع', { customer_id: c.id, proposed: fill });
    }
    if (linked) {
        const others = owners.filter((o) => o.id !== linked.id);
        if (others.length) return out('conflict', 'رقم في الملف مسجّل لعميل آخر في ردما', { customer_id: linked.id, candidates: [linked.id, ...others.map((o) => o.id)] });
        if (sharedInFile) return out('conflict', 'الرقم نفسه لأكثر من سجل في الملف', { customer_id: linked.id, candidates: [linked.id] });
        const mine = [linked.phone, linked.phone2].filter(Boolean);
        if (phones.some((p) => !mine.includes(p) && !mine.includes(p.slice(3)))) f.add('phone_differs');
        const fill = fillOf(linked, d);
        return out(Object.keys(fill).length ? 'update' : 'same', Object.keys(fill).length ? 'حقول فارغة تُملأ' : 'لا جديد', { customer_id: linked.id, proposed: fill });
    }
    if (sharedInFile) return out('conflict', 'الرقم نفسه لأكثر من سجل في الملف — قد يكون رقم عائلة أو استقبال', { candidates: owners.map((o) => o.id) });
    if (owners.length > 1) return out('conflict', 'رقما السجل لعميلين مختلفين في ردما', { candidates: owners.map((o) => o.id) });
    if (owners.length === 1) {
        const o = owners[0];
        const other = db.prepare('SELECT ref FROM customer_external_refs WHERE customer_id = ? AND system = ?').get(o.id, system);
        if (other) return out('conflict', `العميل في ردما مربوط بسجل آخر في المصدر (${other.ref})`, { candidates: [o.id] });
        if (!namesCompatible(o.name, d.name) && !(d.person && namesCompatible(o.name, d.person))) { f.add('name_differs'); return out('conflict', 'نفس الرقم باسم مختلف', { candidates: [o.id] }); }
        const fill = fillOf(o, d);
        // No source number to keep and nothing to fill: already here (a second run of a file without numbers)
        if (!d.external_id && !Object.keys(fill).length) return out('same', 'موجود بالرقم — لا جديد', { customer_id: o.id, proposed: {} });
        return out('link', 'نفس الرقم في ردما', { customer_id: o.id, proposed: fill });
    }
    if (!phones.length) return out('incomplete', 'بلا رقم صالح — يبقى للمراجعة والاستكمال');
    return out('new', 'عميل جديد برقم فريد');
}

/* ------------------------------ Preview ------------------------------ */

async function preview(db, { buffer, fileName, account, mapping = {}, scope = {}, sourceSystem = 'daftra' }, actor) {
    ensureTables(db);
    if (!actor || !actor.manager) throw err(403, 'استيراد العملاء للمديرين');
    const up = await readUpload(buffer, fileName);
    const acc = clip(account || up.account || '', 40);
    if (!acc) throw err(400, 'حدّد حساب المصدر (رقم حساب دفترة)');
    const main = csv.parse(up.files.customers.text);
    const cols = mapColumns(main.header, mapping);
    if (cols.name < 0 && cols.first_name < 0) throw err(400, 'لا يوجد عمود للاسم — اختر الأعمدة');
    if (cols.mobile < 0 && cols.phone < 0) throw err(400, 'لا يوجد عمود للهاتف — اختر الأعمدة');
    const system = `${sourceSystem}:${acc}`;
    const cleaned = main.rows.map((cells, i) => ({ row_no: i + 2, ...cleanRow(cells, cols) }));
    // Contacts: attached to their customer by the source number; a copy of the customer itself adds nothing
    const contactStats = { read: 0, same_as_customer: 0, attached: 0, unlinked: 0 };
    if (up.files.contacts) {
        const k = csv.parse(up.files.contacts.text);
        const kc = mapColumns(k.header, {}, CONTACT_FIELDS);
        const byId = new Map(cleaned.filter((r) => r.data.external_id).map((r) => [r.data.external_id, r]));
        for (const cells of k.rows) {
            contactStats.read += 1;
            const g = (f) => (kc[f] >= 0 ? clip(cells[kc[f]], 200) : '');
            const owner = byId.get(g('external_id'));
            if (!owner) { contactStats.unlinked += 1; continue; }
            const person = [g('first_name'), g('last_name')].filter(Boolean).join(' ');
            const phone = [g('mobile'), g('phone')].map((p) => cleanPhone(p, owner.data.country)).find((p) => p.value && !p.issue);
            const ownerPhones = validPhones(owner.data);
            const samePerson = !person || person === owner.data.name || person === owner.data.person;
            if (samePerson && (!phone || ownerPhones.includes(phone.value))) { contactStats.same_as_customer += 1; continue; }
            (owner.data.contacts = owner.data.contacts || []).push({ name: person || g('name') || null, phone: phone ? phone.value : null, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(g('email')) ? g('email').toLowerCase() : null });
            if (!owner.flags.includes('contacts')) owner.flags.push('contacts');
            contactStats.attached += 1;
        }
    }
    // A number on more than one row of the file
    const seen = new Map();
    for (const r of cleaned) for (const p of validPhones(r.data)) seen.set(p, (seen.get(p) || 0) + 1);
    // The scope chosen by the manager (category / source employee); the rest is «excluded»
    const inScope = (d) => (!scope.categories || !scope.categories.length || scope.categories.includes(d.category || ''))
        && (!scope.staff || !scope.staff.length || scope.staff.includes(d.staff || ''));
    const prevApplied = db.prepare("SELECT id FROM import_batches WHERE file_sha256 = ? AND source_system = ? AND source_account = ? AND status = 'applied' ORDER BY id DESC").get(up.sha256, sourceSystem, acc);
    return tx(db, () => {
        const batchId = Number(db.prepare('INSERT INTO import_batches (source_system, source_account, file_name, file_sha256, mapping_json, scope_json, contacts_json, created_by, created_by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(sourceSystem, acc, clip(fileName, 200) || null, up.sha256, JSON.stringify({ customers: up.files.customers.name, contacts: up.files.contacts ? up.files.contacts.name : null, columns: Object.fromEntries(Object.entries(cols).map(([f, i]) => [f, i >= 0 ? main.header[i] : null])), delimiter: main.delimiter }),
                JSON.stringify(scope || {}), JSON.stringify(contactStats), actor.name, actor.id ?? null).lastInsertRowid);
        const ins = db.prepare('INSERT INTO import_rows (batch_id, row_no, row_key, external_id, data_json, flags_json, decision, reason, customer_id, candidates, proposed_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const keys = new Set();
        for (const r of cleaned) {
            let key = rowKey(r.data);
            // The same source number twice in one file: the second is kept apart, never merged silently
            if (keys.has(key)) { key = `${key}#${r.row_no}`; r.flags.push('shared_in_file'); }
            keys.add(key);
            const shared = validPhones(r.data).some((p) => seen.get(p) > 1);
            const res = inScope(r.data) ? decide(db, system, r.data, r.flags, { sharedInFile: shared }) : { decision: 'excluded', reason: 'خارج النطاق المختار', flags: r.flags };
            ins.run(batchId, r.row_no, key, r.data.external_id, JSON.stringify(r.data), JSON.stringify(res.flags), res.decision, res.reason, res.customer_id ?? null,
                res.candidates ? JSON.stringify(res.candidates) : null, res.proposed ? JSON.stringify(res.proposed) : null);
        }
        recount(db, batchId);
        const b = batch(db, batchId);
        return { ...b, previously_applied: prevApplied ? prevApplied.id : null, delimiter_ambiguous: main.ambiguous, columns: main.header };
    });
}

function tx(db, fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function recount(db, batchId) {
    const counts = Object.fromEntries(DECISIONS.map((d) => [d, 0]));
    for (const r of db.prepare('SELECT decision, COUNT(*) AS n FROM import_rows WHERE batch_id = ? GROUP BY decision').all(batchId)) counts[r.decision] = r.n;
    counts.read = db.prepare('SELECT COUNT(*) AS n FROM import_rows WHERE batch_id = ?').get(batchId).n;
    const results = {};
    for (const r of db.prepare('SELECT result, COUNT(*) AS n FROM import_rows WHERE batch_id = ? AND result IS NOT NULL GROUP BY result').all(batchId)) results[r.result] = r.n;
    counts.results = results;
    db.prepare('UPDATE import_batches SET counts_json = ? WHERE id = ?').run(JSON.stringify(counts), batchId);
    return counts;
}

/* ------------------------------ Reading a batch ------------------------------ */

function batch(db, id) {
    ensureTables(db);
    const b = db.prepare('SELECT * FROM import_batches WHERE id = ?').get(Number(id));
    if (!b) throw err(404, 'دفعة الاستيراد غير موجودة');
    const counts = parse(b.counts_json, {});
    const flags = {};
    for (const r of db.prepare('SELECT flags_json FROM import_rows WHERE batch_id = ?').all(b.id)) for (const f of parse(r.flags_json, [])) flags[f] = (flags[f] || 0) + 1;
    const facets = (field) => {
        const m = {};
        for (const r of db.prepare('SELECT data_json FROM import_rows WHERE batch_id = ?').all(b.id)) { const v = parse(r.data_json, {})[field] || ''; m[v] = (m[v] || 0) + 1; }
        return m;
    };
    return {
        id: b.id, status: b.status, source_system: b.source_system, source_account: b.source_account, file_name: b.file_name, file_sha256: b.file_sha256,
        mapping: parse(b.mapping_json, {}), scope: parse(b.scope_json, {}), counts, contacts: parse(b.contacts_json, {}),
        balanced: DECISIONS.reduce((s, d) => s + (counts[d] || 0), 0) === counts.read,
        flags: Object.entries(flags).map(([key, n]) => ({ key, label: FLAG_LABELS[key] || key, n })).sort((a, z) => z.n - a.n),
        facets: { category: facets('category'), staff: facets('staff') },
        created_by: b.created_by, created_at: b.created_at, applied_by: b.applied_by, applied_at: b.applied_at, rolled_back_by: b.rolled_back_by, rolled_back_at: b.rolled_back_at
    };
}

function batches(db) {
    ensureTables(db);
    return db.prepare('SELECT id, status, source_system, source_account, file_name, counts_json, created_by, created_at, applied_at FROM import_batches ORDER BY id DESC LIMIT 50').all()
        .map(({ counts_json, ...b }) => ({ ...b, counts: parse(counts_json, {}) }));
}

/* The rows of a batch, for the review screen (one decision or flag at a time, paged) */
function rows(db, batchId, { decision = '', flag = '', q = '', page = 1, size = 50 } = {}) {
    ensureTables(db);
    const where = ['batch_id = ?'];
    const args = [Number(batchId)];
    if (decision && DECISIONS.includes(decision)) { where.push('decision = ?'); args.push(decision); }
    if (flag) { where.push('flags_json LIKE ?'); args.push(`%"${String(flag).replace(/[^a-z_]/g, '')}"%`); }
    if (q) { where.push('(data_json LIKE ? OR external_id = ?)'); args.push(`%${clip(q, 60)}%`, clip(q, 60)); }
    const n = Math.min(Math.max(Number(size) || 50, 1), 200);
    const p = Math.max(Number(page) || 1, 1);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM import_rows WHERE ${where.join(' AND ')}`).get(...args).n;
    const list = db.prepare(`SELECT * FROM import_rows WHERE ${where.join(' AND ')} ORDER BY row_no, id LIMIT ? OFFSET ?`).all(...args, n, (p - 1) * n).map((r) => {
        const cands = parse(r.candidates, []);
        const current = r.customer_id ? db.prepare('SELECT id, name, phone, phone2, email, city, governorate, address FROM customers WHERE id = ?').get(r.customer_id) : null;
        return {
            id: r.id, row_no: r.row_no, external_id: r.external_id, decision: r.decision, decision_label: DECISION_LABELS[r.decision], reason: r.reason,
            data: parse(r.data_json, {}), flags: parse(r.flags_json, []).map((k) => ({ key: k, label: FLAG_LABELS[k] || k })),
            proposed: parse(r.proposed_json, null), current,
            candidates: cands.map((id) => db.prepare('SELECT id, name, phone, phone2, city FROM customers WHERE id = ?').get(id)).filter(Boolean),
            resolution: r.resolution, resolved_by: r.resolved_by, result: r.result, result_note: r.result_note
        };
    });
    return { total, page: p, size: n, rows: list };
}

/* ------------------------------ Review ------------------------------ */

/* One row: link to a candidate, exclude, put back, or complete a missing phone (then decided again) */
function resolve(db, rowId, { action, customer_id = null, phone = null } = {}, actor) {
    ensureTables(db);
    if (!actor || !actor.manager) throw err(403, 'مراجعة الاستيراد للمديرين');
    const r = db.prepare('SELECT * FROM import_rows WHERE id = ?').get(Number(rowId));
    if (!r) throw err(404, 'السطر غير موجود');
    const b = db.prepare('SELECT * FROM import_batches WHERE id = ?').get(r.batch_id);
    if (b.status !== 'preview') throw err(400, 'الدفعة طُبّقت أو أُلغيت — أعد المعاينة بملف جديد');
    const system = `${b.source_system}:${b.source_account}`;
    const data = parse(r.data_json, {});
    let resolution = null;
    if (action === 'exclude') resolution = 'exclude';
    else if (action === 'link') {
        const cands = parse(r.candidates, []);
        if (!cands.includes(Number(customer_id))) throw err(400, 'اختر أحد العملاء المرشحين');
        resolution = `link:${Number(customer_id)}`;
    } else if (action === 'phone') {
        const p = cleanPhone(phone, data.country || 'OM');
        if (!p.value || p.issue) throw err(400, 'الرقم غير صالح');
        data.phones = [{ field: 'manual', raw: String(phone).slice(0, 40), value: p.value, issue: null, foreign: p.foreign }, ...data.phones.filter((x) => x.value && !x.issue)];
    } else if (action !== 'reset') throw err(400, 'إجراء غير معروف');
    const flags = parse(r.flags_json, []).filter((f) => !(action === 'phone' && f.startsWith('phone_')));
    const shared = action === 'phone' ? false : flags.includes('shared_in_file') && !resolution;
    const res = decide(db, system, data, flags, { sharedInFile: shared && resolution === null, resolution });
    db.prepare('UPDATE import_rows SET data_json = ?, flags_json = ?, decision = ?, reason = ?, customer_id = ?, candidates = ?, proposed_json = ?, resolution = ?, resolved_by = ?, resolved_at = datetime(\'now\') WHERE id = ?')
        .run(JSON.stringify(data), JSON.stringify(res.flags), res.decision, res.reason, res.customer_id ?? null, res.candidates ? JSON.stringify(res.candidates) : r.candidates, res.proposed ? JSON.stringify(res.proposed) : null,
            resolution, actor.name, r.id);
    recount(db, r.batch_id);
    return rows(db, r.batch_id, { q: r.external_id || '' }).rows.find((x) => x.id === r.id) || null;
}

/* ------------------------------ Apply ------------------------------ */

const snapshot = (c) => (c ? { name: c.name, email: c.email, city: c.city, governorate: c.governorate, address: c.address, map_url: c.map_url, phone: c.phone, phone2: c.phone2, updated_at: c.updated_at } : null);

function applyRow(db, b, r, system) {
    const data = parse(r.data_json, {});
    const now = decide(db, system, data, parse(r.flags_json, []), { sharedInFile: parse(r.flags_json, []).includes('shared_in_file') && !r.resolution, resolution: r.resolution });
    // Re-checked against the live data: what the reviewer saw must still hold
    if (now.decision !== r.decision || (now.customer_id ?? null) !== (r.customer_id ?? null) || JSON.stringify(now.proposed || null) !== (r.proposed_json || 'null')) {
        return { result: 'stale', note: `تغيّرت البيانات منذ المعاينة (${DECISION_LABELS[now.decision]}) — أعد المعاينة` };
    }
    if (!['new', 'link', 'update'].includes(r.decision)) return { result: 'skipped', note: DECISION_LABELS[r.decision] };
    const addContacts = (customerId) => {
        for (const k of data.contacts || []) {
            db.prepare('INSERT INTO customer_contacts (customer_id, name, phone, email, source_system, source_ref, import_batch_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(customerId, k.name, k.phone, k.email, system, data.external_id, b.id);
        }
    };
    const link = (customerId) => {
        if (!data.external_id) return;
        db.prepare('INSERT INTO customer_external_refs (customer_id, system, ref, import_batch_id) VALUES (?, ?, ?, ?) ON CONFLICT(system, ref) DO NOTHING').run(customerId, system, data.external_id, b.id);
    };
    if (r.decision === 'new') {
        const phones = validPhones(data);
        const free = (p) => !db.prepare('SELECT 1 FROM customers WHERE phone = ? OR phone2 = ?').get(p, p);
        if (!free(phones[0])) return { result: 'stale', note: 'الرقم سُجّل لعميل آخر منذ المعاينة' };
        const phone2 = phones[1] && free(phones[1]) ? phones[1] : null;
        const id = Number(db.prepare(`INSERT INTO customers (phone, phone2, name, email, city, governorate, address, map_url, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(phones[0], phone2, data.name || data.person || null, data.email, data.city, data.governorate, data.address, data.map_url, system).lastInsertRowid);
        link(id); addContacts(id);
        const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
        return { result: 'applied', customer_id: id, before: null, after: { created: true, ...snapshot(c) } };
    }
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(r.customer_id);
    const fill = parse(r.proposed_json, {}) || {};
    const keys = Object.keys(fill).filter((k) => !clip(c[k], 500));
    if (keys.length) db.prepare(`UPDATE customers SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...keys.map((k) => fill[k]), c.id);
    link(c.id); addContacts(c.id);
    const after = db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id);
    return { result: 'applied', customer_id: c.id, before: snapshot(c), after: { created: false, filled: Object.fromEntries(keys.map((k) => [k, fill[k]])), updated_at: after.updated_at } };
}

/* Applies the rows still without a result, CHUNK at a time (each chunk atomic); safe to call again after a failure */
function apply(db, batchId, actor) {
    ensureTables(db);
    if (!actor || !actor.manager) throw err(403, 'اعتماد الاستيراد للمديرين');
    const b = db.prepare('SELECT * FROM import_batches WHERE id = ?').get(Number(batchId));
    if (!b) throw err(404, 'دفعة الاستيراد غير موجودة');
    if (!['preview', 'applying'].includes(b.status)) throw err(400, b.status === 'applied' ? 'الدفعة مطبّقة — إعادة نفس الملف تكون بمعاينة جديدة (النتيجة المتوقعة: لا جديد)' : 'الدفعة ملغاة أو متراجَع عنها');
    const other = db.prepare("SELECT id FROM import_batches WHERE status = 'applying' AND id != ?").get(b.id);
    if (other) throw err(409, `دفعة أخرى قيد التطبيق (#${other.id}) — أكملها أولاً`);
    const system = `${b.source_system}:${b.source_account}`;
    db.prepare("UPDATE import_batches SET status = 'applying' WHERE id = ?").run(b.id);
    const upd = db.prepare("UPDATE import_rows SET result = ?, result_note = ?, customer_id = COALESCE(?, customer_id), before_json = ?, after_json = ?, applied_at = datetime('now') WHERE id = ? AND result IS NULL");
    for (;;) {
        const chunk = db.prepare('SELECT * FROM import_rows WHERE batch_id = ? AND result IS NULL ORDER BY id LIMIT ?').all(b.id, CHUNK);
        if (!chunk.length) break;
        tx(db, () => {
            for (const r of chunk) {
                let out;
                db.exec('SAVEPOINT import_row');
                try { out = applyRow(db, b, r, system); db.exec('RELEASE import_row'); } catch (e) { db.exec('ROLLBACK TO import_row'); db.exec('RELEASE import_row'); out = { result: 'failed', note: String(e.message).slice(0, 200) }; }
                upd.run(out.result, out.note || null, out.customer_id ?? null, out.before ? JSON.stringify(out.before) : null, out.after ? JSON.stringify(out.after) : null, r.id);
            }
        });
    }
    db.prepare("UPDATE import_batches SET status = 'applied', applied_by = ?, applied_at = datetime('now') WHERE id = ?").run(actor.name, b.id);
    recount(db, b.id);
    return batch(db, b.id);
}

/* ------------------------------ Rollback ------------------------------ */

const hasDocuments = (db, c) => {
    const ph = [c.phone, c.phone2].filter(Boolean);
    const m = ph.map(() => '?').join(', ');
    return ['quotes', 'invoices', 'work_orders'].some((t) => db.prepare(`SELECT 1 FROM ${t} WHERE customer_phone IN (${m}) LIMIT 1`).get(...ph))
        || db.prepare(`SELECT 1 FROM leads WHERE phone IN (${m}) LIMIT 1`).get(...ph)
        || db.prepare(`SELECT 1 FROM service_requests WHERE customer_phone IN (${m}) LIMIT 1`).get(...ph);
};

function rollback(db, batchId, actor) {
    ensureTables(db);
    if (!actor || !actor.manager) throw err(403, 'التراجع عن الاستيراد للمديرين');
    const b = db.prepare('SELECT * FROM import_batches WHERE id = ?').get(Number(batchId));
    if (!b) throw err(404, 'دفعة الاستيراد غير موجودة');
    if (b.status !== 'applied') throw err(400, 'التراجع لدفعة مطبّقة فقط');
    const report = { removed: 0, unlinked: 0, restored: 0, kept: [] };
    tx(db, () => {
        db.prepare('DELETE FROM customer_contacts WHERE import_batch_id = ?').run(b.id);
        report.unlinked = Number(db.prepare('DELETE FROM customer_external_refs WHERE import_batch_id = ?').run(b.id).changes);
        for (const r of db.prepare("SELECT * FROM import_rows WHERE batch_id = ? AND result = 'applied' ORDER BY id DESC").all(b.id)) {
            const after = parse(r.after_json, {});
            const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(r.customer_id);
            if (!c) continue;
            if (after.created) {
                if (c.updated_at !== after.updated_at || hasDocuments(db, c)) { report.kept.push({ row_no: r.row_no, customer_id: c.id, reason: 'عُدّل بعد الاستيراد أو له مستندات — بقي' }); continue; }
                db.prepare('DELETE FROM customers WHERE id = ?').run(c.id);
                report.removed += 1;
                continue;
            }
            const before = parse(r.before_json, {});
            const back = Object.keys(after.filled || {}).filter((k) => c[k] === after.filled[k]);
            const changedLater = Object.keys(after.filled || {}).filter((k) => c[k] !== after.filled[k]);
            if (back.length) {
                db.prepare(`UPDATE customers SET ${back.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...back.map((k) => before[k] ?? null), c.id);
                report.restored += 1;
            }
            if (changedLater.length) report.kept.push({ row_no: r.row_no, customer_id: c.id, reason: `عُدّل بعد الاستيراد: ${changedLater.join('، ')} — بقي` });
        }
        db.prepare("UPDATE import_batches SET status = 'rolled_back', rolled_back_by = ?, rolled_back_at = datetime('now') WHERE id = ?").run(actor.name, b.id);
    });
    return report;
}

function discard(db, batchId, actor) {
    ensureTables(db);
    if (!actor || !actor.manager) throw err(403, 'للمديرين');
    const b = db.prepare('SELECT status FROM import_batches WHERE id = ?').get(Number(batchId));
    if (!b) throw err(404, 'دفعة الاستيراد غير موجودة');
    if (b.status !== 'preview') throw err(400, 'تُلغى المعاينة قبل التطبيق فقط');
    db.prepare("UPDATE import_batches SET status = 'discarded' WHERE id = ?").run(Number(batchId));
}

/* The review list for the manager or the accountant: one decision (default: what needs a person) */
function reportCsv(db, batchId, { decision = '' } = {}) {
    ensureTables(db);
    const want = decision && DECISIONS.includes(decision) ? [decision] : ['conflict', 'incomplete', 'excluded'];
    const list = db.prepare(`SELECT * FROM import_rows WHERE batch_id = ? AND decision IN (${want.map(() => '?').join(', ')}) ORDER BY row_no`).all(Number(batchId), ...want).map((r) => {
        const d = parse(r.data_json, {});
        return {
            row_no: r.row_no, external_id: r.external_id, name: d.name, phones: d.phones.map((p) => p.raw).join(' / '), city: d.city, decision: DECISION_LABELS[r.decision], reason: r.reason,
            flags: parse(r.flags_json, []).map((k) => FLAG_LABELS[k] || k).join('، '), result: r.result || ''
        };
    });
    return csv.toCsv([['row_no', 'السطر'], ['external_id', 'رقم العميل في المصدر'], ['name', 'الاسم'], ['phones', 'الأرقام كما وردت'], ['city', 'الولاية'], ['decision', 'القرار'], ['reason', 'السبب'], ['flags', 'ملاحظات'], ['result', 'النتيجة']], list);
}

module.exports = { ensureTables, readUpload, mapColumns, cleanRow, decide, preview, batch, batches, rows, resolve, apply, rollback, discard, reportCsv, DECISIONS, DECISION_LABELS, FLAG_LABELS, FIELDS, place, namesCompatible };
