/* =============================================================
   Aluminum pricing server — REST API + static pages
   ============================================================= */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
// The built-in SQLite database needs Node.js 22.13 or newer — say so clearly instead of crashing
{
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major < 22 || (major === 22 && minor < 13)) {
        console.error(`Node.js ${process.versions.node} is too old: this system needs Node.js 22.13+ (اختر Node.js 22 أو أحدث في إعدادات الاستضافة).`);
        process.exit(1);
    }
}
const express = require('express');
const compression = require('compression');
const { openDatabase, getSettings, saveSettings } = require('./db');
const { unitCost, unitSellPrice, priceQuote, round2, roundMoney } = require('./pricing');
const webhooks = require('./webhooks');
const whatsapp = require('./whatsapp');
const doors = require('./doors');
const overhead = require('./overhead');
const motors = require('./motors');
const leads = require('./leads');
const dashboard = require('./dashboard');
const occasions = require('./occasions');
const greetingMedia = require('./greeting-media');
const fieldtrack = require('./fieldtrack');
const internalApi = require('./internal-api');
const agent = require('./agent');
const mazbot = require('./mazbot');
const backup = require('./backup');
const offsite = require('./offsite');
const mailer = require('./mailer');
const alerts = require('./alerts');
const dailyCaps = require('./daily-caps');
const followup = require('./followup');
const invoices = require('./invoices');
const customerNotify = require('./customer-notify');
const tracking = require('./tracking');
const orderNotify = require('./order-notify');
const quotePage = require('./quote-page');
const phoneVerify = require('./phone-verify');
const workorders = require('./workorders');
const servicerequests = require('./servicerequests');
const costs = require('./costs');
const team = require('./team');
const bonuses = require('./bonuses');
const hr = require('./hr');
const hrFin = require('./hr-finance');
const hrVio = require('./hr-violations');
const hrInc = require('./hr-incentives');
const hrPay = require('./hr-payroll');
const hrTime = require('./hr-time');
const hrReports = require('./hr-reports');
const push = require('./push');
const appNotices = require('./appnotices');
const changelog = require('./changelog');
const autoreply = require('./autoreply');
const customers = require('./customers');
const customerImport = require('./customer-import');
const sales = require('./sales');
const salesDashboard = require('./sales-dashboard');
const purchasing = require('./purchasing');
const inventory = require('./inventory');
const materials = require('./materials');
const profitability = require('./profitability');
const wallets = require('./wallets');
const staffquotes = require('./staffquotes');
const promotions = require('./promotions');
const mazbotInbox = require('./mazbot-inbox');
const staff = require('./staff');
const audit = require('./audit');
const whatsappCheck = require('./whatsapp-check');
const trustedProxies = require('./trusted-proxies');
const { assertPublicUrl, allowPrivate } = require('./safe-url');
const knowledge = require('./knowledge');
const { renderQuotePdf } = require('./pdf');

const APP_VERSION = require('../package.json').version;
const CATEGORIES = ['slat', 'accessory', 'machine'];
const UNITS = ['meter', 'piece', 'm2', 'set', 'kg'];
const QUOTE_STATUSES = ['new', 'contacted', 'accepted', 'rejected', 'done'];
const clip = (v, n) => String(v ?? '').trim().slice(0, n);

// expose: the message is written for the user (shown even for 5xx); other server errors stay generic
const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });
const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
/* Equal secrets, in constant time; compares bytes (a non-ASCII character must not throw) */
const safeEqual = (given, expected) => {
    const a = Buffer.from(String(given ?? ''));
    const b = Buffer.from(String(expected ?? ''));
    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
};

function withPrices(product, settings) {
    return {
        ...product,
        unit_cost: round2(unitCost(product, settings)),
        unit_price: unitSellPrice(product, settings)
    };
}

/* Purchase prices and margins are a separate permission from the product catalog.
   Keep this check close to the serializer so a route cannot accidentally return
   the raw products row to a catalog-only employee. */
const canSeeProductCosts = (user) => user.role === 'manager' || staff.can(user, 'purchases');
const productForUser = (product, settings, user) => {
    const priced = withPrices(product, settings);
    if (canSeeProductCosts(user)) return priced;
    const { purchase_price, profit_percent, unit_cost, ...catalog } = priced;
    return catalog;
};

const rejectProductCostFields = (user, body) => {
    if (canSeeProductCosts(user)) return;
    if (Object.prototype.hasOwnProperty.call(body || {}, 'purchase_price') ||
        Object.prototype.hasOwnProperty.call(body || {}, 'profit_percent')) {
        throw httpError(403, 'تعديل تكلفة الشراء ونسبة الربح يحتاج صلاحية «أسعار الشراء»');
    }
};

/* Forget addresses whose last hit is older than the window, so memory does not grow with every
   address ever seen (checked every minute; the timer never keeps the process alive) */
function sweepEvery(map, windowMs, lastOf) {
    const timer = setInterval(() => {
        const now = Date.now();
        for (const [key, value] of map) if (now - lastOf(value) >= windowMs) map.delete(key);
    }, Math.min(windowMs, 60_000));
    timer.unref();
}

/* "Talk to a person" from the website chat sends a WhatsApp alert to the sales team.
   Anyone on the internet can open the chat, so the alerts are capped: one per chat
   session every 6 hours, and at most 3 per visitor address per day. The request is
   always recorded on the lead either way, so nothing is lost — only the extra pings. */
const HUMAN_ALERT_SESSION_MS = 6 * 3600_000;
const HUMAN_ALERT_IP_DAY = 3;
function makeHumanAlertGuard() {
    const bySession = new Map(); // session -> time of last alert
    const byIp = new Map();      // ip -> [alert times in the last day]
    sweepEvery(bySession, HUMAN_ALERT_SESSION_MS, (t) => t);
    sweepEvery(byIp, 24 * 3600_000, (list) => list[list.length - 1] || 0);
    return {
        allow(session, ip) {
            const now = Date.now();
            const last = bySession.get(session);
            if (last !== undefined && now - last < HUMAN_ALERT_SESSION_MS) return false;
            const recent = (byIp.get(ip) || []).filter((t) => now - t < 24 * 3600_000);
            if (recent.length >= HUMAN_ALERT_IP_DAY) { byIp.set(ip, recent); return false; }
            recent.push(now); byIp.set(ip, recent); bySession.set(session, now);
            return true;
        },
        size: () => bySession.size + byIp.size
    };
}

/* Limits depend only on the trusted client address, never on caller-supplied headers. */
function rateLimit({ windowMs, max }) {
    const hits = new Map();
    sweepEvery(hits, windowMs, (list) => list[list.length - 1] || 0);
    const limiter = (req, res, next) => {
        const now = Date.now();
        const key = req.ip;
        const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
        if (recent.length >= max) {
            return res.status(429).json({ error: 'طلبات كثيرة، يرجى المحاولة لاحقاً' });
        }
        recent.push(now);
        hits.set(key, recent);
        next();
    };
    limiter.size = () => hits.size;
    return limiter;
}

/* Admin password check. After 10 wrong passwords from one IP in 15 minutes,
   that IP is locked out for 15 minutes (brute-force protection on a public server). */
/* Too many wrong passwords from one address: wait 15 minutes (admin API and staff login) */
function makeLoginGuard({ maxFailures = 10 } = {}) {
    const WINDOW = 15 * 60_000;
    const MAX_FAILURES = maxFailures;
    const failures = new Map();
    sweepEvery(failures, WINDOW, (list) => list[list.length - 1] || 0);
    const recent = (ip) => (failures.get(ip) || []).filter((t) => Date.now() - t < WINDOW);
    return {
        size: () => failures.size,
        blocked: (ip) => recent(ip).length >= MAX_FAILURES,
        fail: (ip) => failures.set(ip, [...recent(ip), Date.now()]),
        ok: (ip) => failures.delete(ip)
    };
}

const tooMany = 'محاولات دخول كثيرة خاطئة. حاول مرة أخرى بعد 15 دقيقة.';

/* Who is calling the admin API: the general manager (ADMIN_TOKEN) or a staff account (session token),
   and may they use this route? */
/* ADMIN_TOKEN_LOGIN=off: the general manager's password stops working, so every manager signs in with
   their own account and two-step code. Only honored while an active manager account with two-step
   sign-in exists (otherwise nobody could reach the panel); to get back in, remove the variable. */
function ownerLoginOff(db) {
    if (String(process.env.ADMIN_TOKEN_LOGIN || '').toLowerCase() !== 'off') return false;
    return Boolean(db.prepare("SELECT 1 FROM staff_users WHERE role = 'manager' AND active = 1 AND totp_secret IS NOT NULL").get());
}

// Staff session tokens: crypto.randomBytes(32).toString('base64url') (src/staff.js login)
const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function makeRequireAdmin(db, guard) {
    return (req, res, next) => {
        const expected = process.env.ADMIN_TOKEN;
        if (!expected && !ownerLoginOff(db)) return res.status(503).json({ error: 'ADMIN_TOKEN غير مضبوط على الخادم' });
        if (guard.blocked(req.ip)) return res.status(429).json({ error: tooMany });
        const given = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
        const a = Buffer.from(given);
        const b = Buffer.from(expected || '');
        const isOwner = Boolean(expected) && a.length === b.length && crypto.timingSafeEqual(a, b);
        if (isOwner && ownerLoginOff(db)) {
            return res.status(401).json({ error: 'الدخول بكلمة مرور الإدارة العامة موقوف (ADMIN_TOKEN_LOGIN=off) — ادخل باسم المستخدم وكلمة المرور ورمز التحقق' });
        }
        let user = isOwner ? staff.OWNER : null;
        if (!user) user = staff.fromToken(db, given);
        if (!user) {
            // A guess counts against the address; an ended session (the exact shape of our session tokens,
            // 32 random bytes — not guessable) does not, so stale tabs in one office never lock it out.
            // Unless ADMIN_TOKEN itself has that shape: then such a value may be a guess at it, and counts.
            if (!SESSION_TOKEN_RE.test(given) || SESSION_TOKEN_RE.test(expected || '')) guard.fail(req.ip);
            // A long token is an ended session (logout, new password, restore, 14 days unused), not a typo
            return res.status(401).json({
                error: given.length > 40 ? 'انتهت جلسة الدخول — سجّل الدخول من جديد' : 'اسم المستخدم أو كلمة المرور غير صحيحة',
                session_ended: given.length > 40
            });
        }
        // A success does not clear the address's wrong attempts: otherwise any working account could
        // reset the count between guesses (at ADMIN_TOKEN or another account) — they expire after 15 minutes
        req.user = user;
        req.sessionHash = user.owner ? null : staff.sha256(given);
        if (user.must_setup_2fa && !staff.SETUP_2FA_PATHS.has(req.path.replace(/\/+$/, ''))) {
            return res.status(403).json({ error: 'فعّل التحقق بخطوتين أولاً — إلزامي لحسابات المديرين', need_2fa_setup: true });
        }

        const rule = staff.sectionsFor(req.method, req.path);
        const allowed = rule === 'any' || user.role === 'manager'
            || (Array.isArray(rule) && rule.some((x) => staff.can(user, x)))
            || (rule === 'settings')                                       // filtered per key in the route
            || (rule === 'regions' && staff.allowedRegionFields(user, req.body));
        if (!allowed) return res.status(403).json({ error: 'ليست لديك صلاحية لهذا القسم — راجع المدير العام' });
        next();
    };
}

/* Sites allowed to embed the customer calculator in an <iframe> (space separated) */
const embedOrigins = () => (process.env.EMBED_ALLOWED_ORIGINS ?? 'https://radma.co https://www.radma.co https://calcoverhead.radma.co').trim();

/* Validate and normalise a product payload (partial when updating) */
function parseProduct(body, partial = false) {
    const out = {};
    const has = (k) => body[k] !== undefined;
    const num = (k, { nullable = false } = {}) => {
        if (!has(k)) return;
        if (nullable && (body[k] === null || body[k] === '')) { out[k] = null; return; }
        const v = Number(body[k]);
        if (!Number.isFinite(v) || v < 0) throw httpError(400, `قيمة غير صالحة للحقل ${k}`);
        out[k] = v;
    };

    if (!partial || has('category')) {
        if (!CATEGORIES.includes(body.category)) throw httpError(400, 'الفئة غير صالحة');
        out.category = body.category;
    }
    if (!partial || has('name')) {
        if (!body.name || !String(body.name).trim()) throw httpError(400, 'اسم المنتج مطلوب');
        out.name = String(body.name).trim();
    }
    if (has('type')) out.type = body.type ? String(body.type).trim() : null;
    if (has('notes')) out.notes = body.notes ? String(body.notes) : null;
    if (has('unit')) {
        if (!UNITS.includes(body.unit)) throw httpError(400, 'الوحدة غير صالحة');
        out.unit = body.unit;
    }
    if (has('pricing_mode')) {
        if (!['manual', 'lme'].includes(body.pricing_mode)) throw httpError(400, 'طريقة التسعير غير صالحة');
        out.pricing_mode = body.pricing_mode;
    }
    num('purchase_price');
    num('profit_percent', { nullable: true });
    num('sell_price', { nullable: true });
    num('thickness', { nullable: true });
    num('weight_per_meter', { nullable: true });
    for (const k of ['painted', 'is_public', 'active']) {
        if (has(k)) out[k] = body[k] ? 1 : 0;
    }
    return out;
}

function makeRef() {
    const d = new Date();
    const ymd = d.getFullYear().toString().slice(2) +
        String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    return `Q${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

const parseQuote = ({ items_json, details_json, ...q }) => ({
    ...q, items: JSON.parse(items_json), details: details_json ? JSON.parse(details_json) : null
});

const pdfPath = (quote) => `/quotes/${quote.ref}.pdf?k=${quote.access_key}`;

/* Persist a priced quote (from the web calculator or the AI agent) and notify integrations */
function saveQuote(db, { customer_name, customer_phone, customer_city, notes, source, priced, details = null, lead_key = null, validity_days = null }) {
    if (priced && priced.promo) details = { ...(details || {}), ...promotions.quoteDetails(priced.promo) };
    const requestedValidityDays = Number(validity_days);
    const defaultValidityDays = Number(getSettings(db).quote_validity_days) || 15;
    const quoteValidityDays = Number.isInteger(requestedValidityDays) && requestedValidityDays >= 1 && requestedValidityDays <= 365
        ? requestedValidityDays : defaultValidityDays;
    const quote = {
        ref: makeRef(),
        access_key: crypto.randomBytes(16).toString('hex'),
        customer_name: String(customer_name).trim().slice(0, 120),
        customer_phone: whatsapp.normalizePhone(customer_phone),
        customer_city: customer_city ? String(customer_city).slice(0, 80) : null,
        notes: notes ? String(notes).slice(0, 1000) : null,
        items: priced.items,
        subtotal: priced.subtotal,
        vat_percent: priced.vat_percent,
        vat: priced.vat,
        total: priced.total,
        details,
        status: 'new',
        source,
        // The price holds for quote_validity_days (Muscat dates), then the quote shows as expired
        valid_until: new Date(Date.parse(leads.localToday() + 'T00:00:00Z') + quoteValidityDays * 86400000)
            .toISOString().slice(0, 10)
    };
    const info = db.prepare(`INSERT INTO quotes (ref, access_key, customer_name, customer_phone, customer_city, notes,
                             items_json, details_json, subtotal, vat_percent, vat, total, source, valid_until)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(quote.ref, quote.access_key, quote.customer_name, quote.customer_phone, quote.customer_city, quote.notes,
            JSON.stringify(quote.items), details ? JSON.stringify(details) : null,
            quote.subtotal, quote.vat_percent, quote.vat, quote.total, quote.source, quote.valid_until);
    quote.id = Number(info.lastInsertRowid);
    if (source !== 'agent-test') customers.ensure(db, { phone: quote.customer_phone, name: quote.customer_name, city: quote.customer_city || (details && details.region) });
    quote.created_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
    quote.pdf_url = pdfPath(quote);

    // The quote joins its customer's follow-up (not the admin's test chats)
    if (source !== 'agent-test') {
        const channel = source === 'mazbot' || source === 'whatsapp' ? 'whatsapp' : source === 'website' ? 'website' : 'calculator';
        try { leads.quoteCreated(db, quote, { key: lead_key, channel }); } catch (err) { console.error('[leads]', err.message); }
    }

    const { access_key, ...publicQuote } = quote;
    webhooks.emit(db, 'quote.created', publicQuote);
    // A customer's quote: a notification on the phones of whoever handles quotes (never blocks the reply)
    push.quoteFromCustomer(db, quote).catch(() => {});
    return quote;
}

/* Accessory slots of the MazBot template, found by the group name set in the admin panel */
const TEMPLATE_ACCESSORIES = [['المسارات', 'مسار'], ['عمود', 'محور'], ['القواعد', 'قاعدة'], ['المحرك', 'محرك']];

/* The 11 values of the calculators' MazBot template, in this order:
   request no., name, mobile, location, gate type, size, channels, axle, bases, motor, price */
function templateValues(quote) {
    const d = quote.details || {};
    const spec = Array.isArray(d.spec) ? d.spec : [];
    const accessory = (words) => {
        const row = spec.find(([label]) => words.some((w) => label.includes(w)));
        return row ? row[1] : '—';
    };
    return [
        quote.ref,
        quote.customer_name,
        quote.customer_phone,
        [d.governorate, d.region].filter(Boolean).join(' - ') || quote.customer_city,
        ['رولينج شتر', d.shutter_type, d.variant, d.color].filter(Boolean).join(' - '),
        `العرض ${d.width_cm} سم × الارتفاع ${d.height_cm} سم` + (d.count > 1 ? ` (عدد ${d.count} بوابات)` : ''),
        ...TEMPLATE_ACCESSORIES.map(accessory),
        `${Number(quote.total).toFixed(3)} ريال عماني شامل الضريبة`
    ];
}

/* The 8 values of the overhead MazBot template:
   request no., name, mobile, location, gate type, size, motor, price range */
function overheadTemplateValues(quote) {
    const d = quote.details || {};
    const range = d.range || {};
    return [
        quote.ref,
        quote.customer_name,
        quote.customer_phone,
        [d.governorate, d.region].filter(Boolean).join(' - ') || quote.customer_city,
        `أوفرهيد ${d.gate_type}`,
        `العرض ${d.width_cm} سم × الارتفاع ${d.height_cm} سم`,
        d.motor || '—',
        `${Number(quote.total).toFixed(3)} - ${Number(range.total_to ?? quote.total).toFixed(3)} ريال عماني شامل الضريبة`
    ];
}

/* The 6 values of the gate-motors MazBot template:
   request no., name, mobile, location, order (kit + parts), price */
function motorsTemplateValues(quote) {
    const d = quote.details || {};
    const order = [d.kit ? `${d.kit}${d.kit_count > 1 ? ` × ${d.kit_count}` : ''}` : null, ...(d.parts || [])].filter(Boolean);
    return [
        quote.ref,
        quote.customer_name,
        quote.customer_phone,
        [d.governorate, d.region].filter(Boolean).join(' - ') || quote.customer_city,
        `${d.section_label || 'مكائن البوابات'}: ${order.join(' / ')}`,
        `${Number(quote.total).toFixed(3)} ريال عماني شامل الضريبة`
    ];
}

/* WhatsApp template to the sales numbers (MazBot); the outcome is kept on the quote */
async function notifySales(db, quote) {
    const d = quote.details || {};
    if (!d.width_cm && d.calculator !== 'motors') return null; // calculator requests only
    const calculator = ['overhead', 'motors'].includes(d.calculator) ? d.calculator : 'rolling_shutter';
    if (!mazbot.isConfigured(calculator)) return null;
    const recipients = mazbot.parseRecipients(getSettings(db).mazbot_recipients);
    if (!recipients.length) return null;
    const values = calculator === 'overhead' ? overheadTemplateValues(quote)
        : calculator === 'motors' ? motorsTemplateValues(quote) : templateValues(quote);
    const { sent, total, results } = await mazbot.sendToAll(recipients, values, calculator);
    const status = sent === total ? `تم الإرسال ${sent}/${total}` : `فشل ${total - sent}/${total}: ${results.find((r) => !r.ok).error}`.slice(0, 300);
    db.prepare('UPDATE quotes SET notify_status = ? WHERE id = ?').run(status, quote.id);
    if (sent === total) alerts.ok(db, 'mazbot_sales');
    else alerts.fail(db, 'mazbot_sales', `عرض ${quote.ref}: ${status}`);
    return status;
}

/* This system's own address as the customer reaches it.
   Prefer the manager-configured origin: Host is client-controlled and must not
   decide where customer-facing PDF links send people. A local request-origin
   fallback keeps development instances usable before public_base_url is set. */
function systemOrigin(req, db) {
    const configured = String(db ? getSettings(db).public_base_url || '' : '').trim().replace(/\/+$/, '');
    try {
        const u = new URL(configured);
        const localHost = /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(u.hostname);
        if (u.protocol === 'https:' || (u.protocol === 'http:' && localHost)) return u.origin;
    } catch { /* no configured public origin — use only a local request fallback */ }
    const host = req.get('host') || '';
    const local = /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\])(?::\d+)?$/i.test(host);
    return local ? `${req.protocol === 'https:' ? 'https' : 'http'}://${host}` : '';
}

function sendPdf(res, quote, settings) {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="quotation-${quote.ref}.pdf"`);
    renderQuotePdf(quote, settings, res);
}

const PAGE_CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com",
    "font-src 'self' data: https://cdnjs.cloudflare.com https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'"
].join('; ');
/* The admin panel also draws «تتبع الفريق» with Google Maps (its script, tiles, fonts and data) */
const ADMIN_CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://maps.googleapis.com https://*.googleapis.com https://*.gstatic.com",
    "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://fonts.googleapis.com",
    "font-src 'self' data: https://cdnjs.cloudflare.com https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com",
    "connect-src 'self' https://*.googleapis.com https://*.google.com https://*.gstatic.com data: blob:",
    "frame-src https://*.google.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'"
].join('; ');

/* Logs that only matter for a while: webhook delivery log, AI conversation history (a conversation
   older than its TTL starts afresh anyway) and ended sessions. Business data is never touched. */
const LOG_RETENTION_DAYS = 90;
function pruneOldLogs(db) {
    const days = `-${LOG_RETENTION_DAYS} days`;
    require('./panorama-client').prune(db); // 30 days: Panorama's tool calls, shadow replies and routes (not in the report below)
    dailyCaps.prune(db); // a week of daily counts (src/daily-caps.js)
    return {
        webhook_deliveries: Number(db.prepare("DELETE FROM webhook_deliveries WHERE created_at < datetime('now', ?)").run(days).changes),
        agent_conversations: Number(db.prepare("DELETE FROM agent_conversations WHERE updated_at < datetime('now', ?)").run(days).changes),
        staff_sessions: Number(db.prepare("DELETE FROM staff_sessions WHERE expires_at < datetime('now')").run().changes),
        audit_log: audit.prune(db), // 365 days
        system_alerts: alerts.prune(db),
        password_resets: Number(db.prepare("DELETE FROM password_resets WHERE expires_at < datetime('now', '-1 day')").run().changes),
        offsite_backups: Number(db.prepare("DELETE FROM offsite_backups WHERE at < datetime('now', ?)").run(days).changes),
        staff_locations: fieldtrack.prune(db), // 30 days
        internal_requests: internalApi.prune(db), // 2 days
        webhook_retries: Number(db.prepare("DELETE FROM webhook_retries WHERE created_at < datetime('now', '-7 days')").run().changes)
    };
}

function createApp(db, { agentClient } = {}) {
    const app = express();
    // Pages, scripts, styles and API lists go compressed (about 5× smaller on a phone)
    app.use(compression({ threshold: 1024 }));
    pruneOldLogs(db);
    wallets.ensureTables(db);
    hr.ensureTables(db);
    hrFin.ensureTables(db);
    hrVio.ensureTables(db);
    hrInc.ensureTables(db);
    hrPay.ensureTables(db);
    hrTime.ensureTables(db);
    hrReports.ensureTables(db);
    customerImport.ensureTables(db);
    purchasing.ensureTables(db);
    inventory.ensureTables(db);
    materials.ensureTables(db);
    costs.ensureTable(db);
    orderNotify.ensureTables(db);
    quotePage.ensureColumns(db);
    phoneVerify.ensureTable(db);
    fieldtrack.ensureTable(db);
    try { for (const o of workorders.cancelOrphans(db)) webhooks.emit(db, 'work_order.status_changed', o); } catch (err) { console.error('[work-orders] orphans', err.message); }
    // Statistics: quotes / customers of cancelled invoices no longer counted as sold; no frozen unfinished month
    try { invoices.repairCancelled(db); require('./bonuses').dropUnfinished(db); } catch (err) { console.error('[stats] repair', err.message); }
    setInterval(() => { try { pruneOldLogs(db); } catch (err) { console.error('[prune]', err.message); } }, 24 * 3600_000).unref();
    // Customer address: only from the proxies listed in TRUSTED_PROXIES (default: none). An invalid
    // value is reported and ignored — the app keeps running (and answering WhatsApp) without trust.
    const proxyConf = trustedProxies.parse(process.env.TRUSTED_PROXIES);
    if (proxyConf.error) console.error('[proxy] TRUSTED_PROXIES ignored:', proxyConf.error);
    app.set('trust proxy', proxyConf.list || false);
    app.use((req, res, next) => {
        trustedProxies.notePeer(req, Boolean(proxyConf.list) && req.app.get('trust proxy fn')(req.socket.remoteAddress, 0));
        next();
    });
    app.use(express.json({ limit: '200kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
    app.disable('x-powered-by');

    // Security headers. Only the customer pages may be embedded, and only by the allowed sites;
    // the admin panel and everything else can never be framed (clickjacking protection).
    const customerPages = new Set(['/', '/calculator.html', '/overhead', '/overhead.html', '/motors', '/motors.html', '/materials.html', '/chat', '/chat.html']);
    app.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        // Never let a hosting CDN keep stale copies: PDFs, API data and the health check are
        // always fresh; pages, scripts and styles must be revalidated (cheap, thanks to ETags).
        if (req.path.startsWith('/api/') || req.path.startsWith('/quotes/') || req.path.startsWith('/webhooks/') || req.path === '/healthz') {
            res.setHeader('Cache-Control', 'no-store');
        } else if (req.query && req.query.v && /\.(js|css)$/i.test(req.path)) {
            // Scripts and styles are linked with the app version (admin.js?v=3.30.3): a new version is a new
            // address, so the phone keeps them for a year without asking the server on every open
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/\.(woff2?|png|ico)$/i.test(req.path)) {
            res.setHeader('Cache-Control', 'public, max-age=2592000'); // fonts and icons: 30 days
        } else if (!/\.(jpe?g|webp|gif|svg)$/i.test(req.path)) {
            res.setHeader('Cache-Control', 'no-cache');
        }
        // Pages may load scripts / styles / fonts only from here and the two CDNs they use, and talk only to
        // this server: an injected script could neither load more code nor send data elsewhere.
        // (Inline scripts stay allowed: the pages are written with them.)
        const isPage = customerPages.has(req.path) || req.path === '/admin' || req.path === '/admin/' || req.path.endsWith('.html');
        const framing = customerPages.has(req.path) ? `frame-ancestors 'self' ${embedOrigins()}`.trim() : "frame-ancestors 'none'";
        const adminPage = req.path === '/admin' || req.path === '/admin/' || req.path === '/admin.html';
        res.setHeader('Content-Security-Policy', isPage ? `${adminPage ? ADMIN_CSP : PAGE_CSP}; ${framing}` : framing);
        if (!customerPages.has(req.path)) res.setHeader('X-Frame-Options', 'DENY');
        // The admin panel may ask for the phone's place (a technician / marketer on shift); no other page
        res.setHeader('Permissions-Policy', `camera=(), microphone=(), geolocation=(${adminPage ? 'self' : ''}), payment=()`);
        // HTTPS only from now on (the browser remembers it for 180 days); only sent over HTTPS
        if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
        next();
    });

    const getProduct = (id) => db.prepare('SELECT * FROM products WHERE id = ?').get(Number(id));

    /* Status check for the hosting panel / uptime monitors */
    app.get('/healthz', (req, res) => {
        db.prepare('SELECT 1').get();
        res.json({ ok: true, version: APP_VERSION, features: ['quote_terms', 'mazbot', 'backup', 'overhead', 'website_chat', 'motors'], node: process.versions.node });
    });

    /* ------------------------- Public API ------------------------- */

    // Catalog and live-price calls do not create records, but they still load the
    // pricing catalog and can be sent repeatedly by an unauthenticated client.
    const publicReadLimit = rateLimit({ windowMs: 10 * 60_000, max: 120 });

    /* The greeting on the customer calculators (e.g. the National Day), when the manager switched it on and
       it is between its first and last day; ?preview=1 shows the saved wording even when off (the «معاينة» button) */
    app.get('/api/public/greeting', publicReadLimit, (req, res) => {
        const s = getSettings(db);
        const today = leads.localToday();
        // ?preview=1 the main greeting even when off; ?preview=1&slot=N the scheduled greeting N (its «معاينة» button)
        const slot = req.query.preview === '1' && /^\d{1,2}$/.test(String(req.query.slot || '')) ? Number(req.query.slot) : null;
        const scheduled = Array.isArray(s.greeting_schedule) ? s.greeting_schedule : [];
        const g = slot !== null ? scheduled[slot] || null
            : req.query.preview === '1' ? { title: s.greeting_title, text: s.greeting_text, until: s.greeting_until, style: s.greeting_style }
                : occasions.greetingOn(s, today);
        const title = String((g && g.title) || '').trim();
        if (!g || !title) return res.json({ greeting: null });
        const text = String(g.text || '').trim();
        // Each wording is shown once per visitor: a new wording (or last day) is a new greeting
        // «style»: national (the flag and fireworks), religious (a crescent and calm stars), isra (the Kaaba and the Dome of the Rock at night)
        // or accession (an Omani fort, the flag and fireworks); a new style is a new greeting
        const style = occasions.GREETING_STYLES.includes(g.style) ? g.style : 'national';
        const id = crypto.createHash('sha256').update(`${title}|${text}|${g.until || ''}${style === 'national' ? '' : '|' + style}`).digest('hex').slice(0, 12);
        // The accession day's picture and sound, when a manager uploaded them (added fields; the others unchanged)
        const media = style === 'accession' ? greetingMedia.info(db) : { image: null, audio: null };
        res.json({ greeting: { id, title, text, company: s.company_name || '', style, image: media.image && media.image.url, audio: media.audio && media.audio.url } });
    });
    app.get('/api/public/greeting-media/:kind', publicReadLimit, (req, res) => {
        const m = greetingMedia.KINDS[req.params.kind] ? greetingMedia.get(db, req.params.kind) : null;
        if (!m) return res.status(404).end();
        res.set({ 'Content-Type': m.mime, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
        res.send(Buffer.from(m.data));
    });

    app.get('/api/public/catalog', publicReadLimit, (req, res) => {
        const settings = getSettings(db);
        const products = db.prepare(`SELECT * FROM products WHERE active = 1 AND is_public = 1
                                     ORDER BY category, name, type`).all();
        res.json({
            company_name: settings.company_name,
            company_whatsapp: settings.company_whatsapp,
            currency: 'OMR',
            vat_percent: settings.vat_percent,
            sqm_to_linear: settings.sqm_to_linear,
            locations: doors.locations(db),
            // Never expose purchase prices, costs or margins publicly
            products: products.map((p) => ({
                id: p.id, category: p.category, name: p.name, type: p.type, unit: p.unit,
                thickness: p.thickness, painted: p.painted,
                unit_price: unitSellPrice(p, settings)
            }))
        });
    });

    /* Name, mobile and an enabled wilayah are required on every customer request */
    const readCustomer = (body) => {
        if (!body.customer_name || !String(body.customer_name).trim()) throw httpError(400, 'الاسم مطلوب');
        const phone = whatsapp.normalizePhone(body.customer_phone);
        if (phone.length < 8 || phone.length > 15) throw httpError(400, 'رقم الجوال غير صالح');
        const region = doors.getRegion(db, body.region_id);
        if (!region) throw httpError(400, 'اختر المحافظة والولاية');
        return { customer_name: body.customer_name, customer_phone: phone, region, customer_city: `${region.name}، ${region.governorate}`, notes: body.notes };
    };

    /* A quote from the public website (calculators, website chat): its alert to the sales numbers counts
       against the daily cap. Above it the quote is kept and says why no alert went out. */
    const publicSalesAlert = (quote) => {
        const d = quote.details || {};
        if (!d.width_cm && d.calculator !== 'motors') return; // the same quotes notifySales sends for
        if (!dailyCaps.take(db, 'sales_alerts')) {
            db.prepare('UPDATE quotes SET notify_status = ? WHERE id = ?').run('لم يُرسل: بلغ الحد اليومي لتنبيهات الموقع', quote.id);
            return;
        }
        notifySales(db, quote).catch((err) => console.error('[mazbot]', err.message));
    };
    const quoteResponse = (res, quote, { repeat = false } = {}) => {
        const settings = getSettings(db);
        if (!repeat) {
            whatsapp.notifyQuote(db, quote).catch((err) => console.error('[whatsapp]', err.message));
            publicSalesAlert(quote);
        }
        const waText = encodeURIComponent(`مرحباً، أرغب بمتابعة عرض السعر رقم ${quote.ref}`);
        const { access_key, ...publicQuote } = quote;
        res.status(repeat ? 200 : 201).json({
            ...publicQuote,
            whatsapp_link: settings.company_whatsapp
                ? `https://wa.me/${whatsapp.normalizePhone(settings.company_whatsapp)}?text=${waText}`
                : null
        });
    };

    const quoteLimit = rateLimit({ windowMs: 10 * 60_000, max: 10 });

    /* ---- Confirming the customer's mobile with a code sent on WhatsApp (a MazBot template; src/phone-verify.js) ---- */
    const verifyLimit = rateLimit({ windowMs: 10 * 60_000, max: 8 });
    app.get('/api/public/verify/config', publicReadLimit, (req, res) => {
        res.json({ required: phoneVerify.config(db).required, valid_days: phoneVerify.VALID_DAYS });
    });
    app.post('/api/public/verify/start', verifyLimit, asyncRoute(async (req, res) => {
        if (!phoneVerify.config(db).required) throw httpError(400, 'تأكيد الرقم غير مطلوب');
        res.status(201).json(await phoneVerify.start(db, (req.body || {}).phone));
    }));
    const confirmLimit = rateLimit({ windowMs: 10 * 60_000, max: 20 });
    app.post('/api/public/verify/confirm', confirmLimit, (req, res) => {
        try {
            res.json(phoneVerify.confirm(db, (req.body || {}).token, (req.body || {}).code));
        } catch (e) {
            if (!e.verify) throw e;
            res.status(400).json({ error: e.message, verify: e.verify });
        }
    });

    /* Materials order (slats / accessories by quantity) */
    app.post('/api/public/quotes', quoteLimit, (req, res) => {
        const body = req.body || {};
        const customer = readCustomer(body);
        const rows = db.prepare('SELECT * FROM products WHERE active = 1 AND is_public = 1').all();
        const priced = priceQuote(body.items, new Map(rows.map((p) => [p.id, p])), getSettings(db));
        quoteResponse(res, saveQuote(db, { ...customer, source: 'web', priced }));
    });

    /* ---- Roller-shutter door configurator ---- */

    /* Company texts shown on every customer calculator */
    const companyInfo = () => {
        const settings = getSettings(db);
        const keys = ['company_name', 'company_whatsapp', 'company_tagline', 'company_phone', 'company_address',
            'company_website', 'calculator_notice', 'calculator_notes', 'vat_percent'];
        return { ...Object.fromEntries(keys.map((k) => [k, settings[k]])), promotion: promotions.publicInfo(settings) };
    };

    app.get('/api/public/configurator', publicReadLimit, (req, res) => {
        res.json({ ...companyInfo(), locations: doors.locations(db), ...doors.publicCatalog(db) });
    });

    const readDoor = (b) => {
        if (Array.isArray(b.option_ids) && b.option_ids.length > 100) throw httpError(400, 'عدد الإكسسوارات كبير جداً');
        return {
            widthCm: b.width_cm, heightCm: b.height_cm, count: Number(b.count) || 1,
            shutterTypeId: b.shutter_type_id, variantId: b.variant_id, colorId: b.color_id,
            optionIds: Array.isArray(b.option_ids) ? b.option_ids : [], regionId: b.region_id
        };
    };

    const publicPrice = (p) => ({
        items: p.items.map(({ product_id, category, ...i }) => i),
        subtotal: p.subtotal, vat_percent: p.vat_percent, vat: p.vat, total: p.total,
        spec: p.spec, delivery_installation: p.delivery_installation, promo: p.promo || null
    });

    /* Live price while the customer is choosing (same code that prices the saved quote) */
    app.post('/api/public/door-price', publicReadLimit, (req, res) => {
        res.json(publicPrice(doors.finalPrice(db, readDoor(req.body || {}))));
    });

    /* "احتساب السعر" on the customer page: prices on the server, saves the quote and sends it to the
       sales numbers on WhatsApp. Pressing it again with the same data returns the same quote
       (no duplicate message); any change is a new request. */
    const saveOrRepeat = (res, customer, priced, details) => {
        // The promotion is part of what is saved: compare like with like (no duplicate on a second press)
        details = { ...details, ...promotions.quoteDetails(priced.promo) };
        const same = db.prepare(`SELECT * FROM quotes WHERE customer_phone = ? AND customer_name = ? AND details_json = ?
                                 AND total = ? AND IFNULL(notes, '') = ? AND created_at >= datetime('now', '-30 minutes') AND cancelled_at IS NULL
                                 ORDER BY id DESC LIMIT 1`)
            .get(customer.customer_phone, String(customer.customer_name).trim().slice(0, 120), JSON.stringify(details),
                priced.total, customer.notes ? String(customer.notes).slice(0, 1000) : '');
        if (same) {
            const quote = parseQuote(same);
            return quoteResponse(res, { ...quote, pdf_url: pdfPath(quote) }, { repeat: true });
        }
        quoteResponse(res, saveQuote(db, { ...customer, source: 'web', priced, details }));
    };

    app.post('/api/public/door-quotes', quoteLimit, (req, res) => {
        const body = req.body || {};
        const customer = readCustomer(body);
        phoneVerify.require(db, body, customer.customer_phone);
        const priced = doors.finalPrice(db, { ...readDoor(body), regionId: customer.region.id });
        saveOrRepeat(res, customer, priced, { ...priced.door, spec: priced.spec, fees_note: priced.delivery_installation });
    });

    /* ---- Overhead (sectional) gate calculator: same method and data as the company site's ---- */

    app.get('/api/public/overhead', publicReadLimit, (req, res) => res.json({ ...companyInfo(), ...overhead.publicOverhead(db) }));

    const readOverhead = (b) => ({
        gateType: b.gate_type, widthCm: b.width_cm, heightCm: b.height_cm, motorId: b.motor_id, regionId: b.region_id
    });

    const publicOverheadPrice = ({ region, gate, ...p }) => ({
        ...p, items: p.items.map(({ product_id, category, ...i }) => i)
    });

    app.post('/api/public/overhead-price', publicReadLimit, (req, res) => {
        res.json(publicOverheadPrice(overhead.overheadPrice(db, readOverhead(req.body || {}))));
    });

    app.post('/api/public/overhead-quotes', quoteLimit, (req, res) => {
        const body = req.body || {};
        const customer = readCustomer(body);
        phoneVerify.require(db, body, customer.customer_phone);
        const priced = overhead.overheadPrice(db, { ...readOverhead(body), regionId: customer.region.id });
        saveOrRepeat(res, customer, priced, {
            calculator: 'overhead', ...priced.gate, governorate: priced.region.governorate,
            spec: priced.spec, fees_note: priced.delivery_installation, range: priced.range
        });
    });

    /* ---- Gate motors (sections: sliding, swing, parking barrier...): kits and accessories ---- */

    app.get('/api/public/motors', publicReadLimit, (req, res) => res.json({ ...companyInfo(), ...motors.publicMotors(db) }));

    const readMotors = (b) => {
        if (Array.isArray(b.parts) && b.parts.length > 100) throw httpError(400, 'عدد قطع المكائن كبير جداً');
        return {
            sectionId: b.section_id ?? b.section, kitId: b.kit_id || null, kitCount: b.kit_count, regionId: b.region_id,
            parts: Array.isArray(b.parts) ? b.parts : [], installation: b.installation !== false
        };
    };

    app.post('/api/public/motor-quotes', quoteLimit, (req, res) => {
        const body = req.body || {};
        const customer = readCustomer(body);
        phoneVerify.require(db, body, customer.customer_phone);
        const priced = motors.motorPrice(db, { ...readMotors(body), regionId: customer.region.id });
        saveOrRepeat(res, customer, priced, {
            ...priced.order, spec: priced.spec, fees_note: priced.delivery_installation, extra_fees_note: priced.extra_fees_note || null
        });
    });

    /* ---- Website chat (chat bubble on radma.co, see chat-widget.js): the same AI agent ---- */

    app.get('/api/public/chat/config', publicReadLimit, (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*'); // read by chat-widget.js on the company website
        const settings = getSettings(db);
        res.json({
            enabled: Boolean(settings.website_chat_enabled) && agent.isConfigured(),
            company_name: settings.company_name,
            greeting: settings.website_chat_greeting,
            whatsapp: settings.company_whatsapp ? whatsapp.normalizePhone(settings.company_whatsapp) : null
        });
    });

    const chatLimit = rateLimit({ windowMs: 10 * 60_000, max: 30 });
    const humanAlerts = makeHumanAlertGuard();
    const chatQueues = new Map();
    const inSessionOrder = (key, job) => {
        const next = (chatQueues.get(key) || Promise.resolve()).catch(() => {}).then(job);
        chatQueues.set(key, next);
        next.finally(() => { if (chatQueues.get(key) === next) chatQueues.delete(key); }).catch(() => {});
        return next;
    };

    app.post('/api/public/chat', chatLimit, asyncRoute(async (req, res) => {
        const settings = getSettings(db);
        if (!settings.website_chat_enabled || !agent.isConfigured()) throw httpError(503, 'المساعد غير متاح حالياً');
        const session = String((req.body || {}).session_id || '');
        if (!/^[A-Za-z0-9-]{16,64}$/.test(session)) throw httpError(400, 'جلسة غير صالحة');
        const text = String(req.body.message || '').trim().slice(0, 1000);
        if (!text) throw httpError(400, 'اكتب رسالتك');

        const leadKey = 'web:' + session;
        leads.customerMessage(db, { key: leadKey, channel: 'website', text });
        // Daily caps (src/daily-caps.js): the message is kept on the lead for the team; only the AI reply is skipped
        if (!dailyCaps.take(db, 'chat_session', session) || !dailyCaps.take(db, 'chat')) {
            const busy = 'المساعد الذكي متوقف عن الرد لبقية اليوم. وصلت رسالتك لفريقنا، أو تواصل معنا مباشرة عبر واتساب.';
            leads.assistantMessage(db, leadKey, '⚠️ لم يرد المساعد: بلغ الحد اليومي للمحادثة في الموقع');
            return res.json({ reply: busy, quotes: [], human_requested: false, limited: true });
        }
        let result;
        try {
            result = await inSessionOrder(session, () => agent.chat({
                db, key: 'web:' + session, channel: 'website', phone: null, text, client: agentClient,
                createQuote: (q) => saveQuote(db, { ...q, lead_key: leadKey }),
                // An appointment request from the website: its staff alert counts against the daily cap
                allowStaffAlert: () => dailyCaps.take(db, 'sales_alerts'),
                notifyHuman: async (summary, team = null) => {
                    leads.humanRequested(db, leadKey, summary);
                    if (!humanAlerts.allow(session, req.ip) || !dailyCaps.take(db, 'sales_alerts')) {
                        console.warn('[chat] human-request alert skipped (limit reached) for', leadKey);
                        return;
                    }
                    const panorama = team === 'panorama_sales';
                    const alert = `🙋 زائر الموقع يطلب التواصل مع فريق ${panorama ? 'مبيعات بانوراما' : 'المبيعات'}\n\n${summary}`;
                    for (const to of mazbot.parseRecipients((panorama && settings.panorama_recipients) || settings.mazbot_recipients)) {
                        const r = await mazbot.sendTextToPhone(to, alert);
                        if (!r.ok) console.error('[chat] alert', to, r.error);
                    }
                }
            }));
        } catch (err) {
            leads.assistantMessage(db, leadKey, '⚠️ تعذر رد المساعد على هذه الرسالة');
            // The visitor gets a polite message; the reason is shown in the admin panel
            throw httpError(502, 'عذراً، المساعد غير متاح مؤقتاً. حاول بعد قليل، أو تواصل معنا عبر واتساب.');
        }
        leads.assistantMessage(db, leadKey, result.reply);
        const quotes = result.events.filter((e) => e.type === 'quote_created').map(({ quote }) => {
            publicSalesAlert(quote);
            return {
                ref: quote.ref, pdf_url: systemOrigin(req, db) + quote.pdf_url, total: quote.total,
                total_to: quote.details && quote.details.range ? quote.details.range.total_to : null
            };
        });
        res.json({ reply: result.reply, quotes, human_requested: result.events.some((e) => e.type === 'human_requested') });
    }));

    /* Customer-facing PDF: the random key in the link is the access control */
    app.get('/quotes/:ref.pdf', (req, res) => {
        const row = db.prepare('SELECT * FROM quotes WHERE ref = ?').get(req.params.ref);
        const key = String(req.query.k || '');
        if (!row || !safeEqual(key, row.access_key)) {
            return res.status(404).type('text/plain').send('Not found');
        }
        sendPdf(res, parseQuote(row), getSettings(db));
    });

    /* Customer-facing invoice PDF: like the quote, the random key in the link is the access control */
    app.get('/invoices/:number.pdf', (req, res) => {
        const inv = invoices.byNumber(db, req.params.number);
        const key = String(req.query.k || '');
        if (!inv || !safeEqual(key, inv.access_key)) {
            return res.status(404).type('text/plain').send('Not found');
        }
        sendInvoicePdf(res, inv);
    });
    /* «تتبع طلبي»: the customer's page of an invoice — the steps, the amounts, the appointment (src/tracking.js) */
    // The customer's pages: the random key is the access control; a limit per address keeps guessing and floods away
    app.use(['/t', '/q'], rateLimit({ windowMs: 10 * 60_000, max: 120 }));
    app.get('/t/:key', tracking.route(db, getSettings));
    /* «عرض السعر»: the customer reviews the quote and accepts it (src/quote-page.js) */
    quotePage.routes(app, db, getSettings, express);
    const sendInvoicePdf = (res, inv) => {
        const quoteRef = inv.quote_id ? (db.prepare('SELECT ref FROM quotes WHERE id = ?').get(inv.quote_id) || {}).ref : null;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="invoice-${inv.number}.pdf"`);
        renderQuotePdf(inv, getSettings(db), res, { invoice: inv, quoteRef });
    };
    const invoicePublic = (inv) => {
        const { access_key, ...rest } = inv;
        return { ...rest, pdf_url: `/invoices/${inv.number}.pdf?k=${access_key}`, track_url: tracking.path(inv) };
    };

    /* ------------------------- Admin API -------------------------- */

    /* ---- Staff login (the general manager keeps using ADMIN_TOKEN) ---- */

    const loginGuard = makeLoginGuard();
    // Wrong 6-digit codes per account (whatever the address): 5 in 15 minutes, then wait
    const codeGuard = makeLoginGuard({ maxFailures: 5 });
    app.post('/api/auth/login', (req, res) => {
        if (loginGuard.blocked(req.ip)) return res.status(429).json({ error: tooMany });
        const b = req.body || {};
        const username = String(b.username || '').trim().toLowerCase().slice(0, 40);
        const r = staff.login(db, b.username, b.password, codeGuard.blocked('u:' + username) ? null : b.code);
        if (!r) {
            loginGuard.fail(req.ip);
            audit.record(db, { actor: username || '—', ip: req.ip, action: 'محاولة دخول فاشلة (كلمة مرور خاطئة)' });
            return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
        }
        if (r.need_code) {
            if (codeGuard.blocked('u:' + username)) return res.status(429).json({ error: 'رموز تحقق خاطئة كثيرة لهذا الحساب. حاول بعد 15 دقيقة.' });
            return res.status(401).json({ need_code: true, error: 'اكتب رمز التحقق من تطبيق المصادقة (6 أرقام)' });
        }
        if (r.bad_code) {
            loginGuard.fail(req.ip);
            codeGuard.fail('u:' + username);
            audit.record(db, { user_id: r.user_id, actor: username, ip: req.ip, action: 'محاولة دخول فاشلة (رمز تحقق خاطئ)' });
            return res.status(401).json({ need_code: true, error: 'رمز التحقق غير صحيح أو مستخدم من قبل — اكتب الرمز الظاهر الآن' });
        }
        // The address's wrong attempts are not cleared (see makeRequireAdmin); this account's wrong codes are
        codeGuard.ok('u:' + username);
        audit.record(db, { user_id: r.user.id, actor: `${r.user.display_name} (${r.user.username})`, ip: req.ip, action: 'تسجيل دخول' });
        res.json(r);
    });
    /* ---- Forgotten password: a one-time link by email (staff accounts with an email) ----
       The answer never says whether the account exists. The link is built from the «الرابط العام»
       setting only, never from the request's Host header (which a stranger controls). */
    const resetLink = () => {
        const base = String(getSettings(db).public_base_url || '').trim().replace(/\/+$/, '');
        try {
            const u = new URL(base);
            // Password-reset tokens must not travel over clear-text HTTP. Keep a
            // small localhost exception so development/test instances can still
            // exercise the flow without weakening production deployments.
            const localHost = /^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(u.hostname);
            if (u.protocol !== 'https:' && !(u.protocol === 'http:' && localHost)) return null;
            return `${u.origin}/admin`;
        } catch { return null; }
    };
    const forgotLimit = rateLimit({ windowMs: 60 * 60_000, max: 5 });
    const resetLimit = rateLimit({ windowMs: 15 * 60_000, max: 10 });
    const forgotAnswer = 'إذا كان الحساب موجوداً وله بريد مسجّل، فقد أُرسل إليه رابط لتعيين كلمة مرور جديدة (صالح 30 دقيقة). افحص أيضاً مجلد الرسائل غير المرغوبة.';

    app.post('/api/auth/forgot', forgotLimit, (req, res) => {
        if (!mailer.isConfigured() || !resetLink()) {
            return res.status(503).json({ error: 'استعادة كلمة المرور بالبريد غير مفعّلة حالياً — اطلب من المدير تعيين كلمة مرور جديدة لك.' });
        }
        const identifier = String((req.body || {}).identifier || '').slice(0, 120);
        const r = staff.requestReset(db, identifier, req.ip);
        res.json({ ok: true, message: forgotAnswer });
        if (!r) return;
        audit.record(db, { user_id: r.user.id, actor: `${r.user.display_name} (${r.user.username})`, ip: req.ip, action: 'طلب رابط استعادة كلمة المرور' });
        const link = `${resetLink()}#reset=${r.token}`;
        const company = getSettings(db).company_name || 'نظام التسعير';
        mailer.send({
            to: r.user.email,
            subject: `تعيين كلمة مرور جديدة — ${company}`,
            text: [
                `مرحباً ${r.user.display_name}،`,
                '',
                `طُلب تعيين كلمة مرور جديدة لحسابك (${r.user.username}) في لوحة إدارة ${company}.`,
                `افتح هذا الرابط خلال ${staff.RESET_MINUTES} دقيقة (يعمل مرة واحدة فقط):`,
                link,
                '',
                'إذا كان التحقق بخطوتين مفعّلاً لحسابك فسيبقى مطلوباً عند الدخول.',
                'إذا لم تطلب ذلك فتجاهل هذه الرسالة — كلمة مرورك الحالية لا تتغير، وأبلغ المدير.'
            ].join('\n')
        }).then(() => alerts.ok(db, 'mail')).catch((err) => { console.error('[password-reset] email', err.message); alerts.fail(db, 'mail', err); });
    });

    app.post('/api/auth/reset', resetLimit, (req, res) => {
        const b = req.body || {};
        const user = staff.resetPassword(db, b.token, b.password);
        audit.record(db, { user_id: user.id, actor: `${user.display_name} (${user.username})`, ip: req.ip, action: 'تعيين كلمة مرور جديدة عبر رابط البريد' });
        res.json({ ok: true, username: user.username, totp_enabled: user.totp_enabled });
    });

    app.post('/api/auth/logout', (req, res) => {
        staff.logout(db, (req.get('Authorization') || '').replace(/^Bearer\s+/i, ''));
        res.status(204).end();
    });

    const admin = express.Router();
    // A phone on shift sends its place about once a minute; anything far faster is refused
    const locationLimit = rateLimit({ windowMs: 10 * 60_000, max: 200 });
    admin.use(makeRequireAdmin(db, loginGuard));
    admin.use(audit.middleware(db, { getSettings }));

    /* The general manager has no sign-in step: record when the panel is opened with ADMIN_TOKEN
       (once per address every 6 hours), so an unexpected use of it shows in the activity log */
    const ownerSeen = new Map();
    sweepEvery(ownerSeen, 6 * 3600_000, (t) => t);
    admin.use((req, res, next) => {
        if (req.user.owner && req.method === 'GET' && req.path === '/me') {
            const last = ownerSeen.get(req.ip);
            if (last === undefined || Date.now() - last >= 6 * 3600_000) {
                ownerSeen.set(req.ip, Date.now());
                audit.record(db, { actor: audit.actorOf(req.user), ip: req.ip, action: 'فتح لوحة الإدارة بكلمة مرور الإدارة العامة' });
            }
        }
        next();
    });

    /* Activity log (managers only: the route is not mapped to a section) */
    admin.get('/audit', (req, res) => res.json(audit.list(db, req.query)));

    /* ---- The signed-in user, and staff accounts (managers) ---- */

    admin.get('/me', (req, res) => res.json({ user: req.user, sections: staff.SECTIONS }));
    /* ---- «تتبع الفريق»: the technician's / marketer's own sharing, and the map for those allowed ---- */
    admin.get('/me/location', (req, res) => res.json(fieldtrack.mine(db, req.user)));
    admin.post('/me/shift', (req, res) => res.json(fieldtrack.shift(db, req.user, req.body || {})));
    admin.post('/me/location', locationLimit, asyncRoute(async (req, res) => {
        const out = fieldtrack.record(db, req.user, req.body || {});
        // On a trip: the time and distance left from here (Google at most every 2 minutes)
        const trip = await fieldtrack.refreshTrip(db, req.user, req.body || {}).catch(() => null);
        res.json({ ...out, trip });
    }));
    /* «وجهتي»: a trip to a place (a marketer's visit, or a technician without a work order): a map link */
    admin.post('/me/trip', asyncRoute(async (req, res) => {
        const b = req.body || {};
        const routing = require('./routing');
        const r = await routing.resolveDetail(b.map_url);
        const place = r.place;
        if (!place) { console.error('[routing] could not read the place from the link:', r.reason); throw httpError(400, routing.unreadable(r.reason)); }
        let from = null;
        try { from = fieldtrack.coords(b.from || {}); } catch { from = null; }
        res.json({ trip: await fieldtrack.startTrip(db, req.user, { ...place, label: b.label || 'وجهتي' }, from) });
    }));
    admin.delete('/me/trip', (req, res) => { fieldtrack.endTrip(db, { userId: req.user.id }); res.json({ trip: null }); });
    admin.post('/me/visit', (req, res) => res.status(201).json(fieldtrack.visit(db, req.user, req.body || {})));
    admin.get('/tracking', (req, res) => res.json(fieldtrack.overview(db)));
    admin.get('/tracking/:userId', (req, res) => res.json(fieldtrack.day(db, req.params.userId, String(req.query.date || ''))));
    /* ---- Versions and the manager's notices to everyone (forced update, stop, info) ---- */
    // Every signed-in user: the server's version (a page loaded with an older one offers «حدّث الآن») and the notices now
    admin.get('/me/app-status', (req, res) => res.json({ version: APP_VERSION, notices: appNotices.current(db) }));
    admin.get('/me/changelog', (req, res) => res.json({ version: APP_VERSION, versions: changelog }));
    // Managers only (not mapped to a section)
    admin.get('/app-notices', (req, res) => {
        const devices = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'push_subscriptions'").get().n
            ? db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n : 0;
        res.json({ notices: appNotices.list(db), kinds: appNotices.KINDS, version: APP_VERSION, devices });
    });
    admin.post('/app-notices', asyncRoute(async (req, res) => {
        const notice = appNotices.create(db, req.body || {}, audit.actorOf(req.user), APP_VERSION);
        // Every device of every active account (and the general manager's)
        const sent = await push.send(db, push.accountsOf(db, () => true), appNotices.pushMessage(notice));
        res.status(201).json({ notice, sent });
    }));
    admin.post('/app-notices/:id/end', (req, res) => res.json({ notice: appNotices.end(db, req.params.id, audit.actorOf(req.user)) }));
    // The panel's language for this account (the general manager's is kept on the device only)
    admin.put('/me/lang', (req, res) => {
        const lang = (req.body || {}).lang === 'en' ? 'en' : 'ar';
        if (!req.user.owner && req.user.id) db.prepare('UPDATE staff_users SET lang = ? WHERE id = ?').run(lang, req.user.id);
        res.json({ lang });
    });
    /* "Your address as the system sees it": checks TRUSTED_PROXIES from the outside. The panel calls it
       twice — normally and with a forged X-Forwarded-For — to see whether the proxy can be fooled. */
    admin.get('/me/address', (req, res) => {
        const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
        res.json({
            ip: String(req.ip || '').replace(/^::ffff:/, ''),
            peer,
            peer_trusted: Boolean(proxyConf.list) && req.app.get('trust proxy fn')(req.socket.remoteAddress, 0),
            forwarded_for: req.get('x-forwarded-for') || null,
            trusted_proxies: proxyConf.list || []
        });
    });
    /* Two-step sign-in for one's own account */
    // The password first (a stolen session alone must not move the account's two-step sign-in to another
    // phone); a wrong one counts against the address like a wrong sign-in
    const withPassword = (fn) => (req, res) => {
        try {
            res.json(fn(req));
        } catch (e) {
            if (e.badPassword) loginGuard.fail(req.ip);
            throw e;
        }
    };
    admin.post('/me/2fa/setup', withPassword((req) => staff.setup2fa(db, req.user, (req.body || {}).password)));
    admin.post('/me/2fa/enable', (req, res) => res.json({ ok: true, user: staff.enable2fa(db, req.user, (req.body || {}).code, req.sessionHash) }));
    admin.post('/me/2fa/disable', withPassword((req) => ({ ok: true, user: staff.disable2fa(db, req.user, (req.body || {}).password) })));
    admin.post('/me/password', (req, res) => {
        res.json({ ok: true, ...staff.changeOwnPassword(db, req.user, (req.body || {}).current, (req.body || {}).password) });
    });
    admin.get('/users', (req, res) => res.json({
        users: staff.list(db), sections: staff.SECTIONS, roles: staff.ROLES, scopes: staff.SCOPES,
        names: getSettings(db).staff_members || [],
        // The general discount limit, for accounts with none of their own (src/staffquotes.js limitFor)
        discount_default: Number(getSettings(db).staff_max_discount_percent ?? 10),
        min_margin: Number(getSettings(db).min_margin_percent ?? 10)
    }));
    admin.post('/users', (req, res) => res.status(201).json(staff.create(db, req.body || {})));
    admin.put('/users/:id', (req, res) => res.json(staff.update(db, req.params.id, req.body || {})));
    admin.delete('/users/:id', (req, res) => { staff.remove(db, req.params.id); res.status(204).end(); });

    /* Settings contain internal pricing inputs and agent instructions. The route is readable by
       every signed-in account because the panel uses it for its forms, so return only the groups
       that account is allowed to work with. Managers keep the complete view. */
    const settingsForUser = (settings, user) => {
        if (user.role === 'manager') return settings;
        const keys = new Set();
        const add = (list) => list.forEach((key) => keys.add(key));
        if (staff.can(user, 'pricing')) add(['lme', 'manufacturing', 'painting', 'exchange_rate', 'profit_percent', 'vat_percent', 'tax_mode', 'sqm_to_linear']);
        if (staff.can(user, 'pricing') || staff.can(user, 'weight')) add(['slat_thicknesses']);
        if (staff.can(user, 'motors')) add(['motors_profit_percent']);
        if (staff.can(user, 'agent')) add(['agent_knowledge', 'agent_instructions']);
        if (staff.can(user, 'integrations')) add([
            'company_name', 'company_tagline', 'company_phone', 'company_address', 'company_website',
            'company_cr', 'company_vat_number', 'bank_account_name', 'bank_account_number', 'bank_iban',
            'calculator_notice', 'calculator_notes', 'quote_terms', 'mazbot_agent_enabled',
            'website_chat_enabled', 'website_chat_greeting'
        ]);
        return Object.fromEntries([...keys].filter((key) => Object.prototype.hasOwnProperty.call(settings, key))
            .map((key) => [key, settings[key]]));
    };
    admin.get('/settings', (req, res) => res.json(settingsForUser(getSettings(db), req.user)));
    // Today's use of the public website's daily caps (managers: no section maps this path)
    admin.get('/public-caps', (req, res) => res.json(dailyCaps.today(db)));

    /* Configuration problems shown as a banner in the admin panel (no secret values, only what is missing) */
    admin.get('/system-status', (req, res) => {
        const warnings = [];
        // Petty cash below the lowest balance the manager set
        for (const a of wallets.lowAccounts(db, getSettings(db))) {
            warnings.push({ level: 'warning', text: `رصيد عهدة ${a.name}: ${wallets.money(a.balance)} ر.ع — أقل من الحد ${wallets.money(a.min)} ر.ع (تبويب «العهدة»).` });
        }
        if (!process.env.DB_FILE) {
            warnings.push({
                level: 'danger',
                text: 'إعداد قاعدة البيانات DB_FILE غير موجود: النظام يستخدم قاعدة بيانات مؤقتة داخل مجلد التطبيق، وقد تُفقد عند إعادة النشر، ولا تظهر فيها أسعارك المحفوظة. أضف DB_FILE=~/radma-data/aluminum.db في متغيرات البيئة ثم أعد النشر، ولا تعدّل الأسعار قبل ذلك.'
            });
        }
        const missing = [];
        if (!agent.isConfigured()) missing.push('مفتاح الذكاء الاصطناعي (OPENAI_API_KEY)');
        if (!mazbot.hasLogin()) missing.push('بيانات MazBot (MAZBOT_API_KEY / MAZBOT_STAFF_EMAIL / MAZBOT_STAFF_PASSWORD)');
        else if (mazbot.templatesAccount().separate && !mazbot.templatesAccount().client.hasLogin()) missing.push('بيانات حساب القوالب (MAZBOT_TEMPLATES_STAFF_EMAIL / MAZBOT_TEMPLATES_STAFF_PASSWORD)');
        else if (!mazbot.isConfigured()) missing.push('رقم قالب الرولينج شتر (MAZBOT_TEMPLATE_ID)');
        if ((process.env.MAZBOT_WEBHOOK_SECRET || '').length < 16) missing.push('سر رابط Webhook (MAZBOT_WEBHOOK_SECRET)');
        if (missing.length) {
            warnings.push({ level: 'warning', text: 'إعدادات ناقصة في متغيرات البيئة: ' + missing.join('، ') + '.' });
        }
        const failure = agent.getLastError();
        if (failure && Date.now() - Date.parse(failure.at) < 24 * 3600_000) {
            warnings.push({
                level: 'warning',
                text: `آخر خطأ من الذكاء الاصطناعي (${failure.provider} — ${failure.model}) في ${failure.at.slice(0, 16).replace('T', ' ')} UTC: ${failure.message}`
            });
        }
        // Proxy setup (the customer's address decides the login / form limits)
        if (proxyConf.error) {
            warnings.push({ level: 'danger', text: `قيمة TRUSTED_PROXIES مرفوضة ولم تُطبَّق: ${proxyConf.error}. النظام يعمل دون الثقة بأي وكيل.` });
        }
        const untrusted = trustedProxies.peers().filter((p) => !p.trusted);
        if (untrusted.length) {
            warnings.push({
                level: 'warning',
                text: `الطلبات تصل عبر وكيل غير موثوق (العنوان الذي يراه الخادم: ${untrusted.map((p) => p.address).join('، ')}). ` +
                    'لذلك يظهر كل العملاء بعنوان واحد: تُشترك محاولات الدخول الخاطئة، وتُشترك حدود النماذج العامة. ' +
                    'إذا تأكدت من مزوّد الاستضافة أن هذا العنوان (أو شبكته) هو وكيل الاستضافة فأضفه إلى TRUSTED_PROXIES.'
            });
        }
        if (mailer.isConfigured() && !String(getSettings(db).public_base_url || '').trim()) {
            warnings.push({ level: 'warning', text: 'البريد مضبوط، لكن «الرابط العام للنظام» فارغ في تبويب الربط، فروابط استعادة كلمة المرور لا تُرسل. اكتب فيه رابط النظام (مثل https://calcshutter.radma.co) ثم احفظ.' });
        }
        for (const a of alerts.list(db).filter((x) => x.alerting)) {
            warnings.push({ level: 'danger', text: `عطل قائم: ${a.label} — فشل ${a.fail_count} مرات، آخرها ${a.last_failed_at} UTC: ${a.last_error}` });
        }
        const offsiteWarning = offsite.warning(db);
        if (offsiteWarning) warnings.push(offsiteWarning);
        const twoStepManager = db.prepare("SELECT 1 FROM staff_users WHERE role = 'manager' AND active = 1 AND totp_secret IS NOT NULL").get();
        if (String(process.env.ADMIN_TOKEN_LOGIN || '').toLowerCase() === 'off' && !twoStepManager) {
            warnings.push({ level: 'danger', text: 'ADMIN_TOKEN_LOGIN=off لم يُطبَّق: لا يوجد حساب «مدير» مفعّل بالتحقق بخطوتين بعد. أنشئ حساب مدير وفعّل له التحقق أولاً، وإلا لن يستطيع أحد الدخول.' });
        } else if (!twoStepManager) {
            warnings.push({ level: 'warning', text: 'الدخول بكلمة مرور الإدارة العامة (ADMIN_TOKEN) بلا تحقق بخطوتين. أنشئ لنفسك حساب «مدير» من «المستخدمون والصلاحيات» (يُطلب منه رمز من تطبيق على الجوال)، ثم اجعل ADMIN_TOKEN للطوارئ فقط.' });
        }
        if (String(process.env.ADMIN_TOKEN || '').length < 20) {
            warnings.push({ level: 'warning', text: 'كلمة مرور المدير العام (ADMIN_TOKEN) قصيرة — اجعلها 20 حرفاً على الأقل (حروف وأرقام عشوائية) ثم أعد النشر.' });
        }
        if (allowPrivate()) {
            warnings.push({ level: 'danger', text: 'WEBHOOK_ALLOW_PRIVATE_TARGETS=1 مفعّل: الـ Webhooks تستطيع الوصول إلى عناوين الخادم الداخلية. هذا للتجربة فقط — احذفه من متغيرات البيئة.' });
        }
        if (process.env.MAZBOT_ALLOW_UNSIGNED === '1') {
            warnings.push({ level: 'danger', text: 'MAZBOT_ALLOW_UNSIGNED=1 مفعّل: النظام يقبل رسائل MazBot دون توقيع HMAC. احذفه في الإنتاج.' });
        } else if ((process.env.MAZBOT_WEBHOOK_SECRET || '').length >= 16 && !process.env.MAZBOT_SIGNING_SECRET) {
            warnings.push({ level: 'danger', text: 'MAZBOT_SIGNING_SECRET غير مضبوط: رسائل MazBot ستُرفض حتى يتم تفعيل توقيع HMAC.' });
        }
        const internalKey = String(process.env.INTERNAL_API_KEY || '').trim();
        const internalSecret = String(process.env.INTERNAL_API_HMAC_SECRET || '').trim();
        if (internalKey && internalKey === String(process.env.ADMIN_TOKEN || '').trim()) {
            warnings.push({ level: 'danger', text: 'INTERNAL_API_KEY يساوي ADMIN_TOKEN — المسار الداخلي لبانوراما موقوف. اجعل لكل منهما قيمة مختلفة.' });
        } else if (Boolean(internalKey) !== Boolean(internalSecret)) {
            warnings.push({ level: 'warning', text: 'المسار الداخلي لبانوراما يحتاج INTERNAL_API_KEY وINTERNAL_API_HMAC_SECRET معاً — أحدهما فقط مضبوط، فالمسار موقوف.' });
        }
        if (process.env.TRUST_PROXY !== undefined) {
            warnings.push({ level: 'warning', text: 'المتغير TRUST_PROXY لم يعد يُستخدم (كان يثق بأي وكيل). احذفه، واستخدم TRUSTED_PROXIES بعناوين صريحة.' });
        }
        res.json({ version: APP_VERSION, warnings, proxies: { trusted: proxyConf.list || [], seen: trustedProxies.peers() } });
    });

    admin.put('/settings', (req, res) => {
        if (req.body.tax_mode !== undefined && !['accounting', 'industrial'].includes(req.body.tax_mode)) {
            throw httpError(400, 'وضع الضريبة غير صالح');
        }
        const patch = staff.allowedSettings(req.user, req.body || {});
        if (!Object.keys(patch).length) throw httpError(403, 'ليست لديك صلاحية لتعديل هذه الإعدادات');
        const settings = saveSettings(db, patch);
        webhooks.emit(db, 'settings.updated', settings);
        res.json(settingsForUser(settings, req.user));
    });

    admin.get('/products', (req, res) => {
        const settings = getSettings(db);
        const where = req.query.category ? 'WHERE category = ?' : '';
        const args = req.query.category ? [req.query.category] : [];
        const rows = db.prepare(`SELECT * FROM products ${where} ORDER BY category, name, type`).all(...args);
        res.json(rows.map((p) => productForUser(p, settings, req.user)));
    });

    admin.post('/products', (req, res) => {
        rejectProductCostFields(req.user, req.body || {});
        const p = parseProduct(req.body || {});
        const cols = Object.keys(p);
        const info = db.prepare(`INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
            .run(...cols.map((c) => p[c]));
        const product = productForUser(getProduct(info.lastInsertRowid), getSettings(db), req.user);
        webhooks.emit(db, 'product.created', product);
        res.status(201).json(product);
    });

    admin.put('/products/:id', (req, res) => {
        const before = getProduct(req.params.id);
        if (!before) throw httpError(404, 'المنتج غير موجود');
        rejectProductCostFields(req.user, req.body || {});
        const p = parseProduct(req.body || {}, true);
        const cols = Object.keys(p);
        if (cols.length) {
            db.prepare(`UPDATE products SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now')
                        WHERE id = ?`).run(...cols.map((c) => p[c]), before.id);
        }
        const logChange = db.prepare(`INSERT INTO price_history (product_id, field, old_value, new_value, source)
                                      VALUES (?, ?, ?, ?, 'manual')`);
        for (const f of ['purchase_price', 'sell_price', 'profit_percent']) {
            if (f in p && p[f] !== before[f]) logChange.run(before.id, f, before[f], p[f]);
        }
        const product = productForUser(getProduct(before.id), getSettings(db), req.user);
        webhooks.emit(db, 'product.updated', product);
        res.json(product);
    });

    admin.delete('/products/:id', (req, res) => {
        const product = getProduct(req.params.id);
        if (!product) throw httpError(404, 'المنتج غير موجود');
        db.prepare('DELETE FROM products WHERE id = ?').run(product.id);
        webhooks.emit(db, 'product.deleted', { id: product.id, name: product.name, type: product.type });
        res.status(204).end();
    });

    admin.get('/products/:id/history', (req, res) => {
        const changes = db.prepare('SELECT * FROM price_history WHERE product_id = ? ORDER BY id DESC').all(Number(req.params.id));
        if (!canSeeProductCosts(req.user)) {
            return res.json({
                changes: changes.filter((c) => !['purchase_price', 'profit_percent'].includes(c.field)),
                purchases: []
            });
        }
        res.json({
            changes,
            purchases: db.prepare('SELECT * FROM purchases WHERE product_id = ? ORDER BY purchased_at DESC, id DESC').all(Number(req.params.id))
        });
    });

    admin.get('/purchases', (req, res) => {
        res.json(db.prepare(`SELECT pu.*, p.name AS product_name, p.type AS product_type, p.category, p.unit
                             FROM purchases pu JOIN products p ON p.id = pu.product_id
                             ORDER BY pu.purchased_at DESC, pu.id DESC LIMIT 500`).all());
    });

    /* Record a purchase invoice line. By default the product's purchase
       price becomes this latest landed cost per unit (in OMR). */
    admin.post('/purchases', (req, res) => {
        const b = req.body || {};
        const product = getProduct(b.product_id);
        if (!product) throw httpError(400, 'المنتج غير موجود');
        const unitPrice = Number(b.unit_price);
        const quantity = b.quantity === undefined || b.quantity === '' ? 1 : Number(b.quantity);
        const rate = b.exchange_rate === undefined || b.exchange_rate === '' ? 1 : Number(b.exchange_rate);
        const extra = b.extra_cost === undefined || b.extra_cost === '' ? 0 : Number(b.extra_cost);
        for (const [k, v] of Object.entries({ unit_price: unitPrice, quantity, exchange_rate: rate, extra_cost: extra })) {
            if (!Number.isFinite(v) || v < 0) throw httpError(400, `قيمة غير صالحة للحقل ${k}`);
        }
        const unitCostOmr = Math.round((unitPrice * rate + extra) * 1000) / 1000;
        const purchasedAt = /^\d{4}-\d{2}-\d{2}$/.test(b.purchased_at || '') ? b.purchased_at : new Date().toISOString().slice(0, 10);

        const info = db.prepare(`INSERT INTO purchases (product_id, supplier, quantity, unit_price, currency,
                                 exchange_rate, extra_cost, unit_cost_omr, purchased_at, notes)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(product.id, b.supplier || null, quantity, unitPrice, String(b.currency || 'OMR').toUpperCase().slice(0, 3),
                rate, extra, unitCostOmr, purchasedAt, b.notes || null);

        // The product's price follows the newest purchase: an older invoice entered late is recorded, not applied
        // A cost line of a cancelled supplier bill (voided) is history, never the newest cost (Codex #289)
        const newer = db.prepare('SELECT MAX(purchased_at) AS d FROM purchases WHERE product_id = ? AND id != ? AND purchased_at > ? AND IFNULL(voided, 0) = 0')
            .get(product.id, info.lastInsertRowid, purchasedAt).d;
        if (b.update_product !== false && product.pricing_mode === 'manual' && unitCostOmr !== product.purchase_price && !newer) {
            db.prepare(`UPDATE products SET purchase_price = ?, updated_at = datetime('now') WHERE id = ?`).run(unitCostOmr, product.id);
            db.prepare(`INSERT INTO price_history (product_id, field, old_value, new_value, source)
                        VALUES (?, 'purchase_price', ?, ?, 'purchase')`).run(product.id, product.purchase_price, unitCostOmr);
        }
        const purchase = db.prepare('SELECT * FROM purchases WHERE id = ?').get(info.lastInsertRowid);
        const updated = withPrices(getProduct(product.id), getSettings(db));
        webhooks.emit(db, 'purchase.created', { purchase, product: updated });
        res.status(201).json({ purchase, product: updated, ...(newer ? { price_kept: true, newer_purchase_on: newer } : {}) });
    });

    /* ---- 3.85.0 — suppliers, purchase orders, receipts, supplier bills and payments (src/purchasing.js).
       The «purchases» section; approving an order, posting a bill, paying, cancelling: managers. ---- */
    const buyer = (req) => ({ id: req.user.id ?? null, name: staffName(req), manager: req.user.role === 'manager' });
    const buyAudit = (req, action, details) => audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action, method: req.method, path: req.path, details });
    admin.get('/suppliers', (req, res) => res.json({ ...purchasing.suppliers(db, { q: String(req.query.q || ''), active: String(req.query.active || ''), page: req.query.page, size: req.query.size, sort: String(req.query.sort || ''), dir: String(req.query.dir || '') }),
        methods: purchasing.METHODS, allocation: purchasing.ALLOCATION }));
    admin.post('/suppliers', (req, res) => res.status(201).json(purchasing.createSupplier(db, req.body || {}, buyer(req))));
    admin.get('/suppliers/legacy-names', (req, res) => res.json({ names: purchasing.legacyNames(db) }));
    admin.post('/suppliers/legacy-names/link', (req, res) => {
        if (req.user.role !== 'manager') throw httpError(403, 'للمديرين');
        const r = purchasing.linkLegacyNames(db, buyer(req));
        buyAudit(req, 'ربط أسماء الموردين السابقة', r);
        res.json(r);
    });
    admin.get('/suppliers/:id(\\d+)', (req, res) => res.json({ supplier: purchasing.supplier(db, req.params.id), orders: purchasing.orders(db, { supplier_id: req.params.id }).slice(0, 20),
        bills: purchasing.bills(db, { supplier_id: req.params.id, size: 50 }).bills }));
    admin.patch('/suppliers/:id(\\d+)', (req, res) => res.json(purchasing.updateSupplier(db, req.params.id, req.body || {})));
    admin.get('/suppliers/:id(\\d+)/statement', (req, res) => res.json(purchasing.statement(db, req.params.id, { from: String(req.query.from || ''), to: String(req.query.to || '') })));
    admin.get('/purchase-orders', (req, res) => res.json({ orders: purchasing.orders(db, { supplier_id: req.query.supplier_id, status: String(req.query.status || '') }), states: purchasing.PO_STATES }));
    admin.post('/purchase-orders', (req, res) => res.status(201).json(purchasing.createOrder(db, req.body || {}, buyer(req))));
    admin.get('/purchase-orders/:id(\\d+)', (req, res) => res.json(purchasing.order(db, req.params.id)));
    admin.post('/purchase-orders/:id(\\d+)/approve', (req, res) => { const o = purchasing.approveOrder(db, req.params.id, buyer(req)); buyAudit(req, 'اعتماد أمر شراء', { order: o.number }); res.json(o); });
    admin.post('/purchase-orders/:id(\\d+)/cancel', (req, res) => res.json(purchasing.cancelOrder(db, req.params.id, (req.body || {}).reason, buyer(req))));
    admin.post('/goods-receipts', (req, res) => { const r = purchasing.receive(db, req.body || {}, buyer(req)); res.status(r.replayed ? 200 : 201).json(r); });
    admin.post('/goods-receipts/:id(\\d+)/cancel', (req, res) => res.json(purchasing.cancelReceipt(db, req.params.id, (req.body || {}).reason, buyer(req))));
    admin.get('/supplier-bills', (req, res) => res.json({ ...purchasing.bills(db, { q: String(req.query.q || ''), status: String(req.query.status || ''), supplier_id: req.query.supplier_id, open: req.query.open === '1',
        overdue: req.query.overdue === '1', page: req.query.page, size: req.query.size, sort: String(req.query.sort || ''), dir: String(req.query.dir || '') }), states: purchasing.BILL_STATES, allocation: purchasing.ALLOCATION, methods: purchasing.METHODS }));
    admin.post('/supplier-bills', (req, res) => { const b = purchasing.createBill(db, req.body || {}, buyer(req)); res.status(b.replayed ? 200 : 201).json(b); });
    admin.get('/supplier-bills/:id(\\d+)', (req, res) => res.json(purchasing.bill(db, req.params.id)));
    admin.post('/supplier-bills/:id(\\d+)/post', (req, res) => {
        const b = purchasing.postBill(db, req.params.id, req.body || {}, buyer(req));
        if (!b.replayed) {
            buyAudit(req, 'ترحيل فاتورة مورد', { bill: b.number, total: b.total, exception: b.exception_reason || null });
            // Each cost line: the same event as a purchase-price line entered by hand
            for (const c of b.costs) webhooks.emit(db, 'purchase.created', { purchase: db.prepare('SELECT * FROM purchases WHERE id = ?').get(c.purchase_id), product: withPrices(getProduct(c.product_id), getSettings(db)) });
        }
        res.json(b);
    });
    admin.post('/supplier-bills/:id(\\d+)/cancel', (req, res) => { const b = purchasing.cancelBill(db, req.params.id, (req.body || {}).reason, buyer(req)); buyAudit(req, 'إلغاء فاتورة مورد', { bill: b.number }); res.json(b); });
    admin.post('/supplier-payments', (req, res) => {
        const p = purchasing.pay(db, req.body || {}, buyer(req));
        if (!p.replayed) buyAudit(req, 'دفعة لمورد', { payment: p.number, amount: p.amount });
        res.status(p.replayed ? 200 : 201).json(p);
    });
    admin.post('/supplier-payments/:id(\\d+)/reverse', (req, res) => { const p = purchasing.reversePayment(db, req.params.id, (req.body || {}).reason, buyer(req)); buyAudit(req, 'عكس دفعة مورد', { payment: p.number }); res.json(p); });

    /* ---- 3.86.0 — inventory and warehouses (src/inventory.js). The «inventory» section; the balances also
       for the work orders (the sales officer issues from them); setting items up, reversing, stocktakes: managers ---- */
    const stockActor = (req) => ({ id: req.user.id ?? null, name: staffName(req), manager: req.user.role === 'manager' });
    const stockAudit = (req, action, details) => audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action, method: req.method, path: req.path, details });
    /* ---- 3.88.0 — project profitability and the ERP summary (src/profitability.js), managers only ---- */
    admin.get('/profitability', (req, res) => {
        const q = { from: String(req.query.from || ''), to: String(req.query.to || ''), q: String(req.query.q || '').trim() };
        const r = profitability.report(db, q);
        if (req.query.format === 'csv') {
            const cols = [['number', 'الفاتورة'], ['issue_date', 'التاريخ'], ['customer_name', 'العميل'], ['revenue', 'الإيراد قبل الضريبة'], ['materials', 'المواد'],
                ['basis_label', 'أساس المواد'], ['commissions', 'العمولات'], ['profit', 'الربح الإجمالي'], ['margin', 'الهامش %'], ['missing_text', 'تكلفة غير معروفة']];
            res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="profitability.csv"');
            return res.send(require('./csv').toCsv(cols, r.rows.map((x) => ({ ...x, margin: x.margin ?? '', missing_text: x.missing.join('، ') }))));
        }
        res.json({ ...r, summary: profitability.summary(db, q) });
    });
    admin.get('/profitability/:id(\\d+)', (req, res) => res.json(profitability.project(db, req.params.id)));

    admin.get('/stock/materials-settings', (req, res) => res.json(materials.settings(db)));
    admin.put('/stock/materials-settings', (req, res) => { const st = materials.saveSettings(db, req.body || {}, stockActor(req)); stockAudit(req, 'إعدادات قائمة المواد', st); res.json(st); });
    admin.get('/stock/options', (req, res) => { officeOnly(req); res.json(inventory.options(db)); });
    admin.get('/stock/balances', (req, res) => {
        officeOnly(req);
        res.json({ ...inventory.balances(db, { warehouse_id: req.query.warehouse_id, q: String(req.query.q || ''), low: req.query.low === '1', product_id: req.query.product_id }), warehouses: inventory.warehouses(db) });
    });
    admin.get('/stock/items', (req, res) => res.json({
        items: db.prepare("SELECT id FROM products ORDER BY CASE category WHEN 'slat' THEN 0 WHEN 'accessory' THEN 1 ELSE 2 END, name, type").all().map((p) => inventory.item(db, p.id)),
        warehouses: inventory.warehouses(db), defaults: inventory.DEFAULT_LENGTHS
    }));
    admin.put('/stock/items/:id(\\d+)', (req, res) => { const it = inventory.saveItem(db, req.params.id, req.body || {}, stockActor(req)); stockAudit(req, 'إعداد صنف مخزون', { product_id: it.product.id, tracked: it.tracked, by_length: it.by_length }); res.json(it); });
    admin.get('/stock/items/:id(\\d+)/moves', (req, res) => res.json({ item: inventory.item(db, req.params.id), moves: inventory.itemMoves(db, req.params.id, { warehouse_id: req.query.warehouse_id }) }));
    admin.get('/stock/docs', (req, res) => res.json({ docs: inventory.docs(db, { kind: String(req.query.kind || ''), warehouse_id: req.query.warehouse_id }), kinds: inventory.DOCS }));
    admin.get('/stock/docs/:id(\\d+)', (req, res) => res.json(inventory.getDoc(db, req.params.id)));
    admin.post('/stock/docs/:id(\\d+)/reverse', (req, res) => { const d = inventory.reverse(db, req.params.id, (req.body || {}).reason, stockActor(req)); stockAudit(req, 'عكس مستند مخزون', { doc: d.number }); res.json(d); });
    admin.post('/stock/issue', (req, res) => { const d = inventory.issue(db, req.body || {}, stockActor(req)); res.status(d.replayed ? 200 : 201).json(d); });
    admin.post('/stock/transfer', (req, res) => { const d = inventory.transfer(db, req.body || {}, stockActor(req)); res.status(d.replayed ? 200 : 201).json(d); });
    admin.get('/stock/reservations', (req, res) => res.json({ reservations: inventory.reservations(db, { status: String(req.query.status ?? 'open') }) }));
    admin.post('/stock/reservations', (req, res) => res.status(201).json(inventory.reserve(db, req.body || {}, stockActor(req))));
    admin.post('/stock/reservations/:id(\\d+)/cancel', (req, res) => res.json(inventory.cancelReservation(db, req.params.id)));
    admin.get('/stock/stocktakes', (req, res) => res.json({ stocktakes: inventory.stocktakes(db) }));
    admin.post('/stock/stocktakes', (req, res) => res.status(201).json(inventory.openStocktake(db, req.body || {}, stockActor(req))));
    admin.get('/stock/stocktakes/:id(\\d+)', (req, res) => res.json(inventory.stocktake(db, req.params.id)));
    admin.post('/stock/stocktakes/:id(\\d+)/count', (req, res) => res.json(inventory.count(db, req.params.id, req.body || {}, stockActor(req))));
    admin.post('/stock/stocktakes/:id(\\d+)/approve', (req, res) => { const s = inventory.approveStocktake(db, req.params.id, stockActor(req)); stockAudit(req, 'اعتماد جرد', { stocktake: s.number, differences: s.differences }); res.json(s); });
    admin.post('/stock/stocktakes/:id(\\d+)/cancel', (req, res) => res.json(inventory.cancelStocktake(db, req.params.id, stockActor(req))));
    admin.get('/stock/returns', (req, res) => res.json({ returns: inventory.pendingReturns(db) }));
    admin.post('/stock/returns', (req, res) => { const d = inventory.receiveReturn(db, req.body || {}, stockActor(req)); stockAudit(req, 'فحص مرتجع عميل', { doc: d && d.number }); res.status(201).json(d); });

    admin.delete('/purchases/:id', (req, res) => {
        db.prepare('DELETE FROM purchases WHERE id = ?').run(Number(req.params.id));
        res.status(204).end();
    });

    admin.get('/quotes', (req, res) => {
        const where = [];
        const args = [];
        // «ملغى» is not a status: the quote keeps its own; a status filter shows the quotes still in force
        if (req.query.status === 'cancelled') where.push('cancelled_at IS NOT NULL');
        else if (req.query.status) { where.push('status = ? AND cancelled_at IS NULL'); args.push(String(req.query.status)); }
        // Search by the customer's name or mobile (with or without 968), or the quote number
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q) {
            const like = `%${q.replace(/[%_]/g, '')}%`;
            const digits = q.replace(/\D/g, '');
            where.push(`(IFNULL(customer_name, '') LIKE ? OR ref LIKE ?${digits.length >= 3 ? ' OR customer_phone LIKE ?' : ''})`);
            args.push(like, like, ...(digits.length >= 3 ? [`%${digits}%`] : []));
        }
        const rows = db.prepare(`SELECT * FROM quotes ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`).all(...args)
            .filter((r) => staff.seesQuote(db, req.user, r));
        const today = leads.localToday();
        res.json(rows.map((r) => {
            const { access_key, ...q } = parseQuote(r);
            const inv = invoices.activeForQuote(db, q.id);
            return {
                ...q, customer_url: access_key ? quotePage.path(r) : null,
                expired: Boolean(q.valid_until && q.valid_until < today && ['new', 'contacted'].includes(q.status)),
                invoice: inv ? { id: inv.id, number: inv.number } : null
            };
        }));
    });

    /* «وافق العميل»: the quotes customers accepted from their page — waiting for the invoice, and the last
       30 days' already invoiced (with who issued it); only the customers this account may see */
    /* Who may cancel a quote: its maker (by account when the quote records it, 3.70.0 on; older quotes by name) or a manager */
    const mayCancelQuote = (req, details) => {
        const d = details || {};
        const own = !req.user.owner && (d.created_by_id != null
            ? d.created_by_id === req.user.id
            : Boolean(d.created_by) && d.created_by === req.user.display_name);
        return req.user.role === 'manager' || own;
    };
    admin.get('/quotes/accepted', (req, res) => {
        quotePage.ensureColumns(db);
        const rows = db.prepare(`SELECT * FROM quotes WHERE accepted_via = 'customer_page' AND accepted_at >= datetime('now', '-30 days') AND cancelled_at IS NULL
                                 ORDER BY accepted_at DESC LIMIT 100`).all().filter((r) => staff.seesQuote(db, req.user, r));
        res.json(rows.map((r) => {
            const inv = invoices.activeForQuote(db, r.id);
            const issued = inv ? db.prepare('SELECT number, created_by, created_at FROM invoices WHERE id = ?').get(inv.id) : null;
            return {
                id: r.id, ref: r.ref, customer_name: r.customer_name, customer_phone: r.customer_phone, total: r.total,
                status: r.status, accepted_at: r.accepted_at, valid_until: r.valid_until,
                invoice: issued ? { id: inv.id, number: issued.number, by: issued.created_by, at: issued.created_at } : null,
                // «إلغاء» on the accepted list (3.89.0): the same rule as the quote's own button — not once it has an invoice
                can_cancel: !inv && staff.can(req.user, 'quotes') && mayCancelQuote(req, r.details_json ? JSON.parse(r.details_json) : {})
            };
        }));
    });

    /* A quote the signed-in user may see (the customer scope applies to quotes too); 404 otherwise,
       so the answer is the same whether the quote exists or belongs to someone else */
    const quoteFor = (req, id) => {
        const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(Number(id));
        if (!row || !staff.seesQuote(db, req.user, row)) throw httpError(404, 'العرض غير موجود');
        return row;
    };
    const notCancelled = (row) => {
        if (row.cancelled_at) throw httpError(400, `هذا العرض ملغى (${row.cancelled_by || '—'}) — أنشئ عرضاً جديداً`);
        return row;
    };

    /* Cancel a quote: the employee who made it, or a manager. Not once it has an invoice (cancel the
       invoice first). The quote stays in the list as «ملغى» with who, when and why; the customer's page
       says it is no longer available; it leaves the statistics, reminders and «تتبع». */
    admin.post('/quotes/:id/cancel', (req, res) => {
        const row = notCancelled(quoteFor(req, req.params.id));
        const quote = parseQuote(row);
        const who = staffName(req);
        // Its maker: by account when the quote records it (3.70.0 on); older quotes only have the name
        if (!mayCancelQuote(req, quote.details)) throw httpError(403, 'يلغي العرض من أنشأه أو المدير فقط');
        if (invoices.activeForQuote(db, row.id)) throw httpError(400, 'لهذا العرض فاتورة — ألغِ الفاتورة أولاً من «الفواتير»');
        const reason = String((req.body || {}).reason || '').trim().slice(0, 300);
        if (reason.length < 3) throw httpError(400, 'اكتب سبب الإلغاء');
        db.prepare("UPDATE quotes SET cancelled_at = datetime('now'), cancelled_by = ?, cancel_reason = ? WHERE id = ? AND cancelled_at IS NULL")
            .run(who || 'المدير العام', reason, row.id);
        const { access_key, ...out } = parseQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(row.id));
        webhooks.emit(db, 'quote.cancelled', out);
        res.json(out);
    });

    admin.patch('/quotes/:id', (req, res) => {
        notCancelled(quoteFor(req, req.params.id));
        const b = req.body || {};
        if (b.status === undefined && b.valid_until === undefined) throw httpError(400, 'لا يوجد ما يُحفظ');
        if (b.status !== undefined && !QUOTE_STATUSES.includes(b.status)) throw httpError(400, 'الحالة غير صالحة');
        if (b.valid_until !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(String(b.valid_until)) && !Number.isNaN(Date.parse(b.valid_until + 'T00:00:00Z')))) {
            throw httpError(400, 'تاريخ الصلاحية غير صالح');
        }
        if (b.valid_until !== undefined) db.prepare('UPDATE quotes SET valid_until = ? WHERE id = ?').run(String(b.valid_until), Number(req.params.id));
        if (b.status === undefined) {
            const { access_key, ...quote } = parseQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(Number(req.params.id)));
            return res.json(quote);
        }
        const info = db.prepare('UPDATE quotes SET status = ? WHERE id = ?').run(b.status, Number(req.params.id));
        if (!info.changes) throw httpError(404, 'العرض غير موجود');
        const { access_key, ...quote } = parseQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(Number(req.params.id)));
        webhooks.emit(db, 'quote.status_changed', quote);
        res.json(quote);
    });

    /* ---- Quotes made by an employee (catalog or free lines, discounts within their limit) ---- */

    // Costs are shown only to whoever may see purchase prices (managers and the «أسعار الشراء» section)
    const seesCost = (user) => user.role === 'manager' || staff.can(user, 'purchases');
    // «أقل هامش ربح» (3.73.0): a discount that leaves less than the minimum margin (or a loss) is refused, for
    // everyone. Whoever may not see purchase prices is not told the cost (nor the lowest price, which shows it).
    const marginMessage = (user, m) => (seesCost(user)
        ? `السعر بعد الخصم يحقق هامش ربح ${m.margin}% — أقل من الحد الأدنى ${m.min}%. أقل إجمالي مسموح: ${m.min_total.toFixed(3)} شامل الضريبة (${m.min_subtotal.toFixed(3)} قبل الضريبة)`
        : `الخصم ينزل السعر تحت الحد الأدنى للربح (${m.min}%) — قلّل الخصم أو اطلب من المدير`);
    // Recorded costs only (the installation cost typed in the preview is not saved, so it does not count here)
    const marginFor = (b, priced, settings) => (priced.pricing.staff_discount > 0.005
        ? costs.marginCheck(costs.quoteCost(db, { ...b, extra_cost: 0, items: (Array.isArray(b.items) ? b.items : []).map((l) => (l && !l.calc && !l.product_id && l.cost_product_id ? { ...l, product_id: l.cost_product_id } : l)) }, priced, settings).total_cost, priced.subtotal, priced.vat_percent, settings) : null);
    const checkMargin = (req, b, priced, settings) => {
        const m = marginFor(b, priced, settings);
        if (m) throw httpError(400, marginMessage(req.user, m));
    };
    const hideCost = (rows, user) => (seesCost(user) ? rows : rows.map(({ cost, ...r }) => r));
    admin.get('/quotes/catalog', (req, res) => {
        const settings = getSettings(db);
        res.json({
            products: db.prepare("SELECT * FROM products WHERE active = 1 ORDER BY category, name").all()
                .map((p) => { const w = withPrices(p, settings); return { id: w.id, category: w.category, name: w.name, type: w.type, unit: w.unit, unit_price: w.unit_price }; }),
            units: staffquotes.UNITS, vat_percent: settings.vat_percent, validity_days: settings.quote_validity_days,
            discount_limit: staffquotes.limitFor(req.user, settings),
            promotion: promotions.publicInfo(settings),
            sees_cost: seesCost(req.user),
            // The customer calculators, so the employee prices gates and motors exactly as the customer would
            locations: doors.locations(db),
            calculators: {
                rolling_shutter: doors.publicCatalog(db),
                overhead: (({ gate_types, motors: m }) => ({ gate_types, motors: m }))(overhead.publicOverhead(db)),
                motors: { sections: motors.publicMotors(db).sections }
            }
        });
    });
    // Live totals while the employee builds the quote (nothing is saved)
    admin.post('/quotes/preview', (req, res) => {
        const settings = getSettings(db);
        const priced = staffquotes.price(db, req.body || {}, settings);
        const limit = staffquotes.limitFor(req.user, settings);
        const margin = marginFor(req.body || {}, priced, settings);
        res.json({
            ...priced, discount_limit: limit, over_limit: limit !== null && priced.pricing.discount_percent > limit + 0.005,
            below_margin: margin ? { message: marginMessage(req.user, margin), min: margin.min,
                ...(seesCost(req.user) ? { margin: margin.margin, min_total: margin.min_total } : {}) } : null,
            // May this user put free lines in a quote (the builder warns before saving)
            free_lines_allowed: settings.staff_free_lines !== false || limit === null,
            // Cost and profit: only for whoever may see purchase prices
            ...(seesCost(req.user) ? { cost: costs.quoteCost(db, req.body || {}, priced, settings) } : {})
        });
    });
    const staffQuoteCustomer = (req, b) => {
        if (b.customer_id) {
            const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(b.customer_id));
            if (!c || !staff.seesCustomer(db, req.user, c)) throw httpError(404, 'العميل غير موجود');
            return { name: c.name || clip(b.customer_name, 120), phone: c.phone, city: c.city };
        }
        const phone = customers.normalizePhone(b.customer_phone);
        const name = clip(b.customer_name, 120);
        if (phone.length < 8) throw httpError(400, 'اكتب رقم جوال العميل');
        // A limited employee may type a phone instead of selecting a customer
        // record. Apply the same customer scope here so this shortcut cannot
        // create activity for another employee's customer.
        if (!staff.seesCustomer(db, req.user, { phone })) throw httpError(404, 'العميل غير موجود');
        if (!name) throw httpError(400, 'اكتب اسم العميل');
        return { name, phone, city: clip(b.customer_city, 80) || null };
    };
    admin.post('/quotes', (req, res) => {
        const b = req.body || {};
        const settings = getSettings(db);
        const customer = staffQuoteCustomer(req, b);
        if (!customer.name) throw httpError(400, 'اكتب اسم العميل');
        const priced = staffquotes.price(db, b, settings);
        staffquotes.checkLimit(req.user, settings, priced.pricing.discount_percent);
        checkMargin(req, b, priced, settings);
        staffquotes.checkFreeLines(req.user, settings, b);
        const region = b.region_id ? doors.getRegion(db, b.region_id) : null;
        const quote = saveQuote(db, {
            customer_name: customer.name, customer_phone: customer.phone, customer_city: customer.city || (region ? region.name : null), notes: b.notes, source: 'staff',
            priced, details: staffDetails(req, priced, region), lead_key: leads.phoneKey(customer.phone),
            validity_days: b.validity_days
        });
        costs.saveFreeCosts(db, quote.id, staffquotes.freeCosts(b), staffName(req));
        const { access_key, ...q } = parseQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quote.id));
        res.status(201).json(q);
    });
    // What an employee quote keeps: who, the discounts, the wilayah and each gate / kit (to edit it later)
    const staffDetails = (req, priced, region) => ({
        // created_by_id: the account, stable if the name changes or two share it (who may cancel it)
        staff_quote: true, created_by: staffName(req), created_by_id: req.user.id || null, ...priced.pricing,
        ...(region ? { region_id: region.id, region: region.name } : {}),
        ...(priced.groups.length ? { calc_groups: priced.groups } : {})
    });

    /* The costs typed with a quote's free lines (3.89.0): for the builder reopening or copying it — never on the
       quote itself (its page, PDF and «quote.created» event carry no cost) */
    admin.get('/quotes/:id(\\d+)/free-costs', (req, res) => { const q = quoteFor(req, req.params.id); res.json({ costs: costs.freeCostsOf(db, q.id) }); });

    /* Change the lines of an employee's quote (before it is invoiced) */
    admin.put('/quotes/:id', (req, res) => {
        const row = parseQuote(notCancelled(quoteFor(req, req.params.id)));
        if (!(row.details && row.details.staff_quote)) throw httpError(400, 'هذا العرض من حاسبة العملاء أو المساعد — لا تُعدَّل بنوده (أنشئ عرضاً جديداً)');
        if (!['new', 'contacted'].includes(row.status)) throw httpError(400, 'لا تُعدَّل بنود عرض مقبول أو مرفوض أو مكتمل');
        if (invoices.activeForQuote(db, row.id)) throw httpError(400, 'لهذا العرض فاتورة — ألغها أولاً لتعديل البنود');
        const b = req.body || {};
        const settings = getSettings(db);
        const priced = staffquotes.price(db, b, settings);
        staffquotes.checkFreeLines(req.user, settings, b);
        staffquotes.checkLimit(req.user, settings, priced.pricing.discount_percent);
        checkMargin(req, b, priced, settings);
        const region = b.region_id ? doors.getRegion(db, b.region_id) : null;
        const { calc_groups, region_id, region: oldRegion, free_lines: oldFree, ...kept } = row.details;
        const details = { ...kept, ...staffDetails(req, priced, region), created_by: row.details.created_by, created_by_id: row.details.created_by_id ?? null, quote_discount: priced.pricing.quote_discount, edited_by: staffName(req) };
        db.prepare(`UPDATE quotes SET items_json = ?, details_json = ?, subtotal = ?, vat_percent = ?, vat = ?, total = ?, notes = ? WHERE id = ?`)
            .run(JSON.stringify(priced.items), JSON.stringify(details), priced.subtotal, priced.vat_percent, priced.vat, priced.total,
                b.notes !== undefined ? (clip(b.notes, 1000) || null) : row.notes, row.id);
        costs.saveFreeCosts(db, row.id, staffquotes.freeCosts(b), staffName(req));
        const { access_key, ...q } = parseQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(row.id));
        res.json(q);
    });

    /* ---- Invoices and payments ---- */

    // The customer scope applies to invoices as it does to quotes (by the customer's phone)
    const invoiceFor = (req, id) => {
        const inv = invoices.get(db, id);
        if (!inv || !staff.seesQuote(db, req.user, inv)) throw httpError(404, 'الفاتورة غير موجودة');
        return inv;
    };
    admin.post('/quotes/:id/invoice', (req, res) => {
        const quote = parseQuote(notCancelled(quoteFor(req, req.params.id)));
        // A lower final amount is a discount too: the employee's limit counts from the price before any discount
        let b = req.body || {};
        // «الإجمالي النهائي شامل الضريبة»: the same as its amount before VAT, for the limit and the invoice
        if (b.final_total !== undefined && b.final_total !== null && b.final_total !== '') {
            if (b.final_subtotal !== undefined && b.final_subtotal !== null && b.final_subtotal !== '') throw httpError(400, 'اكتب المبلغ النهائي قبل الضريبة أو الإجمالي شامل الضريبة — لا الاثنين');
            const { final_total: total, ...rest } = b;
            b = { ...rest, final_subtotal: invoices.subtotalForTotal(total, quote.vat_percent) };
        }
        if (b.final_subtotal !== undefined && b.final_subtotal !== null && b.final_subtotal !== '') {
            // Measured from the price after the customer promotion: the promotion is not the employee's discount
            const base = staffquotes.limitBase(quote);
            const final = Number(b.final_subtotal);
            if (base > 0 && Number.isFinite(final) && final < base) {
                staffquotes.checkLimit(req.user, getSettings(db), Math.round(((base - final) / base) * 10000) / 100);
            }
            // A lower final amount must still keep the minimum margin over the quote's known cost
            if (Number.isFinite(final) && final < quote.subtotal - 0.0005) {
                const settings = getSettings(db);
                const m = costs.marginCheck(costs.recordCost(db, quote, settings).cost, final, quote.vat_percent, settings);
                if (m) throw httpError(400, marginMessage(req.user, m));
            }
        }
        const inv = invoices.createFromQuote(db, quote, b, staffName(req));
        webhooks.emit(db, 'invoice.created', invoicePublic(inv));
        if (inv.payments.length) webhooks.emit(db, 'payment.created', { invoice: inv.number, payment: inv.payments[0] });
        res.status(201).json(invoicePublic(inv));
    });
    /* 3.84.0 — ageing of receivables (all customers this account may see) */
    admin.get('/invoices/aging', (req, res) => res.json(sales.aging(db, { visible: (inv) => staff.seesQuote(db, req.user, inv) })));
    admin.get('/invoices', (req, res, next) => {
        if (!req.query.page) return next();
        // The list template: server pages, sort, filters and the totals of everything filtered
        const r = sales.listPage(db, {
            q: String(req.query.q || '').trim(), state: String(req.query.state || ''), from: String(req.query.from || ''), to: String(req.query.to || ''),
            overdue: req.query.overdue === '1', page: req.query.page, size: req.query.size, sort: String(req.query.sort || ''), dir: String(req.query.dir || ''),
            mineOf: req.user.leads_scope === 'mine' ? req.user.display_name : null
        });
        res.json({ ...r, invoices: r.invoices.filter((inv) => staff.seesQuote(db, req.user, inv)).map(invoicePublic),
            summary: invoices.summary(db, { mineOf: req.user.leads_scope === 'mine' ? req.user.display_name : null }),
            methods: invoices.METHODS, states: invoices.PAY_STATES, deposit_types: invoices.DEPOSIT_TYPES, credit_kinds: sales.KINDS });
    });
    admin.get('/invoices', (req, res) => res.json({
        invoices: invoices.list(db, { q: String(req.query.q || '').trim(), state: String(req.query.state || ''), from: String(req.query.from || ''), to: String(req.query.to || '') })
            .filter((inv) => staff.seesQuote(db, req.user, inv)).map(invoicePublic),
        summary: invoices.summary(db, { mineOf: req.user.leads_scope === 'mine' ? req.user.display_name : null }),
        methods: invoices.METHODS, states: invoices.PAY_STATES, deposit_types: invoices.DEPOSIT_TYPES
    }));
    admin.get('/invoices/:id', (req, res) => {
        const inv = invoiceFor(req, req.params.id);
        res.json({ ...invoicePublic(inv), messages: customerNotify.history(db, inv.id), wa: customerNotify.status() });
    });
    /* WhatsApp to the customer from the company's number: the invoice, a payment's confirmation, a reminder */
    admin.post('/invoices/:id/whatsapp', asyncRoute(async (req, res) => {
        const inv = invoiceFor(req, req.params.id);
        const b = req.body || {};
        const origin = systemOrigin(req, db);
        const r = await customerNotify.send(db, inv, {
            kind: String(b.kind || ''), paymentId: b.payment_id || null, link: origin + tracking.path(inv), by: staffName(req)
        });
        res.json({ ...r, messages: customerNotify.history(db, inv.id) });
    }));
    admin.get('/invoices/:id/pdf', (req, res) => sendInvoicePdf(res, invoiceFor(req, req.params.id)));
    admin.patch('/invoices/:id', (req, res) => {
        invoiceFor(req, req.params.id);
        res.json(invoicePublic(invoices.update(db, req.params.id, req.body || {})));
    });
    /* Change the lines of an issued invoice (sizes, lines added or removed) — its payments stay as they are */
    admin.put('/invoices/:id/items', (req, res) => {
        const before = invoiceFor(req, req.params.id);
        const b = req.body || {};
        const settings = getSettings(db);
        const priced = staffquotes.price(db, b, settings);
        staffquotes.checkLimit(req.user, settings, priced.pricing.discount_percent);
        // The builder reopens an invoice's catalog lines at their invoiced price, as free lines: their cost comes
        // from the product they were invoiced as (its id sent back as cost_product_id, or the same name), never
        // from a product that was not on the invoice. A lower price is checked even without a «discount».
        const invoiced = new Map((before.items || []).filter((i) => i.product_id).map((i) => [Number(i.product_id), i]));
        const byName = new Map([...invoiced.values()].map((i) => [String(i.name), Number(i.product_id)]));
        const costBody = { ...b, extra_cost: 0, items: (Array.isArray(b.items) ? b.items : []).map((l) => {
            if (!l || l.calc || l.product_id) return l;
            const id = invoiced.has(Number(l.cost_product_id)) ? Number(l.cost_product_id) : byName.get(String(l.name || ''));
            return id ? { ...l, product_id: id } : l;
        }) };
        if (priced.pricing.staff_discount > 0.005 || priced.subtotal < Number(before.subtotal) - 0.0005) {
            const m = costs.marginCheck(costs.quoteCost(db, costBody, priced, settings).total_cost, priced.subtotal, priced.vat_percent, settings);
            if (m) throw httpError(400, marginMessage(req.user, m));
        }
        const region = b.region_id ? doors.getRegion(db, b.region_id) : null;
        const old = before.details || {};
        // The sale stays its owner's (commissions); the calculator's own fields (sizes, range…) no longer describe it
        const details = { ...staffDetails(req, priced, region), created_by: old.created_by || before.created_by || staffName(req),
            ...(old.calculator ? { calculator: old.calculator } : {}), edited_by: staffName(req) };
        const inv = invoices.revise(db, before.id, { priced, details, reason: b.reason }, staffName(req));
        const orders = workorders.reviseForInvoice(db, inv, before.items, before.details, staffName(req));
        webhooks.emit(db, 'invoice.updated', invoicePublic(inv));
        res.json({ ...invoicePublic(inv), updated_work_orders: orders.map((o) => o.number) });
    });
    admin.post('/invoices/:id/payments', (req, res) => {
        invoiceFor(req, req.params.id);
        const inv = invoices.addPayment(db, req.params.id, req.body || {}, staffName(req));
        // A resend of the same payment (same key): nothing new, no second event
        if (inv.replayed) return res.json(invoicePublic(inv));
        webhooks.emit(db, 'payment.created', { invoice: inv.number, payment: inv.payments.at(-1), paid: inv.paid, balance: inv.balance });
        res.status(201).json(invoicePublic(inv));
    });
    admin.delete('/invoices/:id/payments/:pid', (req, res) => {
        invoiceFor(req, req.params.id);
        res.json(invoicePublic(invoices.deletePayment(db, req.params.id, req.params.pid)));
    });
    /* 3.84.0 — credit notes (returns / price corrections) and cash refunds: managers, with a key per request */
    admin.post('/invoices/:id/credit-notes', (req, res) => {
        invoiceFor(req, req.params.id);
        const out = sales.createCreditNote(db, req.params.id, req.body || {}, staffName(req));
        if (!out.replayed) audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'إشعار دائن', method: 'POST', path: req.path, details: { invoice: out.number, note: out.credit_note.number, total: out.credit_note.total, kind: out.credit_note.kind } });
        res.status(out.replayed ? 200 : 201).json(invoicePublic(out));
    });
    admin.post('/credit-notes/:id(\\d+)/cancel', (req, res) => {
        const note = db.prepare('SELECT * FROM credit_notes WHERE id = ?').get(Number(req.params.id));
        if (!note) throw httpError(404, 'الإشعار غير موجود');
        invoiceFor(req, note.invoice_id);
        const out = sales.cancelCreditNote(db, note.id, (req.body || {}).reason, staffName(req));
        audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'إلغاء إشعار دائن', method: 'POST', path: req.path, details: { note: note.number } });
        res.json(invoicePublic(out));
    });
    admin.post('/invoices/:id/refunds', (req, res) => {
        invoiceFor(req, req.params.id);
        const out = sales.refund(db, req.params.id, req.body || {}, staffName(req));
        if (!out.replayed) audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'استرداد نقدي لعميل', method: 'POST', path: req.path, details: { invoice: out.number, amount: Number((req.body || {}).amount) } });
        res.status(out.replayed ? 200 : 201).json(invoicePublic(out));
    });
    admin.post('/invoices/:id/cancel', (req, res) => {
        invoiceFor(req, req.params.id);
        const inv = invoices.cancel(db, req.params.id, (req.body || {}).reason, staffName(req));
        webhooks.emit(db, 'invoice.cancelled', invoicePublic(inv));
        // Its open work orders are cancelled too (the technician is told)
        const orders = workorders.cancelForInvoice(db, inv, staffName(req));
        for (const o of orders) webhooks.emit(db, 'work_order.status_changed', o);
        res.json({ ...invoicePublic(inv), cancelled_work_orders: orders.map((o) => o.number) });
    });

    /* ---- Customers: one record per customer, and their profile ---- */
    const customerFor = (req, id) => {
        const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(id));
        if (!c || !staff.seesCustomer(db, req.user, c)) throw httpError(404, 'العميل غير موجود');
        return c;
    };
    admin.get('/customers', (req, res) => {
        const filters = {
            q: String(req.query.q || '').trim(),
            owes: req.query.owes === '1',
            governorate: String(req.query.governorate || '').slice(0, 60),
            source: ['manual', 'imported'].includes(req.query.source) ? req.query.source : '',
            mineOf: req.user.leads_scope === 'mine' ? req.user.display_name : null
        };
        // With «page»: the list template (sort, pages, totals of everything filtered); without it: as before
        if (req.query.page) return res.json(customers.listPage(db, { ...filters, page: req.query.page, size: req.query.size, sort: String(req.query.sort || ''), dir: String(req.query.dir || '') }));
        res.json({ customers: customers.list(db, filters) });
    });

    /* ---- Customer import (Daftra ZIP/CSV): preview → review → apply → rollback. Managers only
       (staff.sectionsFor); nothing is sent to anyone, and the audit keeps counts, not customers' data. ---- */
    const importActor = (req) => ({ id: req.user.id ?? null, name: staffName(req), manager: isManager(req) });
    const importAudit = (req, action, details) => audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action, method: req.method, path: req.path, details });
    admin.post('/customers/import/preview', express.raw({ type: () => true, limit: '10mb' }), asyncRoute(async (req, res) => {
        let mapping = {};
        try { mapping = req.query.mapping ? JSON.parse(String(req.query.mapping)) : {}; } catch { throw httpError(400, 'خريطة الأعمدة غير صالحة'); }
        const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter((x) => x !== '' || String(v).includes(',')).slice(0, 50);
        const scope = { categories: req.query.categories !== undefined ? list(req.query.categories) : [], staff: req.query.staff !== undefined ? list(req.query.staff) : [] };
        const b = await customerImport.preview(db, { buffer: req.body, fileName: (() => { try { return decodeURIComponent(String(req.get('x-file-name') || '')).slice(0, 200); } catch { return ''; } })(), account: req.query.account, mapping, scope }, importActor(req));
        importAudit(req, 'معاينة استيراد عملاء', { batch: b.id, source: `${b.source_system}:${b.source_account}`, counts: b.counts });
        res.status(201).json({ batch: b });
    }));
    admin.get('/customers/import/batches', (req, res) => res.json({ batches: customerImport.batches(db) }));
    admin.get('/customers/import/batches/:id(\\d+)', (req, res) => res.json({ batch: customerImport.batch(db, req.params.id) }));
    admin.get('/customers/import/batches/:id(\\d+)/rows', (req, res) => res.json(customerImport.rows(db, req.params.id, {
        decision: String(req.query.decision || ''), flag: String(req.query.flag || ''), q: String(req.query.q || ''), page: req.query.page, size: req.query.size
    })));
    admin.get('/customers/import/batches/:id(\\d+)/report.csv', (req, res) => {
        importAudit(req, 'تنزيل تقرير استيراد العملاء', { batch: Number(req.params.id), decision: String(req.query.decision || 'review') });
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="customer-import-${Number(req.params.id)}.csv"`, 'Cache-Control': 'no-store' })
            .send(customerImport.reportCsv(db, req.params.id, { decision: String(req.query.decision || '') }));
    });
    admin.post('/customers/import/rows/:rowId(\\d+)/resolve', (req, res) => {
        const b = req.body || {};
        const row = customerImport.resolve(db, req.params.rowId, { action: b.action, customer_id: b.customer_id, phone: b.phone }, importActor(req));
        importAudit(req, 'مراجعة سطر استيراد', { row: Number(req.params.rowId), action: String(b.action || '') });
        res.json({ row });
    });
    admin.post('/customers/import/batches/:id(\\d+)/:action(apply|rollback|discard)', (req, res) => {
        const a = req.params.action;
        const out = a === 'apply' ? customerImport.apply(db, req.params.id, importActor(req))
            : a === 'rollback' ? customerImport.rollback(db, req.params.id, importActor(req))
                : (customerImport.discard(db, req.params.id, importActor(req)), { ok: true });
        importAudit(req, { apply: 'اعتماد استيراد عملاء', rollback: 'تراجع عن استيراد عملاء', discard: 'إلغاء معاينة استيراد' }[a],
            { batch: Number(req.params.id), result: a === 'apply' ? out.counts.results : a === 'rollback' ? { ...out, kept: out.kept.length } : null });
        res.json(a === 'apply' ? { batch: out } : a === 'rollback' ? { report: out } : out);
    });
    admin.get('/customers/:id', (req, res) => {
        customerFor(req, req.params.id);
        const p = customers.profile(db, req.params.id, { invoicesLib: invoices, workordersLib: workorders });
        const stop = autoreply.stateOf(db, p.customer.phone);
        res.json({ ...p, agent_stop: stop ? { kind: stop.kind, forever: stop.forever, until: stop.until } : null });
    });
    admin.post('/customers', (req, res) => {
        const b = req.body || {};
        if (!staff.seesCustomer(db, req.user, { phone: customers.normalizePhone(b.phone) })) {
            throw httpError(404, 'العميل غير موجود');
        }
        res.status(201).json(customers.create(db, b));
    });
    admin.patch('/customers/:id', (req, res) => {
        customerFor(req, req.params.id);
        const b = req.body || {};
        if (b.phone2 && !staff.seesCustomer(db, req.user, { phone: customers.normalizePhone(b.phone2) })) {
            throw httpError(404, 'العميل غير موجود');
        }
        res.json(customers.update(db, req.params.id, b));
    });
    /* 3.84.0 — the customer's statement (كشف حساب): JSON for the screen, PDF and CSV to share */
    const statementOf = (req) => sales.statement(db, customerFor(req, req.params.id), { from: String(req.query.from || ''), to: String(req.query.to || '') });
    admin.get('/customers/:id(\\d+)/statement', (req, res) => res.json(statementOf(req)));
    admin.get('/customers/:id(\\d+)/statement.pdf', (req, res) => {
        const st = statementOf(req);
        audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'كشف حساب عميل (PDF)', method: 'GET', path: req.path, details: { customer: st.customer.number, from: st.from, to: st.to } });
        res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="statement-${st.customer.number}.pdf"`, 'Cache-Control': 'no-store' });
        sales.statementPdf(st, getSettings(db), res);
    });
    admin.get('/customers/:id(\\d+)/statement.csv', (req, res) => {
        const st = statementOf(req);
        const rows = [{ date: st.from || '', ref: '', description: 'الرصيد الافتتاحي', debit: '', credit: '', balance: st.opening.toFixed(3) },
            ...st.entries.map((e) => ({ ...e, debit: e.debit ? e.debit.toFixed(3) : '', credit: e.credit ? e.credit.toFixed(3) : '', balance: e.balance.toFixed(3) })),
            { date: st.to, ref: '', description: 'الرصيد الختامي', debit: '', credit: '', balance: st.closing.toFixed(3) }];
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="statement-${st.customer.number}.csv"`, 'Cache-Control': 'no-store' })
            .send(require('./csv').toCsv([['date', 'التاريخ'], ['ref', 'المرجع'], ['description', 'البيان'], ['debit', 'مدين'], ['credit', 'دائن'], ['balance', 'الرصيد']], rows));
    });
    admin.post('/customers/:id/merge', (req, res) => {
        customerFor(req, req.params.id);
        const other = customers.byPhone(db, (req.body || {}).phone);
        if (other && !staff.seesCustomer(db, req.user, other)) throw httpError(400, 'لا يوجد عميل آخر بهذا الرقم');
        res.json(customers.merge(db, req.params.id, (req.body || {}).phone));
    });
    admin.delete('/customers/:id', (req, res) => {
        customerFor(req, req.params.id);
        customers.remove(db, req.params.id);
        res.status(204).end();
    });

    /* ---- Work orders (installation / maintenance team) ----
       Technicians: only their own orders, status and notes. The office: everything. */
    const officeOnly = (req) => { if (req.user.role === 'technician') throw httpError(403, 'هذا الإجراء للمكتب — راجع المدير'); };
    const orderFor = (req, id) => {
        const o = workorders.get(db, id);
        const visible = o && (req.user.role === 'technician' ? o.technician_id === req.user.id : staff.seesQuote(db, req.user, o));
        if (!visible) throw httpError(404, 'أمر العمل غير موجود');
        return o;
    };
    admin.get('/work-orders', (req, res) => {
        const q = req.query;
        res.json({
            orders: workorders.list(db, { status: String(q.status || ''), technician: String(q.technician || ''), q: String(q.q || '').trim(), open: q.open === '1', user: req.user })
                .filter((o) => req.user.role === 'technician' || staff.seesQuote(db, req.user, o)),
            technicians: req.user.role === 'technician' ? [] : workorders.technicians(db),
            kinds: workorders.KINDS, statuses: workorders.STATUSES,
            pending_requests: req.user.role === 'technician' ? 0 : servicerequests.list(db, { status: 'pending' }).filter((r) => staff.seesQuote(db, req.user, r)).length
        });
    });
    // The technician: the jobs that matter now with the time left; the office: the same for everyone + the technicians' latest reports
    admin.get('/work-orders/board', (req, res) => {
        const tech = req.user.role === 'technician';
        const visible = (o) => tech || staff.seesQuote(db, req.user, o);
        const orders = workorders.list(db, { open: true, user: req.user }).filter(visible);
        res.json({
            ...workorders.board(db, orders),
            feed: tech ? [] : workorders.technicianFeed(db, { limit: 60 }).filter(visible).slice(0, 15)
        });
    });
    admin.get('/work-orders/customer-lookup', (req, res) => {
        const c = customers.byPhone(db, req.query.phone);
        if (!c) return res.json({ found: false });
        // The office: another employee's customer is named as such, without their details. The technician
        // (on site, opening the visit) gets only what the form needs — they do not see the customers section.
        if (req.user.role !== 'technician' && !staff.seesCustomer(db, req.user, c)) return res.json({ found: true, other_employee: true });
        res.json({ found: true, name: c.name || '', city: c.city || '', address: c.address || '' });
    });
    admin.get('/work-orders/:id', (req, res) => res.json(orderFor(req, req.params.id)));
    admin.post('/work-orders', asyncRoute(async (req, res) => {
        officeOnly(req);
        const b = req.body || {};
        let source = null;
        if (b.invoice_id) {
            const inv = invoices.get(db, b.invoice_id);
            if (!inv || !staff.seesQuote(db, req.user, inv)) throw httpError(404, 'الفاتورة غير موجودة');
            source = { invoice: inv };
        } else if (b.quote_id) {
            source = { quote: parseQuote(quoteFor(req, b.quote_id)) };
        }
        if (!source && !staff.seesCustomer(db, req.user, { phone: customers.normalizePhone(b.customer_phone) })) {
            throw httpError(404, 'العميل غير موجود');
        }
        const order = workorders.create(db, b, staffName(req), { source });
        webhooks.emit(db, 'work_order.created', order);
        // The customer's place from the map link (for the time and distance left on the way)
        await fieldtrack.orderPlace(db, order).catch(() => null);
        // «إبلاغ العميل»: the appointment, as soon as it is set
        const notice = b.notify_customer && order.scheduled_date
            ? await orderNotify.notify(db, order, 'scheduled', { origin: systemOrigin(req, db), by: staffName(req) }) : null;
        res.status(201).json({ ...order, notice: notice && { ok: notice.sent, error: notice.error || null, skipped: notice.skipped || null } });
    }));
    // «إبلاغ العميل»: a new appointment or a cancellation goes to the customer on WhatsApp too
    admin.patch('/work-orders/:id', asyncRoute(async (req, res) => {
        officeOnly(req);
        const before = orderFor(req, req.params.id);
        const order = workorders.update(db, req.params.id, req.body || {}, staffName(req));
        if (order.map_url !== before.map_url) await fieldtrack.replaceOrderPlace(db, order.id).catch(() => null);
        let notice = null;
        const moved = order.scheduled_date !== before.scheduled_date || order.scheduled_time !== before.scheduled_time
            || order.technician_id !== before.technician_id;
        // Other systems hear of it: a status changed (e.g. scheduled once it has a technician and a day) →
        // work_order.status_changed only; the same status with a new day, time or technician → work_order.updated.
        // The address or description alone: nothing
        if (order.status !== before.status) webhooks.emit(db, 'work_order.status_changed', order);
        else if (moved) webhooks.emit(db, 'work_order.updated', order);
        if ((req.body || {}).notify_customer && moved && order.scheduled_date) {
            // The approved template (any time) when it is set; else the plain message as before (24-hour window)
            const r = await orderNotify.notify(db, order, 'scheduled', { origin: systemOrigin(req, db), by: staffName(req) });
            notice = r.sent ? { ok: true } : r.skipped && ['no_template', 'no_login', 'off'].includes(r.skipped)
                ? await servicerequests.notifyMoved(db, order) : { ok: false, error: r.error || (r.skipped === 'muted' ? 'العميل أوقف الإشعارات مؤقتاً (48 ساعة)' : r.skipped) };
        }
        res.json({ ...order, notice });
    }));
    /* A service done on site (الخدمة): a name, a description shown to the customer, a quantity and a price.
       It goes on the order's invoice (a new invoice when the order has none), or on an invoice of its own
       when asked (separate: the customer gets a PDF of the service alone); its commission is the
       technician's either way (bonuses.js). No approval: the order's log, the activity log and a notification to the
       managers record it. */
    const serviceLine = (b, order, who) => {
        const description = clip(b.description, 1000);
        if (!description) throw httpError(400, 'اكتب وصف الخدمة');
        const quantity = b.quantity === undefined || b.quantity === '' ? 1 : Math.round(Number(b.quantity) * 1000) / 1000;
        if (!(quantity > 0 && quantity <= 1000)) throw httpError(400, 'الكمية غير صالحة');
        const unitPrice = Math.round(Number(b.unit_price) * 1000) / 1000;
        if (!(unitPrice > 0 && unitPrice <= 100000)) throw httpError(400, 'اكتب سعر الخدمة (أكبر من صفر)');
        return {
            product_id: null, category: 'service', part: 'service', name: clip(b.title, 120) || 'خدمة', type: null, description,
            unit: 'service', quantity, unit_price: unitPrice, line_total: roundMoney(quantity * unitPrice),
            work_order_id: order.id, added_by: who
        };
    };
    const addServices = (req, order, inputs, { separate = false } = {}) => {
        const who = staffName(req);
        const lines = inputs.map((b) => serviceLine(b || {}, order, who));
        if (!lines.length) throw httpError(400, 'أضف خدمة واحدة على الأقل');
        let inv = order.invoice_id ? invoices.get(db, order.invoice_id) : null;
        if (inv && inv.status === 'cancelled' && !separate) throw httpError(400, 'فاتورة أمر العمل ملغاة — اطلب من المكتب إصدار فاتورة جديدة');
        const own = separate && Boolean(inv); // a service invoice of its own, beside the order's invoice
        if (own) inv = null;
        const sum = Math.round(lines.reduce((s, l) => s + l.line_total, 0) * 100) / 100;
        const what = lines.length === 1
            ? `خدمة «${lines[0].name}» (${lines[0].quantity} × ${lines[0].unit_price.toFixed(3)} = ${lines[0].line_total.toFixed(3)} ر.ع)`
            : `${lines.length} خدمات (${lines.map((l) => l.name).join('، ')}) — ${sum.toFixed(3)} ر.ع`;
        if (inv) {
            inv = invoices.addLines(db, inv.id, lines, `إضافة ${what} — أمر العمل ${order.number}`, who);
        } else {
            // A visit with no invoice yet (maintenance, a service call), or a service invoice of its own:
            // a quote and its invoice for the services
            const phone = String(order.customer_phone || '').replace(/\D/g, '');
            if (phone.length < 8) throw httpError(400, 'لا يوجد رقم جوال للعميل في أمر العمل — اطلب من المكتب إضافته');
            const vatPercent = Number(getSettings(db).vat_percent) || 0;
            const vat = Math.round(sum * vatPercent) / 100;
            const quote = saveQuote(db, {
                customer_name: order.customer_name || 'عميل', customer_phone: phone, customer_city: order.location || null, source: 'staff',
                priced: { items: lines, subtotal: sum, vat_percent: vatPercent, vat, total: Math.round((sum + vat) * 100) / 100 },
                details: { staff_quote: true, created_by: who, service_for: order.number, service_order_id: order.id }, lead_key: leads.phoneKey(phone)
            });
            inv = invoices.createFromQuote(db, parseQuote(db.prepare('SELECT * FROM quotes WHERE id = ?').get(quote.id)), { customer_address: order.address || '' }, who);
            if (own) {
                // The service is done now, on site: its invoice's date is today
                db.prepare('UPDATE invoices SET invoice_date = issue_date WHERE id = ?').run(inv.id);
                inv = invoices.get(db, inv.id);
            } else {
                db.prepare('UPDATE work_orders SET invoice_id = ?, quote_id = COALESCE(quote_id, ?) WHERE id = ?').run(inv.id, quote.id, order.id);
            }
            webhooks.emit(db, 'invoice.created', invoicePublic(inv));
        }
        workorders.addNote(db, order.id, `🧾 ${what}: ${lines.map((l) => l.description).join(' / ')} — الفاتورة ${inv.number}`, req.user);
        // The managers hear of it (the price was typed on site)
        push.send(db, push.accountsOf(db, (u) => u.role === 'manager'), {
            title: `🧾 خدمة على ${order.number}`, body: `${who}: ${what} — الفاتورة ${inv.number}`, url: '/admin#tab=invoices', tag: `service-${order.id}`
        }).catch(() => {});
        return { lines, invoice: inv };
    };
    admin.post('/work-orders/:id/services', (req, res) => {
        const order = orderFor(req, req.params.id);
        const tech = req.user.role === 'technician';
        if (order.status === 'cancelled') throw httpError(400, 'أمر العمل ملغى');
        if (tech && order.status === 'done') throw httpError(400, 'أمر العمل مكتمل — اطلب من المكتب إضافة الخدمة');
        const b = req.body || {};
        const separate = b.separate === true;
        const { lines, invoice } = addServices(req, order, Array.isArray(b.services) ? b.services : [b], { separate });
        res.status(201).json({ line: lines[0], lines, separate: separate && invoice.id !== order.invoice_id,
            invoice: invoicePublic(invoices.get(db, invoice.id)), order: workorders.get(db, order.id) });
    });

    /* The technician sends the invoice of their order (its own, or a service invoice issued on it) to the
       customer from the company's number — only an invoice of that order */
    admin.post('/work-orders/:id/whatsapp', asyncRoute(async (req, res) => {
        const order = orderFor(req, req.params.id);
        const inv = invoices.get(db, Number((req.body || {}).invoice_id));
        const ofOrder = inv && (inv.id === order.invoice_id || Number((inv.details || {}).service_order_id) === order.id);
        if (!ofOrder) throw httpError(404, 'الفاتورة ليست لأمر العمل هذا');
        const r = await customerNotify.send(db, inv, { kind: 'invoice', link: systemOrigin(req, db) + tracking.path(inv), by: staffName(req) });
        res.json(r);
    }));

    /* A service call for a customer with no work order yet (new or already known): the technician (or the
       office) opens it on the spot — the customer record, a «خدمة» work order of their own, its invoice with
       the services, and the PDF. Marked done at once when the work is finished. */
    admin.post('/work-orders/service-visit', (req, res) => {
        const b = req.body || {};
        const c = b.customer || {};
        const tech = req.user.role === 'technician';
        const phone = customers.normalizePhone(c.phone);
        if (phone.length < 11) throw httpError(400, 'اكتب رقم جوال العميل (8 أرقام)');
        const known = customers.byPhone(db, phone);
        // As for other work orders: the office handles only the customers it may see (the technician on site may)
        if (known && !tech && !staff.seesCustomer(db, req.user, known)) throw httpError(403, 'هذا العميل لدى موظف آخر — اطلب من المدير أو من الموظف المسؤول فتح الزيارة');
        const name = clip(c.name, 120) || (known && known.name) || '';
        if (!name) throw httpError(400, 'اكتب اسم العميل');
        const services = Array.isArray(b.services) ? b.services.filter(Boolean) : [];
        if (!services.length) throw httpError(400, 'أضف خدمة واحدة على الأقل');
        // Checked before anything is written
        services.forEach((s) => serviceLine(s, { id: 0 }, ''));
        const order = workorders.create(db, {
            kind: 'service', customer_name: name, customer_phone: phone, location: clip(c.city, 120) || (known && known.city) || '',
            address: clip(c.address, 200) || (known && known.address) || '', map_url: c.map_url || '',
            description: services.map((s) => `${clip(s.title, 120) || 'خدمة'}: ${clip(s.description, 300)}`).join('\n'),
            technician_id: tech ? req.user.id : (b.technician_id || null), scheduled_date: leads.localToday()
        }, staffName(req), { notify: !tech });
        const { lines, invoice } = addServices(req, order, services);
        webhooks.emit(db, 'work_order.created', order);
        if (b.done) {
            const done = workorders.setStatus(db, order.id, 'done', clip(b.note, 500) || lines.map((l) => l.description).join(' / '), req.user);
            webhooks.emit(db, 'work_order.status_changed', done);
        }
        res.status(201).json({ lines, invoice: invoicePublic(invoices.get(db, invoice.id)), order: workorders.get(db, order.id), new_customer: !known });
    });

    /* ---- Petty cash (العهدة): every account its own book; managers see and run all of them ---- */
    const isManager = (req) => req.user.role === 'manager';
    const walletActor = (req) => ({ id: req.user.id, name: staffName(req), manager: isManager(req) });
    const ownOrManager = (req, userId) => {
        if (isManager(req) || Number(userId) === Number(req.user.id)) return;
        throw httpError(404, 'العهدة غير موجودة');
    };
    const managersOf = () => push.accountsOf(db, (u) => u.role === 'manager');
    const tellLow = (r) => {
        if (!r.crossed) return;
        push.send(db, managersOf(), {
            title: `⚠️ رصيد عهدة ${r.user.display_name} أقل من الحد`, body: `الرصيد ${wallets.money(r.balance)} ر.ع — الحد ${wallets.money(r.min)} ر.ع`,
            url: '/admin#tab=wallet', tag: `wallet-low-${r.user.id}`
        }).catch(() => {});
    };
    admin.get('/wallet/me', (req, res) => {
        if (!req.user.id) return res.json({ owner: true });
        res.json(wallets.book(db, req.user.id, getSettings(db)));
    });
    admin.get('/wallet', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'ليست لديك صلاحية لهذا القسم — راجع المدير العام');
        res.json(wallets.overview(db, getSettings(db)));
    });
    admin.get('/wallet/:userId(\\d+)', (req, res) => {
        ownOrManager(req, req.params.userId);
        res.json(wallets.book(db, req.params.userId, getSettings(db)));
    });
    admin.post('/wallet/:userId(\\d+)/entries', (req, res) => {
        ownOrManager(req, req.params.userId);
        const r = wallets.add(db, req.params.userId, req.body || {}, walletActor(req), getSettings(db));
        const e = r.entry;
        const self = Number(req.params.userId) === Number(req.user.id);
        // The managers hear of every entry the employee makes (a return asks them to confirm it);
        // the employee of one a manager makes in their book
        if (self && !isManager(req)) {
            const icon = { expense: '💸', receive: '💰', return: '↩️' }[e.kind];
            push.send(db, managersOf(), {
                title: `${icon} ${r.user.display_name}: ${e.kind === 'receive' ? 'استلمت' : e.kind_label} ${wallets.money(e.amount)} ر.ع`,
                body: e.pending
                    ? `بانتظار تأكيدك أنك استلمت المبلغ${e.details ? ` — ${e.details}` : ''}`
                    : `${[e.category, e.details].filter(Boolean).join(' — ')} — الرصيد ${wallets.money(r.balance)} ر.ع`,
                url: '/admin#tab=wallet', tag: e.pending ? `wallet-return-${e.id}` : `wallet-${r.user.id}`
            }).catch(() => {});
        }
        if (!self) {
            push.send(db, [`u:${r.user.id}`], {
                title: e.kind === 'receive' ? `💰 استلمت ${wallets.money(e.amount)} ر.ع في عهدتك` : `🧾 ${e.kind_label} ${wallets.money(e.amount)} ر.ع من عهدتك`,
                body: `${e.details || e.category || ''} — الرصيد ${wallets.money(r.balance)} ر.ع`, url: '/admin#tab=wallet', tag: 'wallet-mine'
            }).catch(() => {});
        }
        tellLow(r);
        res.status(201).json({ entry: e, balance: r.balance, low: r.min > 0 && r.balance < r.min });
    });
    // A manager confirms the cash of a return was received (declining it = «إلغاء» with the reason)
    admin.post('/wallet/entries/:id/confirm', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'تأكيد الاستلام للإدارة');
        const r = wallets.confirm(db, req.params.id, walletActor(req), getSettings(db));
        push.send(db, [`u:${r.user.id}`], {
            title: `✅ أكدت الإدارة استلام ${wallets.money(r.entry.amount)} ر.ع`, body: `الرصيد ${wallets.money(r.balance)} ر.ع`, url: '/admin#tab=wallet', tag: 'wallet-mine'
        }).catch(() => {});
        tellLow(r);
        res.json({ entry: r.entry, balance: r.balance });
    });
    // The receipt's photo: sent as the image itself (the phone shrinks it first)
    admin.post('/wallet/entries/:id/receipt', express.raw({ type: 'image/*', limit: '1600kb' }), (req, res) => {
        const e = wallets.entry(db, req.params.id);
        if (!e) throw httpError(404, 'العملية غير موجودة');
        ownOrManager(req, e.user_id);
        if (e.cancelled) throw httpError(400, 'العملية ملغاة');
        wallets.saveReceipt(db, e.id, String(req.get('content-type') || '').split(';')[0], Buffer.isBuffer(req.body) ? req.body : null);
        res.status(201).json({ ok: true });
    });
    admin.get('/wallet/entries/:id/receipt', (req, res) => {
        const e = wallets.entry(db, req.params.id);
        if (!e) throw httpError(404, 'العملية غير موجودة');
        ownOrManager(req, e.user_id);
        const r = wallets.receipt(db, e.id);
        if (!r) throw httpError(404, 'لا توجد صورة');
        res.set('Cache-Control', 'private, max-age=3600').type(r.mime).send(Buffer.from(r.data));
    });
    admin.post('/wallet/entries/:id/cancel', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'إلغاء العمليات للإدارة');
        const before = wallets.entry(db, req.params.id);
        const entry = wallets.cancel(db, req.params.id, (req.body || {}).reason, walletActor(req));
        if (before && before.pending) {
            push.send(db, [`u:${entry.user_id}`], {
                title: `❌ لم تؤكد الإدارة استلام ${wallets.money(entry.amount)} ر.ع`, body: entry.cancel_reason || 'راجع الإدارة', url: '/admin#tab=wallet', tag: 'wallet-mine'
            }).catch(() => {});
        }
        res.json({ entry });
    });
    admin.post('/wallet/requests', (req, res) => {
        if (!req.user.id) throw httpError(400, 'الطلب من حساب موظف');
        const r = wallets.request(db, req.user.id, req.body || {});
        push.send(db, managersOf(), {
            title: `🙋 ${r.user.display_name} يطلب ${wallets.money(r.request.amount)} ر.ع للعهدة`,
            body: `${r.request.reason} — الرصيد الآن ${wallets.money(wallets.balanceOf(db, r.user.id))} ر.ع`, url: '/admin#tab=wallet', tag: `wallet-request-${r.request.id}`
        }).catch(() => {});
        res.status(201).json(r.request);
    });
    admin.post('/wallet/requests/:id/decide', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'الرد على الطلبات للإدارة');
        const b = req.body || {};
        const r = wallets.decide(db, req.params.id, { approve: b.approve === true, amount: b.amount, note: b.note }, walletActor(req), getSettings(db));
        push.send(db, [`u:${r.request.user_id}`], r.added
            ? { title: `✅ وافقت الإدارة: ${wallets.money(r.added.entry.amount)} ر.ع في عهدتك`, body: `الرصيد ${wallets.money(r.added.balance)} ر.ع${r.request.note ? ` — ${r.request.note}` : ''}`, url: '/admin#tab=wallet', tag: 'wallet-mine' }
            : { title: `❌ لم تتم الموافقة على طلب ${wallets.money(r.request.amount)} ر.ع`, body: r.request.note || 'راجع الإدارة', url: '/admin#tab=wallet', tag: 'wallet-mine' }).catch(() => {});
        res.json(r);
    });
    admin.put('/wallet/:userId(\\d+)/min', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'الحد يضبطه المدير');
        wallets.setMin(db, req.params.userId, (req.body || {}).min);
        res.json(wallets.book(db, req.params.userId, getSettings(db)));
    });
    admin.put('/wallet/settings', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'الإعدادات للمدير');
        const b = req.body || {};
        const patch = {};
        if (b.min_default !== undefined) patch.wallet_min_default = Number(b.min_default) || 0;
        if (b.categories !== undefined) patch.wallet_categories = (Array.isArray(b.categories) ? b.categories : String(b.categories).split(/[,،\n]/)).map((c) => clip(c, 40)).filter(Boolean).slice(0, 30);
        saveSettings(db, patch);
        res.json(wallets.overview(db, getSettings(db)));
    });

    admin.post('/work-orders/:id/status', (req, res) => {
        orderFor(req, req.params.id);
        const b = req.body || {};
        const order = workorders.setStatus(db, req.params.id, String(b.status || ''), b.note, req.user);
        webhooks.emit(db, 'work_order.status_changed', order);
        // Arrived and started (or closed, or back to «new»): the trip to this order ends
        fieldtrack.endTrip(db, { orderId: order.id });
        // The customer hears it (in the background: the technician does not wait for WhatsApp).
        // A visit opened and finished on the spot already sent its invoice: no «done» notice too.
        const quick = Date.now() - Date.parse(String(order.created_at).replace(' ', 'T') + 'Z') < 10 * 60_000;
        const event = order.status === 'in_progress' ? 'started' : order.status === 'done' && !quick ? 'done' : null;
        if (event) orderNotify.notify(db, order, event, { origin: systemOrigin(req, db), by: staffName(req) }).catch(() => {});
        res.json(order);
    });
    /* «في الطريق»: the technician leaves for the customer — the customer is told, the office sees it in the log */
    admin.post('/work-orders/:id/on-the-way', asyncRoute(async (req, res) => {
        const order = orderFor(req, req.params.id);
        if (!['new', 'scheduled', 'in_progress'].includes(order.status)) throw httpError(400, 'أمر العمل مغلق');
        db.prepare('INSERT INTO work_order_events (order_id, author, text, by_technician) VALUES (?, ?, ?, ?)')
            .run(order.id, staffName(req), '🚚 الفني في الطريق إلى العميل', req.user.role === 'technician' ? 1 : 0);
        // The trip: from the phone's place now to the customer's — the time and distance left (when the place is known)
        let trip = null;
        let place = null;
        if (req.user.role === 'technician' || req.user.role === 'marketer') {
            place = await fieldtrack.orderPlace(db, order).catch(() => null);
            let from = null;
            try { from = fieldtrack.coords(req.body || {}); } catch { from = null; }
            if (place) trip = await fieldtrack.startTrip(db, req.user, { ...place, label: `${order.number} — ${order.customer_name || ''}`, order_id: order.id }, from).catch(() => null);
        }
        const notice = await orderNotify.notify(db, order, 'on_the_way', { origin: systemOrigin(req, db), by: staffName(req) });
        res.json({ ...workorders.get(db, order.id), trip, need_place: Boolean(req.user.role === 'technician' && !place),
            notice: { ok: notice.sent, error: notice.error || null, skipped: notice.skipped || null } });
    }));
    /* Where the customer is: a Google Maps / WhatsApp link, or the technician's place now («أنا عند العميل») */
    admin.post('/work-orders/:id/place', asyncRoute(async (req, res) => {
        const order = orderFor(req, req.params.id);
        if (['done', 'cancelled'].includes(order.status)) throw httpError(400, 'أمر العمل مغلق');
        const place = await fieldtrack.setOrderPlace(db, order.id, req.body || {});
        db.prepare('INSERT INTO work_order_events (order_id, author, text, by_technician) VALUES (?, ?, ?, ?)')
            .run(order.id, staffName(req), '📍 حُدّد موقع العميل على الخريطة', req.user.role === 'technician' ? 1 : 0);
        res.json({ ...workorders.get(db, order.id), place });
    }));
    /* The trip to this order (after its place was set on the way): no message to the customer again */
    admin.post('/work-orders/:id/trip', asyncRoute(async (req, res) => {
        const order = orderFor(req, req.params.id);
        if (!['new', 'scheduled', 'in_progress'].includes(order.status)) throw httpError(400, 'أمر العمل مغلق');
        const place = await fieldtrack.orderPlace(db, order);
        if (!place) throw httpError(400, 'حدّد موقع العميل أولاً');
        let from = null;
        try { from = fieldtrack.coords(req.body || {}); } catch { from = null; }
        res.json({ trip: await fieldtrack.startTrip(db, req.user, { ...place, label: `${order.number} — ${order.customer_name || ''}`, order_id: order.id }, from) });
    }));
    /* The work order's materials (3.86.0): the sales officer issues the pieces by hand (item, length, count) and takes
       back what was not used or an offcut; the technician sees what was issued (no costs) */
    admin.get('/work-orders/:id(\\d+)/stock', (req, res) => { const o = orderFor(req, req.params.id); res.json(inventory.forWorkOrder(db, o.id)); });
    const stockNote = (req, o, d, verb) => {
        if (d.replayed) return;
        const list = d.moves.map((m) => `${Math.abs(m.qty)}${m.length_cm ? ` × ${(m.length_cm / 100).toFixed(2)} م` : ''} ${m.name}${m.type ? ` ${m.type}` : ''}`).join('، ');
        db.prepare('INSERT INTO work_order_events (order_id, author, text) VALUES (?, ?, ?)').run(o.id, staffName(req), `${verb} (${d.number} — ${d.warehouse}): ${list}`);
    };
    /* The materials list (3.87.0): suggested from the gate in its invoice / quote, frozen once, compared with what
       was issued and brought back. It only fills the issue form — the sales officer still confirms by hand. */
    admin.get('/work-orders/:id(\\d+)/materials', (req, res) => { const o = orderFor(req, req.params.id); res.json(materials.compare(db, o)); });
    admin.post('/work-orders/:id(\\d+)/materials/freeze', (req, res) => {
        officeOnly(req);
        const o = orderFor(req, req.params.id);
        const p = materials.freeze(db, o, req.body || {}, stockActor(req));
        db.prepare('INSERT INTO work_order_events (order_id, author, text) VALUES (?, ?, ?)').run(o.id, staffName(req), `ثُبّتت قائمة المواد (${p.source || ''}): ${p.lines.length} بنود`);
        res.json(materials.compare(db, o));
    });
    admin.post('/work-orders/:id(\\d+)/stock', (req, res) => {
        officeOnly(req);
        const o = orderFor(req, req.params.id);
        if (o.status === 'cancelled') throw httpError(400, 'أمر العمل ملغى');
        const d = inventory.issue(db, { ...(req.body || {}), work_order_id: o.id }, stockActor(req));
        stockNote(req, o, d, 'صُرف من المخزون');
        // The first issue freezes the suggested list (3.87.0): a later change to the invoice does not move the plan
        if (!d.replayed && !materials.plan(db, o).frozen) { try { materials.freeze(db, o, {}, stockActor(req)); } catch { /* nothing to suggest: no list */ } }
        res.status(d.replayed ? 200 : 201).json(d);
    });
    admin.post('/work-orders/:id(\\d+)/stock/return', (req, res) => {
        officeOnly(req);
        const o = orderFor(req, req.params.id);
        const d = inventory.jobReturn(db, { ...(req.body || {}), work_order_id: o.id }, stockActor(req));
        stockNote(req, o, d, 'أُرجع إلى المخزون');
        res.status(d.replayed ? 200 : 201).json(d);
    });
    admin.post('/work-orders/:id/notes', (req, res) => {
        orderFor(req, req.params.id);
        res.status(201).json(workorders.addNote(db, req.params.id, (req.body || {}).text, req.user));
    });
    admin.post('/work-orders/:id/cancel', asyncRoute(async (req, res) => {
        officeOnly(req);
        orderFor(req, req.params.id);
        const order = workorders.cancel(db, req.params.id, (req.body || {}).reason, staffName(req));
        webhooks.emit(db, 'work_order.status_changed', order);
        fieldtrack.endTrip(db, { orderId: order.id });
        const notice = (req.body || {}).notify_customer ? await servicerequests.notifyCancelled(db, order, (req.body || {}).reason) : null;
        res.json({ ...order, notice });
    }));

    /* ---- Appointment requests from customers: the responsible employee approves (→ a work order) or declines ---- */
    const requestFor = (req, id) => {
        officeOnly(req);
        const r = servicerequests.get(db, id);
        if (!r || !staff.seesQuote(db, req.user, r)) throw httpError(404, 'الطلب غير موجود');
        return r;
    };
    admin.get('/service-requests', (req, res) => {
        officeOnly(req);
        res.json({
            requests: servicerequests.list(db, { status: String(req.query.status || ''), q: String(req.query.q || '').trim() })
                .filter((r) => staff.seesQuote(db, req.user, r)),
            kinds: servicerequests.KINDS, statuses: servicerequests.STATUSES, periods: servicerequests.PERIODS
        });
    });
    admin.post('/service-requests', (req, res) => {
        officeOnly(req);
        if (!staff.seesCustomer(db, req.user, { phone: customers.normalizePhone((req.body || {}).customer_phone) })) {
            throw httpError(404, 'العميل غير موجود');
        }
        const r = servicerequests.create(db, req.body || {}, { source: 'staff', author: staffName(req) });
        res.status(201).json(r);
    });
    admin.post('/service-requests/:id/approve', asyncRoute(async (req, res) => {
        requestFor(req, req.params.id);
        const out = await servicerequests.approve(db, req.params.id, req.body || {}, staffName(req));
        webhooks.emit(db, 'work_order.created', out.order);
        res.json(out);
    }));
    admin.post('/service-requests/:id/reject', asyncRoute(async (req, res) => {
        requestFor(req, req.params.id);
        res.json(await servicerequests.reject(db, req.params.id, req.body || {}, staffName(req)));
    }));

    /* ---- Dashboard figures ---- */

    admin.get('/dashboard', (req, res) => res.json({
        ...dashboard.build(db, { days: req.query.days, user: req.user }),
        // Today's pulse, the rates and the latest events: the whole company's figures, for managers
        pulse: req.user.role === 'manager' ? team.pulse(db, { days: req.query.days }) : null,
        // ⚠️ The occasions of the coming week, so the managers get an offer or a greeting ready
        occasions: req.user.role === 'manager' ? occasions.upcoming(getSettings(db)) : []
    }));
    /* «المبيعات» on the dashboard (3.92.0): invoices per day, profit and loss (managers), latest and overdue invoices */
    admin.get('/dashboard/sales', (req, res) => res.json(salesDashboard.build(db, { days: req.query.days, user: req.user })));
    /* Employees' performance between two dates (managers only: the route is not mapped to a section) */
    admin.get('/team', (req, res) => res.json(team.report(db, {
        from: String(req.query.from || ''), to: String(req.query.to || ''), employee: String(req.query.employee || '')
    })));

    /* ---- الموارد البشرية (src/hr.js, phase 1): employees, contracts, documents — the «hr» section; bank details
       in full and their review for managers only; each account sees its own file at /hr/me ---- */
    const hrActor = (req) => ({ id: req.user.id ?? null, name: staffName(req), manager: isManager(req) });
    const hrFull = (req) => isManager(req);
    const hrEmployee = (req, id) => {
        const e = hr.get(db, id, { full: hrFull(req) });
        if (!e) throw httpError(404, 'الموظف غير موجود');
        return e;
    };
    const hrFile = (req, id) => ({
        employee: hrEmployee(req, id), contracts: hr.contracts(db, id), documents: hr.documents(db, id, { full: true }), history: hr.history(db, id)
    });
    admin.get('/hr/me', (req, res) => {
        const file = hr.mine(db, req.user.id);
        // The violations the employee was notified of (phase 3), with their own share — never the investigation notes
        if (file) file.violations = hrVio.mine(db, file.employee.id);
        // Their payslips of approved runs (phase 5)
        if (file) file.payslips = hrPay.myPayslips(db, file.employee.id);
        res.json({ file });
    });
    admin.get('/hr/summary', (req, res) => res.json(hr.summary(db)));
    admin.get('/hr/meta', (req, res) => res.json({
        statuses: hr.STATUSES, contract_types: hr.CONTRACT_TYPES, doc_states: hr.DOC_STATES, types: hr.types(db), full_bank: hrFull(req),
        users: db.prepare('SELECT id, display_name, role FROM staff_users WHERE active = 1 ORDER BY display_name').all()
    }));
    admin.get('/hr/employees', (req, res) => res.json(hr.list(db, { q: req.query.q || '', status: req.query.status || '', department: req.query.department || '' })));
    admin.post('/hr/employees', (req, res) => {
        const b = req.body || {};
        // Bank details from someone who may not see them in full still go through the review
        const id = hr.create(db, b, hrActor(req));
        res.status(201).json(hrFile(req, id));
    });
    admin.get('/hr/employees/:id(\\d+)', (req, res) => res.json(hrFile(req, req.params.id)));
    admin.patch('/hr/employees/:id(\\d+)', (req, res) => {
        hrEmployee(req, req.params.id);
        hr.update(db, req.params.id, req.body || {}, hrActor(req));
        res.json(hrFile(req, req.params.id));
    });
    admin.post('/hr/employees/:id(\\d+)/bank', (req, res) => {
        hrEmployee(req, req.params.id);
        hr.requestBank(db, req.params.id, req.body || {}, hrActor(req));
        res.json(hrFile(req, req.params.id));
    });
    admin.post('/hr/employees/:id(\\d+)/bank/review', (req, res) => {
        if (!isManager(req)) throw httpError(403, 'مراجعة الحساب البنكي للإدارة');
        hr.reviewBank(db, req.params.id, (req.body || {}).approve === true, hrActor(req));
        res.json(hrFile(req, req.params.id));
    });
    admin.post('/hr/employees/:id(\\d+)/contracts', (req, res) => {
        hr.addContract(db, req.params.id, req.body || {}, hrActor(req));
        res.status(201).json(hrFile(req, req.params.id));
    });
    admin.post('/hr/employees/:id(\\d+)/documents', (req, res) => {
        const docId = hr.addDocument(db, req.params.id, req.body || {}, hrActor(req));
        res.status(201).json({ document_id: docId, ...hrFile(req, req.params.id) });
    });
    admin.get('/hr/document-types', (req, res) => res.json({ types: hr.types(db) }));
    admin.post('/hr/document-types', (req, res) => res.status(201).json({ id: hr.saveType(db, null, req.body || {}), types: hr.types(db) }));
    admin.put('/hr/document-types/:id(\\d+)', (req, res) => res.json({ id: hr.saveType(db, req.params.id, req.body || {}), types: hr.types(db) }));
    admin.get('/hr/documents/attention', (req, res) => res.json({ documents: hr.attention(db, { typeId: req.query.type || null, state: String(req.query.state || '') }) }));
    const hrDoc = (id) => {
        const d = hr.getDocument(db, id);
        if (!d) throw httpError(404, 'الوثيقة غير موجودة');
        return d;
    };
    admin.patch('/hr/documents/:id(\\d+)', (req, res) => {
        const d = hrDoc(req.params.id);
        hr.updateDocument(db, d.id, req.body || {}, hrActor(req));
        res.json(hrFile(req, d.employee_id));
    });
    admin.post('/hr/documents/:id(\\d+)/renew', (req, res) => {
        const d = hrDoc(req.params.id);
        const newId = hr.renewDocument(db, d.id, req.body || {}, hrActor(req));
        res.status(201).json({ document_id: newId, ...hrFile(req, d.employee_id) });
    });
    // A file of a document: sent as the file itself (PDF or a photo, 3 MB at most)
    admin.post('/hr/documents/:id(\\d+)/files', express.raw({ type: ['application/pdf', 'image/*'], limit: '3200kb' }), (req, res) => {
        const d = hrDoc(req.params.id);
        const name = decodeURIComponent(String(req.get('x-file-name') || 'file')).slice(0, 120);
        hr.addFile(db, d.id, { name, mime: String(req.get('content-type') || '').split(';')[0], data: Buffer.isBuffer(req.body) ? req.body : null }, hrActor(req));
        res.status(201).json(hrFile(req, d.employee_id));
    });
    // Opened only through the signed-in panel (never a public link); recorded in the activity log
    admin.get('/hr/documents/:id(\\d+)/files/:fileId(\\d+)', (req, res) => {
        const d = hrDoc(req.params.id);
        const f = hr.file(db, d.id, req.params.fileId);
        if (!f) throw httpError(404, 'الملف غير موجود');
        audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'فتح ملف وثيقة موظف', method: 'GET', path: req.path, details: { document: d.id, file: f.id } });
        res.set({ 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename="doc-${d.id}-${f.id}"` }).type(f.mime).send(Buffer.from(f.data));
    });

    /* ---- الموارد البشرية — المرحلة 2 (src/hr-finance.js): expenses and claims, advances, the employee's statement
       (with the existing petty cash), assets. Approving and paying: managers, never the account that asked. ---- */
    admin.get('/hr/finance/meta', (req, res) => res.json({
        expense_kinds: hrFin.EXPENSE_KINDS, expense_states: hrFin.EXPENSE_STATES, categories: hrFin.DEFAULT_CATEGORIES, pay_methods: hrFin.PAY_METHODS,
        advance_states: hrFin.ADVANCE_STATES, asset_states: hrFin.ASSET_STATES, asset_categories: hrFin.ASSET_CATEGORIES, summary: hrFin.summary(db), manager: isManager(req)
    }));
    admin.get('/hr/expenses', (req, res) => res.json({ expenses: hrFin.expenses(db, { employeeId: req.query.employee || null, status: String(req.query.status || ''), kind: String(req.query.kind || '') }) }));
    admin.post('/hr/employees/:id(\\d+)/expenses', (req, res) => {
        const id = hrFin.addExpense(db, req.params.id, req.body || {}, hrActor(req));
        res.status(201).json({ id, ledger: hrFin.ledger(db, req.params.id) });
    });
    admin.post('/hr/expenses/:id(\\d+)/:action(approve|reject|pay|cancel)', (req, res) => {
        const emp = hrFin.expenseAction(db, req.params.id, req.params.action, req.body || {}, hrActor(req));
        res.json({ ledger: hrFin.ledger(db, emp) });
    });
    admin.get('/hr/advances', (req, res) => res.json({ advances: hrFin.advances(db, { employeeId: req.query.employee || null, status: String(req.query.status || '') }) }));
    admin.post('/hr/employees/:id(\\d+)/advances', (req, res) => {
        const id = hrFin.addAdvance(db, req.params.id, req.body || {}, hrActor(req));
        res.status(201).json({ advance: hrFin.getAdvance(db, id), ledger: hrFin.ledger(db, req.params.id) });
    });
    admin.post('/hr/advances/:id(\\d+)/:action(approve|reject|disburse|repay|reverse|cancel)', (req, res) => {
        const emp = hrFin.advanceAction(db, req.params.id, req.params.action, req.body || {}, hrActor(req));
        res.json({ advance: hrFin.getAdvance(db, req.params.id), ledger: hrFin.ledger(db, emp) });
    });
    admin.get('/hr/employees/:id(\\d+)/ledger', (req, res) => {
        hrEmployee(req, req.params.id);
        const ledger = hrFin.ledger(db, req.params.id);
        // What the employee owes for approved violation decisions: only for whoever may see violations
        if (isManager(req) || req.user.permissions.includes('hr_violations')) ledger.owed_by_employee.violations = hrVio.owedBy(db, req.params.id);
        res.json({ ledger, expenses: hrFin.expenses(db, { employeeId: req.params.id }), advances: hrFin.advances(db, { employeeId: req.params.id }) });
    });
    admin.get('/hr/assets', (req, res) => res.json({ assets: hrFin.assets(db, { status: String(req.query.status || ''), q: String(req.query.q || '') }) }));
    admin.post('/hr/assets', (req, res) => res.status(201).json({ asset: hrFin.getAsset(db, hrFin.saveAsset(db, null, req.body || {}, hrActor(req))) }));
    admin.get('/hr/assets/:id(\\d+)', (req, res) => {
        const a = hrFin.getAsset(db, req.params.id);
        if (!a) throw httpError(404, 'الأصل غير موجود');
        res.json({ asset: a });
    });
    admin.put('/hr/assets/:id(\\d+)', (req, res) => res.json({ asset: hrFin.getAsset(db, hrFin.saveAsset(db, req.params.id, req.body || {}, hrActor(req))) }));
    admin.post('/hr/assets/:id(\\d+)/:action(assign|return|transfer|status)', (req, res) => {
        hrFin.assetAction(db, req.params.id, req.params.action, req.body || {}, hrActor(req));
        res.json({ asset: hrFin.getAsset(db, req.params.id) });
    });

    /* ---- الموارد البشرية — المرحلة 3 (src/hr-violations.js): violations, investigation, decision, appeal, settlement;
       the «hr_violations» section; approving and ruling: a manager other than the one who decided ---- */
    admin.get('/hr/violation-meta', (req, res) => res.json({
        categories: hrVio.CATEGORIES, natures: hrVio.NATURES, states: hrVio.STATES, liability: hrVio.LIABILITY, settle_methods: hrVio.SETTLE_METHODS,
        types: hrVio.types(db), summary: hrVio.summary(db), manager: isManager(req),
        employees: db.prepare("SELECT id, name_ar, emp_no FROM hr_employees WHERE status NOT IN ('archived') ORDER BY name_ar").all(),
        // For «تعويض عن تلف عهدة»: which asset (this section may not open the assets list itself)
        assets: db.prepare("SELECT id, code, description FROM hr_assets WHERE status != 'retired' ORDER BY code").all()
    }));
    admin.get('/hr/violations', (req, res) => res.json({ violations: hrVio.list(db, {
        employeeId: req.query.employee || null, status: String(req.query.status || ''), nature: String(req.query.nature || ''), liability: String(req.query.liability || '') }) }));
    admin.post('/hr/violations', (req, res) => res.status(201).json({ violation: hrVio.get(db, hrVio.create(db, req.body || {}, hrActor(req))) }));
    const hrVioGet = (id) => {
        const v = hrVio.get(db, id);
        if (!v) throw httpError(404, 'المخالفة غير موجودة');
        return v;
    };
    admin.get('/hr/violations/:id(\\d+)', (req, res) => res.json({ violation: hrVioGet(req.params.id) }));
    admin.post('/hr/violations/:id(\\d+)/:action(notify|defence|investigation|decide|approve|appeal|rule_appeal|external_paid|cancel|note)', (req, res) => {
        hrVio.act(db, req.params.id, req.params.action, req.body || {}, hrActor(req));
        res.json({ violation: hrVioGet(req.params.id) });
    });
    admin.post('/hr/violations/:id(\\d+)/settle', (req, res) => {
        hrVio.settle(db, req.params.id, req.body || {}, hrActor(req));
        res.json({ violation: hrVioGet(req.params.id) });
    });
    admin.post('/hr/violations/:id(\\d+)/settlements/:sid(\\d+)/reverse', (req, res) => {
        hrVio.reverseSettlement(db, req.params.id, req.params.sid, (req.body || {}).reason, hrActor(req));
        res.json({ violation: hrVioGet(req.params.id) });
    });
    admin.get('/hr/deduction-rules', (req, res) => res.json({ rules: hrVio.rules(db) }));
    admin.post('/hr/deduction-rules', (req, res) => res.status(201).json({ id: hrVio.addRule(db, req.body || {}, hrActor(req)), rules: hrVio.rules(db) }));
    admin.post('/hr/deduction-rules/:id(\\d+)/:action(approve|retire)', (req, res) => {
        hrVio.ruleAction(db, req.params.id, req.params.action, hrActor(req));
        res.json({ rules: hrVio.rules(db) });
    });

    /* ---- الموارد البشرية — المرحلة 4 (src/hr-incentives.js): commission policies with versions, the month's
       calculation (once per event), approval by a manager other than the one who calculated. Managers only. ---- */
    admin.get('/hr/incentives/meta', (req, res) => {
        const month = String(req.query.month || bonuses.thisMonth());
        res.json({ kinds: hrInc.KINDS, bases: hrInc.BASES, states: hrInc.STATES, summary: hrInc.summary(db, month), cutover: hrInc.cutover(db), conflicts: hrInc.conflicts(db, month),
            users: db.prepare('SELECT id, display_name, role FROM staff_users WHERE active = 1 ORDER BY display_name').all() });
    });
    admin.get('/hr/incentives/policies', (req, res) => res.json({ policies: hrInc.policies(db) }));
    // HR-F07: the cutover month from «المكافآت والعمولات» — proposed by a manager, approved by another
    admin.post('/hr/incentives/cutover', (req, res) => res.json({ cutover: hrInc.proposeCutover(db, String((req.body || {}).month || ''), hrActor(req)) }));
    admin.post('/hr/incentives/cutover/approve', (req, res) => res.json({ cutover: hrInc.approveCutover(db, hrActor(req)) }));
    admin.post('/hr/incentives/policies', (req, res) => res.status(201).json({ id: hrInc.createPolicy(db, req.body || {}, hrActor(req)), policies: hrInc.policies(db) }));
    admin.post('/hr/incentives/policies/:id(\\d+)/versions', (req, res) => {
        hrInc.addVersion(db, req.params.id, req.body || {}, hrActor(req));
        res.status(201).json({ policies: hrInc.policies(db) });
    });
    admin.post('/hr/incentives/versions/:id(\\d+)/:action(approve|retire)', (req, res) => {
        hrInc.versionAction(db, req.params.id, req.params.action, hrActor(req));
        res.json({ policies: hrInc.policies(db) });
    });
    admin.post('/hr/incentives/import', (req, res) => {
        const result = hrInc.importPlans(db, hrActor(req), String((req.body || {}).effective_from || bonuses.thisMonth()));
        res.json({ made: result.made, drafted: result.drafted, report: result.report, policies: hrInc.policies(db) });
    });
    admin.post('/hr/incentives/calculate', (req, res) => {
        const month = String((req.body || {}).month || '');
        res.json({ result: hrInc.calculate(db, month, hrActor(req)), transactions: hrInc.transactions(db, { period: month }) });
    });
    admin.get('/hr/incentives/transactions', (req, res) => res.json({ transactions: hrInc.transactions(db, { period: String(req.query.month || ''), status: String(req.query.status || ''), userId: req.query.user || null }) }));
    admin.post('/hr/incentives/transactions/approve', (req, res) => {
        const ids = Array.isArray((req.body || {}).ids) ? req.body.ids : [];
        res.json({ approved: hrInc.approveTxns(db, ids, hrActor(req)) });
    });

    /* ---- الموارد البشرية — المرحلة 5 (src/hr-payroll.js): salary structures, runs, payslips, the bank CSV, payments.
       The «payroll» section; approving and paying: managers, never the one who calculated / wrote it ---- */
    admin.get('/hr/payroll/meta', (req, res) => res.json({
        components: hrPay.components(db), categories: hrPay.CATEGORIES, states: hrPay.RUN_STATES, manual: hrPay.MANUAL, rules: hrPay.rules(db), manager: isManager(req),
        // A manual deduction needs one of these (HR-F04)
        deduction_rules: db.prepare("SELECT id, title, nature, max_percent, legal_reference, effective_from, effective_to FROM hr_deduction_rules WHERE status = 'approved' ORDER BY title").all(),
        employees: db.prepare("SELECT id, name_ar, emp_no, status FROM hr_employees WHERE status != 'archived' ORDER BY name_ar").all()
    }));
    admin.get('/hr/payroll/structures/:employeeId(\\d+)', (req, res) => res.json({ structures: hrPay.structures(db, req.params.employeeId) }));
    admin.post('/hr/payroll/structures/:employeeId(\\d+)', (req, res) => {
        hrPay.addStructure(db, req.params.employeeId, req.body || {}, hrActor(req));
        res.status(201).json({ structures: hrPay.structures(db, req.params.employeeId) });
    });
    admin.post('/hr/payroll/structures/:id(\\d+)/approve', (req, res) => {
        const emp = hrPay.approveStructure(db, req.params.id, hrActor(req));
        res.json({ structures: hrPay.structures(db, emp) });
    });
    admin.post('/hr/payroll/rules', (req, res) => res.status(201).json({ id: hrPay.addRule(db, req.body || {}, hrActor(req)), rules: hrPay.rules(db) }));
    admin.post('/hr/payroll/rules/:id(\\d+)/:action(approve|retire)', (req, res) => { hrPay.ruleAction(db, req.params.id, req.params.action, hrActor(req)); res.json({ rules: hrPay.rules(db) }); });
    admin.get('/hr/payroll/runs', (req, res) => res.json({ runs: hrPay.runs(db) }));
    admin.post('/hr/payroll/runs', (req, res) => res.status(201).json({ run: hrPay.getRun(db, hrPay.createRun(db, req.body || {}, hrActor(req)), { fullBank: isManager(req) }) }));
    admin.get('/hr/payroll/runs/:id(\\d+)', (req, res) => res.json({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) }));
    admin.post('/hr/payroll/runs/:id(\\d+)/calculate', (req, res) => { hrPay.calculate(db, req.params.id, hrActor(req)); res.json({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) }); });
    admin.post('/hr/payroll/runs/:id(\\d+)/lines', (req, res) => { hrPay.addManualLine(db, req.params.id, req.body || {}, hrActor(req)); res.json({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) }); });
    admin.delete('/hr/payroll/runs/:id(\\d+)/lines/:lineId(\\d+)', (req, res) => { hrPay.removeManualLine(db, req.params.id, req.params.lineId, hrActor(req)); res.json({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) }); });
    admin.post('/hr/payroll/runs/:id(\\d+)/:action(submit|approve|reopen|close)', (req, res) => {
        hrPay.action(db, req.params.id, req.params.action, req.body || {}, hrActor(req));
        // Phase 7: «كشف راتبك جاهز للاطلاع» — no amount, no account number; the link needs signing in
        if (req.params.action === 'approve') {
            const keys = db.prepare('SELECT e.user_id FROM hr_payroll_employees pe JOIN hr_employees e ON e.id = pe.employee_id WHERE pe.run_id = ? AND e.user_id IS NOT NULL').all(Number(req.params.id)).map((r) => `u:${r.user_id}`);
            if (keys.length) push.send(db, keys, { title: 'الرواتب', body: 'كشف راتبك جاهز للاطلاع', url: '/admin#tab=wallet', tag: 'hr-payslip' }).catch(() => {});
        }
        res.json({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) });
    });
    admin.post('/hr/payroll/runs/:id(\\d+)/pay', (req, res) => { hrPay.pay(db, req.params.id, req.body || {}, hrActor(req)); res.json({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) }); });
    // The bank file: a plain CSV (not WPS — see docs/hr); managers only; the download is in the activity log
    // 3.82.1 (HR-F02): a bank transfer batch is created with POST — what is still owed, once; GET only downloads a kept
    // copy (historical, creates nothing). A batch waits for the bank's result: reconciled per employee or cancelled.
    const runOut = (req) => ({ run: hrPay.getRun(db, req.params.id, { fullBank: isManager(req) }) });
    admin.post('/hr/payroll/runs/:id(\\d+)/bank-batches', (req, res) => {
        const b = hrPay.createBatch(db, req.params.id, hrActor(req));
        audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'إنشاء دفعة تحويل رواتب للبنك', method: 'POST', path: req.path, details: { run: Number(req.params.id), batch: b.id } });
        res.status(201).json({ batch_id: b.id, exceptions: b.exceptions, ...runOut(req) });
    });
    const sendBatch = (req, res, batchId) => {
        const f = hrPay.batchFile(db, req.params.id, batchId, hrActor(req));
        audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: 'تنزيل نسخة دفعة رواتب للبنك (للتدقيق)', method: 'GET', path: req.path, details: { run: Number(req.params.id), batch: f.batch.id } });
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="payroll-${Number(req.params.id)}-batch-${f.batch.id}${f.batch.status === 'open' ? '' : '-history'}.csv"`, 'Cache-Control': 'no-store' }).send(f.csv);
    };
    admin.get('/hr/payroll/runs/:id(\\d+)/bank-batches/:batchId(\\d+).csv', (req, res) => sendBatch(req, res, req.params.batchId));
    // The latest batch's kept copy (the former «bank.csv»: it no longer creates anything)
    admin.get('/hr/payroll/runs/:id(\\d+)/bank.csv', (req, res) => sendBatch(req, res, null));
    admin.post('/hr/payroll/runs/:id(\\d+)/bank-batches/:batchId(\\d+)/reconcile', (req, res) => { hrPay.reconcileBatch(db, req.params.id, req.params.batchId, (req.body || {}).results, hrActor(req)); res.json(runOut(req)); });
    admin.post('/hr/payroll/runs/:id(\\d+)/bank-batches/:batchId(\\d+)/cancel', (req, res) => { hrPay.cancelBatch(db, req.params.id, req.params.batchId, (req.body || {}).reason, hrActor(req)); res.json(runOut(req)); });
    admin.post('/hr/payroll/runs/:id(\\d+)/payments/:paymentId(\\d+)/reverse', (req, res) => { hrPay.reversePayment(db, req.params.id, req.params.paymentId, (req.body || {}).reason, hrActor(req)); res.json(runOut(req)); });
    // HR-F05: the destination of an approved net changes only through a request approved by another account
    admin.post('/hr/payroll/runs/:id(\\d+)/instructions', (req, res) => { hrPay.requestInstruction(db, req.params.id, (req.body || {}).employee_id, (req.body || {}).reason, hrActor(req)); res.status(201).json(runOut(req)); });
    admin.post('/hr/payroll/runs/:id(\\d+)/instructions/:changeId(\\d+)/:action(approve|reject)', (req, res) => { hrPay.decideInstruction(db, req.params.changeId, req.params.action === 'approve', hrActor(req)); res.json(runOut(req)); });
    admin.get('/hr/payroll/runs/:id(\\d+)/payslips/:employeeId(\\d+).pdf', (req, res) => {
        res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' });
        hrPay.payslip(db, req.params.id, req.params.employeeId, getSettings(db), res);
    });
    // The employee's own payslip: only their own, only of an approved run
    admin.get('/hr/me/payslips/:runId(\\d+).pdf', (req, res) => {
        const file = hr.mine(db, req.user.id);
        if (!file) throw httpError(404, 'لا يوجد ملف موظف مرتبط بحسابك');
        if (!hrPay.myPayslips(db, file.employee.id).some((p) => p.run_id === Number(req.params.runId))) throw httpError(404, 'لا توجد قسيمة');
        res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' });
        hrPay.payslip(db, req.params.runId, file.employee.id, getSettings(db), res);
    });

    /* ---- الموارد البشرية — المرحلة 6 (src/hr-time.js): attendance, leave, overtime, end of service. The «hr» section;
       rules and money approvals: managers, never the one who wrote them. No legal number is assumed. ---- */
    const timeActor = (req) => ({ ...hrActor(req), hr: true });
    const notifyLeave = (r) => {
        if (r && r.notify) push.send(db, [`u:${r.notify.user_id}`], { title: 'طلب الإجازة', body: r.notify.text, url: '/admin#tab=wallet', tag: 'hr-leave' }).catch(() => {});
    };
    admin.get('/hr/time/meta', (req, res) => res.json({
        settings: hrTime.settings(db), leave_types: hrTime.leaveTypes(db), leave_states: hrTime.LEAVE_STATES, attendance_states: hrTime.ATTENDANCE_STATES,
        overtime_kinds: hrTime.OT_KINDS, overtime_states: hrTime.OT_STATES, overtime_rules: hrTime.overtimeRules(db), eos_rules: hrTime.eosRules(db),
        eos_categories: hrTime.EOS_CATEGORIES, eos_reasons: hrTime.EOS_REASONS, summary: hrTime.summary(db), manager: isManager(req),
        components: hrPay.components(db).filter((c) => c.category === 'earning_fixed'),
        employees: db.prepare("SELECT id, name_ar, emp_no, status FROM hr_employees WHERE status != 'archived' ORDER BY name_ar").all()
    }));
    admin.post('/hr/time/settings', (req, res) => res.json({ settings: hrTime.saveSettings(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/time/leave-types', (req, res) => { hrTime.saveLeaveType(db, req.body || {}, hrActor(req)); res.json({ leave_types: hrTime.leaveTypes(db) }); });
    admin.post('/hr/time/allocations', (req, res) => res.status(201).json({ id: hrTime.allocate(db, req.body || {}, hrActor(req)) }));
    admin.get('/hr/time/balances/:employeeId(\\d+)', (req, res) => res.json({ balances: hrTime.balances(db, req.params.employeeId, Number(req.query.year) || Number(new Date().toISOString().slice(0, 4))) }));
    admin.get('/hr/time/leaves', (req, res) => res.json({ leaves: hrTime.leaves(db, { employeeId: req.query.employee || null, status: req.query.status || '', month: req.query.month || '' }) }));
    admin.post('/hr/time/leaves', (req, res) => res.status(201).json({ id: hrTime.requestLeave(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/time/leaves/:id(\\d+)/:action(approve|reject|cancel)', (req, res) => {
        const r = hrTime.leaveAction(db, req.params.id, req.params.action, req.body || {}, timeActor(req));
        notifyLeave(r);
        res.json({ ok: true });
    });
    admin.get('/hr/time/attendance', (req, res) => res.json(hrTime.attendance(db, { month: String(req.query.month || ''), employeeId: req.query.employee || null })));
    admin.post('/hr/time/attendance', (req, res) => res.json({ id: hrTime.saveAttendance(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/time/attendance/import', (req, res) => res.json(hrTime.importAttendance(db, (req.body || {}).csv, hrActor(req), { dryRun: Boolean((req.body || {}).dry_run) })));
    admin.get('/hr/time/overtime', (req, res) => res.json({ overtime: hrTime.overtime(db, { month: req.query.month || '', status: req.query.status || '', employeeId: req.query.employee || null }) }));
    admin.post('/hr/time/overtime', (req, res) => res.status(201).json({ id: hrTime.addOvertime(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/time/overtime/:id(\\d+)/:action(approve|reject)', (req, res) => { hrTime.overtimeAction(db, req.params.id, req.params.action, hrActor(req)); res.json({ ok: true }); });
    admin.post('/hr/time/overtime-rules', (req, res) => res.status(201).json({ id: hrTime.addOvertimeRule(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/time/overtime-rules/:id(\\d+)/:action(approve|retire)', (req, res) => { hrTime.overtimeRuleAction(db, req.params.id, req.params.action, hrActor(req)); res.json({ ok: true }); });
    admin.post('/hr/time/eos-rules', (req, res) => res.status(201).json({ id: hrTime.addEosRule(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/time/eos-rules/:id(\\d+)/:action(approve|retire)', (req, res) => { hrTime.eosRuleAction(db, req.params.id, req.params.action, hrActor(req)); res.json({ ok: true }); });
    admin.get('/hr/time/settlements', (req, res) => res.json({ settlements: hrTime.settlements(db) }));
    admin.post('/hr/time/settlements', (req, res) => res.status(201).json({ settlement: hrTime.getSettlement(db, hrTime.prepareSettlement(db, req.body || {}, hrActor(req))) }));
    admin.get('/hr/time/settlements/:id(\\d+)', (req, res) => res.json({ settlement: hrTime.getSettlement(db, req.params.id) }));
    admin.post('/hr/time/settlements/:id(\\d+)/:action(refresh|approve|pay|cancel)', (req, res) => {
        hrTime.settlementAction(db, req.params.id, req.params.action, req.body || {}, hrActor(req));
        res.json({ settlement: hrTime.getSettlement(db, req.params.id) });
    });
    admin.get('/hr/time/settlements/:id(\\d+)/:kind(statement|certificate).pdf', (req, res) => {
        res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' });
        hrTime.settlementPdf(db, req.params.id, req.params.kind, getSettings(db), res);
    });
    // The employee's own: balances, requests (a request for themselves only), overtime
    const myFile = (req) => {
        const file = hr.mine(db, req.user.id);
        if (!file) throw httpError(404, 'لا يوجد ملف موظف مرتبط بحسابك');
        return file.employee;
    };
    admin.get('/hr/me/leave', (req, res) => res.json(hrTime.mine(db, myFile(req).id)));
    admin.post('/hr/me/leave', (req, res) => {
        const b = req.body || {};
        res.status(201).json({ id: hrTime.requestLeave(db, { type_id: b.type_id, from_date: b.from_date, to_date: b.to_date, reason: b.reason, employee_id: myFile(req).id }, hrActor(req)) });
    });
    admin.post('/hr/me/leave/:id(\\d+)/cancel', (req, res) => {
        const me = myFile(req);
        const r = hrTime.leaves(db, { employeeId: me.id }).find((x) => x.id === Number(req.params.id));
        if (!r) throw httpError(404, 'الطلب غير موجود');
        if (r.status !== 'requested') throw httpError(400, 'يُلغى الطلب قبل مراجعته فقط');
        hrTime.leaveAction(db, r.id, 'cancel', {}, { ...hrActor(req), manager: false, hr: false });
        res.json({ ok: true });
    });

    /* ---- الموارد البشرية — المرحلة 7 (src/hr-reports.js): dashboard, actual cost, reports, performance indicators,
       the employee's portal. Each report is checked per section here, the same rule for the screen and the file ---- */
    admin.get('/hr/reports/dashboard', (req, res) => res.json(hrReports.dashboard(db, { month: String(req.query.month || new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7)) }, req.user)));
    // The dashboard's cost summary (the «cost» report itself is /hr/reports/cost)
    admin.get('/hr/reports/cost-summary', (req, res) => res.json(hrReports.cost(db, { month: String(req.query.month || '') || undefined }, req.user)));
    admin.get('/hr/reports', (req, res) => res.json({ reports: hrReports.reportList(req.user) }));
    // Phase 8: what the management still has to decide before the payroll is used (managers and the payroll section)
    admin.get('/hr/reports/readiness', (req, res) => {
        if (!hrReports.access(req.user).money) throw httpError(403, 'للإدارة وقسم «الرواتب»');
        res.json(hrReports.readiness(db));
    });
    // 3.82.1: financial integrity — read-only diagnosis of payments, batches, accounts, deductions and commissions (managers)
    admin.get('/hr/reports/integrity', (req, res) => {
        if (!hrReports.access(req.user).manager) throw httpError(403, 'تقرير السلامة المالية للإدارة');
        res.json(hrReports.integrity(db));
    });
    admin.get('/hr/reports/:key([a-z_]+).csv', (req, res) => {
        const r = hrReports.report(db, req.params.key, { from: req.query.from, to: req.query.to }, req.user);
        audit.record(db, { user_id: req.user.id ?? null, actor: staffName(req), ip: req.ip, action: `تصدير تقرير: ${r.title}`, method: 'GET', path: req.path, details: { report: r.key, ...r.filters, rows: r.rows.length } });
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="hr-${r.key}.csv"`, 'Cache-Control': 'no-store' }).send(r.csv);
    });
    admin.get('/hr/reports/:key([a-z_]+)', (req, res) => {
        const r = hrReports.report(db, req.params.key, { from: req.query.from, to: req.query.to }, req.user);
        res.json({ key: r.key, title: r.title, filters: r.filters, columns: r.columns, rows: r.rows.slice(0, 500), total_rows: r.rows.length });
    });
    admin.get('/hr/kpis', (req, res) => res.json({ kpis: hrReports.kpis(db), sources: hrReports.KPI_SOURCES, results: hrReports.kpiResults(db, { period: String(req.query.period || new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7)) }),
        employees: db.prepare("SELECT id, name_ar, emp_no FROM hr_employees WHERE status NOT IN ('archived', 'terminated') ORDER BY name_ar").all() }));
    admin.post('/hr/kpis', (req, res) => { hrReports.saveKpi(db, req.body || {}, hrActor(req)); res.json({ kpis: hrReports.kpis(db) }); });
    admin.post('/hr/kpis/results', (req, res) => res.json({ id: hrReports.setResult(db, req.body || {}, hrActor(req)) }));
    admin.post('/hr/kpis/results/:id(\\d+)/approve', (req, res) => { hrReports.reviewResult(db, req.params.id, hrActor(req)); res.json({ ok: true }); });
    // The employee's portal: their own money, custody and results; requests for themselves only
    admin.get('/hr/me/portal', (req, res) => res.json(hrReports.portal(db, myFile(req))));
    admin.post('/hr/me/advance', (req, res) => {
        const b = req.body || {};
        const reason = String(b.reason || '').trim();
        if (!reason) throw httpError(400, 'اكتب سبب طلب السلفة');
        const id = hrFin.addAdvance(db, myFile(req).id, { amount: b.amount, installments: b.installments, first_month: b.first_month,
            agreement: `طلب الموظف عبر البوابة: ${reason} — يُوثَّق الاتفاق النهائي عند الاعتماد` }, hrActor(req));
        res.status(201).json({ id });
    });
    admin.post('/hr/me/claim', (req, res) => {
        const b = req.body || {};
        const id = hrFin.addExpense(db, myFile(req).id, { kind: 'claim', category: b.category, reason: b.reason, expense_date: b.expense_date, amount: b.amount }, hrActor(req));
        res.status(201).json({ id });
    });
    // The employee's own defence (while under investigation) or objection (after the decision) to a violation they were told of
    admin.post('/hr/me/violations/:id(\\d+)/:action(defence|appeal)', (req, res) => {
        const me = myFile(req);
        if (!hrVio.mine(db, me.id).some((v) => v.id === Number(req.params.id))) throw httpError(404, 'المخالفة غير موجودة');
        const text = String((req.body || {}).text || '').trim();
        if (!text) throw httpError(400, 'اكتب نصك');
        hrVio.act(db, req.params.id, req.params.action, { text: `قدّمه الموظف عبر البوابة: ${text}` }, { ...hrActor(req), manager: false });
        res.json({ ok: true });
    });

    /* ---- Monthly commissions (managers only: the route is not mapped to a section); each employee sees their own ---- */
    admin.get('/bonuses', (req, res) => {
        const month = String(req.query.month || bonuses.thisMonth());
        const shared = {}; // the invoices are read once for the statement and its six months of history
        const s = bonuses.statement(db, month, shared);
        res.json({ ...s, history: bonuses.history(db, month, 6, shared) });
    });
    // The dashboard: this month in a few figures (managers)
    admin.get('/bonuses/summary', (req, res) => {
        const s = bonuses.statement(db, bonuses.thisMonth());
        res.json({ period: s.period, stats: s.stats, totals: s.totals, set_up: s.people.some((p) => p.percent > 0) });
    });
    admin.put('/bonuses/plan/:userId', (req, res) => res.json(bonuses.setPlan(db, req.params.userId, req.body || {}, hrActor(req))));
    admin.post('/bonuses/:month/approve', (req, res) => res.json(bonuses.approve(db, req.params.month, staffName(req))));
    admin.delete('/bonuses/:month/approve', (req, res) => res.json(bonuses.unapprove(db, req.params.month)));
    admin.get('/me/bonus', (req, res) => res.json({ bonus: bonuses.mine(db, req.user, String(req.query.month || bonuses.thisMonth())) }));

    /* ---- Customer follow-up (WhatsApp, website chat, calculators) ---- */

    // The employee writing: the signed-in account. Only the general manager's ADMIN_TOKEN may name
    // someone else (X-Staff-Name), e.g. for an integration writing on an employee's behalf.
    const staffName = (req) => {
        if (!req.user.owner) return req.user.display_name;
        let name = '';
        try { name = decodeURIComponent(String(req.get('X-Staff-Name') || '')); } catch { /* ignore */ }
        return name.trim().slice(0, 80) || 'المدير العام';
    };
    // Employees limited to their own customers never see (or change) the others'
    const leadFor = (req, id) => {
        const data = leads.detail(db, id);
        if (!staff.seesLead(req.user, data.lead)) throw httpError(404, 'العميل غير موجود');
        return data;
    };
    const assignableStaff = () => [...new Set([
        ...staff.list(db).filter((u) => u.active && (u.role === 'manager' || u.permissions.includes('leads'))).map((u) => u.display_name),
        ...(getSettings(db).staff_members || [])
    ])];

    admin.get('/leads', (req, res) => {
        const q = req.query;
        res.json({
            leads: leads.list(db, {
                status: String(q.status || ''), assigned: String(q.assigned || ''), channel: String(q.channel || ''),
                q: String(q.q || '').trim().slice(0, 60), open: q.open === '1',
                mineOf: req.user.leads_scope === 'mine' ? req.user.display_name : null,
                attention: q.attention === '1', overdue: q.overdue === '1', staleDays: getSettings(db).follow_up_stale_days
            }),
            stale_days: getSettings(db).follow_up_stale_days,
            statuses: leads.STATUSES, note_kinds: leads.NOTE_KINDS, channels: leads.CHANNELS,
            staff: assignableStaff(),
            me: { name: staffName(req), scope: req.user.leads_scope },
            can_reply_whatsapp: mazbot.hasLogin()
        });
    });

    const withPause = (data) => {
        const p = autoreply.stateOf(db, data.lead.phone);
        const c = customers.byPhone(db, data.lead.phone);
        return {
            ...data,
            customer_id: c ? c.id : null,
            agent_paused_until: p ? p.until : null,
            agent_stop: p ? { kind: p.kind, until: p.until, forever: p.forever, reason: p.reason, by: p.created_by, at: p.created_at } : null
        };
    };
    admin.get('/leads/:id', (req, res) => res.json(withPause(leadFor(req, req.params.id))));
    /* An employee switches the assistant off for this customer: for good, or until a date */
    admin.put('/leads/:id/pause', (req, res) => {
        const { lead } = leadFor(req, req.params.id);
        if (!lead.phone) throw httpError(400, 'لا يوجد رقم واتساب لهذا العميل');
        const b = req.body || {};
        autoreply.stop(db, lead.phone, { until: b.forever ? null : b.until, reason: b.reason, by: staffName(req) });
        leads.addNote(db, lead.id, { kind: 'note', text: `⏸ أُوقف الرد الآلي لهذا العميل ${b.forever ? 'دائماً' : 'حتى ' + String(b.until).slice(0, 10)}${b.reason ? ' — ' + String(b.reason).slice(0, 200) : ''}` }, staffName(req), { system: true });
        res.json(withPause(leads.detail(db, lead.id)));
    });
    admin.delete('/leads/:id/pause', (req, res) => {
        const { lead } = leadFor(req, req.params.id);
        if (lead.phone) mazbotInbox.unpause(db, String(lead.phone).replace(/\D/g, ''));
        res.json(withPause(leads.detail(db, lead.id)));
    });

    admin.patch('/leads/:id', (req, res) => {
        const { lead: before } = leadFor(req, req.params.id);
        if (Object.prototype.hasOwnProperty.call(req.body || {}, 'assigned_to')) {
            const assigned = String((req.body || {}).assigned_to || '').trim();
            if (assigned && !assignableStaff().includes(assigned)) throw httpError(400, 'الموظف المعيّن غير موجود أو غير مفعّل');
        }
        const out = leads.update(db, req.params.id, req.body || {}, staffName(req));
        const after = db.prepare('SELECT * FROM leads WHERE id = ?').get(before.id);
        if (after && after.assigned_to && after.assigned_to !== before.assigned_to) push.leadAssigned(db, after, staffName(req)).catch(() => {});
        res.json(withPause(out));
    });

    /* ---- This device's notifications (any signed-in account, the technicians included) ---- */
    admin.get('/me/push', (req, res) => res.json({ public_key: push.publicKey(db), devices: push.devices(db, req.user) }));
    admin.post('/me/push', (req, res) => {
        const b = req.body || {};
        res.status(201).json({ devices: push.subscribe(db, req.user, b.subscription, String(b.device || req.get('user-agent') || '')) });
    });
    admin.delete('/me/push', (req, res) => res.json({ devices: push.unsubscribe(db, req.user, (req.body || {}).endpoint) }));
    admin.post('/me/push/test', asyncRoute(async (req, res) => {
        if (!push.devices(db, req.user).length) throw httpError(400, 'لا يوجد جهاز مشترك لهذا الحساب — فعّل الإشعارات أولاً');
        const report = [];
        const sent = await push.send(db, [push.keyOf(req.user)], { title: '🔔 تجربة الإشعارات', body: 'وصلت الإشعارات إلى هذا الجهاز ✓', url: '/admin', tag: 'test' }, { report });
        // Nothing was accepted: say what the push service answered
        if (!sent) throw httpError(502, 'لم تقبل خدمة الإشعارات الإرسال: ' + (report.map((r) => `${r.device || 'جهاز'}: ${r.error}`).join(' — ') || 'الجهاز لم يعد مشتركاً، فعّل الإشعارات من جديد'));
        res.json({ sent, failed: report, devices: push.devices(db, req.user) });
    }));

    admin.post('/leads/:id/notes', (req, res) => {
        leadFor(req, req.params.id);
        const b = req.body || {};
        leads.addNote(db, req.params.id, { kind: b.kind, text: b.text }, staffName(req));
        res.status(201).json(withPause(leads.detail(db, req.params.id)));
    });

    /* An employee answers a WhatsApp customer through MazBot; the AI agent steps back for a while */
    admin.post('/leads/:id/reply', asyncRoute(async (req, res) => {
        const { lead } = leadFor(req, req.params.id);
        const text = String((req.body || {}).text || '').trim().slice(0, 2000);
        if (!text) throw httpError(400, 'اكتب الرسالة');
        if (!lead.phone) throw httpError(400, 'لا يوجد رقم واتساب لهذا العميل');
        if (!mazbot.hasLogin()) throw httpError(503, 'ربط MazBot غير مكتمل (MAZBOT_API_KEY / MAZBOT_STAFF_EMAIL / MAZBOT_STAFF_PASSWORD)');
        const r = await mazbot.sendTextToPhone(String(lead.phone).replace(/\D/g, ''), text);
        if (!r.ok) {
            throw httpError(502, 'تعذر الإرسال عبر MazBot: ' + r.error +
                ' — إذا مرّ أكثر من 24 ساعة على آخر رسالة من العميل فواتساب لا يسمح إلا بالقوالب.');
        }
        leads.staffMessage(db, lead.id, text, staffName(req));
        if ((req.body || {}).pause_agent !== false) mazbotInbox.pause(db, String(lead.phone).replace(/\D/g, ''));
        res.status(201).json(withPause(leads.detail(db, lead.id)));
    }));

    /* One quote, to show it on screen (the same data the PDF is drawn from) */
    /* «عرض السعر جاهز»: the quote's page link to the customer from the company's number */
    /* «تذكير بانتهاء العرض» (managers only: the route is not mapped to a section): who will get it, and send it */
    admin.get('/promo-reminders', (req, res) => res.json(require('./promo-reminders').list(db)));
    admin.post('/promo-reminders/send', asyncRoute(async (req, res) => {
        const pr = require('./promo-reminders');
        const r = await pr.send(db, { origin: systemOrigin(req, db), by: staffName(req) });
        res.json({ ...r, list: pr.list(db) });
    }));
    // One customer of the list (the button on their row): the same send, the same rules
    admin.post('/promo-reminders/:quoteId/send', asyncRoute(async (req, res) => {
        const pr = require('./promo-reminders');
        const r = await pr.sendQuote(db, req.params.quoteId, { origin: systemOrigin(req, db), by: staffName(req) });
        res.json({ ...r, list: pr.list(db) });
    }));
    /* «تذكير العملاء بلا عرض سعر» (managers only: the route is not mapped to a section) */
    admin.get('/lead-reminders', (req, res) => res.json(require('./lead-reminders').list(db)));
    admin.post('/lead-reminders/send', asyncRoute(async (req, res) => {
        const lr = require('./lead-reminders');
        const r = await lr.send(db, { by: staffName(req) });
        res.json({ ...r, list: lr.list(db) });
    }));
    admin.post('/lead-reminders/:leadId/send', asyncRoute(async (req, res) => {
        const lr = require('./lead-reminders');
        const r = await lr.sendLead(db, req.params.leadId, { by: staffName(req) });
        res.json({ ...r, list: lr.list(db) });
    }));
    /* «طلبات نموذج واتساب»: what customers sent in the WhatsApp form, with the raw event */
    // An employee limited to their own customers sees and handles only theirs, as in quotes and follow-up
    const formFor = (req, id) => {
        const forms = require('./whatsapp-forms');
        forms.ensureTable(db);
        const row = db.prepare('SELECT id, phone FROM whatsapp_form_submissions WHERE id = ?').get(Number(id));
        if (!row || !staff.seesPhones(db, req.user, [row.phone])) throw httpError(404, 'الطلب غير موجود');
        return row.id;
    };
    admin.get('/whatsapp-forms', (req, res) => res.json(require('./whatsapp-forms').list(db, {
        status: String(req.query.status || ''),
        visible: req.user.leads_scope === 'mine' ? (s) => staff.seesPhones(db, req.user, [s.phone]) : null
    })));
    admin.get('/whatsapp-forms/:id', (req, res) => res.json(require('./whatsapp-forms').get(db, formFor(req, req.params.id), { raw: true })));
    admin.post('/whatsapp-forms/:id/reprocess', asyncRoute(async (req, res) => {
        const forms = require('./whatsapp-forms');
        const id = formFor(req, req.params.id);
        await forms.processSubmission(db, id);
        res.json(forms.get(db, id, { raw: true }));
    }));
    admin.patch('/whatsapp-forms/:id', (req, res) => res.json(require('./whatsapp-forms').setStatus(db, formFor(req, req.params.id), String((req.body || {}).status || ''))));
    admin.post('/quotes/:id/whatsapp', asyncRoute(async (req, res) => {
        const row = notCancelled(quoteFor(req, req.params.id));
        if (!row.access_key) throw httpError(400, 'هذا العرض بلا رابط للعميل');
        const r = await customerNotify.sendQuote(db, parseQuote(row), { link: systemOrigin(req, db) + quotePage.path(row), by: staffName(req) });
        res.json({ ...r, messages: customerNotify.quoteHistory(db, row.id) });
    }));
    admin.get('/quotes/:id', (req, res) => {
        const row = quoteFor(req, req.params.id);
        const { access_key, ...q } = parseQuote(row);
        const inv = invoices.activeForQuote(db, q.id);
        res.json({
            ...q, customer_url: access_key ? quotePage.path(row) : null,
            messages: customerNotify.quoteHistory(db, q.id), wa: customerNotify.quoteStatus(),
            expired: Boolean(q.valid_until && q.valid_until < leads.localToday() && ['new', 'contacted'].includes(q.status)),
            invoice: inv ? { id: inv.id, number: inv.number } : null
        });
    });

    admin.get('/quotes/:id/pdf', (req, res) => {
        const row = quoteFor(req, req.params.id);
        sendPdf(res, parseQuote(row), getSettings(db));
    });

    /* ---- Door configurator: shutter types, accessory classes, locations ---- */

    admin.get('/configurator', (req, res) => {
        const catalog = doors.loadCatalog(db, { includeInactive: true });
        res.json({ shutter_types: catalog.types, accessory_groups: catalog.groups });
    });

    /* All-or-nothing writes for a parent row and its children */
    const tx = (fn) => {
        db.exec('BEGIN');
        try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    };

    const text = (v, max = 2000) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
    const requireProduct = (id) => {
        if (!getProduct(id)) throw httpError(400, 'منتج غير موجود');
        return Number(id);
    };

    /* Insert/update child rows by id and delete the ones no longer listed (keeps ids stable) */
    const syncChildren = (table, parentCol, parentId, rows, cols) => {
        const keep = rows.filter((r) => r.id).map((r) => Number(r.id));
        const existing = db.prepare(`SELECT id FROM ${table} WHERE ${parentCol} = ?`).all(parentId).map((r) => r.id);
        for (const id of existing) if (!keep.includes(id)) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
        rows.forEach((r, i) => {
            const values = cols.map((c) => r[c]);
            if (r.id && existing.includes(Number(r.id))) {
                db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')}, sort_order = ? WHERE id = ?`)
                    .run(...values, i, Number(r.id));
            } else {
                db.prepare(`INSERT INTO ${table} (${parentCol}, ${cols.join(', ')}, sort_order) VALUES (?, ${cols.map(() => '?').join(', ')}, ?)`)
                    .run(parentId, ...values, i);
            }
        });
    };

    const parseShutterType = (b) => {
        if (!text(b.name)) throw httpError(400, 'اسم نوع البوابة مطلوب');
        const nonNegative = (v, label, nullable = false) => {
            if (nullable && (v === '' || v == null)) return null;
            const n = Number(v) || 0;
            if (n < 0) throw httpError(400, `${label} لا يمكن أن يكون سالباً`);
            return n;
        };
        const variants = (b.variants || []).map((v) => {
            if (!text(v.label)) throw httpError(400, 'اكتب اسم السماكة / الدرجة لكل شريحة');
            const product = getProduct(v.product_id);
            if (!product || product.category !== 'slat') throw httpError(400, 'اختر منتج شرائح لكل سماكة');
            return {
                id: v.id, label: text(v.label, 80), product_id: product.id, description: text(v.description),
                width_add_cm: nonNegative(v.width_add_cm, 'زيادة العرض'), height_add_cm: nonNegative(v.height_add_cm, 'زيادة الارتفاع')
            };
        });
        if (!variants.length) throw httpError(400, 'أضف سماكة واحدة على الأقل');
        const colors = (b.colors || []).map((c) => {
            if (!text(c.name)) throw httpError(400, 'اكتب اسم اللون');
            const vi = c.variant_index === '' || c.variant_index == null ? null : Number(c.variant_index);
            if (vi !== null && !(vi >= 0 && vi < variants.length)) throw httpError(400, 'سماكة اللون غير صحيحة');
            return {
                id: c.id, name: text(c.name, 40), hex: /^#[0-9a-f]{6}$/i.test(c.hex || '') ? c.hex : null, variant_index: vi,
                price_per_m2: nonNegative(c.price_per_m2, 'سعر المتر المربع', true), fixed_fee: nonNegative(c.fixed_fee, 'رسوم الصبغ'),
                surcharge_per_m2: nonNegative(c.surcharge_per_m2, 'إضافة اللون')
            };
        });
        return {
            name: text(b.name, 80), description: text(b.description), image_url: text(b.image_url, 500),
            sort_order: Number(b.sort_order) || 0, active: b.active === false ? 0 : 1, variants, colors
        };
    };

    const saveShutterType = (id, t) => {
        syncChildren('shutter_variants', 'shutter_type_id', id, t.variants, ['label', 'product_id', 'description', 'width_add_cm', 'height_add_cm']);
        // Colors point at a thickness by its row position in the form; resolve to the saved ids
        const variantIds = db.prepare('SELECT id FROM shutter_variants WHERE shutter_type_id = ? ORDER BY sort_order, id').all(id).map((r) => r.id);
        const colors = t.colors.map((c) => ({ ...c, variant_id: c.variant_index === null ? null : variantIds[c.variant_index] }));
        syncChildren('shutter_colors', 'shutter_type_id', id, colors, ['name', 'hex', 'variant_id', 'price_per_m2', 'fixed_fee', 'surcharge_per_m2']);
    };

    admin.post('/shutter-types', (req, res) => {
        const t = parseShutterType(req.body || {});
        const id = tx(() => {
            const newId = Number(db.prepare('INSERT INTO shutter_types (name, description, image_url, sort_order, active) VALUES (?, ?, ?, ?, ?)')
                .run(t.name, t.description, t.image_url, t.sort_order, t.active).lastInsertRowid);
            saveShutterType(newId, t);
            return newId;
        });
        res.status(201).json({ id });
    });

    admin.put('/shutter-types/:id', (req, res) => {
        const id = Number(req.params.id);
        const t = parseShutterType(req.body || {});
        tx(() => {
            const info = db.prepare('UPDATE shutter_types SET name = ?, description = ?, image_url = ?, sort_order = ?, active = ? WHERE id = ?')
                .run(t.name, t.description, t.image_url, t.sort_order, t.active, id);
            if (!info.changes) throw httpError(404, 'نوع البوابة غير موجود');
            saveShutterType(id, t);
        });
        res.json({ id });
    });

    admin.delete('/shutter-types/:id', (req, res) => {
        db.prepare('DELETE FROM shutter_types WHERE id = ?').run(Number(req.params.id));
        res.status(204).end();
    });

    const parseGroup = (b) => {
        if (!text(b.name)) throw httpError(400, 'اسم مجموعة الإكسسوارات مطلوب');
        if (!['fixed', 'width', 'height', 'area'].includes(b.basis)) throw httpError(400, 'طريقة حساب الكمية غير صالحة');
        const factor = Number(b.factor);
        if (!(factor > 0)) throw httpError(400, 'المعامل يجب أن يكون أكبر من صفر');
        const options = (b.options || []).map((o) => {
            if (!text(o.label)) throw httpError(400, 'اكتب اسم كل فئة (مثل Class A)');
            return {
                id: o.id, label: text(o.label, 60), product_id: requireProduct(o.product_id), details: text(o.details),
                image_url: text(o.image_url, 500), active: o.active === false ? 0 : 1
            };
        });
        return {
            name: text(b.name, 80), description: text(b.description), basis: b.basis, factor,
            allow_none: b.allow_none ? 1 : 0, none_label: text(b.none_label, 60),
            sort_order: Number(b.sort_order) || 0, active: b.active === false ? 0 : 1, options
        };
    };

    const groupCols = ['name', 'description', 'basis', 'factor', 'allow_none', 'none_label', 'sort_order', 'active'];

    admin.post('/accessory-groups', (req, res) => {
        const g = parseGroup(req.body || {});
        const id = tx(() => {
            const newId = Number(db.prepare(`INSERT INTO accessory_groups (${groupCols.join(', ')}) VALUES (${groupCols.map(() => '?').join(', ')})`)
                .run(...groupCols.map((c) => g[c])).lastInsertRowid);
            syncChildren('accessory_options', 'group_id', newId, g.options, ['label', 'product_id', 'details', 'image_url', 'active']);
            return newId;
        });
        res.status(201).json({ id });
    });

    admin.put('/accessory-groups/:id', (req, res) => {
        const id = Number(req.params.id);
        const g = parseGroup(req.body || {});
        tx(() => {
            const info = db.prepare(`UPDATE accessory_groups SET ${groupCols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
                .run(...groupCols.map((c) => g[c]), id);
            if (!info.changes) throw httpError(404, 'المجموعة غير موجودة');
            syncChildren('accessory_options', 'group_id', id, g.options, ['label', 'product_id', 'details', 'image_url', 'active']);
        });
        res.json({ id });
    });

    admin.delete('/accessory-groups/:id', (req, res) => {
        db.prepare('DELETE FROM accessory_groups WHERE id = ?').run(Number(req.params.id));
        res.status(204).end();
    });

    /* Try a size — the same numbers the customer page and the AI agent will show */
    admin.get('/configurator/preview', (req, res) => {
        const q = { widthCm: req.query.width_cm, heightCm: req.query.height_cm, count: Number(req.query.count) || 1,
            shutterTypeId: req.query.shutter_type_id || null, regionId: req.query.region_id || null };
        res.json({
            range: doors.priceRange(db, q),
            compare: q.shutterTypeId ? doors.compareOptions(db, q) : null
        });
    });

    /* ---- Overhead gates: sizes with their price range, motors, installation fee per wilayah ---- */

    admin.get('/overhead', (req, res) => {
        const { sizes, motors, type_descriptions: typeDescriptions } = overhead.loadOverhead(db, { includeInactive: true });
        res.json({
            sizes: hideCost(sizes, req.user), motors: hideCost(motors, req.user), sees_cost: seesCost(req.user), type_descriptions: typeDescriptions,
            regions: db.prepare(`SELECT id, name, governorate, active, overhead_installation_fee, overhead_delivery_fee, delivery_fee FROM regions
                                 ORDER BY governorate, name`).all()
        });
    });

    admin.put('/overhead', (req, res) => {
        const b = req.body || {};
        const num = (v, label) => {
            const n = Number(v);
            if (v === '' || v == null || !Number.isFinite(n) || n < 0) throw httpError(400, `قيمة غير صالحة: ${label}`);
            return n;
        };
        // An editor who may not see costs keeps the saved ones (matched by type and size / motor name)
        const old = overhead.loadOverhead(db, { includeInactive: true });
        const keepCost = !seesCost(req.user);
        const cost = (v, label) => (v === '' || v == null ? null : num(v, label));
        const sizes = (Array.isArray(b.sizes) ? b.sizes : []).map((s) => {
            const row = {
                gate_type: text(s.gate_type, 60), height_cm: num(s.height_cm, 'الارتفاع'), width_cm: num(s.width_cm, 'العرض'),
                price_from: num(s.price_from, 'السعر من'), price_to: num(s.price_to, 'السعر إلى'), active: s.active === false || s.active === 0 ? 0 : 1
            };
            row.cost = keepCost
                ? (old.sizes.find((o) => o.gate_type === row.gate_type && o.height_cm === row.height_cm && o.width_cm === row.width_cm) || {}).cost ?? null
                : cost(s.cost, `تكلفة ${row.gate_type} ${row.width_cm}×${row.height_cm}`);
            if (!row.gate_type) throw httpError(400, 'نوع البوابة مطلوب لكل مقاس');
            if (row.price_to < row.price_from) throw httpError(400, `السعر "إلى" أقل من "من" في ${row.gate_type} ${row.width_cm}×${row.height_cm}`);
            return row;
        });
        const seen = new Set();
        for (const r of sizes) {
            const key = `${r.gate_type}|${r.height_cm}|${r.width_cm}`;
            if (seen.has(key)) throw httpError(400, `المقاس مكرر: ${r.gate_type} ${r.width_cm}×${r.height_cm}`);
            seen.add(key);
        }
        const motors = (Array.isArray(b.motors) ? b.motors : []).map((m) => {
            const row = { name: text(m.name, 120), price: num(m.price, 'سعر المحرك'), description: text(m.description, 600) || null, active: m.active === false || m.active === 0 ? 0 : 1 };
            if (!row.name) throw httpError(400, 'اسم المحرك مطلوب');
            row.cost = keepCost ? (old.motors.find((o) => o.name === row.name) || {}).cost ?? null : cost(m.cost, `تكلفة ${row.name}`);
            return row;
        });
        tx(() => {
            db.prepare('DELETE FROM overhead_sizes').run();
            db.prepare('DELETE FROM overhead_motors').run();
            const insSize = db.prepare(`INSERT INTO overhead_sizes (gate_type, height_cm, width_cm, price_from, price_to, cost, active, sort_order)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
            sizes.forEach((r, i) => insSize.run(r.gate_type, r.height_cm, r.width_cm, r.price_from, r.price_to, r.cost, r.active, i));
            const insMotor = db.prepare('INSERT INTO overhead_motors (name, price, cost, description, active, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
            motors.forEach((r, i) => insMotor.run(r.name, r.price, r.cost, r.description, r.active, i));
            // Gate type descriptions: kept for the types listed; sent only when the editor shows them
            if (b.type_descriptions && typeof b.type_descriptions === 'object') {
                db.prepare('DELETE FROM overhead_types').run();
                const insType = db.prepare('INSERT INTO overhead_types (name, description) VALUES (?, ?)');
                const types = new Set(sizes.map((s) => s.gate_type));
                for (const [name, d] of Object.entries(b.type_descriptions)) {
                    const value = text(d, 600);
                    if (types.has(name) && value) insType.run(name, value);
                }
            }
        });
        const { sizes: savedSizes, motors: savedMotors, type_descriptions: savedTypes } = overhead.loadOverhead(db, { includeInactive: true });
        res.json({ sizes: hideCost(savedSizes, req.user), motors: hideCost(savedMotors, req.user), type_descriptions: savedTypes });
    });

    /* ---- Gate motors: sections, items (profit % each), extra fees, installation fee per wilayah ---- */

    const motorsAdmin = (user) => {
        const items = motors.loadItems(db, { includeInactive: true });
        const visibleItems = seesCost(user) ? items : items.map(({ cost, ...item }) => item);
        return {
            sections: motors.loadSections(db, { includeInactive: true }),
            items: visibleItems,
            extra_fees: motors.loadExtraFees(db, { includeInactive: true }),
            profit_percent: motors.profitPercent(getSettings(db)),
            sees_cost: seesCost(user),
            kinds: motors.KINDS, units: motors.UNITS,
            regions: db.prepare(`SELECT id, name, governorate, active, motor_installation_fee, motor_delivery_fee, overhead_installation_fee, installation_fee, delivery_fee
                                 FROM regions ORDER BY governorate, name`).all()
        };
    };

    const motorMoney = (v, label) => {
        if (v === '' || v == null) return null;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw httpError(400, `قيمة غير صالحة: ${label}`);
        return n;
    };
    const isOn = (v) => (v === false || v === 0 ? 0 : 1);

    /* Upsert rows by id inside a transaction; rows missing from the list are deleted */
    const replaceRows = (table, cols, rows) => {
        const keep = rows.filter((r) => r.id).map((r) => r.id);
        db.prepare(`DELETE FROM ${table} ${keep.length ? `WHERE id NOT IN (${keep.map(() => '?').join(',')})` : ''}`).run(...keep);
        const upd = db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')}, sort_order = ? WHERE id = ?`);
        const ins = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}, sort_order) VALUES (${cols.map(() => '?').join(', ')}, ?)`);
        rows.forEach((r, i) => {
            const vals = cols.map((c) => r[c]);
            if (r.id && upd.run(...vals, i, r.id).changes) return;
            ins.run(...vals, i);
        });
    };

    admin.get('/motors', (req, res) => res.json(motorsAdmin(req.user)));

    /* Sections: name, description, installation extra (added to the wilayah's base fee) */
    admin.put('/motors/sections', (req, res) => {
        const rows = (Array.isArray((req.body || {}).sections) ? req.body.sections : []).map((x) => {
            const row = {
                id: Number(x.id) || null, name: text(x.name, 200), description: text(x.description, 2000),
                install_extra: motorMoney(x.install_extra, 'إضافة التركيب') ?? 0, active: isOn(x.active)
            };
            if (!row.name) throw httpError(400, 'اسم القسم مطلوب');
            return row;
        });
        if (!rows.length) throw httpError(400, 'يلزم قسم واحد على الأقل');
        const keep = new Set(rows.filter((r) => r.id).map((r) => r.id));
        const removed = motors.loadSections(db, { includeInactive: true }).filter((x) => !keep.has(x.id));
        for (const x of removed) {
            const n = db.prepare('SELECT COUNT(*) AS n FROM motor_items WHERE section_id = ?').get(x.id).n;
            if (n) throw httpError(400, `القسم «${x.name}» فيه ${n} بند — احذفها أو انقلها إلى قسم آخر أولاً (أو أوقف القسم بدل حذفه)`);
        }
        tx(() => {
            for (const x of removed) db.prepare('DELETE FROM motor_extra_fees WHERE section_id = ?').run(x.id);
            replaceRows('motor_sections', ['name', 'description', 'install_extra', 'active'], rows);
        });
        res.json(motorsAdmin(req.user));
    });

    /* Items (kits and accessories, each with its profit %), possible extra fees, default profit */
    admin.put('/motors', (req, res) => {
        const b = req.body || {};
        const sectionIds = new Set(motors.loadSections(db, { includeInactive: true }).map((x) => x.id));
        const oldItems = motors.loadItems(db, { includeInactive: true });
        const keepCost = !seesCost(req.user);
        const items = (Array.isArray(b.items) ? b.items : []).map((m) => {
            const row = {
                id: Number(m.id) || null,
                section_id: Number(m.section_id),
                kind: motors.KINDS[m.kind] ? m.kind : 'kit',
                name: text(m.name, 200), description: text(m.description, 1000),
                unit: motors.UNITS[m.unit] ? m.unit : 'piece',
                cost: keepCost
                    ? (oldItems.find((old) => old.id === Number(m.id)) || {}).cost ?? null
                    : motorMoney(m.cost, 'التكلفة'),
                price: motorMoney(m.price, 'سعر البيع'),
                profit_percent: motorMoney(m.profit_percent, 'نسبة الربح'),
                active: isOn(m.active), link: text(m.link, 500)
            };
            if (!row.name) throw httpError(400, 'اسم المكينة أو القطعة مطلوب');
            if (!sectionIds.has(row.section_id)) throw httpError(400, `اختر القسم لـ «${row.name}»`);
            if (row.active && row.cost == null && row.price == null) {
                throw httpError(400, `أدخل التكلفة أو سعر البيع لـ «${row.name}» قبل تفعيلها`);
            }
            return row;
        });
        const fees = b.extra_fees === undefined ? null : (Array.isArray(b.extra_fees) ? b.extra_fees : []).map((f) => {
            const row = {
                id: Number(f.id) || null, section_id: f.section_id ? Number(f.section_id) : null,
                name: text(f.name, 300), amount: motorMoney(f.amount, 'مبلغ الرسوم'), active: isOn(f.active)
            };
            if (!row.name) throw httpError(400, 'اكتب وصف الرسوم الإضافية');
            if (row.section_id != null && !sectionIds.has(row.section_id)) throw httpError(400, 'قسم غير موجود للرسوم الإضافية');
            return row;
        });
        const profit = b.profit_percent !== undefined ? motorMoney(b.profit_percent, 'نسبة الربح الافتراضية') ?? 0 : null;
        tx(() => {
            replaceRows('motor_items', ['section_id', 'kind', 'name', 'description', 'unit', 'cost', 'price', 'profit_percent', 'active', 'link'], items);
            if (fees) replaceRows('motor_extra_fees', ['section_id', 'name', 'amount', 'active'], fees);
        });
        if (profit != null) saveSettings(db, { motors_profit_percent: profit });
        res.json(motorsAdmin(req.user));
    });

    /* Start the motors installation fees from the overhead (or shutter) ones — only where empty */
    admin.post('/motors/copy-installation', (req, res) => {
        const from = (req.body || {}).from === 'shutter' ? 'installation_fee' : 'overhead_installation_fee';
        const info = db.prepare(`UPDATE regions SET motor_installation_fee = ${from}
                                 WHERE motor_installation_fee IS NULL AND ${from} IS NOT NULL`).run();
        res.json({ ...motorsAdmin(req.user), copied: Number(info.changes) });
    });

    admin.get('/governorates', (req, res) => res.json(db.prepare('SELECT * FROM governorates ORDER BY sort_order, name').all()));

    admin.put('/governorates/:id', (req, res) => {
        const info = db.prepare('UPDATE governorates SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, Number(req.params.id));
        if (!info.changes) throw httpError(404, 'المحافظة غير موجودة');
        res.json(db.prepare('SELECT * FROM governorates WHERE id = ?').get(Number(req.params.id)));
    });

    admin.get('/regions', (req, res) => res.json(db.prepare('SELECT * FROM regions ORDER BY governorate, name').all()));

    admin.post('/regions', (req, res) => {
        const name = String((req.body || {}).name || '').trim();
        const governorate = String(req.body.governorate || '').trim();
        if (!name || !governorate) throw httpError(400, 'اسم الولاية والمحافظة مطلوبان');
        db.prepare('INSERT OR IGNORE INTO governorates (name, sort_order) VALUES (?, 99)').run(governorate);
        const info = db.prepare('INSERT INTO regions (name, governorate) VALUES (?, ?)').run(name, governorate);
        res.status(201).json(db.prepare('SELECT * FROM regions WHERE id = ?').get(info.lastInsertRowid));
    });

    admin.put('/regions/:id', (req, res) => {
        const b = req.body || {};
        const fee = (v) => {
            if (v === '' || v == null) return null;
            const n = Number(v);
            if (!Number.isFinite(n) || n < 0) throw httpError(400, 'رسوم غير صالحة');
            return n;
        };
        const id = Number(req.params.id);
        const current = db.prepare('SELECT * FROM regions WHERE id = ?').get(id);
        if (!current) throw httpError(404, 'الولاية غير موجودة');
        // Only fields that were sent change (saving fees must not re-enable a disabled wilayah)
        const keep = (key) => (b[key] === undefined ? current[key] : fee(b[key]));
        const info = db.prepare(`UPDATE regions SET delivery_fee = ?, installation_fee = ?, overhead_installation_fee = ?,
                                 motor_installation_fee = ?, overhead_delivery_fee = ?, motor_delivery_fee = ?, active = ? WHERE id = ?`)
            .run(keep('delivery_fee'), keep('installation_fee'), keep('overhead_installation_fee'), keep('motor_installation_fee'),
                keep('overhead_delivery_fee'), keep('motor_delivery_fee'),
                b.active === undefined ? current.active : (b.active ? 1 : 0), id);
        if (!info.changes) throw httpError(404, 'الولاية غير موجودة');
        res.json(db.prepare('SELECT * FROM regions WHERE id = ?').get(Number(req.params.id)));
    });

    /* ---- Backup: the whole database as an Excel file, and restore from it ---- */

    const sendXlsx = (res, buffer, name) => {
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
        res.send(buffer);
    };

    admin.get('/backup.xlsx', asyncRoute(async (req, res) => {
        sendXlsx(res, await backup.exportWorkbook(db), `radma-backup-${new Date().toISOString().slice(0, 10)}.xlsx`);
    }));

    admin.get('/backups', (req, res) => res.json(backup.listBackups()));

    /* Follow-up reminders and the weekly report (managers): preview and "send now" */
    admin.get('/follow-up/weekly', (req, res) => res.json({
        report: followup.buildWeekly(db), recipients: followup.weeklyRecipients(db),
        digests: followup.buildDigests(db).map((d) => ({ name: d.name, to: d.to, count: d.items.length + d.others.length })),
        mail_configured: mailer.isConfigured()
    }));
    admin.post('/follow-up/send', asyncRoute(async (req, res) => {
        if (!mailer.isConfigured()) throw httpError(400, 'البريد غير مضبوط — أضف متغيرات SMTP أولاً');
        const kind = (req.body || {}).kind;
        if (kind === 'daily') return res.json(await followup.sendDaily(db));
        if (kind === 'weekly') {
            const r = await followup.sendWeekly(db);
            if (!r.total) throw httpError(400, 'لا يوجد بريد لاستقبال التقرير — أضف بريداً لحسابات المديرين، أو BACKUP_EMAIL_TO');
            if (!r.sent) throw httpError(502, 'لم يُرسل التقرير: ' + r.error);
            return res.json(r);
        }
        throw httpError(400, 'نوع غير معروف');
    }));

    /* Failure alerts (managers): what is failing now, and a test email */
    admin.get('/alerts', (req, res) => res.json(alerts.status(db)));
    admin.post('/alerts/test', asyncRoute(async (req, res) => {
        try {
            res.json(await alerts.sendTest(db));
        } catch (err) {
            throw httpError(err.status || 502, err.status ? err.message : 'لم تُرسل رسالة التجربة: ' + err.message);
        }
    }));

    /* A copy outside the server, by email (status, and "send now" to test the settings) */
    admin.get('/offsite-backup', (req, res) => res.json(offsite.status(db)));
    admin.post('/offsite-backup', asyncRoute(async (req, res) => {
        const r = await offsite.sendBackup(db, { reason: 'manual' });
        if (!r.ok) throw httpError(502, 'لم تُرسل النسخة: ' + r.error);
        res.json({ ...r, status: offsite.status(db) });
    }));

    admin.get('/backups/:name', (req, res) => {
        const file = backup.backupPath(req.params.name);
        if (!file) throw httpError(404, 'النسخة غير موجودة');
        sendXlsx(res, fs.readFileSync(file), req.params.name);
    });

    /* Restoring replaces everything, so the client must confirm explicitly;
       the current data is saved first so the restore itself can be undone */
    const restore = async (req, buffer) => {
        if (req.get('X-Confirm-Restore') !== 'yes') throw httpError(400, 'يلزم تأكيد الاستعادة');
        // The encrypted copy from the email (.xlsx.enc): decrypted with BACKUP_ENCRYPTION_KEY first
        const backupCrypto = require('./backup-crypto');
        if (backupCrypto.isEncrypted(buffer)) buffer = backupCrypto.decrypt(buffer, backupCrypto.keyFromEnv());
        const saved = await backup.saveBackup(db, 'before-restore');
        const counts = await backup.restoreWorkbook(db, buffer);
        webhooks.emit(db, 'database.restored', { counts });
        // Every staff session ended with the restore (the ADMIN_TOKEN is not a session)
        return { ok: true, counts, saved_before_restore: saved, signed_out: true };
    };

    admin.post('/restore', express.raw({ type: () => true, limit: '25mb' }), asyncRoute(async (req, res) => {
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw httpError(400, 'اختر ملف النسخة الاحتياطية');
        res.json(await restore(req, req.body));
    }));

    admin.post('/backups/:name/restore', asyncRoute(async (req, res) => {
        const file = backup.backupPath(req.params.name);
        if (!file) throw httpError(404, 'النسخة غير موجودة');
        res.json(await restore(req, fs.readFileSync(file)));
    }));

    /* ---- Knowledge base of the AI agent ---- */

    const knowledgeInfo = () => {
        const items = knowledge.list(db);
        const activeChars = items.filter((i) => i.active).reduce((n, i) => n + i.title.length + i.content.length, 0);
        return { items, active_chars: activeChars, mode: activeChars <= knowledge.FULL_PROMPT_LIMIT ? 'full' : 'search', full_limit: knowledge.FULL_PROMPT_LIMIT };
    };

    admin.get('/knowledge', (req, res) => res.json(knowledgeInfo()));

    admin.post('/knowledge', (req, res) => {
        knowledge.add(db, req.body || {});
        res.status(201).json(knowledgeInfo());
    });

    admin.put('/knowledge/:id', (req, res) => {
        knowledge.update(db, req.params.id, req.body || {});
        res.json(knowledgeInfo());
    });

    admin.delete('/knowledge/:id', (req, res) => {
        db.prepare('DELETE FROM knowledge_items WHERE id = ?').run(Number(req.params.id));
        res.json(knowledgeInfo());
    });

    /* The greeting's picture and sound (managers): uploaded as the raw file, served at /api/public/greeting-media/<kind> */
    admin.get('/greeting-media', (req, res) => res.json(greetingMedia.info(db)));
    admin.put('/greeting-media/:kind', express.raw({ type: () => true, limit: '4mb' }), (req, res) => {
        if (req.user.role !== 'manager') throw httpError(403, 'للمديرين');
        res.json(greetingMedia.save(db, req.params.kind, req.body));
    });
    admin.delete('/greeting-media/:kind', (req, res) => {
        if (req.user.role !== 'manager') throw httpError(403, 'للمديرين');
        res.json(greetingMedia.remove(db, req.params.kind));
    });

    /* Upload a document (PDF, Word, text): its text becomes a knowledge item; the file itself is not kept */
    admin.post('/knowledge/upload', express.raw({ type: () => true, limit: '10mb' }), asyncRoute(async (req, res) => {
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw httpError(400, 'اختر ملفاً');
        let name = 'document.txt';
        try { name = decodeURIComponent(req.get('X-Filename') || name); } catch { /* keep default */ }
        await knowledge.addDocument(db, req.body, name);
        res.status(201).json(knowledgeInfo());
    }));

    /* ---- MazBot: WhatsApp template to the sales numbers ---- */

    admin.get('/mazbot/status', (req, res) => res.json({
        configured: mazbot.isConfigured(),
        overhead_configured: mazbot.isConfigured('overhead'),
        motors_configured: mazbot.isConfigured('motors'),
        dry_run: process.env.MAZBOT_DRY_RUN === '1',
        recipients: mazbot.parseRecipients(getSettings(db).mazbot_recipients),
        // The account of the approved templates to customers (invoice, payment, reminder)
        customer: customerNotify.status(),
        // The work order notices (appointment, on the way, started, done) and the templates account's webhook
        work_orders: orderNotify.status(db),
        phone_verify: { ...phoneVerify.config(db), ...phoneVerify.recent(db) },
        ratings: require('./ratings').status(db),
        templates_webhook_path: req.user.role === 'manager' && (process.env.MAZBOT_TEMPLATES_WEBHOOK_SECRET || '').length >= 16
            ? `/webhooks/mazbot-templates/${process.env.MAZBOT_TEMPLATES_WEBHOOK_SECRET}` : null
    }));
    /* «بانوراما» (managers only: /panorama is not mapped to a section): the mode, the settings set or not (never their
       values), the circuit breaker, the health check, the last calls, the routing of 7 days and the shadow replies */
    admin.get('/panorama', (req, res) => res.json({ ...require('./panorama-client').status(db), recipients: getSettings(db).panorama_recipients || '' }));
    admin.post('/panorama/test', asyncRoute(async (req, res) => {
        const panorama = require('./panorama-client');
        if (panorama.missing().length) throw httpError(400, `ينقص: ${panorama.missing().join('، ')}`);
        try {
            const r = await panorama.listTools({ fresh: true, db });
            res.json({ ok: true, count: r.tools.length, read: r.tools.filter((t) => t.kind !== 'write').length, write: r.tools.filter((t) => t.kind === 'write').length,
                names: r.tools.map((t) => t.name), instructions: Boolean(r.instructions) });
        } catch (err) {
            res.json({ ok: false, error: err.name === 'TimeoutError' ? 'انتهت المهلة (5 ثوانٍ)' : err.message === 'http_401' ? 'مفاتيح بانوراما غير صحيحة (401)' : err.message });
        }
    }));
    /* Sign in to each account now: the main one (incoming messages, replies) and the templates' one */
    admin.get('/mazbot/check-accounts', asyncRoute(async (req, res) => {
        const acct = mazbot.templatesAccount();
        res.json({
            main: await mazbot.checkLogin(),
            templates: acct.separate ? await acct.client.checkLogin() : { ok: null, same_as_main: true }
        });
    }));

    /* The webhook address to paste in MazBot, and the latest requests it received */
    admin.get('/mazbot/inbound', (req, res) => {
        const secret = process.env.MAZBOT_WEBHOOK_SECRET || '';
        const tplSecret = cleanSecret(process.env.MAZBOT_TEMPLATES_WEBHOOK_SECRET);
        // source=mazbot_templates: the templates account (its number); otherwise the main account
        const templates = req.query.source === 'mazbot_templates';
        const manager = req.user.role === 'manager';
        res.json({
            // The path secret is a bearer credential. Only managers may copy it.
            webhook_path: manager && secret.length >= 16 ? `/webhooks/mazbot/${secret}` : null,
            templates_webhook_path: manager && tplSecret.length >= 16 ? `/webhooks/mazbot-templates/${tplSecret}` : null,
            templates_signed: Boolean(cleanSecret(process.env.MAZBOT_TEMPLATES_SIGNING_SECRET)),
            events: db.prepare(`SELECT * FROM inbound_events WHERE ${templates ? "source = 'mazbot_templates'" : "IFNULL(source, 'mazbot') != 'mazbot_templates'"} ORDER BY id DESC LIMIT 20`).all()
        });
    });

    /* ---- "Why no reply on WhatsApp?": every link of the chain, in plain Arabic ---- */

    admin.get('/mazbot/diagnose', asyncRoute(async (req, res) => {
        const result = await whatsappCheck.run(db);
        if (req.user.role !== 'manager') result.webhook_path = null;
        res.json(result);
    }));

    // The whole chain for one number: AI answer, then the reply sent through MazBot
    admin.post('/mazbot/diagnose/simulate', asyncRoute(async (req, res) => {
        res.json(await whatsappCheck.simulate(db, req.body || {}, {
            saveQuote: (q) => saveQuote(db, q),
            notifySales: (quote) => notifySales(db, quote),
            baseUrl: systemOrigin(req, db)
        }));
    }));

    // Let the assistant answer again a number it stepped back from; without a phone: every automatic
    // pause (numbers an employee switched off stay off)
    admin.delete('/mazbot/pauses', (req, res) => {
        const phone = String((req.body || {}).phone || req.query.phone || '').replace(/\D/g, '');
        const info = phone ? autoreply.resume(db, phone) : autoreply.resumeAllAuto(db);
        res.json({ resumed: Number(info.changes) });
    });
    /* Numbers the assistant does not answer, and switching it off for any number (supplier, colleague…) */
    admin.get('/mazbot/pauses', (req, res) => res.json({ pauses: autoreply.list(db) }));
    admin.post('/mazbot/pauses', (req, res) => {
        const b = req.body || {};
        let phone = String(b.phone || '').replace(/\D/g, '');
        if (phone.length === 8) phone = '968' + phone; // Omani number written without the country code
        const p = autoreply.stop(db, phone, { until: b.forever ? null : b.until, reason: b.reason, by: staffName(req) });
        res.status(201).json(p);
    });

    admin.put('/mazbot/agent', (req, res) => {
        saveSettings(db, { mazbot_agent_enabled: Boolean((req.body || {}).enabled) });
        res.json({ enabled: Boolean(getSettings(db).mazbot_agent_enabled) });
    });

    /* Test message with sample values: ?calculator=overhead tests the overhead template */
    admin.post('/mazbot/test', asyncRoute(async (req, res) => {
        const calculator = ['overhead', 'motors'].includes(req.query.calculator) ? req.query.calculator : 'rolling_shutter';
        if (!mazbot.isConfigured(calculator)) throw httpError(503, 'بيانات MazBot أو رقم القالب غير مضبوط على الخادم');
        const recipients = mazbot.parseRecipients(getSettings(db).mazbot_recipients);
        if (!recipients.length) throw httpError(400, 'أضف أرقام الاستقبال أولاً');
        const values = calculator === 'motors'
            ? ['TEST', 'رسالة تجريبية', '96890000000', 'الداخلية - نزوى', 'مكائن البوابات المنزلقة: مكينة بوابة منزلقة 600 كجم', '0.000 ريال عماني شامل الضريبة']
            : calculator === 'overhead'
            ? ['TEST', 'رسالة تجريبية', '96890000000', 'الداخلية - نزوى', 'أوفرهيد Type A', 'العرض 415 سم × الارتفاع 250 سم',
                'المكينة الإيطالية 1200N', '0.000 - 0.000 ريال عماني شامل الضريبة']
            : ['TEST', 'رسالة تجريبية', '96890000000', 'الداخلية - نزوى', 'رولينج شتر - الإيراني - Grade C - أبيض',
                'العرض 300 سم × الارتفاع 250 سم', 'Class A', 'Class A', 'Class A', 'Class A', '0.000 ريال عماني شامل الضريبة'];
        const { sent, total, results } = await mazbot.sendToAll(recipients, values, calculator);
        res.json({ sent, total, results: results.map(({ mobile, ok, error }) => ({ mobile, ok, error })) });
    }));

    /* ---- AI agent test console (same agent as WhatsApp) ---- */

    admin.get('/agent/status', (req, res) => res.json({
        configured: agent.isConfigured(),
        provider: agent.provider(),
        model: agent.modelName(),
        // OpenAI's reasoning effort (OPENAI_REASONING_EFFORT, default low); not used by Claude
        reasoning_effort: agent.provider() === 'openai' ? agent.reasoningEffort() : null,
        whatsapp_configured: whatsapp.isConfigured()
    }));

    admin.post('/agent/chat', asyncRoute(async (req, res) => {
        if (!agent.isConfigured()) throw httpError(503, 'مفتاح الذكاء الاصطناعي (OPENAI_API_KEY أو ANTHROPIC_API_KEY) غير مضبوط على الخادم');
        const session = String(req.body.session || 'default').slice(0, 40);
        const message = String(req.body.message || '').trim();
        if (!message) throw httpError(400, 'اكتب رسالة');
        let result;
        try {
            result = await agent.chat({
                db, key: 'test:' + session, channel: 'agent-test', phone: '96800000000', text: message,
                createQuote: (q) => saveQuote(db, q),
                notifyHuman: async () => {}
            });
        } catch (err) {
            // The admin sees the real reason (wrong model name, no credit, invalid key...)
            throw httpError(502, 'خطأ من الذكاء الاصطناعي: ' + agent.getLastError().message);
        }
        res.json({
            reply: result.reply,
            events: result.events.map((e) => (e.type === 'quote_created'
                ? { type: e.type, ref: e.quote.ref, total: e.quote.total, pdf_url: e.quote.pdf_url }
                : e))
        });
    }));

    admin.post('/agent/reset', (req, res) => {
        agent.resetConversation(db, 'test:' + String((req.body || {}).session || 'default').slice(0, 40));
        res.status(204).end();
    });

    admin.get('/webhooks', (req, res) => {
        res.json({
            events: webhooks.EVENTS,
            whatsapp_configured: whatsapp.isConfigured(),
            webhooks: db.prepare('SELECT * FROM webhooks ORDER BY id').all()
        });
    });

    // Webhooks receive every quote with the customer's details: managers only (see staff.sectionsFor),
    // and only to public internet addresses (src/safe-url.js)
    const parseHook = async (b) => {
        const url = await assertPublicUrl(b.url);
        const events = Array.isArray(b.events) ? b.events.join(',') : String(b.events || '*');
        const unknown = events.split(',').map((e) => e.trim()).filter((e) => e !== '*' && !webhooks.EVENTS.includes(e));
        if (unknown.length) throw httpError(400, `أحداث غير معروفة: ${unknown.join(', ')}`);
        return { name: String(b.name || url.host), url: url.toString(), secret: b.secret || null, events, active: b.active === false ? 0 : 1 };
    };

    admin.post('/webhooks', asyncRoute(async (req, res) => {
        const h = await parseHook(req.body || {});
        const info = db.prepare('INSERT INTO webhooks (name, url, secret, events, active) VALUES (?, ?, ?, ?, ?)')
            .run(h.name, h.url, h.secret, h.events, h.active);
        res.status(201).json(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(info.lastInsertRowid));
    }));

    admin.put('/webhooks/:id', asyncRoute(async (req, res) => {
        const h = await parseHook(req.body || {});
        const info = db.prepare('UPDATE webhooks SET name = ?, url = ?, secret = ?, events = ?, active = ? WHERE id = ?')
            .run(h.name, h.url, h.secret, h.events, h.active, Number(req.params.id));
        if (!info.changes) throw httpError(404, 'الـ Webhook غير موجود');
        res.json(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(Number(req.params.id)));
    }));

    admin.delete('/webhooks/:id', (req, res) => {
        db.prepare('DELETE FROM webhooks WHERE id = ?').run(Number(req.params.id));
        res.status(204).end();
    });

    admin.post('/webhooks/:id/test', asyncRoute(async (req, res) => {
        const hook = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(Number(req.params.id));
        if (!hook) throw httpError(404, 'الـ Webhook غير موجود');
        const [result] = await webhooks.emit(db, 'webhook.test', { message: 'اختبار الربط ناجح ✅' }, hook);
        res.json(result);
    }));

    admin.get('/webhooks/:id/deliveries', (req, res) => {
        res.json(db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 50')
            .all(Number(req.params.id)));
    });

    /* Ready-made WhatsApp text of the public price list (for copy/paste or automations) */
    admin.get('/price-list.txt', (req, res) => res.type('text/plain').send(whatsapp.priceListText(db)));

    /* The internal API for panorama-commerce (internal-api.js): its own key and signature, never the admin panel's */
    app.use('/api/internal/v1', internalApi.router(db, {
        emit: (event, data) => webhooks.emit(db, event, data),
        afterCreate: (order) => { fieldtrack.orderPlace(db, order).catch(() => null); }
    }));
    app.use('/api/internal', internalApi.bodyErrors());

    app.use('/api/admin', admin);

    whatsapp.registerRoutes(app, db, { saveQuote: (q) => saveQuote(db, q) });

    /* MazBot webhook: customer WhatsApp messages → AI agent → reply via MazBot.
       Every request is kept (last 100) with what happened to it, for checking in the admin panel.
       The secret in the path (MAZBOT_WEBHOOK_SECRET) and X-Mazbot-Signature are the access control. */
    // A secret pasted in the hosting panel: no surrounding spaces, new lines or quotes
    const cleanSecret = (v) => String(v || '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
    // The latest 100 requests of each source (one account's traffic never pushes out the other's)
    const pruneInbound = (source) => db.prepare(`DELETE FROM inbound_events WHERE source = ? AND id NOT IN
        (SELECT id FROM inbound_events WHERE source = ? ORDER BY id DESC LIMIT 100)`).run(source, source);
    const webhookSecretOk = (given) => {
        const secret = process.env.MAZBOT_WEBHOOK_SECRET || '';
        return secret.length >= 16 && safeEqual(given, secret);
    };
    /* «طلب عرض سعر» (WhatsApp form, MazBot whatsapp_form.submitted) on either webhook, after its signature:
       kept once per event id (a retry answers 200 and changes nothing), then read and acted on in the background. */
    const formEvent = (req, res, event, eventId, account, raw) => {
        const forms = require('./whatsapp-forms');
        const deliveryId = req.get('x-mazbot-delivery-id') || null;
        const got = forms.receive(db, event, { account, deliveryId, raw });
        db.prepare('UPDATE inbound_events SET status = ?, event_key = ? WHERE id = ?').run(got.duplicate ? 'duplicate' : 'whatsapp_form', `form:${got.id}`, eventId);
        res.json({ ok: true });
        if (got.duplicate) return;
        forms.processSubmission(db, got.id)
            .then((r) => db.prepare('UPDATE inbound_events SET status = ? WHERE id = ?').run(r.status === 'error' ? `whatsapp_form_error: ${String(r.error || '').slice(0, 200)}` : 'whatsapp_form', eventId))
            .catch((e) => db.prepare('UPDATE inbound_events SET status = ? WHERE id = ?').run('error: ' + String(e.message).slice(0, 200), eventId));
    };
    app.all('/webhooks/mazbot/:secret', express.raw({ type: () => true, limit: '1mb' }), (req, res) => {
        if (!webhookSecretOk(String(req.params.secret))) return res.status(404).json({ error: 'غير موجود' });
        const raw = req.rawBody || (Buffer.isBuffer(req.body) ? req.body : null);
        const body = raw && raw.length ? raw.toString('utf8') : (req.body && !Buffer.isBuffer(req.body) ? JSON.stringify(req.body) : '');
        const headers = Object.fromEntries(Object.entries(req.headers)
            .filter(([k]) => !['cookie', 'authorization'].includes(k)));
        const info = db.prepare(`INSERT INTO inbound_events (source, method, content_type, headers_json, body) VALUES ('mazbot', ?, ?, ?, ?)`)
            .run(req.method, req.get('content-type') || null, JSON.stringify({ ...headers, query: req.query }), body.slice(0, 100_000));
        const eventId = Number(info.lastInsertRowid);
        pruneInbound('mazbot');

        // X-Mazbot-Signature proves the request comes from MazBot (MAZBOT_SIGNING_SECRET from the MazBot webhook page).
        // Check the exact bytes received — never a re-encoded copy. Unsigned requests are rejected unless the
        // explicit local-development escape hatch MAZBOT_ALLOW_UNSIGNED=1 is enabled.
        const signingSecret = cleanSecret(process.env.MAZBOT_SIGNING_SECRET);
        const allowUnsigned = process.env.MAZBOT_ALLOW_UNSIGNED === '1';
        if (!signingSecret && !allowUnsigned) {
            db.prepare('UPDATE inbound_events SET signature = ?, status = ? WHERE id = ?').run('missing', 'bad_signature', eventId);
            return res.status(401).json({ error: 'invalid signature' });
        }
        const signed = signingSecret ? mazbot.verifySignature(raw || Buffer.alloc(0), req.get('x-mazbot-signature'), signingSecret) : null;
        db.prepare('UPDATE inbound_events SET signature = ? WHERE id = ?').run(signed === null ? 'unchecked' : signed ? 'verified' : 'bad', eventId);
        if (signed === false) {
            db.prepare('UPDATE inbound_events SET status = ? WHERE id = ?').run('bad_signature', eventId);
            return res.status(401).json({ error: 'invalid signature' });
        }
        let event = null;
        try { event = JSON.parse(body); } catch { /* not JSON */ }
        if (require('./whatsapp-forms').isFormEvent(event, req.get('x-mazbot-event-type'))) return formEvent(req, res, event, eventId, 'main', body);
        res.json({ ok: true }); // acknowledge fast; the reply is sent in the background
        mazbotInbox.handleEvent(db, eventId, event, {
            saveQuote: (q) => saveQuote(db, q),
            notifySales: (quote) => notifySales(db, quote),
            baseUrl: systemOrigin(req, db)
        });
        return;
    });
    /* The templates account's webhook (MazBot ← its number): «إيقاف الإشعارات 48 ساعة», «تتبع».
       Its own path secret (MAZBOT_TEMPLATES_WEBHOOK_SECRET) and signing secret (MAZBOT_TEMPLATES_SIGNING_SECRET). */
    app.all('/webhooks/mazbot-templates/:secret', express.raw({ type: () => true, limit: '1mb' }), (req, res) => {
        const secret = cleanSecret(process.env.MAZBOT_TEMPLATES_WEBHOOK_SECRET);
        const given = String(req.params.secret);
        if (!(secret.length >= 16 && safeEqual(given, secret))) {
            return res.status(404).json({ error: 'غير موجود' });
        }
        const raw = req.rawBody || (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
        const body = raw.length ? raw.toString('utf8') : (req.body && !Buffer.isBuffer(req.body) ? JSON.stringify(req.body) : '');
        // Every header but credentials: which signature header MazBot sends shows in «الربط»
        const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['cookie', 'authorization'].includes(k)));
        const info = db.prepare(`INSERT INTO inbound_events (source, method, content_type, headers_json, body) VALUES ('mazbot_templates', ?, ?, ?, ?)`)
            .run(req.method, req.get('content-type') || null, JSON.stringify(headers), body.slice(0, 100_000));
        const eventId = Number(info.lastInsertRowid);
        pruneInbound('mazbot_templates');
        const signing = cleanSecret(process.env.MAZBOT_TEMPLATES_SIGNING_SECRET);
        const sigHeader = req.get('x-mazbot-signature');
        if (!signing && process.env.MAZBOT_ALLOW_UNSIGNED !== '1') {
            db.prepare('UPDATE inbound_events SET signature = ?, status = ? WHERE id = ?').run('missing', 'bad_signature', eventId);
            return res.status(401).json({ error: 'invalid signature' });
        }
        if (signing && !mazbot.verifySignature(raw, sigHeader, signing)) {
            // Why: MazBot sent no signature, or the secret here is not this webhook's
            db.prepare('UPDATE inbound_events SET signature = ?, status = ? WHERE id = ?').run(sigHeader ? 'mismatch' : 'no_header', 'bad_signature', eventId);
            return res.status(401).json({ error: 'invalid signature' });
        }
        let event = null;
        try { event = JSON.parse(body); } catch { /* not JSON */ }
        if (signing) db.prepare('UPDATE inbound_events SET signature = ? WHERE id = ?').run('verified', eventId);
        if (require('./whatsapp-forms').isFormEvent(event, req.get('x-mazbot-event-type'))) return formEvent(req, res, event, eventId, 'templates', body);
        // Each message once (MazBot may deliver it again)
        const msgId = event && event.data && event.data.message && event.data.message.id;
        const key = msgId ? `tpl:${msgId}` : null;
        if (key && db.prepare('SELECT 1 FROM inbound_events WHERE event_key = ? AND id != ?').get(key, eventId)) {
            db.prepare('UPDATE inbound_events SET status = ?, event_key = ? WHERE id = ?').run('duplicate', key, eventId);
            return res.json({ ok: true });
        }
        db.prepare('UPDATE inbound_events SET signature = ?, event_key = ? WHERE id = ?').run(signing ? 'verified' : 'unchecked', key, eventId);
        res.json({ ok: true });
        orderNotify.handleTemplatesEvent(db, event, { origin: systemOrigin(req, db) })
            .then((r) => db.prepare('UPDATE inbound_events SET status = ?, reply_json = ? WHERE id = ?')
                .run(r.reply && !r.reply_ok ? `${r.action}_failed: ${String(r.reply_error || '').slice(0, 200)}` : r.action,
                    r.reply ? JSON.stringify({ text: r.reply }) : null, eventId))
            .catch((e) => db.prepare('UPDATE inbound_events SET status = ? WHERE id = ?').run('error: ' + String(e.message).slice(0, 200), eventId));
    });

    // Pages: the customer calculator is the site's home page (shareable link, no password);
    // the admin panel lives at /admin and asks for the admin password.
    const publicDir = path.join(__dirname, '..', 'public');
    // Pages link their own scripts and styles with the app version (admin.js?v=3.7.2), so after every
    // deploy each browser — Safari on iPhone included — loads the new files instead of a cached copy
    const stamped = new Map();
    const sendPage = (file) => (req, res) => {
        if (!stamped.has(file)) {
            const html = fs.readFileSync(path.join(publicDir, file), 'utf8')
                .replace(/(src|href)="([A-Za-z0-9._-]+\.(?:js|css))"/g, `$1="$2?v=${APP_VERSION}"`)
                .replace(/__APP_VERSION__/g, APP_VERSION);
            stamped.set(file, html);
        }
        res.type('html').send(stamped.get(file));
    };
    app.get('/', sendPage('calculator.html'));
    app.get(['/overhead', '/overhead/'], sendPage('overhead.html'));
    app.get(['/motors', '/motors/'], sendPage('motors.html'));
    app.get(['/chat', '/chat/'], sendPage('chat.html'));
    app.get(['/admin', '/admin/'], sendPage('admin.html'));
    app.get(['/index.html', '/admin.html'], (req, res) => res.redirect(301, '/admin'));
    app.use(express.static(publicDir, { index: false }));

    app.use('/api', (req, res) => res.status(404).json({ error: 'غير موجود' }));
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
        if (status >= 500) console.error(err);
        res.status(status).json({ error: status >= 500 && !err.expose ? 'خطأ في الخادم' : err.message, ...(err.need_verification ? { need_verification: true } : {}), ...(err.need_consent ? { need_consent: true } : {}) });
    });

    return app;
}

let started = false;

function start() {
    if (started) return; // may be reached twice (auto-start + app.js); listen only once
    started = true;
    try { process.loadEnvFile(); } catch { /* .env is optional */ }
    const db = openDatabase();
    backup.scheduleDailyBackups(db);
    offsite.scheduleDaily(db);
    followup.schedule(db);
    // Document expiry alerts (الموارد البشرية): to the managers, the «hr» section and the document's follow-up account
    hr.schedule(db, async (m) => {
        const keys = push.accountsOf(db, (u) => u.role === 'manager' || u.permissions.includes('hr'));
        if (m.follow_up_user_id) keys.push(`u:${m.follow_up_user_id}`);
        const n = await push.send(db, keys, m);
        if (!n) throw new Error('لا توجد أجهزة مشتركة في الإشعارات');
    });
    require('./ratings').schedule(db);
    webhooks.scheduleRetries(db);
    require('./panorama-client').scheduleHealth(db);
    // PORT is usually a number; some hosting runners pass a socket path instead
    const port = process.env.PORT || 3000;
    createApp(db).listen(/^\d+$/.test(String(port)) ? Number(port) : port, () => {
        console.log(`Aluminum pricing server listening on ${port} (Node ${process.versions.node})`);
        console.log(`  • حاسبة العملاء:  /`);
        console.log(`  • لوحة الإدارة:   /admin`);
        if (!process.env.ADMIN_TOKEN) console.warn('  ! ADMIN_TOKEN غير مضبوط — لوحة الإدارة مقفلة');
        console.log(`  • واتساب: ${whatsapp.isConfigured() ? 'مفعّل' : 'غير مفعّل'}`);
        console.log(`  • المساعد الذكي: ${agent.isConfigured() ? `مفعّل (${agent.provider()} — ${agent.modelName()}${agent.provider() === 'openai' ? ` — الاستدلال: ${agent.reasoningEffort()}` : ''})` : 'غير مفعّل (OPENAI_API_KEY أو ANTHROPIC_API_KEY)'}`);
    });
}

/* Start when run directly (node src/server.js), and also when a hosting runner outside this
   project loads the file (shared hosting wraps the entry file, so require.main is the runner).
   Files inside the project (app.js, tests) decide for themselves. */
const projectRoot = path.join(__dirname, '..');
const loadedByOutsideRunner = !require.main || !require.main.filename.startsWith(projectRoot + path.sep);
if (require.main === module || loadedByOutsideRunner) start();

module.exports = { createApp, saveQuote, start, rateLimit, makeLoginGuard, makeHumanAlertGuard, pruneOldLogs, LOG_RETENTION_DAYS };
