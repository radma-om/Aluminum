/* =============================================================
   Customers: one record per customer, with everything linked to them.
   - The phone number is the key (the same one that already links the
     follow-up, quotes, invoices and work orders); a second phone also
     links its records. Name, email, wilayah, address, map link, notes.
   - Built from the existing data on first start; afterwards every new
     customer (WhatsApp, the calculators, a manual work order) is added
     automatically. A name typed by an employee is never overwritten.
   - The profile: follow-up, quotes, invoices (paid / owed), work orders.
   ============================================================= */

const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/* Same rule as WhatsApp numbers: digits only; an 8-digit Omani number gets 968 */
function normalizePhone(phone) {
    let d = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
    if (d.length === 8) d = '968' + d;
    return d;
}

/* A phone from a file or a form, checked rather than guessed (imports): Arabic/Persian digits and hidden
   direction marks cleaned; +968 / 00968 / 968 and an 8-digit Omani number → 968XXXXXXXX (2x landline,
   7x/9x mobile); a number written with + or 00 and another country code stays as it is (foreign);
   anything else is reported, never completed: 7 digits «short», a repeated or 12345678 number
   «placeholder», 9–10 digits without a country code «bad» (968 is not added by length alone).
   → { value, issue: null|'short'|'bad'|'placeholder', foreign } */
const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
function cleanPhone(raw, country = 'OM') {
    const s = String(raw ?? '').replace(/[٠-٩۰-۹]/g, (c) => DIGITS[c]).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').trim();
    if (!s) return { value: null, issue: null, foreign: false };
    if (/\d[eE][+-]?\d/.test(s) && /[.,]/.test(s)) return { value: null, issue: 'bad', foreign: false }; // 9.6E+10 from a spreadsheet: the digits are lost
    const intl = /^(\+|00)/.test(s);
    let d = s.replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    let local = null;
    if (d.length === 11 && d.startsWith('968')) local = d.slice(3);
    else if (d.length === 8 && !intl) local = d;
    else if (intl || (String(country).toUpperCase() !== 'OM' && d.length >= 9)) {
        return d.length >= 9 && d.length <= 15 ? { value: d, issue: null, foreign: true } : { value: null, issue: 'bad', foreign: true };
    }
    if (!local) return { value: null, issue: d.length < 8 ? 'short' : 'bad', foreign: false };
    if (/^(\d)\1{7}$/.test(local) || ['12345678', '87654321', '98765432', '23456789'].includes(local)) return { value: null, issue: 'placeholder', foreign: false };
    if (!/^[279]/.test(local)) return { value: null, issue: 'bad', foreign: false };
    return { value: '968' + local, issue: null, foreign: false };
}

/* Called whenever a customer shows up with a phone: creates the record, or fills what is missing */
function ensure(db, { phone, name = null, city = null } = {}) {
    const p = normalizePhone(phone);
    if (p.length < 8) return null;
    const row = db.prepare('SELECT * FROM customers WHERE phone = ? OR phone2 = ?').get(p, p);
    if (!row) {
        db.prepare('INSERT INTO customers (phone, name, city) VALUES (?, ?, ?)').run(p, clip(name, 120) || null, clip(city, 120) || null);
        return db.prepare('SELECT * FROM customers WHERE phone = ?').get(p);
    }
    const fill = {};
    if (name && !row.name) fill.name = clip(name, 120);
    if (city && !row.city) fill.city = clip(city, 120);
    if (Object.keys(fill).length) {
        db.prepare(`UPDATE customers SET ${Object.keys(fill).map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
            .run(...Object.values(fill), row.id);
    }
    return { ...row, ...fill };
}

/* First start: one customer per phone found anywhere, named after their latest quote */
function backfill(db) {
    if (db.prepare('SELECT COUNT(*) AS n FROM customers').get().n) return 0;
    const ins = db.prepare("INSERT OR IGNORE INTO customers (phone, name, city, created_at) VALUES (?, NULLIF(?, ''), NULLIF(?, ''), ?)");
    let n = 0;
    const add = (rows) => { for (const r of rows) { const p = normalizePhone(r.phone); if (p.length >= 8) n += Number(ins.run(p, clip(r.name, 120), clip(r.city, 120), r.at || new Date().toISOString().replace('T', ' ').slice(0, 19)).changes); } };
    add(db.prepare('SELECT customer_phone AS phone, customer_name AS name, customer_city AS city, created_at AS at FROM quotes ORDER BY id DESC').all());
    add(db.prepare("SELECT customer_phone AS phone, customer_name AS name, customer_city AS city, created_at AS at FROM invoices ORDER BY id DESC").all());
    add(db.prepare('SELECT customer_phone AS phone, customer_name AS name, location AS city, created_at AS at FROM work_orders ORDER BY id DESC').all());
    add(db.prepare('SELECT phone, name, NULL AS city, created_at AS at FROM leads WHERE phone IS NOT NULL ORDER BY id DESC').all());
    // A name only the follow-up knows (WhatsApp profile name)
    db.exec(`UPDATE customers SET name = (SELECT name FROM leads WHERE leads.phone = customers.phone AND name IS NOT NULL LIMIT 1)
             WHERE name IS NULL`);
    return n;
}

const phonesOf = (c) => [c.phone, c.phone2].filter(Boolean);
const inList = (c) => phonesOf(c).map(() => '?').join(', ');

/* 3.84.0: an invoice counts net of its credit notes, and what was paid net of the cash given back */
const CREDITED = (a) => `IFNULL((SELECT SUM(cn.total) FROM credit_notes cn WHERE cn.invoice_id = ${a}.id AND cn.status = 'issued'), 0)`;
const NET_PAID = (a) => `(IFNULL((SELECT SUM(py.amount) FROM payments py WHERE py.invoice_id = ${a}.id), 0) - IFNULL((SELECT SUM(rf.amount) FROM invoice_refunds rf WHERE rf.invoice_id = ${a}.id), 0))`;

const AGG = (c) => `
    (SELECT COUNT(*) FROM quotes WHERE customer_phone IN (${inList(c)})) AS quote_count,
    (SELECT IFNULL(SUM(total - ${CREDITED('invoices')}), 0) FROM invoices WHERE status = 'issued' AND customer_phone IN (${inList(c)})) AS invoiced,
    (SELECT IFNULL(SUM(${NET_PAID('i')}), 0) FROM invoices i WHERE i.status = 'issued' AND i.customer_phone IN (${inList(c)})) AS paid,
    (SELECT COUNT(*) FROM work_orders WHERE status IN ('new', 'scheduled', 'in_progress') AND customer_phone IN (${inList(c)})) AS open_jobs`;

function withFigures(db, c) {
    const ph = phonesOf(c);
    const f = db.prepare(`SELECT ${AGG(c)}`).get(...ph, ...ph, ...ph, ...ph);
    const last = db.prepare(`SELECT MAX(t) AS t FROM (
            SELECT MAX(created_at) AS t FROM quotes WHERE customer_phone IN (${inList(c)})
            UNION ALL SELECT MAX(last_activity_at) FROM leads WHERE phone IN (${inList(c)})
            UNION ALL SELECT MAX(updated_at) FROM work_orders WHERE customer_phone IN (${inList(c)})
            UNION ALL SELECT MAX(created_at) FROM invoices WHERE customer_phone IN (${inList(c)}))`).get(...ph, ...ph, ...ph, ...ph).t;
    return { ...c, quote_count: f.quote_count, invoiced: round2(f.invoiced), paid: round2(f.paid), balance: round2(f.invoiced - f.paid), open_jobs: f.open_jobs, last_activity: last || c.created_at };
}

/* The list is one aggregate query, regardless of the number of customers. Earlier versions loaded
   up to 2,000 rows and ran two extra queries for every row, blocking the Node.js event loop as the
   customer base grew. mineOf applies the same fail-closed ownership rule before LIMIT is applied. */
const SORTS = { last_activity: 'last_activity', name: "IFNULL(name, '')", number: 'id', created_at: 'created_at', balance: 'balance', city: "IFNULL(city, '')" };

/* The list page: filters, a stable sort (ties broken by the number), server-side pages, and the totals of
   everything filtered (not of the page) — { customers, total, page, size, totals } */
function listPage(db, { page = 1, size = 20, sort = 'last_activity', dir = 'desc', ...filters } = {}) {
    const n = [20, 50, 100].includes(Number(size)) ? Number(size) : 20;
    const p = Math.max(Math.floor(Number(page)) || 1, 1);
    const all = list(db, { ...filters, sort, dir, limit: n, offset: (p - 1) * n, withTotals: true });
    return { customers: all.rows, total: all.total, page: p, size: n, sort: SORTS[sort] ? sort : 'last_activity', dir: dir === 'asc' ? 'asc' : 'desc', totals: all.totals };
}

function list(db, { q = '', owes = false, limit = 300, offset = 0, mineOf = null, governorate = '', source = '', sort = 'last_activity', dir = 'desc', withTotals = false } = {}) {
    const where = [];
    const args = [];
    if (q) {
        const like = `%${clip(q, 60)}%`;
        const digits = String(q).replace(/\D/g, '');
        // The customer's number («C-0012» or just «12») finds that customer too
        const serial = String(q).trim().match(/^(?:c-?)?0*(\d{1,7})$/i);
        where.push(`(IFNULL(name, '') LIKE ? OR IFNULL(city, '') LIKE ? OR IFNULL(email, '') LIKE ?${digits ? ' OR phone LIKE ? OR IFNULL(phone2, \'\') LIKE ?' : ''}${serial ? ' OR id = ?' : ''})`);
        args.push(like, like, like, ...(digits ? [`%${digits}%`, `%${digits}%`] : []), ...(serial ? [Number(serial[1])] : []));
    }
    if (governorate) { where.push(governorate === '-' ? "IFNULL(governorate, '') = ''" : 'governorate = ?'); if (governorate !== '-') args.push(clip(governorate, 60)); }
    // Where the record came from: «manual» = typed or added by the system, or one source system (daftra:…)
    if (source === 'manual') where.push("IFNULL(source, '') = ''");
    else if (source === 'imported') where.push("IFNULL(source, '') != ''");
    if (mineOf) {
        where.push(`NOT EXISTS (
            SELECT 1 FROM leads ownership
            WHERE (
                ownership.phone IN (customers.phone, customers.phone2)
                OR (length(ownership.phone) = 8 AND ('968' || ownership.phone) IN (customers.phone, customers.phone2))
                OR (length(customers.phone) = 8 AND ownership.phone = '968' || customers.phone)
                OR (length(customers.phone2) = 8 AND ownership.phone = '968' || customers.phone2)
                OR (length(ownership.phone) = 11 AND substr(ownership.phone, 1, 3) = '968' AND substr(ownership.phone, 4) IN (customers.phone, customers.phone2))
            )
              AND IFNULL(ownership.assigned_to, '') NOT IN ('', ?)
        )`);
        args.push(String(mineOf));
    }
    const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), 1000);
    const rows = db.prepare(`
        WITH selected_customers AS (
            SELECT * FROM customers
            ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ),
        customer_phones AS (
            SELECT id AS customer_id, phone FROM selected_customers
            UNION
            SELECT id AS customer_id, phone2 AS phone FROM selected_customers
            WHERE phone2 IS NOT NULL AND phone2 != ''
        ),
        quote_stats AS (
            SELECT cp.customer_id, COUNT(q.id) AS quote_count, MAX(q.created_at) AS last_at
            FROM customer_phones cp LEFT JOIN quotes q ON q.customer_phone = cp.phone
            GROUP BY cp.customer_id
        ),
        invoice_stats AS (
            SELECT cp.customer_id,
                   SUM(CASE WHEN i.status = 'issued' THEN i.total - ${CREDITED('i')} ELSE 0 END) AS invoiced,
                   MAX(i.created_at) AS last_at
            FROM customer_phones cp LEFT JOIN invoices i ON i.customer_phone = cp.phone
            GROUP BY cp.customer_id
        ),
        payment_stats AS (
            SELECT cp.customer_id, SUM(${NET_PAID('i')}) AS paid
            FROM customer_phones cp
            LEFT JOIN invoices i ON i.customer_phone = cp.phone AND i.status = 'issued'
            GROUP BY cp.customer_id
        ),
        work_stats AS (
            SELECT cp.customer_id,
                   SUM(CASE WHEN w.status IN ('new', 'scheduled', 'in_progress') THEN 1 ELSE 0 END) AS open_jobs,
                   MAX(w.updated_at) AS last_at
            FROM customer_phones cp LEFT JOIN work_orders w ON w.customer_phone = cp.phone
            GROUP BY cp.customer_id
        ),
        lead_stats AS (
            SELECT cp.customer_id, MAX(l.last_activity_at) AS last_at, MAX(NULLIF(l.assigned_to, '')) AS assigned_to
            FROM customer_phones cp LEFT JOIN leads l ON l.phone = cp.phone
            GROUP BY cp.customer_id
        ),
        figures AS (
            SELECT c.*,
                   COALESCE(q.quote_count, 0) AS quote_count,
                   ROUND(COALESCE(i.invoiced, 0), 2) AS invoiced,
                   ROUND(COALESCE(p.paid, 0), 2) AS paid,
                   ROUND(COALESCE(i.invoiced, 0) - COALESCE(p.paid, 0), 2) AS balance,
                   COALESCE(w.open_jobs, 0) AS open_jobs,
                   l.assigned_to AS assigned_to,
                   MAX(COALESCE(q.last_at, ''), COALESCE(i.last_at, ''), COALESCE(w.last_at, ''),
                       COALESCE(l.last_at, ''), c.created_at) AS last_activity
            FROM selected_customers c
            LEFT JOIN quote_stats q ON q.customer_id = c.id
            LEFT JOIN invoice_stats i ON i.customer_id = c.id
            LEFT JOIN payment_stats p ON p.customer_id = c.id
            LEFT JOIN work_stats w ON w.customer_id = c.id
            LEFT JOIN lead_stats l ON l.customer_id = c.id
        )
        SELECT * FROM figures
        ${owes ? 'WHERE balance > 0.0005' : ''}
        ORDER BY ${SORTS[sort] || 'last_activity'} ${dir === 'asc' ? 'ASC' : 'DESC'}, id ${dir === 'asc' ? 'ASC' : 'DESC'}
        LIMIT ? OFFSET ?
    `).all(...args, safeLimit, Math.max(Number(offset) || 0, 0));
    const out = rows.map((c) => ({
        ...c,
        number: serialOf(c.id),
        quote_count: Number(c.quote_count), invoiced: round2(c.invoiced), paid: round2(c.paid),
        balance: round2(c.balance), open_jobs: Number(c.open_jobs)
    }));
    if (!withTotals) return out;
    // The count and the money of everything filtered: the same filters, without the figures when not needed
    const t = owes
        ? totalsOf(db, where, args, true)
        : { ...db.prepare(`SELECT COUNT(*) AS n FROM customers ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).get(...args), ...totalsOf(db, where, args, false) };
    return { rows: out, total: t.n, totals: { invoiced: round2(t.invoiced || 0), paid: round2(t.paid || 0), balance: round2(t.balance || 0), currency: 'OMR' } };
}

/* Invoiced, paid and owed over the filtered customers (each invoice counted once, whatever number it is on) */
function totalsOf(db, where, args, owesOnly) {
    const r = db.prepare(`
        WITH sel AS (SELECT * FROM customers ${where.length ? 'WHERE ' + where.join(' AND ') : ''}),
        ph AS (SELECT id AS cid, phone FROM sel UNION SELECT id, phone2 FROM sel WHERE IFNULL(phone2, '') != ''),
        inv AS (SELECT DISTINCT ph.cid, i.id, i.total FROM ph JOIN invoices i ON i.customer_phone = ph.phone AND i.status = 'issued'),
        per AS (SELECT cid, SUM(total - ${CREDITED('inv')}) AS invoiced, SUM(${NET_PAID('inv')}) AS paid FROM inv GROUP BY cid),
        cust AS (SELECT sel.id, IFNULL(per.invoiced, 0) AS invoiced, IFNULL(per.paid, 0) AS paid, IFNULL(per.invoiced, 0) - IFNULL(per.paid, 0) AS balance FROM sel LEFT JOIN per ON per.cid = sel.id)
        SELECT COUNT(*) AS n, SUM(invoiced) AS invoiced, SUM(paid) AS paid, SUM(balance) AS balance FROM cust ${owesOnly ? 'WHERE balance > 0.0005' : ''}`).get(...args);
    return r;
}

/* The customer's number: fixed for life (it follows the record's id), shown as C-0012 */
const serialOf = (id) => `C-${String(id).padStart(4, '0')}`;

/* Everything about one customer */
function profile(db, id, { invoicesLib, workordersLib }) {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(id));
    if (!c) throw err(404, 'العميل غير موجود');
    const ph = phonesOf(c);
    const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
    return {
        customer: withFigures(db, c),
        leads: db.prepare(`SELECT id, channel, status, assigned_to, next_follow_up, last_message, last_activity_at FROM leads WHERE phone IN (${inList(c)}) ORDER BY last_activity_at DESC`).all(...ph),
        // cancelled_at: a cancelled quote shows «ملغى», whatever its status was (e.g. accepted by the customer, then cancelled)
        quotes: db.prepare(`SELECT id, ref, total, status, created_at, valid_until, cancelled_at, cancelled_by, cancel_reason, details_json FROM quotes WHERE customer_phone IN (${inList(c)}) ORDER BY id DESC LIMIT 100`).all(...ph)
            .map(({ details_json, ...q }) => {
                const d = details_json ? JSON.parse(details_json) : {};
                const inv = invoicesLib.activeForQuote(db, q.id);
                return {
                    ...q, total_to: d && d.range ? d.range.total_to : null,
                    expired: Boolean(!q.cancelled_at && q.valid_until && q.valid_until < today && ['new', 'contacted'].includes(q.status)),
                    invoice: inv ? { id: inv.id, number: inv.number } : null
                };
            }),
        invoices: db.prepare(`SELECT id FROM invoices WHERE customer_phone IN (${inList(c)}) ORDER BY id DESC LIMIT 100`).all(...ph)
            .map((r) => {
                const inv = invoicesLib.get(db, r.id);
                return { id: inv.id, number: inv.number, issue_date: inv.issue_date, due_date: inv.due_date, total: inv.total, paid: inv.paid, balance: inv.balance, state: inv.state, state_label: inv.state_label };
            }),
        // Where the record also lives (an import's source number) and the people at the customer
        external_refs: db.prepare('SELECT system, ref, created_at FROM customer_external_refs WHERE customer_id = ? ORDER BY id').all(c.id),
        contacts: db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'customer_contacts'").get()
            ? db.prepare('SELECT id, name, phone, email, role FROM customer_contacts WHERE customer_id = ? ORDER BY id').all(c.id) : [],
        work_orders: db.prepare(`SELECT id FROM work_orders WHERE customer_phone IN (${inList(c)}) ORDER BY id DESC LIMIT 100`).all(...ph)
            .map((r) => {
                const o = workordersLib.get(db, r.id);
                return { id: o.id, number: o.number, kind_label: o.kind_label, status: o.status, status_label: o.status_label, scheduled_date: o.scheduled_date, technician_name: o.technician_name, completed_at: o.completed_at };
            })
    };
}

function cleanEmail(v) {
    const e = clip(v, 120).toLowerCase();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw err(400, 'البريد الإلكتروني غير صالح');
    return e || null;
}
function cleanMap(v) {
    const s = clip(v, 500);
    if (!s) return null;
    let u;
    try { u = new URL(s); } catch { throw err(400, 'رابط الموقع على الخريطة غير صالح'); }
    if (!['https:', 'http:'].includes(u.protocol)) throw err(400, 'رابط الموقع يجب أن يبدأ بـ https');
    return u.href;
}
function cleanSecondPhone(db, v, ownId, mainPhone) {
    const p = normalizePhone(v);
    if (!p) return null;
    if (p.length < 8) throw err(400, 'الرقم الثاني غير صالح');
    if (p === mainPhone) return null;
    if (db.prepare('SELECT id FROM customers WHERE (phone = ? OR phone2 = ?) AND id != ?').get(p, p, ownId || 0)) throw err(400, 'الرقم الثاني مسجّل لعميل آخر');
    return p;
}

function create(db, input) {
    const phone = normalizePhone(input.phone);
    if (phone.length < 8) throw err(400, 'اكتب رقم جوال العميل');
    if (db.prepare('SELECT id FROM customers WHERE phone = ? OR phone2 = ?').get(phone, phone)) throw err(400, 'هذا الرقم مسجّل لعميل موجود — ابحث عنه في القائمة');
    const name = clip(input.name, 120);
    if (!name) throw err(400, 'اكتب اسم العميل');
    const phone2 = cleanSecondPhone(db, input.phone2, 0, phone);
    const info = db.prepare(`INSERT INTO customers (phone, phone2, name, email, city, address, map_url, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(phone, phone2, name, cleanEmail(input.email), clip(input.city, 120) || null, clip(input.address, 200) || null, cleanMap(input.map_url), clip(input.notes, 2000) || null);
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(info.lastInsertRowid));
}

/* The main phone stays (it links the history); everything else can change. The name follows into the follow-up. */
function update(db, id, input) {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(id));
    if (!c) throw err(404, 'العميل غير موجود');
    const set = {};
    if (input.name !== undefined) { set.name = clip(input.name, 120); if (!set.name) throw err(400, 'اسم العميل لا يكون فارغاً'); }
    if (input.phone2 !== undefined) set.phone2 = cleanSecondPhone(db, input.phone2, c.id, c.phone);
    if (input.email !== undefined) set.email = cleanEmail(input.email);
    if (input.city !== undefined) set.city = clip(input.city, 120) || null;
    if (input.address !== undefined) set.address = clip(input.address, 200) || null;
    if (input.map_url !== undefined) set.map_url = cleanMap(input.map_url);
    if (input.notes !== undefined) set.notes = clip(input.notes, 2000) || null;
    if (!Object.keys(set).length) return c;
    db.prepare(`UPDATE customers SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(set), c.id);
    if (set.name) db.prepare(`UPDATE leads SET name = ? WHERE phone IN (${inList(c)})`).run(set.name, ...phonesOf(c));
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id);
}

/* Only a customer with nothing linked (e.g. added by mistake) */
function remove(db, id) {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(id));
    if (!c) throw err(404, 'العميل غير موجود');
    const f = withFigures(db, c);
    const ph = phonesOf(c);
    const linked = f.quote_count + db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE customer_phone IN (${inList(c)})`).get(...ph).n
        + db.prepare(`SELECT COUNT(*) AS n FROM work_orders WHERE customer_phone IN (${inList(c)})`).get(...ph).n;
    if (linked) throw err(400, 'لا يُحذف عميل له عروض أو فواتير أو أوامر عمل');
    db.prepare('DELETE FROM customers WHERE id = ?').run(c.id);
}

/* The same customer on two numbers (two records): the other record's number becomes this one's second
   number — its quotes, invoices, orders and chats join by that number — empty fields are filled, and
   the other record goes. */
function merge(db, keepId, otherPhone) {
    const keep = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(keepId));
    if (!keep) throw err(404, 'العميل غير موجود');
    const p = normalizePhone(otherPhone);
    const other = p ? db.prepare('SELECT * FROM customers WHERE (phone = ? OR phone2 = ?) AND id != ?').get(p, p, keep.id) : null;
    if (!other) throw err(400, 'لا يوجد عميل آخر بهذا الرقم');
    if (keep.phone2 || other.phone2) throw err(400, 'لأحد العميلين رقم ثانٍ بالفعل — يُدمج عميلان لكل منهما رقم واحد فقط');
    const fill = {};
    for (const k of ['email', 'city', 'address', 'map_url']) if (!keep[k] && other[k]) fill[k] = other[k];
    const notes = [keep.notes, other.notes].filter(Boolean).join('\n');
    db.exec('BEGIN IMMEDIATE');
    try {
        db.prepare('DELETE FROM customers WHERE id = ?').run(other.id);
        db.prepare(`UPDATE customers SET phone2 = ?, name = COALESCE(name, ?), notes = ?${Object.keys(fill).map((k) => `, ${k} = ?`).join('')},
                        updated_at = datetime('now') WHERE id = ?`)
            .run(other.phone, other.name, notes || null, ...Object.values(fill), keep.id);
        db.exec('COMMIT');
    } catch (e) {
        db.exec('ROLLBACK');
        throw e;
    }
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(keep.id);
}

const byPhone = (db, phone) => {
    const p = normalizePhone(phone);
    return p ? db.prepare('SELECT * FROM customers WHERE phone = ? OR phone2 = ?').get(p, p) || null : null;
};

module.exports = { ensure, backfill, list, listPage, SORTS, profile, create, update, remove, merge, byPhone, normalizePhone, cleanPhone };
