/* =============================================================
   Database layer (SQLite via Node's built-in node:sqlite)
   ============================================================= */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_SETTINGS = {
    lme: 2300,               // دولار/طن
    manufacturing: 800,      // دولار/طن
    painting: 200,           // ريال/طن
    exchange_rate: 0.385,    // ريال عماني لكل دولار
    profit_percent: 15,      // نسبة الربح الافتراضية
    vat_percent: 5,
    tax_mode: 'accounting',
    sqm_to_linear: 13,       // 1 م² = 13 متر طولي من الشرائح
    // Employees who follow customers (names); they become accounts with permissions later
    staff_members: [],
    staff_max_discount_percent: 10,
    min_margin_percent: 10,         // أقل هامش ربح (الربح ÷ سعر البيع قبل الضريبة) يُقبل بعد خصم الموظف أو المدير (0 = بلا حد)
    staff_free_lines: true,
    wallet_min_default: 0,          // العهدة: أقل رصيد قبل تنبيه الإدارة (0 = بلا تنبيه)، ولكل موظف حده إن وُجد
    wallet_categories: ['بترول', 'أكل', 'أدوات', 'منتجات وقطع', 'مواصلات', 'أخرى'],         // يكتب الموظف «بنداً حراً» بسعره في عرض السعر (إيقافه: البنود الحرة للمديرين فقط)
    promo_enabled: false,           // خصم للعملاء يفعّله المدير (عرض موسمي) — يظهر في الحاسبات وعند المساعد الذكي
    promo_percent: 0,               // نسبة الخصم من السعر قبل الضريبة (حتى 50%)
    promo_label: '',                // اسم العرض، مثل «عرض الشتاء»
    promo_from: '',                 // أول يوم (YYYY-MM-DD) — فارغ: من الآن؛ يبدأ العرض وحده في يومه
    promo_until: '',                // آخر يوم (YYYY-MM-DD) — فارغ: حتى يُوقف
    promo_scope: ['rolling_shutter', 'overhead', 'motors'], // الحاسبات التي يشملها العرض
    promo_parts: {},                // لكل حاسبة: الأجزاء التي يشملها الخصم (فارغ = البضاعة فقط، بدون التركيب والتوصيل)، مثل { rolling_shutter: ['slats'] }
    gift_enabled: false,            // هدية مع كل بوابة (مثل جهاز GSM opener): تظهر بسعرها وتُخصم 100%
    gift_name: '',
    gift_price: 0,
    gift_from: '',
    gift_until: '',
    gift_scope: ['rolling_shutter', 'overhead', 'motors'],
    greeting_enabled: false,        // تهنئة للعملاء في الحاسبات (مثل اليوم الوطني) مع ألعاب نارية — مرة لكل زائر
    greeting_title: 'كل عام وعُمان بخير',
    greeting_text: 'ردما للبوابات الإلكترونية تهنئكم باليوم الوطني المجيد',
    greeting_from: '',              // أول يوم تظهر فيه (فارغ: من الآن)
    greeting_until: '',             // آخر يوم تظهر فيه (فارغ: حتى تُوقف)
    greeting_style: 'national',     // national: علم عُمان وألعاب نارية · religious: هلال ونجوم هادئة دون ألعاب نارية (رمضان، العيدان…) · isra: مشهد الكعبة والأقصى للإسراء والمعراج · accession: حصن عُماني وعلم وألعاب نارية ليوم تولّي السلطان مقاليد الحكم
    greeting_schedule: [],          // تهاني مجدولة: [{ title, text, from, until, style }] — تظهر كل واحدة في أيامها حين لا تعمل التهنئة الرئيسية
    occasions: require('./occasions').DEFAULT_OCCASIONS, // تقويم المناسبات: تنبيه في لوحة المؤشرات قبل كل مناسبة بأسبوع
    follow_up_stale_days: 3,     // عميل مفتوح بلا متابعة من موظف لهذه المدة يظهر في «بحاجة متابعة»
    follow_up_emails: true,      // بريد يومي لكل موظف بعملائه المستحقين + تقرير أسبوعي للمديرين
    // Slat thicknesses of the in-house calculators (pricing and weight tabs): details, mm, kg per meter
    slat_thicknesses: [
        { details: 'شريحة نابكو 1.1 ملم', thickness: 1.1, weight: 0.63 },
        { details: 'شريحة نابكو 1.5 ملم', thickness: 1.5, weight: 0.839 }
    ],
    company_name: 'ردما للبوابات الإلكترونية',
    company_whatsapp: '',
    // Sales numbers that get the MazBot WhatsApp template for every calculator request
    mazbot_recipients: '76979066, 90660001',
    // Who hears that a customer asks for Panorama's sales team (empty: the sales numbers above)
    panorama_recipients: '',
    calculator_verify_phone: false, // the calculators send the customer a code on WhatsApp (MAZBOT_VERIFY_TEMPLATE_ID) before the request
    wo_rating_requests: true,       // the day after a work order is done the customer is asked to rate it (MAZBOT_RATING_TEMPLATE_ID)
    google_review_url: '',          // a 4–5 rating is thanked with this link (Google reviews), when set
    wo_customer_notices: true, // the customer hears of their work order on WhatsApp (appointment, on the way, started, done)
    // The AI agent answers customer messages received from MazBot (switch in the admin panel)
    mazbot_agent_enabled: false,
    // Chat bubble on the company website (chat-widget.js) answered by the same AI agent
    website_chat_enabled: false,
    // Daily caps on what the public website can trigger (Muscat day; 0 = no limit) — src/daily-caps.js
    public_chat_daily_max: 300,          // AI replies in the website chat, all visitors together
    public_chat_session_daily_max: 40,   // AI replies to one chat session
    public_sales_alerts_daily_max: 60,   // WhatsApp alerts to sales from the website and the calculators
    public_verify_daily_max: 200,        // phone confirmation codes sent from the calculators
    // Company information the AI agent answers from (hours, location, warranty, FAQ...) — edited in the admin panel
    agent_knowledge: '',
    // The admin's own guidelines for the agent (tone, what to say or avoid...) — added after the built-in rules
    agent_instructions: '',
    // Default profit of gate motors and their parts (%), for items without their own
    motors_profit_percent: 15,
    website_chat_greeting: 'مرحباً بك 👋 أنا المساعد الذكي. أستطيع حساب سعر بوابات الرول شتر والأوفرهيد لك خلال دقائق. ما المقاس الذي تحتاجه؟',    // رقم واتساب الشركة بالصيغة الدولية مثل 9689XXXXXXX
    public_base_url: '',     // رابط هذا النظام (مثل https://calcshutter.radma.co)، يستخدم في رسائل واتساب وروابط PDF
    quote_validity_days: 15, // مدة صلاحية عرض السعر
    // نصوص صفحة العميل (الترويسة والتذييل والملاحظات) — تُعدَّل من تبويب الربط
    company_tagline: 'علامة تجارية عُمانية 100% بإدارة عُمانية 100%',
    company_phone: '90660001',
    company_address: 'نزوى – سعال',
    company_website: 'radma.co',
    // Printed on the invoice PDF beside the customer (left column); empty = not printed
    company_cr: '1160083',                  // رقم السجل التجاري
    company_vat_number: 'OM1100072515',     // الرقم التعريفي الضريبي
    bank_account_name: 'TECHNOLOGICAL PANORAMA TRAD',
    bank_account_number: '0368024675120017',
    bank_iban: 'OM610270368024675120017',
    calculator_notice: 'الأسعار في الحاسبة الإلكترونية تقديرية - اطلب عرض الأسعار',
    calculator_notes: 'الأسعار تشمل التركيب والملحقات الأساسية\nالأسعار ابتدائية وقد تختلف حسب طبيعة العمل\nالضمان يشمل عيوب التصنيع لمدة 5 سنوات',
    // الشروط والأحكام في ملف PDF لعرض السعر — كل سطر شرط، ويُرقَّم تلقائياً
    quote_terms: [
        'الأسعار لمدة 14 يوم من تاريخ العرض ويتم التوريد خلال 14 يوم من إستلام طلب الشراء.',
        'يتم دفع وديعة كمقدم 40% في حال التعاقد قبل شهرين من التركيب وتقوم الشركة بالإشراف.',
        'يتم دفع 70% عند التعاقد و30% قبل التركيب بيوم واحد.',
        'يحق للمؤسسة أن ترفع قيمة القطع والخدمة والعدد في حال طلب العميل إجراء بعض التعديلات.',
        'يحق للمؤسسة عمل لوحة تعريفية بالشركة مع الشعار ووسائل التواصل.'
    ].join('\n')
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    category         TEXT NOT NULL CHECK (category IN ('slat', 'accessory', 'machine')),
    name             TEXT NOT NULL,
    type             TEXT,
    unit             TEXT NOT NULL DEFAULT 'piece',
    pricing_mode     TEXT NOT NULL DEFAULT 'manual' CHECK (pricing_mode IN ('manual', 'lme')),
    purchase_price   REAL NOT NULL DEFAULT 0,
    profit_percent   REAL,
    sell_price       REAL,
    thickness        REAL,
    weight_per_meter REAL,
    painted          INTEGER NOT NULL DEFAULT 0,
    is_public        INTEGER NOT NULL DEFAULT 1,
    active           INTEGER NOT NULL DEFAULT 1,
    notes            TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS purchases (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id     INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    supplier       TEXT,
    quantity       REAL NOT NULL DEFAULT 1,
    unit_price     REAL NOT NULL,
    currency       TEXT NOT NULL DEFAULT 'OMR',
    exchange_rate  REAL NOT NULL DEFAULT 1,
    extra_cost     REAL NOT NULL DEFAULT 0,
    unit_cost_omr  REAL NOT NULL,
    purchased_at   TEXT NOT NULL DEFAULT (date('now')),
    notes          TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS price_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    field       TEXT NOT NULL,
    old_value   REAL,
    new_value   REAL,
    source      TEXT,
    changed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS quotes (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    ref             TEXT NOT NULL UNIQUE,
    customer_name   TEXT NOT NULL,
    customer_phone  TEXT NOT NULL,
    customer_city   TEXT,
    notes           TEXT,
    items_json      TEXT NOT NULL,
    subtotal        REAL NOT NULL,
    vat_percent     REAL NOT NULL,
    vat             REAL NOT NULL,
    total           REAL NOT NULL,
    status          TEXT NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'contacted', 'accepted', 'rejected', 'done')),
    source          TEXT NOT NULL DEFAULT 'web',
    created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS quotes_customer_activity ON quotes (customer_phone, created_at);

CREATE TABLE IF NOT EXISTS webhooks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    url         TEXT NOT NULL,
    secret      TEXT,
    events      TEXT NOT NULL DEFAULT '*',
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id   INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event        TEXT NOT NULL,
    status_code  INTEGER,
    ok           INTEGER NOT NULL DEFAULT 0,
    error        TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_purchases_product ON purchases(product_id);
CREATE INDEX IF NOT EXISTS idx_history_product ON price_history(product_id);
CREATE INDEX IF NOT EXISTS idx_quotes_created ON quotes(created_at);

-- ===== Roller-shutter door configurator (customer calculator + AI agent) =====
-- Shutter type (e.g. Iranian / Turkish / Omani) → variants (thickness) and colors
CREATE TABLE IF NOT EXISTS shutter_types (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    description  TEXT,
    image_url    TEXT,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    active       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS shutter_variants (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    shutter_type_id  INTEGER NOT NULL REFERENCES shutter_types(id) ON DELETE CASCADE,
    label            TEXT NOT NULL,
    product_id       INTEGER NOT NULL REFERENCES products(id),
    sort_order       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS shutter_colors (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    shutter_type_id   INTEGER NOT NULL REFERENCES shutter_types(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    hex               TEXT,
    surcharge_per_m2  REAL NOT NULL DEFAULT 0,
    sort_order        INTEGER NOT NULL DEFAULT 0
);

-- Accessory groups (channels, axle, bases, motor…) each offering classes A/B/C.
-- Quantity per door = factor × (1 | width m | height m | area m²)
CREATE TABLE IF NOT EXISTS accessory_groups (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    description  TEXT,
    basis        TEXT NOT NULL DEFAULT 'fixed' CHECK (basis IN ('fixed', 'width', 'height', 'area')),
    factor       REAL NOT NULL DEFAULT 1,
    allow_none   INTEGER NOT NULL DEFAULT 0,
    none_label   TEXT,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    active       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS accessory_options (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id    INTEGER NOT NULL REFERENCES accessory_groups(id) ON DELETE CASCADE,
    label       TEXT NOT NULL,
    product_id  INTEGER NOT NULL REFERENCES products(id),
    details     TEXT,
    image_url   TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1
);

-- Governorates the admin enables for the customer form
CREATE TABLE IF NOT EXISTS governorates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1
);

-- Wilayat with delivery / installation fees (NULL = decided after site visit)
CREATE TABLE IF NOT EXISTS regions (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL UNIQUE,
    governorate       TEXT,
    delivery_fee      REAL,
    installation_fee  REAL,
    active            INTEGER NOT NULL DEFAULT 1
);

-- Overhead (sectional) gates: a price range per type × standard size, and the motors
CREATE TABLE IF NOT EXISTS overhead_sizes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    gate_type   TEXT NOT NULL,
    height_cm   REAL NOT NULL,
    width_cm    REAL NOT NULL,
    price_from  REAL NOT NULL,
    price_to    REAL NOT NULL,
    active      INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS overhead_motors (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    price       REAL NOT NULL,
    active      INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0
);

-- WhatsApp / test conversations with the AI sales agent
-- Raw requests received on the MazBot webhook (kept to learn and check its format; last 100)
CREATE TABLE IF NOT EXISTS inbound_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    source       TEXT NOT NULL,
    method       TEXT NOT NULL,
    content_type TEXT,
    headers_json TEXT,
    body         TEXT,
    received_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Gate motors by section (sliding, swing, parking barrier... added in the admin);
-- install_extra is added to the wilayah's base motor installation fee
CREATE TABLE IF NOT EXISTS motor_sections (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    key           TEXT,
    name          TEXT NOT NULL,
    description   TEXT,
    install_extra REAL NOT NULL DEFAULT 0,
    active        INTEGER NOT NULL DEFAULT 1,
    sort_order    INTEGER NOT NULL DEFAULT 0
);

-- Kits and accessories; price = cost + the item's profit % (empty = default), or a fixed price
CREATE TABLE IF NOT EXISTS motor_items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    section      TEXT NOT NULL DEFAULT 'sliding',
    section_id   INTEGER,
    profit_percent REAL,
    kind         TEXT NOT NULL DEFAULT 'kit',
    name         TEXT NOT NULL,
    description  TEXT,
    unit         TEXT NOT NULL DEFAULT 'piece',
    cost         REAL,
    price        REAL,
    active       INTEGER NOT NULL DEFAULT 1,
    link         TEXT,
    sort_order   INTEGER NOT NULL DEFAULT 0
);

-- Fees told to the customer (incomplete wiring, foundation...); section_id NULL = all sections,
-- amount NULL = set after a site visit. Never added to the total.
CREATE TABLE IF NOT EXISTS motor_extra_fees (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    section_id   INTEGER,
    name         TEXT NOT NULL,
    amount       REAL,
    active       INTEGER NOT NULL DEFAULT 1,
    sort_order   INTEGER NOT NULL DEFAULT 0
);

-- Knowledge base of the AI agent: FAQs, information, uploaded documents (admin panel)
CREATE TABLE IF NOT EXISTS knowledge_items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT NOT NULL DEFAULT 'info',
    title        TEXT NOT NULL,
    content      TEXT NOT NULL,
    source_name  TEXT,
    active       INTEGER NOT NULL DEFAULT 1,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Customers the agent leaves to the sales team for a while (after "talk to a person")
CREATE TABLE IF NOT EXISTS agent_pauses (
    phone  TEXT PRIMARY KEY,
    until  TEXT NOT NULL
);

-- Customer follow-up: one lead per customer (tel:<phone> or web:<session>), its readable
-- conversation log, and the employees' reports, recommendations and handovers
CREATE TABLE IF NOT EXISTS leads (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_key       TEXT NOT NULL UNIQUE,
    channel           TEXT NOT NULL DEFAULT 'calculator',
    name              TEXT,
    phone             TEXT,
    status            TEXT NOT NULL DEFAULT 'new',
    assigned_to       TEXT,
    assigned_at       TEXT,
    assigned_by       TEXT,
    next_follow_up    TEXT,
    last_message      TEXT,
    last_role         TEXT,
    message_count     INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    last_activity_at  TEXT NOT NULL DEFAULT (datetime('now')),
    last_staff_at     TEXT,
    last_staff_by     TEXT
);
CREATE INDEX IF NOT EXISTS leads_activity ON leads (last_activity_at);
CREATE INDEX IF NOT EXISTS leads_phone_activity ON leads (phone, last_activity_at);

-- Every assignment / handover, including who made it and when.
CREATE TABLE IF NOT EXISTS lead_assignments (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id        INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    from_employee  TEXT,
    to_employee    TEXT,
    assigned_by    TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS lead_assignments_lead ON lead_assignments (lead_id, id);
CREATE INDEX IF NOT EXISTS lead_assignments_to ON lead_assignments (to_employee, created_at);
CREATE INDEX IF NOT EXISTS lead_assignments_by ON lead_assignments (assigned_by, created_at);

CREATE TABLE IF NOT EXISTS lead_messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id     INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    role        TEXT NOT NULL,
    author      TEXT,
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS lead_messages_lead ON lead_messages (lead_id, id);
-- The dashboard and the team report count the messages of a period
CREATE INDEX IF NOT EXISTS lead_messages_time ON lead_messages (created_at);

CREATE TABLE IF NOT EXISTS lead_notes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id     INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL DEFAULT 'note',
    author      TEXT,
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Staff accounts (the general manager logs in with ADMIN_TOKEN) and their login sessions
CREATE TABLE IF NOT EXISTS staff_users (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    username         TEXT NOT NULL UNIQUE,
    display_name     TEXT NOT NULL,
    role             TEXT NOT NULL DEFAULT 'staff',
    permissions_json TEXT NOT NULL DEFAULT '[]',
    leads_scope      TEXT NOT NULL DEFAULT 'all',
    password_hash    TEXT NOT NULL,
    active           INTEGER NOT NULL DEFAULT 1,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    last_login_at    TEXT
);

CREATE TABLE IF NOT EXISTS staff_sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT NOT NULL
);

-- Who changed what in the admin panel (kept 365 days); details_json = before/after or the request
CREATE TABLE IF NOT EXISTS audit_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    at            TEXT NOT NULL DEFAULT (datetime('now')),
    user_id       INTEGER,
    actor         TEXT NOT NULL,
    ip            TEXT,
    action        TEXT NOT NULL,
    method        TEXT,
    path          TEXT,
    details_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);

-- Password-reset links sent by email: only the SHA-256 of the code is kept; 30 minutes, used once
CREATE TABLE IF NOT EXISTS password_resets (
    token_hash  TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT NOT NULL,
    used_at     TEXT,
    ip          TEXT
);

-- Failure alerts: one row per part of the system (or per webhook), open faults and recent recoveries
CREATE TABLE IF NOT EXISTS system_alerts (
    key              TEXT PRIMARY KEY,
    label            TEXT NOT NULL,
    state            TEXT NOT NULL DEFAULT 'ok',
    fail_count       INTEGER NOT NULL DEFAULT 0,
    window_start     TEXT,
    first_failed_at  TEXT,
    last_failed_at   TEXT,
    last_error       TEXT,
    notified_at      TEXT,
    resolved_at      TEXT
);

-- Invoices made from accepted quotes (a regular invoice, not a tax invoice). The number is
-- sequential per year and never reused: a cancelled invoice keeps its number.
CREATE TABLE IF NOT EXISTS invoices (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    number           TEXT NOT NULL UNIQUE,
    quote_id         INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    access_key       TEXT NOT NULL,
    customer_name    TEXT NOT NULL,
    customer_phone   TEXT NOT NULL,
    customer_city    TEXT,
    customer_address TEXT,
    items_json       TEXT NOT NULL,
    details_json     TEXT,
    quote_subtotal   REAL NOT NULL,
    subtotal         REAL NOT NULL,
    vat_percent      REAL NOT NULL,
    vat              REAL NOT NULL,
    total            REAL NOT NULL,
    issue_date       TEXT NOT NULL,
    due_date         TEXT,
    notes            TEXT,
    status           TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
    cancel_reason    TEXT,
    cancelled_at     TEXT,
    created_by       TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
-- One valid invoice per quote (a cancelled one can be replaced)
CREATE UNIQUE INDEX IF NOT EXISTS invoices_one_per_quote ON invoices (quote_id) WHERE status = 'issued';
CREATE INDEX IF NOT EXISTS invoices_customer_activity ON invoices (customer_phone, created_at);
CREATE INDEX IF NOT EXISTS invoices_issue_date ON invoices (issue_date);

-- Money received against an invoice (deposit, instalments)
CREATE TABLE IF NOT EXISTS payments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id  INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    amount      REAL NOT NULL CHECK (amount > 0),
    method      TEXT NOT NULL,
    paid_on     TEXT NOT NULL,
    reference   TEXT,
    note        TEXT,
    created_by  TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS payments_invoice ON payments (invoice_id);

-- Work orders for the installation and maintenance team (no prices: technicians see them)
CREATE TABLE IF NOT EXISTS work_orders (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    number           TEXT NOT NULL UNIQUE,
    kind             TEXT NOT NULL DEFAULT 'installation',
    quote_id         INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
    invoice_id       INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
    customer_name    TEXT NOT NULL,
    customer_phone   TEXT NOT NULL,
    location         TEXT,
    address          TEXT,
    map_url          TEXT,
    scheduled_date   TEXT,
    scheduled_time   TEXT,
    technician_id    INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    description      TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'scheduled', 'in_progress', 'done', 'cancelled')),
    completion_note  TEXT,
    completed_at     TEXT,
    created_by       TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS work_orders_tech ON work_orders (technician_id, status);
CREATE INDEX IF NOT EXISTS work_orders_customer_activity ON work_orders (customer_phone, updated_at);

-- What happened to a work order: status changes, notes from the office and the technician
CREATE TABLE IF NOT EXISTS work_order_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id    INTEGER NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
    author      TEXT,
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS work_order_events_order ON work_order_events (order_id, id);

-- Customers: one record per phone (the key that links follow-up, quotes, invoices and work orders)
CREATE TABLE IF NOT EXISTS customers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    phone       TEXT NOT NULL UNIQUE,
    phone2      TEXT,
    name        TEXT,
    email       TEXT,
    city        TEXT,
    address     TEXT,
    map_url     TEXT,
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS customers_phone2 ON customers (phone2);

-- A customer asks for an installation / maintenance / inspection visit (AI on WhatsApp or the website,
-- or entered by the office). The responsible employee approves it with an appointment, which makes a
-- work order, or turns it down with a reason; the customer is told on WhatsApp either way.
CREATE TABLE IF NOT EXISTS service_requests (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    ref              TEXT NOT NULL UNIQUE,
    kind             TEXT NOT NULL DEFAULT 'maintenance',
    customer_name    TEXT NOT NULL,
    customer_phone   TEXT NOT NULL,
    location         TEXT,
    address          TEXT,
    preferred_date   TEXT,
    preferred_period TEXT,
    description      TEXT NOT NULL,
    source           TEXT,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    work_order_id    INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
    decision_note    TEXT,
    decided_by       TEXT,
    decided_at       TEXT,
    customer_notice  TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS service_requests_status ON service_requests (status, id);
CREATE INDEX IF NOT EXISTS service_requests_phone ON service_requests (customer_phone, status);

-- Jobs that run once a day / week (follow-up reminders, weekly report): the last day they ran
CREATE TABLE IF NOT EXISTS scheduled_runs (
    name      TEXT PRIMARY KEY,
    last_key  TEXT,
    at        TEXT
);

-- Copies of the daily backup sent outside the server (by email)
CREATE TABLE IF NOT EXISTS offsite_backups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          TEXT NOT NULL DEFAULT (datetime('now')),
    file        TEXT,
    bytes       INTEGER,
    ok          INTEGER NOT NULL,
    error       TEXT,
    reason      TEXT
);

CREATE TABLE IF NOT EXISTS agent_conversations (
    conversation_key  TEXT PRIMARY KEY,
    channel           TEXT NOT NULL,
    messages_json     TEXT NOT NULL DEFAULT '[]',
    updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The internal API for another system (internal-api.js): each request once (X-Request-Id), and the saved
-- answer of a POST for its Idempotency-Key (kept 2 days)
CREATE TABLE IF NOT EXISTS internal_requests (
    request_id       TEXT PRIMARY KEY,
    idempotency_key  TEXT,
    endpoint         TEXT NOT NULL,
    status_code      INTEGER,
    response_json    TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS internal_requests_idem ON internal_requests (idempotency_key, endpoint, created_at);

-- A customer's number in another system (e.g. panorama:customer:45)
CREATE TABLE IF NOT EXISTS customer_external_refs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    system       TEXT NOT NULL,
    ref          TEXT NOT NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (system, ref)
);

-- Outgoing webhook events sent again after a failure (only the events in webhooks.RETRY_EVENTS):
-- after 1, 5 and 15 minutes, the same payload (same id); next_at NULL = finished (gave up). Kept 7 days.
CREATE TABLE IF NOT EXISTS webhook_retries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id  INTEGER NOT NULL,
    event       TEXT NOT NULL,
    payload     TEXT NOT NULL,
    attempt     INTEGER NOT NULL DEFAULT 0,
    next_at     TEXT,
    last_error  TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS webhook_retries_due ON webhook_retries (next_at);
`;

/* Starter catalog, inserted only into an empty database.
   Slats use the LME formula from the original app, so their prices are real.
   Accessories and machines carry placeholder purchase prices and are hidden
   from customers (is_public = 0) until the owner reviews them. */
const SAMPLE_PRODUCTS = [
    { category: 'slat', name: 'شريحة ألمنيوم', type: '1.1 ملم مصبوغة', unit: 'meter', pricing_mode: 'lme', thickness: 1.1, weight_per_meter: 0.63, painted: 1 },
    { category: 'slat', name: 'شريحة ألمنيوم', type: '1.1 ملم بدون صبغ', unit: 'meter', pricing_mode: 'lme', thickness: 1.1, weight_per_meter: 0.63, painted: 0 },
    { category: 'slat', name: 'شريحة ألمنيوم', type: '1.5 ملم مصبوغة', unit: 'meter', pricing_mode: 'lme', thickness: 1.5, weight_per_meter: 0.839, painted: 1 },
    { category: 'slat', name: 'شريحة ألمنيوم', type: '1.5 ملم بدون صبغ', unit: 'meter', pricing_mode: 'lme', thickness: 1.5, weight_per_meter: 0.839, painted: 0 },
    { category: 'accessory', name: 'مجرى جانبي', type: 'ألمنيوم', unit: 'meter', purchase_price: 1.2, is_public: 0, notes: 'سعر تجريبي — عدّله' },
    { category: 'accessory', name: 'عمود (محور)', type: 'حديد مجلفن', unit: 'meter', purchase_price: 2.5, is_public: 0, notes: 'سعر تجريبي — عدّله' },
    { category: 'accessory', name: 'قفل', type: 'قفل أرضي', unit: 'piece', purchase_price: 1.5, is_public: 0, notes: 'سعر تجريبي — عدّله' },
    { category: 'machine', name: 'موتور أنبوبي', type: '50 نيوتن', unit: 'piece', purchase_price: 35, is_public: 0, notes: 'سعر تجريبي — عدّله' },
    { category: 'machine', name: 'موتور جانبي', type: '600 كجم', unit: 'piece', purchase_price: 90, is_public: 0, notes: 'سعر تجريبي — عدّله' }
];

const WILAYAT = {
    'مسقط': ['مسقط', 'مطرح', 'بوشر', 'السيب', 'العامرات', 'قريات'],
    'ظفار': ['صلالة', 'طاقة', 'مرباط', 'رخيوت', 'ثمريت', 'ضلكوت', 'المزيونة', 'مقشن', 'شليم وجزر الحلانيات', 'سدح'],
    'مسندم': ['خصب', 'دبا', 'بخا', 'مدحاء'],
    'البريمي': ['البريمي', 'محضة', 'السنينة'],
    'الداخلية': ['نزوى', 'بهلاء', 'منح', 'الحمراء', 'أدم', 'إزكي', 'سمائل', 'بدبد', 'الجبل الأخضر'],
    'شمال الباطنة': ['صحار', 'شناص', 'لوى', 'صحم', 'الخابورة', 'السويق'],
    'جنوب الباطنة': ['الرستاق', 'العوابي', 'نخل', 'وادي المعاول', 'بركاء', 'المصنعة'],
    'جنوب الشرقية': ['صور', 'الكامل والوافي', 'جعلان بني بو حسن', 'جعلان بني بو علي', 'مصيرة'],
    'شمال الشرقية': ['إبراء', 'المضيبي', 'بدية', 'القابل', 'وادي بني خالد', 'دماء والطائيين'],
    'الظاهرة': ['عبري', 'ينقل', 'ضنك'],
    'الوسطى': ['هيماء', 'محوت', 'الدقم', 'الجازر']
};

/* Starter accessory groups (classes A/B/C) with placeholder prices and texts for
   the owner to replace. The shutter types, their prices and the installation fees
   come from the company site's calculator (src/radma-catalog.js). */
const SAMPLE_ACCESSORIES = [
    { name: 'المسارات الجانبية (Channels)', basis: 'height', factor: 2, unit: 'meter', prices: [0.9, 1.3, 1.8],
      description: 'المجاري التي تنزلق فيها الشرائح على جانبي الفتحة.' },
    { name: 'عمود محور الدوران', basis: 'width', factor: 1, unit: 'meter', prices: [2, 2.8, 3.6],
      description: 'العمود الذي تلتف عليه الشرائح أعلى الفتحة.' },
    { name: 'القواعد', basis: 'fixed', factor: 2, unit: 'piece', prices: [1.5, 2.5, 3.5],
      description: 'القواعد التي تحمل عمود الدوران على الجانبين.' },
    { name: 'المحرك', basis: 'fixed', factor: 1, unit: 'piece', prices: [30, 55, 90], allow_none: true, none_label: 'بدون محرك (يدوي)',
      description: 'المحرك الكهربائي لفتح وإغلاق البوابة.' }
];

function seedConfigurator(db) {
    if (process.env.SEED_SAMPLE === '0') return;
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM shutter_types').get();
    if (n === 0) require('./radma-catalog').applyRadmaCatalog(db);
    // Overhead gates: start from the company site's overhead calculator (also on existing databases)
    const overhead = db.prepare('SELECT (SELECT COUNT(*) FROM overhead_sizes) + (SELECT COUNT(*) FROM overhead_motors) AS n').get();
    if (overhead.n === 0) require('./radma-catalog').applyOverheadCatalog(db);
    require('./radma-catalog').addDefaultOverheadSizes(db);
    require('./motors').seedMotors(db);

    if (db.prepare('SELECT COUNT(*) AS n FROM accessory_groups').get().n > 0) return;
    const findOrCreate = (p, category) => {
        const row = db.prepare('SELECT id FROM products WHERE category = ? AND name = ? AND IFNULL(type, \'\') = ?')
            .get(category, p.name, p.type || '');
        if (row) return row.id;
        return Number(db.prepare(`INSERT INTO products (category, name, type, unit, purchase_price, is_public, notes)
                                  VALUES (?, ?, ?, ?, ?, 0, 'سعر تجريبي — عدّله')`)
            .run(category, p.name, p.type || null, p.unit, p.purchase_price).lastInsertRowid);
    };
    SAMPLE_ACCESSORIES.forEach((g, i) => {
        const groupId = db.prepare(`INSERT INTO accessory_groups (name, description, basis, factor, allow_none, none_label, sort_order)
                                    VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(g.name, g.description, g.basis, g.factor, g.allow_none ? 1 : 0, g.none_label || null, i).lastInsertRowid;
        ['Class A', 'Class B', 'Class C'].forEach((label, j) => {
            const shortName = g.name.replace(/\s*\(.*\)$/, '');
            const productId = findOrCreate({ name: shortName, type: label, unit: g.unit, purchase_price: g.prices[j] },
                g.name === 'المحرك' ? 'machine' : 'accessory');
            db.prepare(`INSERT INTO accessory_options (group_id, label, product_id, details, sort_order) VALUES (?, ?, ?, ?, ?)`)
                .run(groupId, label, productId, `مواصفات ${shortName} ${label} — تفاصيل تجريبية، عدّلها من لوحة الإدارة.`, j);
        });
    });
}

function seedRegions(db) {
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM regions').get();
    if (n === 0) {
        const insert = db.prepare('INSERT INTO regions (name, governorate) VALUES (?, ?)');
        for (const [gov, list] of Object.entries(WILAYAT)) for (const w of list) insert.run(w, gov);
    }
    // Every governorate used by a wilayah gets a row the admin can enable or disable
    const govs = db.prepare('SELECT DISTINCT governorate FROM regions WHERE governorate IS NOT NULL').all().map((r) => r.governorate);
    const order = Object.keys(WILAYAT);
    const insertGov = db.prepare('INSERT OR IGNORE INTO governorates (name, sort_order) VALUES (?, ?)');
    for (const g of govs) insertGov.run(g, order.includes(g) ? order.indexOf(g) : 99);
}

/* Additive migrations for databases created by earlier versions */
function migrate(db) {
    const addColumns = (table, defs) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        for (const [name, def] of Object.entries(defs)) {
            if (!cols.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
        }
    };
    // notify_status: result of the WhatsApp (MazBot) message to the sales numbers
    addColumns('quotes', { access_key: 'TEXT', details_json: 'TEXT', notify_status: 'TEXT' });
    // 3.83.0: the customer's governorate and where the record came from (an import: «daftra:<account>»)
    addColumns('customers', { governorate: 'TEXT', source: 'TEXT' });
    addColumns('customer_external_refs', { import_batch_id: 'INTEGER' });
    // Thickness/grade: its own description and the size allowance used for the slat area
    addColumns('shutter_variants', { description: 'TEXT', width_add_cm: 'REAL NOT NULL DEFAULT 0', height_add_cm: 'REAL NOT NULL DEFAULT 0' });
    // Colors can belong to one thickness (NULL = all), replace the price per m² and add a fixed fee
    addColumns('shutter_colors', { variant_id: 'INTEGER', price_per_m2: 'REAL', fixed_fee: 'REAL NOT NULL DEFAULT 0' });
    // Overhead gates have their own installation fee per wilayah (NULL = not offered there)
    addColumns('regions', { overhead_installation_fee: 'REAL' });
    // What happened to each MazBot webhook request, and the message key used to answer it only once
    addColumns('inbound_events', { status: 'TEXT', event_key: 'TEXT' });
    // A work order of another business (e.g. a Panorama installation) and its number there; one order per number
    addColumns('work_orders', { business: "TEXT NOT NULL DEFAULT 'radma'", external_ref: 'TEXT' });
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS work_orders_business_ref ON work_orders (business, external_ref)
             WHERE external_ref IS NOT NULL AND external_ref != ''`);
    // Gate motors have their own installation fee per wilayah (NULL = set after a site visit)
    addColumns('regions', { motor_installation_fee: 'REAL' });
    // 3.91.0: overhead gates and gate motors have their own delivery fee per wilayah (NULL = no delivery line).
    // The motors used the shutter delivery fee until now: it is copied once so their prices do not change.
    {
        const had = db.prepare('PRAGMA table_info(regions)').all().some((c) => c.name === 'motor_delivery_fee');
        addColumns('regions', { overhead_delivery_fee: 'REAL', motor_delivery_fee: 'REAL' });
        if (!had) db.exec('UPDATE regions SET motor_delivery_fee = delivery_fee WHERE delivery_fee > 0');
    }
    // MazBot webhook requests: the signature check result (verified / bad / missing / unchecked in local compatibility mode)
    addColumns('inbound_events', { signature: 'TEXT' });
    // The agent's current business in a conversation (RADMA / PANORAMA) when Panorama's tools are on
    addColumns('agent_conversations', { current_business: 'TEXT', context_json: 'TEXT' });
    // What MazBot answered when the reply was sent (its message id / status), to follow up a reply that never arrived
    addColumns('inbound_events', { reply_json: 'TEXT' });
    // Gate motors: sections added in the admin, and a profit % per item
    addColumns('motor_items', { section_id: 'INTEGER', profit_percent: 'REAL' });
    // Two-step sign-in: the confirmed secret, one waiting for its first code, and the last code step used
    addColumns('staff_users', { totp_secret: 'TEXT', totp_pending: 'TEXT', totp_last_step: 'INTEGER NOT NULL DEFAULT 0' });
    // Who the assistant does not answer: an automatic short pause, or an employee's stop (for good / until a date)
    addColumns('agent_pauses', { kind: "TEXT NOT NULL DEFAULT 'auto'", reason: 'TEXT', created_by: 'TEXT', created_at: 'TEXT' });
    // Email for password-reset links (set by a manager)
    addColumns('staff_users', { email: 'TEXT' });
    // The employee's own discount limit in % (NULL = the general limit)
    addColumns('staff_users', { max_discount_percent: 'REAL' });
    // Overhead gates: what a size and a motor cost the company (for the cost & profit calculator; NULL = not entered)
    addColumns('overhead_sizes', { cost: 'REAL' });
    // Invoices: the deposit asked of the customer before the work (a % of the total or an amount)
    addColumns('invoices', { deposit_type: 'TEXT', deposit_value: 'REAL', deposit_amount: 'REAL' });
    // تاريخ الفاتورة: the day its work was completed (issue_date stays the day it was issued from the quote)
    addColumns('invoices', { invoice_date: 'TEXT' });
    addColumns('overhead_motors', { cost: 'REAL' });
    // Product descriptions shown under each line of a quote / invoice / PDF
    addColumns('overhead_motors', { description: 'TEXT' });
    // A work order event written by the technician (a report the office follows)
    addColumns('work_order_events', { by_technician: 'INTEGER NOT NULL DEFAULT 0' });
    // Monthly commission: a salesperson's target and % over it; a technician's % of installation
    addColumns('staff_users', { bonus_target: 'REAL', bonus_percent: 'REAL' });
    // The panel's language for this account (ar / en)
    addColumns('staff_users', { lang: 'TEXT' });
    // An invoice edited after it was issued: what it was before each edit (who, why, when)
    // 3.84.0: returns / price corrections on an issued invoice (credit notes), cash given back (refunds),
    // and a key per payment request so a resend never records the same payment twice
    db.exec(`CREATE TABLE IF NOT EXISTS credit_notes (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        number          TEXT NOT NULL UNIQUE,
        invoice_id      INTEGER NOT NULL REFERENCES invoices(id),
        customer_phone  TEXT NOT NULL,
        issue_date      TEXT NOT NULL,
        kind            TEXT NOT NULL DEFAULT 'return' CHECK (kind IN ('return', 'adjustment')),
        lines_json      TEXT NOT NULL DEFAULT '[]',
        subtotal        REAL NOT NULL,
        vat             REAL NOT NULL,
        total           REAL NOT NULL CHECK (total > 0),
        reason          TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
        cancel_reason   TEXT,
        cancelled_by    TEXT,
        cancelled_at    TEXT,
        idempotency_key TEXT UNIQUE,
        created_by      TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS credit_notes_invoice ON credit_notes (invoice_id, status)');
    db.exec(`CREATE TABLE IF NOT EXISTS invoice_refunds (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id      INTEGER NOT NULL REFERENCES invoices(id),
        credit_note_id  INTEGER REFERENCES credit_notes(id),
        amount          REAL NOT NULL CHECK (amount > 0),
        method          TEXT NOT NULL,
        paid_on         TEXT NOT NULL,
        reference       TEXT,
        note            TEXT,
        idempotency_key TEXT UNIQUE,
        created_by      TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS invoice_refunds_invoice ON invoice_refunds (invoice_id)');
    addColumns('payments', { idempotency_key: 'TEXT' });
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS payments_idem ON payments (invoice_id, idempotency_key) WHERE idempotency_key IS NOT NULL');
    db.exec(`CREATE TABLE IF NOT EXISTS invoice_revisions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id  INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        items_json  TEXT NOT NULL,
        details_json TEXT,
        subtotal    REAL NOT NULL,
        vat         REAL NOT NULL,
        total       REAL NOT NULL,
        new_total   REAL NOT NULL,
        reason      TEXT,
        edited_by   TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS bonus_months (
        month       TEXT PRIMARY KEY,
        data_json   TEXT NOT NULL,
        approved_by TEXT,
        approved_at TEXT NOT NULL
    )`);
    // The greeting's own picture and sound (3.95.0), uploaded by a manager: kept in the database, not in the code
    db.exec(`CREATE TABLE IF NOT EXISTS greeting_media (
        kind        TEXT PRIMARY KEY,
        mime        TEXT NOT NULL,
        data        BLOB NOT NULL,
        hash        TEXT NOT NULL,
        updated_at  TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS overhead_types (
        name        TEXT PRIMARY KEY,
        description TEXT
    )`);
    // How long a quote's price holds (filled for older quotes from their date)
    const hadValidity = db.prepare('PRAGMA table_info(quotes)').all().some((c) => c.name === 'valid_until');
    addColumns('quotes', { valid_until: 'TEXT' });
    // A quote cancelled by the employee who made it or a manager (3.70.0): kept for the record, out of
    // the statistics, reminders and the customer's links; status is left as it was
    addColumns('quotes', { cancelled_at: 'TEXT', cancelled_by: 'TEXT', cancel_reason: 'TEXT' });
    if (!hadValidity) db.exec("UPDATE quotes SET valid_until = date(created_at, '+15 days') WHERE valid_until IS NULL");
    const hadStaffAt = db.prepare('PRAGMA table_info(leads)').all().some((c) => c.name === 'last_staff_at');
    // Assignment tracking and the last employee who actually worked the lead
    addColumns('leads', { assigned_at: 'TEXT', assigned_by: 'TEXT', last_staff_at: 'TEXT', last_staff_by: 'TEXT' });
    db.exec('CREATE INDEX IF NOT EXISTS leads_assigned_activity ON leads (assigned_to, status, assigned_at)');
    // Last time an employee followed the customer up (report, reply, status / date / employee change)
    if (!hadStaffAt) {
        db.exec(`UPDATE leads SET last_staff_at = (SELECT MAX(t) FROM (
                     SELECT MAX(created_at) AS t FROM lead_notes WHERE lead_id = leads.id
                     UNION ALL SELECT MAX(created_at) FROM lead_messages WHERE lead_id = leads.id AND role = 'staff'))`);
    }
    // Backfill assignment events from the handover notes written by older versions. New changes
    // are recorded structurally by leads.update(), so reports do not need to parse Arabic text.
    const assignmentCount = db.prepare('SELECT COUNT(*) AS n FROM lead_assignments').get().n;
    if (!assignmentCount) {
        const insert = db.prepare(`INSERT INTO lead_assignments (lead_id, from_employee, to_employee, assigned_by, created_at)
                                   VALUES (?, ?, ?, ?, ?)`);
        const notes = db.prepare("SELECT lead_id, author, text, created_at FROM lead_notes WHERE kind = 'handover' ORDER BY id").all();
        for (const n of notes) {
            const text = String(n.text || '').split('\n', 1)[0];
            let from = null, to = null;
            let m = text.match(/^تم تحويل المتابعة من (.+?) إلى (.+)$/);
            if (m) { from = m[1].trim() || null; to = m[2].trim() || null; }
            else if ((m = text.match(/^تم إسناد المتابعة إلى (.+)$/))) to = m[1].trim() || null;
            else if ((m = text.match(/^أُلغي إسناد المتابعة \(كان: (.+)\)$/))) from = m[1].trim() || null;
            if (from || to) insert.run(n.lead_id, from, to, n.author || null, n.created_at);
        }
    }
    // Leads created before the assignment log still get a baseline received event. This is
    // deliberately outside the global count check: a mixed database may have history for
    // one lead and an older assigned lead with no event at all.
    const baselineInsert = db.prepare(`INSERT INTO lead_assignments (lead_id, from_employee, to_employee, assigned_by, created_at)
                                       VALUES (?, NULL, ?, ?, ?)`);
    const current = db.prepare(`SELECT l.id, l.assigned_to, l.assigned_by, COALESCE(l.assigned_at, l.last_staff_at, l.created_at) AS at
                                FROM leads l WHERE l.assigned_to IS NOT NULL
                                  AND NOT EXISTS (SELECT 1 FROM lead_assignments a
                                                  WHERE a.lead_id = l.id AND a.to_employee = l.assigned_to)`).all();
    for (const l of current) baselineInsert.run(l.id, l.assigned_to, l.assigned_by || null, l.at);
    // Use the latest matching event as the assignment start for records created before the
    // explicit assigned_at column existed.
    db.exec(`UPDATE leads SET assigned_at = (SELECT MAX(a.created_at) FROM lead_assignments a
                                            WHERE a.lead_id = leads.id AND a.to_employee = leads.assigned_to)
             WHERE assigned_to IS NOT NULL AND assigned_at IS NULL`);
}

/* "~/radma-data/aluminum.db" → the account's home folder. On shared hosting this keeps the
   database outside the app folder, so redeploying the code never replaces it. */
function resolveDbPath(file) {
    if (file === ':memory:') return file;
    return file.startsWith('~/') ? path.join(require('node:os').homedir(), file.slice(2)) : file;
}

function openDatabase(file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'aluminum.db')) {
    file = resolveDbPath(file);
    if (file !== ':memory:') {
        fs.mkdirSync(path.dirname(file), { recursive: true });
    }
    const db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys = ON;');
    if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
    db.exec(SCHEMA);

    const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        insertSetting.run(key, JSON.stringify(value));
    }

    const { n } = db.prepare('SELECT COUNT(*) AS n FROM products').get();
    if (n === 0 && process.env.SEED_SAMPLE !== '0') {
        const insert = db.prepare(`
            INSERT INTO products (category, name, type, unit, pricing_mode, purchase_price,
                                  thickness, weight_per_meter, painted, is_public, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const p of SAMPLE_PRODUCTS) {
            insert.run(p.category, p.name, p.type, p.unit, p.pricing_mode || 'manual',
                p.purchase_price || 0, p.thickness ?? null, p.weight_per_meter ?? null,
                p.painted || 0, p.is_public ?? 1, p.notes ?? null);
        }
    }
    migrate(db);
    // The company's name: «ردما للبوابات الإلكترونية» where the old default or the short «رادما» was kept (once)
    db.prepare("UPDATE settings SET value = ? WHERE key = 'company_name' AND value IN (?, ?, ?)")
        .run(JSON.stringify(DEFAULT_SETTINGS.company_name), JSON.stringify('مصنع شرائح الألمنيوم'), JSON.stringify('رادما'), JSON.stringify('ردما'));
    seedRegions(db);        // wilayat first: the catalog import sets their installation fees
    seedConfigurator(db);
    require('./motors').ensureSections(db);
    require('./leads').backfill(db);
    require('./customers').backfill(db);
    return db;
}

function getSettings(db) {
    const settings = { ...DEFAULT_SETTINGS };
    for (const row of db.prepare('SELECT key, value FROM settings').all()) {
        settings[row.key] = JSON.parse(row.value);
    }
    return settings;
}

const badValue = (message) => Object.assign(new Error(message), { status: 400 });

/* Slat thicknesses: details text, thickness (mm, optional) and weight per meter (kg, required) */
function cleanSlatThicknesses(list) {
    if (!Array.isArray(list) || !list.length) throw badValue('أضف سماكة واحدة على الأقل');
    if (list.length > 30) throw badValue('عدد السماكات كبير جداً (30 كحد أقصى)');
    return list.map((x, i) => {
        const details = String((x && x.details) ?? '').trim().slice(0, 200);
        const weight = Number(x && x.weight);
        const t = x && x.thickness !== '' && x.thickness != null ? Number(x.thickness) : null;
        if (!details) throw badValue(`اكتب تفاصيل السماكة في السطر ${i + 1}`);
        if (!Number.isFinite(weight) || weight <= 0 || weight > 100) throw badValue(`وزن المتر غير صالح لـ «${details}»`);
        if (t != null && (!Number.isFinite(t) || t <= 0 || t > 100)) throw badValue(`السماكة غير صالحة لـ «${details}»`);
        return { details, thickness: t, weight };
    });
}

function saveSettings(db, patch) {
    const upsert = db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
                               ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (patch[key] === undefined) continue;
        if (key === 'staff_members') {
            if (!Array.isArray(patch[key])) throw badValue('قائمة الموظفين غير صالحة');
            const names = [...new Set(patch[key].map((n) => String(n ?? '').trim().slice(0, 80)).filter(Boolean))].slice(0, 50);
            upsert.run(key, JSON.stringify(names));
            continue;
        }
        if (key === 'occasions') {
            let list;
            try { list = require('./occasions').clean(patch[key]); } catch (e) { throw badValue(e.message); }
            upsert.run(key, JSON.stringify(list));
            continue;
        }
        if (key === 'greeting_schedule') {
            let list;
            try { list = require('./occasions').cleanGreetings(patch[key]); } catch (e) { throw badValue(e.message); }
            upsert.run(key, JSON.stringify(list));
            continue;
        }
        if (key === 'promo_scope' || key === 'gift_scope') {
            const allowed = ['rolling_shutter', 'overhead', 'motors'];
            if (!Array.isArray(patch[key]) || patch[key].some((k) => !allowed.includes(k))) throw badValue(key === 'gift_scope' ? 'اختيار الحاسبات للهدية غير صالح' : 'اختيار الحاسبات للعرض غير صالح');
            upsert.run(key, JSON.stringify([...new Set(patch[key])]));
            continue;
        }
        if (key === 'promo_parts') {
            const { PARTS } = require('./promotions');
            const v = patch[key];
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw badValue('أجزاء العرض غير صالحة');
            const clean = {};
            for (const [kind, parts] of Object.entries(v)) {
                if (!PARTS[kind] || !Array.isArray(parts) || parts.some((p) => !PARTS[kind][p])) throw badValue('أجزاء العرض غير صالحة');
                clean[kind] = [...new Set(parts)];
            }
            upsert.run(key, JSON.stringify(clean));
            continue;
        }
        if (key === 'slat_thicknesses') {
            upsert.run(key, JSON.stringify(cleanSlatThicknesses(patch[key])));
            continue;
        }
        const numeric = typeof DEFAULT_SETTINGS[key] === 'number';
        const boolean = typeof DEFAULT_SETTINGS[key] === 'boolean';
        const value = boolean ? patch[key] === true || patch[key] === 'true' || patch[key] === 1
            : numeric ? Number(patch[key]) : String(patch[key]);
        if (numeric && !Number.isFinite(value)) {
            throw badValue(`قيمة غير صالحة للحقل ${key}`);
        }
        // Pricing inputs must never turn a quote into a negative or zero
        // quantity/amount. Keep the broad upper limits editable for each
        // business, but reject values that make the formulas nonsensical.
        if (['lme', 'manufacturing', 'painting', 'profit_percent', 'motors_profit_percent'].includes(key) && value < 0) {
            throw badValue(`قيمة غير صالحة للحقل ${key}`);
        }
        if (['exchange_rate', 'sqm_to_linear'].includes(key) && value <= 0) {
            throw badValue(`قيمة غير صالحة للحقل ${key}`);
        }
        if (key === 'vat_percent' && (value < 0 || value > 100)) {
            throw badValue('نسبة الضريبة يجب أن تكون بين 0 و100%');
        }
        if (key === 'promo_percent' && !(value >= 0 && value <= 50)) throw badValue('نسبة خصم العملاء بين 0 و50%');
        if (key === 'promo_until' && value && !(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')))) {
            throw badValue('تاريخ نهاية العرض غير صالح');
        }
        if (['promo_from', 'gift_from', 'greeting_from'].includes(key) && value && !(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')))) {
            throw badValue('تاريخ بداية العرض غير صالح');
        }
        if (key === 'promo_label' && String(value).length > 60) throw badValue('اسم العرض طويل (60 حرفاً كحد أقصى)');
        if (key === 'greeting_title' && String(value).trim().length > 60) throw badValue('عنوان التهنئة طويل (60 حرفاً كحد أقصى)');
        if (key === 'greeting_text' && String(value).trim().length > 160) throw badValue('نص التهنئة طويل (160 حرفاً كحد أقصى)');
        if (key === 'greeting_style' && !require('./occasions').GREETING_STYLES.includes(value)) throw badValue('شكل التهنئة غير صالح');
        if (key === 'greeting_until' && value && !(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')))) {
            throw badValue('تاريخ نهاية التهنئة غير صالح');
        }
        if (key === 'gift_name' && String(value).trim().length > 60) throw badValue('اسم الهدية طويل (60 حرفاً كحد أقصى)');
        if (key === 'gift_price' && !(value >= 0 && value <= 1000)) throw badValue('سعر الهدية بين 0 و1000 ر.ع');
        if (key === 'gift_until' && value && !(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')))) {
            throw badValue('تاريخ نهاية الهدية غير صالح');
        }
        if (key === 'staff_max_discount_percent' && !(value >= 0 && value <= 100)) {
            throw badValue('حد الخصم يجب أن يكون بين 0 و100%');
        }
        if (['company_cr', 'company_vat_number', 'bank_account_number', 'bank_iban'].includes(key) && String(value ?? '').trim().length > 40) {
            throw badValue('السجل التجاري والرقم الضريبي ورقم الحساب وIBAN: 40 حرفاً كحد أقصى');
        }
        if (key === 'bank_account_name' && String(value ?? '').trim().length > 80) throw badValue('اسم الحساب البنكي طويل (80 حرفاً كحد أقصى)');
        if (key === 'min_margin_percent' && !(value >= 0 && value <= 90)) {
            throw badValue('الحد الأدنى لهامش الربح بين 0 و90%');
        }
        if (key === 'google_review_url' && value && !/^https:\/\/[^\s]{6,300}$/.test(String(value).trim())) {
            throw badValue('رابط تقييم Google يجب أن يبدأ بـ https://');
        }
        if (['public_chat_daily_max', 'public_chat_session_daily_max', 'public_sales_alerts_daily_max', 'public_verify_daily_max'].includes(key)
            && !(Number.isInteger(value) && value >= 0 && value <= 100000)) {
            throw badValue('الحد اليومي يجب أن يكون عدداً صحيحاً من 0 (بلا حد) إلى 100000');
        }
        if (key === 'quote_validity_days' && !(Number.isInteger(value) && value >= 1 && value <= 365)) {
            throw badValue('صلاحية عرض السعر يجب أن تكون عدد أيام من 1 إلى 365');
        }
        if (key === 'follow_up_stale_days' && !(Number.isInteger(value) && value >= 1 && value <= 60)) {
            throw badValue('مدة «بلا متابعة» يجب أن تكون عدد أيام من 1 إلى 60');
        }
        upsert.run(key, JSON.stringify(value));
    }
    return getSettings(db);
}

module.exports = { openDatabase, getSettings, saveSettings, resolveDbPath, DEFAULT_SETTINGS, WILAYAT };
