/* =============================================================
   Daily caps on what anyone on the internet can trigger and that costs money
   (security audit 2026-12-01, findings 1 and 5):
   - the website chat's AI replies: in total, and per chat session;
   - WhatsApp alerts to the sales numbers from the website: calculator quotes,
     quotes and appointment requests made in the website chat;
   - the calculators' phone confirmation codes (a paid template each).
   The day is Muscat's. Counts are kept in the database, so a restart does not
   reset them. Above a cap the work is still recorded (the lead, the quote, the
   request) — only the AI reply or the paid alert is skipped — and the manager
   gets one fault alert («حدود الاستخدام اليومية من الموقع») by email.
   A cap of 0 means no limit. The manager sets them in «الربط».
   ============================================================= */
const { getSettings } = require('./db');
const alerts = require('./alerts');
const { localToday } = require('./leads');

const CAPS = {
    chat: { setting: 'public_chat_daily_max', label: 'ردود المساعد الذكي في الموقع' },
    chat_session: { setting: 'public_chat_session_daily_max', label: 'ردود المساعد لمحادثة واحدة' },
    sales_alerts: { setting: 'public_sales_alerts_daily_max', label: 'تنبيهات المبيعات من الموقع والحاسبات' },
    verify_codes: { setting: 'public_verify_daily_max', label: 'رموز تأكيد الجوال في الحاسبات' }
};

const ready = new WeakSet();
function ensureTable(db) {
    if (ready.has(db)) return;
    db.exec(`CREATE TABLE IF NOT EXISTS daily_counters (
        day  TEXT NOT NULL,
        key  TEXT NOT NULL,
        n    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, key)
    )`);
    ready.add(db);
}

const limitOf = (db, cap) => {
    const n = Number(getSettings(db)[CAPS[cap].setting]);
    return Number.isInteger(n) && n > 0 ? n : 0;
};

/* One more use of `cap` (for `sub`, e.g. a chat session) today: true if allowed (and counted). */
function take(db, cap, sub = '') {
    ensureTable(db);
    const limit = limitOf(db, cap);
    if (!limit) return true;
    const day = localToday();
    const key = sub ? `${cap}:${sub}` : cap;
    const row = db.prepare('SELECT n FROM daily_counters WHERE day = ? AND key = ?').get(day, key);
    if (row && row.n >= limit) {
        // The per-session cap is one visitor talking a lot: not worth an email. The others are.
        if (!sub) alerts.fail(db, `public_caps:${cap}`, `تم بلوغ الحد اليومي (${limit}) — ${CAPS[cap].label}. يعود العمل تلقائياً غداً، أو ارفع الحد من «الربط».`, { label: CAPS[cap].label });
        return false;
    }
    db.prepare(`INSERT INTO daily_counters (day, key, n) VALUES (?, ?, 1)
                ON CONFLICT(day, key) DO UPDATE SET n = n + 1`).run(day, key);
    if (!sub) alerts.ok(db, `public_caps:${cap}`); // a new day: a fault reported yesterday is over
    return true;
}

/* Today's use, for the admin panel */
function today(db) {
    ensureTable(db);
    const day = localToday();
    const used = (key) => (db.prepare('SELECT n FROM daily_counters WHERE day = ? AND key = ?').get(day, key) || { n: 0 }).n;
    return Object.fromEntries(['chat', 'sales_alerts', 'verify_codes'].map((cap) => [cap, { used: used(cap), limit: limitOf(db, cap) }]));
}

/* Old days are not needed */
function prune(db) {
    ensureTable(db);
    db.prepare("DELETE FROM daily_counters WHERE day < date('now', '+4 hours', '-7 days')").run();
}

module.exports = { CAPS, take, today, prune, ensureTable };
