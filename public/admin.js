/* =============================================================
   Admin panel — connects the pricing app to the server database.
   If the page is opened without the server (e.g. as a local file)
   the original calculators keep working offline with default values.
   ============================================================= */

const CATEGORY_NAMES = { slat: 'شرائح', accessory: 'إكسسوارات', machine: 'مكائن' };
const UNIT_NAMES = { meter: 'متر', piece: 'قطعة', m2: 'م²', set: 'طقم', kg: 'كجم' };
const STATUS_NAMES = { new: 'جديد', contacted: 'تم التواصل', accepted: 'مقبول', rejected: 'مرفوض', done: 'مكتمل' };
const SOURCE_NAMES = { staff: 'موظف', web: 'الحاسبة', whatsapp: 'واتساب (AI)', mazbot: 'واتساب MazBot (AI)', website: 'مساعد الموقع (AI)', 'agent-test': 'تجربة المساعد' };
const BASIS_NAMES = { fixed: 'ثابت', width: '× العرض', height: '× الارتفاع', area: '× المساحة' };
const FIELD_NAMES = { purchase_price: 'سعر الشراء', sell_price: 'سعر البيع الثابت', profit_percent: 'نسبة الربح' };
// Approximate OMR per unit of currency — a starting suggestion, always editable
const SUGGESTED_RATES = { OMR: 1, AED: 0.1048, SAR: 0.1026, CNY: 0.053, EUR: 0.42 };

let online = false;
let products = [];
let hookEvents = [];
let hooks = [];

const $id = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

function setStatus(id, text, kind = '') {
    const el = $id(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'status-text ' + kind;
}

/* A script error shows at the bottom of the page instead of failing silently — so a problem on a
   phone (where there is no developer console) can be read and reported */
(function reportPageErrors() {
    const show = (msg) => {
        let el = document.getElementById('pageError');
        if (!el) {
            el = document.createElement('div');
            el.id = 'pageError';
            el.className = 'page-error';
            el.addEventListener('click', () => el.remove());
            document.body.appendChild(el);
        }
        el.textContent = '⚠️ خطأ في الصفحة (اضغط للإخفاء — أعد تحميل الصفحة، وإن تكرر أرسل هذه الرسالة): ' + String(msg).slice(0, 300);
    };
    window.addEventListener('error', (e) => { if (e.message) show(e.message); });
    window.addEventListener('unhandledrejection', (e) => {
        const m = e.reason && e.reason.message ? e.reason.message : String(e.reason || '');
        if (m && !/غير مصرح|انتهت جلسة|كلمة المرور/.test(m)) show(m);
    });
})();

/* The signed-in account: the general manager (ADMIN_TOKEN) or an employee with chosen sections */
let ME = null;
const canSee = (section) => !ME || ME.role === 'manager' || ME.permissions.includes(section);
const currentMe = () => (ME ? ME.display_name : 'المدير العام');
const storedToken = () => { try { return localStorage.getItem('adminToken') || ''; } catch { return ''; } };

async function api(method, url, body, opts = {}) {
    let token = '';
    try { token = localStorage.getItem('adminToken') || ''; } catch { /* storage blocked */ }
    // opts.signal: a list cancels its previous search (admin-list.js); opts.raw: a file sent as it is
    const res = await fetch(url, {
        method,
        signal: opts.signal,
        headers: opts.raw ? { 'Content-Type': opts.type || 'application/octet-stream', Authorization: 'Bearer ' + token, ...(opts.headers || {}) } : { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: opts.raw ? body : body === undefined ? undefined : JSON.stringify(body)
    });
    if (res.status === 401 || res.status === 503) {
        $id('loginBar').hidden = false;
        setTimeout(() => $id('adminToken').focus(), 0);
        const data = await res.json().catch(() => ({}));
        setStatus('loginStatus', data.error || '');
        throw new Error(data.error || 'غير مصرح');
    }
    if (res.status === 403) {
        const data = await res.clone().json().catch(() => ({}));
        if (data.need_2fa_setup) { openTwoStep(true); throw new Error(data.error); }
    }
    if (res.status === 204) return null;
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error((data && data.error) || 'حدث خطأ');
    return data;
}

async function logout() {
    // This device stops receiving this account's notifications, then the session ends on the server too
    if (typeof pushForget === 'function') await pushForget().catch(() => {});
    await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + storedToken() } }).catch(() => {});
    try { localStorage.removeItem('adminToken'); } catch { /* ignore */ }
    location.reload();
}

/* Employee: username + password (+ the 6-digit code when two-step sign-in is on) → session token.
   General manager: password only (ADMIN_TOKEN). */
async function login() {
    const username = $id('loginUser').value.trim();
    const password = $id('adminToken').value;
    const code = $id('loginCode').value.replace(/\s/g, '');
    let token = password.trim();
    if (username) {
        const res = await fetch('/api/auth/login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password, code })
        });
        const data = await res.json().catch(() => ({}));
        if (data.need_code) {
            // Password accepted: ask for the code from the phone
            $id('loginCode').hidden = false;
            $id('loginCode').value = '';
            setTimeout(() => $id('loginCode').focus(), 0);
        }
        if (!res.ok) return setStatus('loginStatus', data.error || 'تعذر الدخول');
        token = data.token;
    }
    try { localStorage.setItem('adminToken', token); } catch { /* ignore */ }
    $id('adminToken').value = '';
    $id('loginCode').value = '';
    $id('loginCode').hidden = true;
    try {
        await initAdmin();
        $id('loginBar').hidden = true;
        setStatus('settingsStatus', 'متصل بقاعدة البيانات ✓', 'ok');
    } catch (err) {
        setStatus('loginStatus', err.message);
    }
}

/* ---------------------------- Settings ---------------------------- */

function applySettings(s) {
    $id('lme').value = s.lme;
    $id('manufacturing').value = s.manufacturing;
    $id('painting').value = s.painting;
    $id('exchangeRate').value = s.exchange_rate;
    $id('profitPercent').value = s.profit_percent;
    $id('vatPercent').value = s.vat_percent;
    $id('companyName').value = s.company_name || '';
    $id('companyWhatsapp').value = s.company_whatsapp || '';
    $id('publicBaseUrl').value = s.public_base_url || '';
    $id('sqmToLinear').value = s.sqm_to_linear;
    $id('companyTagline').value = s.company_tagline || '';
    $id('companyPhone').value = s.company_phone || '';
    $id('companyAddress').value = s.company_address || '';
    $id('companyWebsite').value = s.company_website || '';
    $id('companyCr').value = s.company_cr || '';
    $id('companyVatNumber').value = s.company_vat_number || '';
    $id('bankAccountName').value = s.bank_account_name || '';
    $id('bankAccountNumber').value = s.bank_account_number || '';
    $id('bankIban').value = s.bank_iban || '';
    $id('calculatorNotice').value = s.calculator_notice || '';
    $id('calculatorNotes').value = s.calculator_notes || '';
    $id('quoteTerms').value = s.quote_terms || '';
    $id('mazbotRecipients').value = s.mazbot_recipients || '';
    $id('woCustomerNotices').checked = s.wo_customer_notices !== false;
    $id('woRatingRequests').checked = s.wo_rating_requests !== false;
    $id('googleReviewUrl').value = s.google_review_url || '';
    $id('calculatorVerifyPhone').checked = Boolean(s.calculator_verify_phone);
    $id('mazbotAgentEnabled').checked = Boolean(s.mazbot_agent_enabled);
    $id('websiteChatEnabled').checked = Boolean(s.website_chat_enabled);
    $id('websiteChatGreeting').value = s.website_chat_greeting || '';
    // Daily caps on the public website (managers only; the server ignores them from other accounts)
    $id('publicChatDailyMax').value = s.public_chat_daily_max ?? '';
    $id('publicChatSessionDailyMax').value = s.public_chat_session_daily_max ?? '';
    $id('publicSalesAlertsDailyMax').value = s.public_sales_alerts_daily_max ?? '';
    $id('publicVerifyDailyMax').value = s.public_verify_daily_max ?? '';
    if (ME && ME.role === 'manager') {
        api('GET', '/api/admin/public-caps').then((t) => {
            const part = (label, c) => `${label}: ${c.used}${c.limit ? ' من ' + c.limit : ' (بلا حد)'}`;
            $id('publicCapsToday').textContent = 'اليوم — ' + [part('ردود المساعد', t.chat), part('تنبيهات المبيعات', t.sales_alerts), part('رموز تأكيد الجوال', t.verify_codes)].join(' · ');
        }).catch(() => {});
    }
    $id('agentKnowledge').value = s.agent_knowledge || '';
    $id('agentInstructions').value = s.agent_instructions || '';
    $id('chatSnippet').value = `<script src="${location.origin}/chat-widget.js" async></script>`;
    applySlats(s);
}

/* Save buttons on other tabs show the result next to themselves */
function showSaved(text, kind) {
    document.querySelectorAll('.settings-saved').forEach((el) => {
        el.textContent = text;
        el.className = 'status-text settings-saved ' + kind;
        setTimeout(() => { el.textContent = ''; }, 4000);
    });
}

async function saveSettingsToServer() {
    if (!online) return setStatus('settingsStatus', 'الخادم غير متصل — لا يمكن الحفظ', 'err');
    const inputs = getInputs();
    try {
        const s = await api('PUT', '/api/admin/settings', {
            lme: inputs.lme,
            manufacturing: inputs.manufacturing,
            painting: inputs.painting,
            exchange_rate: inputs.exchangeRate,
            profit_percent: inputs.profitPercent,
            vat_percent: inputs.vatPercent,
            company_name: $id('companyName').value,
            company_whatsapp: $id('companyWhatsapp').value,
            public_base_url: $id('publicBaseUrl').value,
            sqm_to_linear: parseFloat($id('sqmToLinear').value) || 13,
            company_tagline: $id('companyTagline').value,
            company_phone: $id('companyPhone').value,
            company_address: $id('companyAddress').value,
            company_website: $id('companyWebsite').value,
            company_cr: $id('companyCr').value,
            company_vat_number: $id('companyVatNumber').value,
            bank_account_name: $id('bankAccountName').value,
            bank_account_number: $id('bankAccountNumber').value,
            bank_iban: $id('bankIban').value,
            calculator_notice: $id('calculatorNotice').value,
            calculator_notes: $id('calculatorNotes').value,
            quote_terms: $id('quoteTerms').value,
            mazbot_recipients: $id('mazbotRecipients').value,
            wo_customer_notices: $id('woCustomerNotices').checked,
            wo_rating_requests: $id('woRatingRequests').checked,
            google_review_url: $id('googleReviewUrl').value.trim(),
            calculator_verify_phone: $id('calculatorVerifyPhone').checked,
            mazbot_agent_enabled: $id('mazbotAgentEnabled').checked,
            website_chat_enabled: $id('websiteChatEnabled').checked,
            website_chat_greeting: $id('websiteChatGreeting').value,
            ...(ME && ME.role === 'manager' ? {
                public_chat_daily_max: Number($id('publicChatDailyMax').value),
                public_chat_session_daily_max: Number($id('publicChatSessionDailyMax').value),
                public_sales_alerts_daily_max: Number($id('publicSalesAlertsDailyMax').value),
                public_verify_daily_max: Number($id('publicVerifyDailyMax').value)
            } : {}),
            agent_knowledge: $id('agentKnowledge').value,
            agent_instructions: $id('agentInstructions').value
        });
        applySettings(s);
        await loadProducts(); // LME-based prices depend on these settings
        setStatus('settingsStatus', 'تم الحفظ ✓', 'ok');
        showSaved('تم الحفظ ✓', 'ok');
    } catch (err) {
        setStatus('settingsStatus', err.message, 'err');
        showSaved(err.message, 'err');
    }
}

/* ---------------------------- Products ---------------------------- */

async function loadProducts() {
    products = await api('GET', '/api/admin/products');
    renderProducts();
    $id('buyProduct').innerHTML = products
        .filter((p) => p.pricing_mode === 'manual')
        .map((p) => `<option value="${p.id}">${esc(CATEGORY_NAMES[p.category])} — ${esc(p.name)}${p.type ? ' — ' + esc(p.type) : ''}</option>`)
        .join('');
}

/* ------------------- Slat thicknesses (pricing + weight tabs) ------------------- */

function renderSlatRows() {
    $id('slatRows').innerHTML = '';
    SLATS.forEach(addSlatRow);
}

function addSlatRow(x = {}) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
        <td><input class="t-details" type="text" value="${esc(x.details ?? '')}" placeholder="مثال: شريحة نابكو 1.1 ملم" style="width:260px"></td>
        <td><input class="t-mm" type="number" min="0" step="0.1" value="${esc(x.thickness ?? '')}" style="width:90px"></td>
        <td><input class="t-weight" type="number" min="0" step="0.001" value="${esc(x.weight ?? '')}" style="width:110px"></td>
        <td><button class="btn btn-outline btn-sm" onclick="this.closest('tr').remove()">حذف</button></td>`;
    $id('slatRows').appendChild(tr);
}

async function saveSlats() {
    if (!online) return setStatus('slatStatus', 'الخادم غير متصل — لا يمكن الحفظ', 'err');
    const val = (tr, cls) => tr.querySelector('.' + cls).value;
    const list = [...$id('slatRows').children].map((tr) => ({
        details: val(tr, 't-details'), thickness: val(tr, 't-mm'), weight: val(tr, 't-weight')
    }));
    try {
        const s = await api('PUT', '/api/admin/settings', { slat_thicknesses: list });
        applySlats(s);
        setStatus('slatStatus', 'تم الحفظ ✓', 'ok');
    } catch (err) {
        setStatus('slatStatus', err.message, 'err');
    }
}

function applySlats(s) {
    if (Array.isArray(s.slat_thicknesses) && s.slat_thicknesses.length) SLATS = s.slat_thicknesses;
    renderSlatSelects();
    renderSlatRows();
    recalculateAll();
}

function renderProducts() {
    const filter = $id('productFilter').value;
    const rows = products.filter((p) => !filter || p.category === filter);
    const defaultProfit = parseFloat($id('profitPercent').value) || 0;
    const canViewCosts = canSee('purchases');
    $id('productsBody').innerHTML = rows.map((p) => `
        <tr style="${p.active ? '' : 'opacity:0.5'}">
            <td>${esc(CATEGORY_NAMES[p.category])}</td>
            <td class="text-start"><strong>${esc(p.name)}</strong>${p.type ? '<br><small>' + esc(p.type) + '</small>' : ''}
                ${p.notes ? '<br><small style="color:var(--text-light)">' + esc(p.notes) + '</small>' : ''}</td>
            <td>${esc(UNIT_NAMES[p.unit] || p.unit)}</td>
            <td>${p.pricing_mode === 'lme' ? '<span class="badge lme">LME</span>' : '<span class="badge">يدوي</span>'}</td>
            <td>${canViewCosts && p.unit_cost != null ? Number(p.unit_cost).toFixed(3) : '—'}</td>
            <td>${canViewCosts ? (p.profit_percent ?? defaultProfit + ' (افتراضي)') : '—'}</td>
            <td><strong>${p.unit_price.toFixed(3)}</strong>${p.sell_price !== null ? ' <small>(ثابت)</small>' : ''}</td>
            <td>${p.is_public ? '<span class="badge on">نعم</span>' : '<span class="badge">لا</span>'}</td>
            <td style="white-space:nowrap">
                <button class="btn btn-outline btn-sm" onclick="editProduct(${p.id})">تعديل</button>
                <button class="btn btn-outline btn-sm" onclick="showHistory(${p.id})">السجل</button>
                <button class="btn btn-danger btn-sm" onclick="deleteProduct(${p.id})">حذف</button>
            </td>
        </tr>`).join('');
    $id('productsEmpty').style.display = rows.length ? 'none' : 'block';
}

function onProductCategoryChange() {
    const isSlat = $id('pCategory').value === 'slat';
    if (!isSlat) $id('pPricingMode').value = 'manual';
    $id('pPricingModeGroup').hidden = !isSlat;
    const lme = $id('pPricingMode').value === 'lme';
    document.querySelectorAll('.lme-only').forEach((el) => { el.hidden = !lme; });
    $id('pPurchaseGroup').hidden = !canSee('purchases') || lme;
    $id('pProfitGroup').hidden = !canSee('purchases');
}

function resetProductForm() {
    $id('pId').value = '';
    $id('productFormTitle').textContent = 'إضافة منتج';
    for (const id of ['pName', 'pType', 'pThickness', 'pWeight', 'pProfit', 'pSell', 'pNotes']) $id(id).value = '';
    $id('pPurchase').value = 0;
    $id('pCategory').value = 'accessory';
    $id('pUnit').value = 'piece';
    $id('pPricingMode').value = 'manual';
    $id('pPainted').checked = false;
    $id('pPublic').checked = true;
    $id('pActive').checked = true;
    setStatus('productStatus', '');
    onProductCategoryChange();
}

function editProduct(id) {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    $id('pId').value = p.id;
    $id('productFormTitle').textContent = 'تعديل: ' + p.name + (p.type ? ' — ' + p.type : '');
    $id('pCategory').value = p.category;
    $id('pName').value = p.name;
    $id('pType').value = p.type || '';
    $id('pUnit').value = p.unit;
    $id('pPricingMode').value = p.pricing_mode;
    $id('pPurchase').value = p.purchase_price ?? '';
    $id('pThickness').value = p.thickness ?? '';
    $id('pWeight').value = p.weight_per_meter ?? '';
    $id('pProfit').value = p.profit_percent ?? '';
    $id('pSell').value = p.sell_price ?? '';
    $id('pNotes').value = p.notes || '';
    $id('pPainted').checked = !!p.painted;
    $id('pPublic').checked = !!p.is_public;
    $id('pActive').checked = !!p.active;
    onProductCategoryChange();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function saveProduct() {
    if (!online) return setStatus('productStatus', 'الخادم غير متصل', 'err');
    const id = $id('pId').value;
    const body = {
        category: $id('pCategory').value,
        name: $id('pName').value,
        type: $id('pType').value,
        unit: $id('pUnit').value,
        pricing_mode: $id('pPricingMode').value,
        thickness: numOrNull($id('pThickness').value),
        weight_per_meter: numOrNull($id('pWeight').value),
        sell_price: numOrNull($id('pSell').value),
        notes: $id('pNotes').value,
        painted: $id('pPainted').checked,
        is_public: $id('pPublic').checked,
        active: $id('pActive').checked
    };
    if (canSee('purchases')) {
        body.purchase_price = Number($id('pPurchase').value) || 0;
        body.profit_percent = numOrNull($id('pProfit').value);
    }
    try {
        await api(id ? 'PUT' : 'POST', id ? `/api/admin/products/${id}` : '/api/admin/products', body);
        await loadProducts();
        resetProductForm();
        setStatus('productStatus', 'تم الحفظ ✓', 'ok');
    } catch (err) {
        setStatus('productStatus', err.message, 'err');
    }
}

async function deleteProduct(id) {
    const p = products.find((x) => x.id === id);
    if (!p || !await askYes(`حذف «${p.name}${p.type ? ' — ' + p.type : ''}» وكل سجل مشترياته؟\nلإخفائه فقط ألغِ خيار «مفعّل».`)) return;
    try {
        await api('DELETE', `/api/admin/products/${id}`);
        await loadProducts();
        await loadPurchases();
    } catch (err) {
        alert(err.message);
    }
}

async function showHistory(id) {
    const p = products.find((x) => x.id === id);
    const h = await api('GET', `/api/admin/products/${id}/history`);
    $id('historyTitle').textContent = 'سجل الأسعار: ' + p.name + (p.type ? ' — ' + p.type : '');
    $id('historyBody').innerHTML = h.changes.map((c) => `
        <tr>
            <td>${esc(c.changed_at)}</td>
            <td>${esc(FIELD_NAMES[c.field] || c.field)}</td>
            <td>${c.old_value ?? '—'}</td>
            <td>${c.new_value ?? '—'}</td>
            <td>${c.source === 'purchase' ? 'فاتورة شراء' : 'تعديل يدوي'}</td>
        </tr>`).join('') || '<tr><td colspan="5">لا توجد تغييرات مسجلة.</td></tr>';
    $id('historyCard').hidden = false;
    $id('historyCard').scrollIntoView({ behavior: 'smooth' });
}

/* ---------------------------- Purchases --------------------------- */

function onCurrencyChange() {
    const cur = $id('buyCurrency').value;
    $id('buyRate').value = cur === 'USD' ? (parseFloat($id('exchangeRate').value) || 0.385) : SUGGESTED_RATES[cur];
    previewLandedCost();
}

function previewLandedCost() {
    const price = parseFloat($id('buyPrice').value);
    if (!(price >= 0)) return setStatus('buyPreview', '');
    const cost = price * (parseFloat($id('buyRate').value) || 0) + (parseFloat($id('buyExtra').value) || 0);
    setStatus('buyPreview', `التكلفة النهائية للوحدة: ${cost.toFixed(3)} ر.ع`);
}

async function loadPurchases() {
    const rows = await api('GET', '/api/admin/purchases');
    $id('purchasesBody').innerHTML = rows.map((r) => `
        <tr>
            <td>${esc(r.purchased_at)}</td>
            <td class="text-start">${esc(r.product_name)}${r.product_type ? ' — ' + esc(r.product_type) : ''}</td>
            <td>${esc(r.supplier || '—')}</td>
            <td>${r.quantity} ${esc(UNIT_NAMES[r.unit] || r.unit)}</td>
            <td>${r.unit_price} ${esc(r.currency)}</td>
            <td><strong>${r.unit_cost_omr.toFixed(3)}</strong></td>
            <td>${esc(r.notes || '')}</td>
            <td><button class="btn btn-danger btn-sm" onclick="deletePurchase(${r.id})">حذف</button></td>
        </tr>`).join('');
    $id('purchasesEmpty').style.display = rows.length ? 'none' : 'block';
}

async function savePurchase() {
    if (!online) return setStatus('buyStatus', 'الخادم غير متصل', 'err');
    if (!$id('buyProduct').value) return setStatus('buyStatus', 'أضف منتجاً أولاً من تبويب المنتجات', 'err');
    if ($id('buyPrice').value === '') return setStatus('buyStatus', 'أدخل سعر الوحدة', 'err');
    try {
        const saved = await api('POST', '/api/admin/purchases', {
            product_id: Number($id('buyProduct').value),
            supplier: $id('buySupplier').value,
            purchased_at: $id('buyDate').value,
            quantity: $id('buyQty').value,
            unit_price: $id('buyPrice').value,
            currency: $id('buyCurrency').value,
            exchange_rate: $id('buyRate').value,
            extra_cost: $id('buyExtra').value,
            notes: $id('buyNotes').value,
            update_product: $id('buyUpdate').checked
        });
        $id('buyPrice').value = '';
        $id('buyNotes').value = '';
        setStatus('buyPreview', '');
        setStatus('buyStatus', saved.price_kept
            ? `تم التسجيل ✓ — سعر الشراء الحالي لم يتغير: توجد فاتورة أحدث بتاريخ ${saved.newer_purchase_on}`
            : 'تم التسجيل ✓', 'ok');
        await Promise.all([loadPurchases(), loadProducts()]);
    } catch (err) {
        setStatus('buyStatus', err.message, 'err');
    }
}

async function deletePurchase(id) {
    if (!await askYes('حذف هذا السطر من سجل المشتريات؟ (لن يتغير سعر المنتج الحالي)')) return;
    await api('DELETE', `/api/admin/purchases/${id}`);
    await loadPurchases();
}

/* ----------------------------- Quotes ----------------------------- */

let quotesCache = [];

/* «المقاس: العرض … × الارتفاع …» for a roller shutter's slats line — like doors.sizeText on the server:
   its own size, or (an older quote) the quote's size / its gate's in the quote builder */
function itemSizeText(item, details) {
    if (!item || item.part !== 'slats' || /إضافة لون|رسوم الصبغ/.test(item.name || '')) return '';
    const d = details || {};
    const g = Array.isArray(d.calc_groups) && item.group !== undefined ? d.calc_groups[item.group] : null;
    const z = item.size || (g && g.calc === 'rolling_shutter' ? g.params : null) || (!g && d.width_cm ? d : null);
    if (!z || !(Number(z.width_cm) > 0) || !(Number(z.height_cm) > 0)) return '';
    return `المقاس: العرض ${Number(z.width_cm)} سم × الارتفاع ${Number(z.height_cm)} سم${Number(z.count) > 1 ? ` — عدد ${Number(z.count)} بوابات` : ''}`;
}

/* A stored time (UTC, «2026-11-21 09:03:00») as Muscat time «2026-11-21 13:03» */
/* A stored time (UTC: SQLite's datetime('now'), or an ISO time) → Muscat's «YYYY-MM-DD HH:MM» (UTC+4, no daylight saving) */
const muscatTime = (at) => {
    const s = String(at || '').trim();
    if (!s) return '';
    const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
    return Number.isNaN(t) ? s : new Date(t + 4 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
};

/* «وافق العميل»: who accepted from their page, waiting for the invoice first, then the invoiced ones and who issued them */
async function loadAcceptedQuotes() {
    let rows = [];
    try { rows = await api('GET', '/api/admin/quotes/accepted'); } catch { return; }
    $id('acceptedCard').hidden = !rows.length;
    const waiting = rows.filter((q) => !q.invoice && q.status === 'accepted');
    $id('acceptedSummary').textContent = waiting.length ? `— ${waiting.length} بانتظار الفاتورة` : '— كلها صدرت فواتيرها';
    const order = [...waiting, ...rows.filter((q) => !waiting.includes(q))];
    $id('acceptedRows').innerHTML = order.map((q) => `<tr${!q.invoice && q.status === 'accepted' ? ' style="background:#f2fdf6"' : ''}>
        <td data-label="العميل">${esc(q.customer_name || '')}<br><a href="https://wa.me/${esc(q.customer_phone)}" target="_blank" rel="noopener" dir="ltr"><small>${esc(q.customer_phone)}</small></a></td>
        <td data-label="عرض السعر"><button class="link-btn" style="margin:0;font-weight:700" onclick="viewQuote(${Number(q.id)})">${esc(q.ref)}</button></td>
        <td data-label="الإجمالي">${money2(q.total)} ر.ع</td>
        <td data-label="وقت الموافقة">${esc(muscatTime(q.accepted_at))}</td>
        <td data-label="الفاتورة">${q.invoice
            ? `<button class="btn btn-outline btn-sm" onclick="openInvoice(${Number(q.invoice.id)})">${esc(q.invoice.number)}</button><br><small>أصدرها ${esc(q.invoice.by || '—')}</small>`
            : q.status !== 'accepted' ? `<small>${esc(STATUS_NAMES[q.status] || q.status)}</small>`
                : canSee('invoices') ? `<button class="btn btn-primary btn-sm" onclick="newInvoice(${Number(q.id)})">إصدار فاتورة</button>` : '<small>بانتظار الفاتورة</small>'}
            ${q.can_cancel ? `<button class="btn btn-outline btn-sm" style="color:#a93226;border-color:#a93226;margin-top:4px" onclick="cancelQuote(${Number(q.id)}, { fromList: true })"><i class="fas fa-ban"></i> إلغاء</button>` : ''}</td></tr>`).join('');
}

async function loadQuotes() {
    if ($id('qbCostBtn')) $id('qbCostBtn').hidden = !canSee('purchases');
    if (!online) return;
    loadAcceptedQuotes();
    if (typeof loadWaForms === 'function') loadWaForms();
    const params = new URLSearchParams();
    if ($id('quoteFilter').value) params.set('status', $id('quoteFilter').value);
    if ($id('quoteSearch').value.trim()) params.set('q', $id('quoteSearch').value.trim());
    const rows = await api('GET', '/api/admin/quotes?' + params);
    $id('quotesBody').innerHTML = rows.map((q) => `
        <tr>
            <td><button class="link-btn" style="margin:0; font-weight:700" onclick="viewQuote(${q.id})" title="عرض">${esc(q.ref)}</button></td>
            <td>${esc(q.created_at)}</td>
            <td>${esc(q.customer_name)}${q.customer_city ? '<br><small>' + esc(q.customer_city) + '</small>' : ''}
                ${q.notes ? '<br><small style="color:var(--text-light)">' + esc(q.notes) + '</small>' : ''}</td>
            <td><a href="https://wa.me/${esc(q.customer_phone)}" target="_blank" rel="noopener">${esc(q.customer_phone)}</a></td>
            <td class="quote-items">${q.items.map((i) => `${esc(i.name)}${i.type ? ' — ' + esc(i.type) : ''}: ${i.quantity} × ${i.unit_price.toFixed(3)}${i.unit_price_to != null ? ' – ' + i.unit_price_to.toFixed(3) : ''}${itemSizeText(i, q.details) ? `<span class="item-desc">${esc(itemSizeText(i, q.details))}</span>` : ''}${i.description ? `<span class="item-desc">${esc(i.description)}</span>` : ''}`).join('<br>')}</td>
            <td><strong>${q.total.toFixed(3)}${q.details && q.details.range ? ' – ' + q.details.range.total_to.toFixed(3) : ''}</strong>
                ${q.details && q.details.free_lines && ME && ME.role === 'manager' ? `<br><span class="badge" style="background:#fdf2e1;color:#8a5a00" title="أسعار كتبها الموظف يدوياً — لا يراها حد الخصم">بند حر × ${esc(q.details.free_lines)}</span>` : ''}</td>
            <td>${esc(SOURCE_NAMES[q.source] || q.source)}</td>
            <td><small>${esc(q.notify_status || '—')}</small></td>
            <td>${q.cancelled_at ? `<span class="badge" style="background:#fdecea;color:#a93226" title="${esc(q.cancel_reason || '')}">ملغى</span><br><small>${esc(q.cancelled_by || '')}</small>` : `
                <select onchange="setQuoteStatus(${q.id}, this.value)">
                    ${Object.entries(STATUS_NAMES).map(([k, v]) => `<option value="${k}" ${k === q.status ? 'selected' : ''}>${v}</option>`).join('')}
                </select>`}
            </td>
            <td style="white-space:nowrap">${q.valid_until ? `<small>${esc(q.valid_until)}</small>` : '—'}
                ${q.expired ? '<br><span class="badge" style="background:#fdecea;color:#a93226">منتهي</span>' : ''}
                ${q.valid_until && !q.invoice && !q.cancelled_at && ['new', 'contacted'].includes(q.status) ? `<br><button class="link-btn" style="margin:0" onclick="extendQuote(${q.id}, '${esc(q.valid_until)}')">تمديد</button>` : ''}</td>
            <td style="white-space:nowrap">${q.invoice
                ? `<button class="btn btn-outline btn-sm" onclick="openInvoice(${q.invoice.id})">${esc(q.invoice.number)}</button>`
                : canSee('invoices') && !['rejected'].includes(q.status) && !q.cancelled_at ? `<button class="btn btn-primary btn-sm" onclick="newInvoice(${q.id})">إصدار فاتورة</button>` : '—'}</td>
            <td style="white-space:nowrap"><button class="btn btn-primary btn-sm" onclick="viewQuote(${q.id})"><i class="fas fa-eye"></i> عرض</button>
                <button class="btn btn-outline btn-sm" onclick="openQuotePdf(${q.id})">PDF</button>
                ${canSee('quotes') ? `<button class="btn btn-outline btn-sm" onclick="copyQuote(${q.id})" title="نسخ العرض — عرض جديد بنفس البنود" aria-label="نسخ العرض"><i class="fas fa-copy"></i> نسخ</button>` : ''}
                ${q.details && q.details.staff_quote && !q.invoice && !q.cancelled_at && ['new', 'contacted'].includes(q.status) ? `<br><button class="link-btn" style="margin:4px 0 0" onclick="openQuoteBuilder({ quote: quotesCache.find((x) => x.id === ${q.id}) })">تعديل البنود</button>` : ''}</td>
        </tr>`).join('');
    quotesCache = rows;
    if (ME && ME.role === 'manager') api('GET', '/api/admin/settings').then((st) => { $id('quoteValidityDays').value = st.quote_validity_days; $id('staffFreeLines').checked = st.staff_free_lines !== false; }).catch(() => {});
    $id('quotesEmpty').style.display = rows.length ? 'none' : 'block';
}

let quotesTimer = null;
function debouncedQuotes() { clearTimeout(quotesTimer); quotesTimer = setTimeout(() => loadQuotes().catch(() => {}), 250); }

/* The quote on screen, as the PDF shows it: customer, items, discounts and totals — nothing to download */
/* The customer's page of the quote (review and «أوافق على العرض»): open it, copy it, or send it from my WhatsApp */
function quoteShareRow(q) {
    const link = location.origin + q.customer_url;
    const phone = String(q.customer_phone || '').replace(/\D/g, '');
    const text = `مرحباً ${String(q.customer_name || '').trim().split(/\s+/)[0] || ''}، عرض السعر رقم ${q.ref} جاهز.\nراجعوا البنود والمبلغ ووافقوا عليه من هنا:\n${link}`;
    const wa = q.wa || {};
    const sent = (q.messages || []).some((m) => m.ok);
    const log = (q.messages || []).slice(0, 4).map((m) => `<li class="${m.ok ? 'ok' : 'err'}">${m.ok ? '✓' : '✗'} ${esc(muscatTime(m.created_at))}${m.sent_by ? ` — ${esc(m.sent_by)}` : ''}${m.ok ? '' : `<br><small>${esc(m.error || '')}</small>`}</li>`).join('');
    const company = wa.login && q.status !== 'rejected'
        ? `<button class="btn btn-primary btn-sm" onclick="sendQuoteWhatsapp(${q.id})"><i class="fab fa-whatsapp"></i> إرسال العرض للعميل من رقم الشركة${sent ? ' ✓' : ''}${wa.template ? '' : ' <small title="لا يوجد قالب معتمد: تصل الرسالة فقط إذا راسلكم العميل خلال آخر 24 ساعة">(بلا قالب)</small>'}</button>` : '';
    return `${log ? `<ul class="inv-wa-log">${log}</ul>` : ''}<div class="form-buttons" style="margin-top:4px">
        ${company}
        <a class="btn btn-outline btn-sm" href="${esc(link)}" target="_blank" rel="noopener"><i class="fas fa-eye"></i> صفحة العرض للعميل</a>
        <button class="btn btn-outline btn-sm" onclick="navigator.clipboard.writeText('${esc(link)}').then(() => tell('نُسخ الرابط ✓ — يراجع به العميل العرض ويوافق عليه'))">نسخ رابط العرض</button>
        ${phone ? `<a class="btn btn-outline btn-sm" href="https://wa.me/${esc(phone)}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener"><i class="fab fa-whatsapp"></i> إرسال الرابط من جوالي</a>` : ''}
    </div>`;
}

/* «عرض السعر جاهز» from the company's number (the quote's page link) */
async function sendQuoteWhatsapp(id) {
    try {
        const r = await api('POST', `/api/admin/quotes/${id}/whatsapp`, {});
        await tell(r.ok ? 'أُرسل العرض للعميل على واتساب ✓ — يصله رابط المراجعة والموافقة' : `لم يُرسل: ${r.error}\n\nيمكنك الإرسال من جوالك بزر «إرسال الرابط من جوالي».`);
        if (!$id('quoteSheet').hidden) viewQuote(id);
        if (document.querySelector('#tab-quotes.active')) loadQuotes().catch(() => {});
    } catch (err) { tell(err.message); }
}

async function viewQuote(id) {
    let q;
    try { q = await api('GET', `/api/admin/quotes/${id}`); } catch (err) { return alert(err.message); }
    const d = q.details || {};
    const range = d.range || {};
    const m = (n) => Number(n || 0).toFixed(3);
    const amount = (from, to) => (to != null && Math.abs(to - from) > 0.004 ? `${m(from)} – ${m(to)}` : m(from));
    const phone = String(q.customer_phone || '').replace(/\D/g, '');
    const unit = (i) => `${m(i.unit_price)}${i.unit_price_to != null ? ' – ' + m(i.unit_price_to) : ''}`;
    const lineTotal = (i) => {
        if (i.gift) return `<s>${m(i.gross)}</s> 0.00`;
        const now = amount(i.line_total, i.line_total_to);
        return i.gross != null && i.gross - i.line_total > 0.004 ? `<s>${m(i.gross)}</s> ${now}` : now;
    };
    // Discounts: the manager's promotion, the gift, and the employee's own discount
    const promo = Number(d.promo_amount) || 0;
    const gift = Number(d.gift_amount) || 0;
    const all = Number(d.discount_total) || 0;
    const own = Math.round((all - promo - gift) * 100) / 100;
    const promoLabel = `${d.promo_label || 'الخصم'}${d.promo_percent ? ` — خصم ${d.promo_percent}%` : ''}${Array.isArray(d.promo_parts) && d.promo_parts.length ? ` (${d.promo_parts.join(' و')})` : ''}`;
    const totals = [
        ...(all > 0.004 ? [['المجموع قبل الخصم', amount(d.gross_subtotal, d.gross_subtotal_to)]] : []),
        ...(all > 0.004 && d.staff_quote ? [
            ...(promo > 0.004 ? [[promoLabel, '-' + m(promo)]] : []),
            ...(gift > 0.004 ? [[`هدية: ${d.gift_name || ''} — خصم 100%`, '-' + m(gift)]] : []),
            ...(own > 0.004 ? [['الخصم', '-' + m(own)]] : [])
        ] : all > 0.004 ? [
            ...(all - gift > 0.004 ? [[promoLabel, '-' + amount(all - gift, d.discount_total_to != null ? d.discount_total_to - gift : null)]] : []),
            ...(gift > 0.004 ? [[`هدية: ${d.gift_name || ''} — خصم 100%`, '-' + m(gift)]] : [])
        ] : []),
        ['المجموع قبل الضريبة', amount(q.subtotal, range.subtotal_to)],
        [`ضريبة القيمة المضافة ${q.vat_percent}%`, amount(q.vat, range.vat_to)]
    ];
    const cancelled = Boolean(q.cancelled_at);
    const canEdit = d.staff_quote && !q.invoice && !cancelled && ['new', 'contacted'].includes(q.status) && canSee('quotes');
    // Cancel: the employee who made it, or a manager; not once it has an invoice (the server checks the same)
    const canCancel = !cancelled && !q.invoice && canSee('quotes') && ME && (ME.role === 'manager'
        || (d.created_by_id != null ? d.created_by_id === ME.id : Boolean(d.created_by) && d.created_by === ME.display_name));
    $id('quoteDetail').innerHTML = `
        <h3><i class="fas fa-file-invoice-dollar"></i> عرض سعر <span dir="ltr">${esc(q.ref)}</span>
            ${cancelled ? '<span class="badge" style="background:#fdecea;color:#a93226">ملغى</span>' : `<span class="badge">${esc(STATUS_NAMES[q.status] || q.status)}</span>`}
            ${q.expired && !cancelled ? '<span class="badge" style="background:#fdecea;color:#a93226">منتهي</span>' : ''}</h3>
        ${cancelled ? `<p class="status-text" style="color:#a93226;font-weight:700">🚫 أُلغي هذا العرض — ${esc(q.cancelled_by || '')} — ${esc(muscatTime(q.cancelled_at))}<br>السبب: <span class="no-i18n">${esc(q.cancel_reason || '')}</span></p>` : ''}
        <div class="wo-line"><i class="fas fa-user"></i> <strong class="no-i18n">${esc(q.customer_name || '—')}</strong>
            ${phone ? ` — <a href="tel:+${esc(phone)}" dir="ltr">+${esc(phone)}</a> — <a href="https://wa.me/${esc(phone)}" target="_blank" rel="noopener">واتساب</a>` : ''}
            ${q.customer_city ? ` — <span class="no-i18n">${esc(q.customer_city)}</span>` : ''}</div>
        <div class="wo-line"><i class="fas fa-calendar"></i> ${esc(muscatTime(q.created_at))}
            ${q.valid_until ? ` — صالح حتى ${esc(q.valid_until)}` : ''} — ${esc(SOURCE_NAMES[q.source] || q.source)}
            ${d.staff_quote && d.created_by ? ` — أعدّ العرض: <span class="no-i18n">${esc(d.created_by)}</span>` : ''}</div>
        ${Array.isArray(d.spec) && d.spec.length ? `<div class="money-grid">${d.spec.map(([k, v]) => `<div><small>${esc(k)}</small><strong>${esc(v)}</strong></div>`).join('')}</div>` : ''}
        <div class="table-wrapper"><table class="stack-table qv-table">
            <thead><tr><th>#</th><th>البند</th><th>الكمية</th><th>سعر الوحدة</th><th>المجموع</th></tr></thead>
            <tbody>${q.items.map((i, n) => `<tr>
                <td data-label="#" class="qv-n">${n + 1}</td>
                <td data-label="" class="qv-item"><div><strong>${esc(i.name)}</strong>${i.type ? ' — ' + esc(i.type) : ''}${itemSizeText(i, d) ? `<span class="item-desc no-i18n">${esc(itemSizeText(i, d))}</span>` : ''}${i.description ? `<span class="item-desc no-i18n">${esc(i.description)}</span>` : ''}</div></td>
                <td data-label="الكمية"><span>${esc(i.quantity)}</span></td>
                <td data-label="سعر الوحدة"><span>${unit(i)}</span></td>
                <td data-label="المجموع"><strong>${lineTotal(i)}</strong></td></tr>`).join('')}</tbody>
        </table></div>
        <div class="quote-totals">
            ${totals.map(([k, v]) => `<div><span>${esc(k)}</span><span dir="ltr">${esc(v)}</span></div>`).join('')}
            <div class="grand"><span>الإجمالي (ر.ع)</span><span dir="ltr">${amount(q.total, range.total_to)}</span></div>
        </div>
        ${d.fees_note ? `<p class="status-text">${esc(d.fees_note)}</p>` : ''}
        ${d.extra_fees_note ? `<p class="status-text">${esc(d.extra_fees_note)}</p>` : ''}
        ${q.notes ? `<div class="wo-desc no-i18n">${esc(q.notes)}</div>` : ''}
        ${d.free_lines && ME && ME.role === 'manager' ? `<p class="status-text" style="color:#8a5a00">⚠️ في هذا العرض ${esc(d.free_lines)} بند حر بسعر كتبه الموظف يدوياً — راجع سعره، فحد الخصم لا يراه.</p>` : ''}
        ${q.accepted_via === 'customer_page' ? `<p class="status-text" style="color:#1e8449;font-weight:700">✅ وافق العميل على العرض من صفحة العرض${q.accepted_at ? ` — ${esc(muscatTime(q.accepted_at))}` : ''}</p>` : ''}
        ${q.customer_url && !cancelled ? quoteShareRow(q) : ''}
        <div class="form-buttons">
            <button class="btn btn-outline" onclick="openQuotePdf(${q.id})"><i class="fas fa-file-pdf"></i> تحميل PDF</button>
            ${canEdit ? `<button class="btn btn-outline" onclick="viewQuoteEdit(${q.id})"><i class="fas fa-pen"></i> تعديل البنود</button>` : ''}
            ${canSee('quotes') ? `<button class="btn btn-outline" onclick="viewQuoteCopy()" title="عرض جديد بنفس البنود — عدّل ما تريد ثم احفظ"><i class="fas fa-copy"></i> نسخ العرض</button>` : ''}
            ${q.invoice ? (canSee('invoices') ? `<button class="btn btn-outline" onclick="closeSheet('quoteSheet'); openInvoice(${q.invoice.id})">${esc(q.invoice.number)}</button>` : '')
                : canSee('invoices') && q.status !== 'rejected' && !cancelled ? `<button class="btn btn-primary" onclick="closeSheet('quoteSheet'); newInvoice(${q.id})">إصدار فاتورة</button>` : ''}
            ${canCancel ? `<button class="btn btn-outline" style="color:#a93226;border-color:#a93226" onclick="cancelQuote(${q.id})"><i class="fas fa-ban"></i> إلغاء العرض</button>` : ''}
        </div>`;
    viewedQuote = q;
    // Opened from a customer's file: the invoice window finds the quote in this list
    if (!quotesCache.some((x) => x.id === q.id)) quotesCache.push(q);
    $id('quoteSheet').hidden = false;
}
let viewedQuote = null;

/* Cancel the quote (its maker or a manager): a reason is required; it stays in the list as «ملغى» */
async function cancelQuote(id, { fromList = false } = {}) {
    const reason = await askText('سبب إلغاء العرض (يُحفظ مع العرض):', '', { placeholder: 'مثال: العميل طلب مقاساً آخر / عرض مكرر' });
    if (reason === null) return;
    if (reason.trim().length < 3) return tell('اكتب سبب الإلغاء');
    try {
        await api('POST', `/api/admin/quotes/${id}/cancel`, { reason: reason.trim() });
        await tell('أُلغي العرض ✓ — يبقى في القائمة بحالة «ملغى»، ولا يُحسب في الإحصاءات، وصفحته للعميل تقول إنه لم يعد متاحاً.');
        // From «وافق العميل»: the list is refreshed (a cancelled quote leaves it)
        if (fromList) { loadAcceptedQuotes(); if (document.querySelector('#tab-quotes.active')) loadQuotes().catch(() => {}); return; }
        viewQuote(id);
        if (document.querySelector('#tab-quotes.active')) loadQuotes().catch(() => {});
    } catch (err) { tell(err.message); }
}
function viewQuoteEdit() { closeSheet('quoteSheet'); openQuoteBuilder({ quote: viewedQuote }); }
/* «نسخ العرض» (3.89.0): a new quote with the same lines; the original is not touched */
function viewQuoteCopy() { closeSheet('quoteSheet'); openQuoteBuilder({ quote: viewedQuote, copy: true }); }
/* «نسخ» straight from a list (the quotes, a customer's file): the quote with its lines, then a new one from it */
async function copyQuote(id) {
    try { openQuoteBuilder({ quote: await api('GET', `/api/admin/quotes/${id}`), copy: true }); } catch (err) { tell(err.message); }
}

/* The admin PDF needs the auth header, so fetch it as a blob and download it */
async function openQuotePdf(id) {
    let token = '';
    try { token = localStorage.getItem('adminToken') || ''; } catch { /* ignore */ }
    const res = await fetch(`/api/admin/quotes/${id}/pdf`, { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) return alert('تعذر إنشاء ملف PDF');
    const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await res.blob());
    a.download = name ? name[1] : 'quotation.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

/* A new validity date (e.g. the customer asked for more time and the price still holds) */
async function extendQuote(id, current) {
    const next = await askText('تاريخ الصلاحية الجديد (YYYY-MM-DD):', current);
    if (!next) return;
    try { await api('PATCH', `/api/admin/quotes/${id}`, { valid_until: next.trim() }); await loadQuotes(); } catch (err) { alert(err.message); }
}

/* The customer discount (promotion): the calculators it covers and, in each, the parts */
const PROMO_KINDS = {
    rolling_shutter: { name: 'بوابات الرول شتر', parts: { slats: 'الشرائح', accessories: 'الإكسسوارات', motor: 'المحرك', installation: 'التركيب', delivery: 'التوصيل' } },
    overhead: { name: 'بوابات الأوفرهيد', parts: { gate: 'البوابة', motor: 'المحرك', installation: 'التركيب', delivery: 'التوصيل' } },
    motors: { name: 'مكائن البوابات', parts: { kit: 'المكينة (الطقم)', parts: 'القطع الإضافية', installation: 'التركيب', delivery: 'التوصيل' } }
};
const localDay = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
/* An offer's state from its switch and its first and last day: off, scheduled (starts by itself), running, ended */
const offerState = (enabled, from, until, today = localDay()) =>
    !enabled ? 'off' : until && until < today ? 'ended' : from && from > today ? 'scheduled' : 'on';
const offerDays = (from, until) => [from && `من ${from}`, until && `حتى ${until}`].filter(Boolean).join(' ');

function fillPromo(st) {
    $id('promoEnabled').checked = Boolean(st.promo_enabled);
    $id('promoLabel').value = st.promo_label || '';
    $id('promoPercent').value = st.promo_percent || '';
    $id('promoFrom').value = st.promo_from || '';
    $id('promoUntil').value = st.promo_until || '';
    const parts = st.promo_parts || {};
    $id('promoScope').innerHTML = Object.entries(PROMO_KINDS).map(([k, kind]) => {
        // None chosen yet = the goods; the installation and delivery are discounted only when ticked
        const chosen = Array.isArray(parts[k]) && parts[k].length ? parts[k] : Object.keys(kind.parts).filter((p) => !['installation', 'delivery'].includes(p));
        return `<div class="promo-kind"><label><input type="checkbox" value="${k}" ${(st.promo_scope || []).includes(k) ? 'checked' : ''}> ${kind.name}</label>
            <div class="promo-parts" data-kind="${k}">${Object.entries(kind.parts).map(([p, label]) =>
                `<label><input type="checkbox" value="${p}" ${chosen.includes(p) ? 'checked' : ''}> ${label}</label>`).join('')}</div></div>`;
    }).join('');
    const state = offerState(st.promo_enabled, st.promo_from, st.promo_until);
    setStatus('promoStatus', {
        off: 'متوقف', ended: 'انتهى (مرّ آخر يوم)',
        scheduled: `⏳ مجدول: خصم ${st.promo_percent}% يبدأ وحده في ${st.promo_from}${st.promo_until ? ` وينتهي بعد ${st.promo_until}` : ''}`,
        on: `يعمل الآن: خصم ${st.promo_percent}%${st.promo_until ? ` حتى ${st.promo_until}` : ''}`
    }[state], state === 'on' || state === 'scheduled' ? 'ok' : '');
    fillGift(st);
    offersSummary(st);
}

/* One line at the top of «العروض والهدايا»: what customers get right now */
function offersSummary(st) {
    const el = $id('offersSummary');
    if (!el) return;
    const today = localDay();
    const promo = Number(st.promo_percent) > 0 ? offerState(st.promo_enabled, st.promo_from, st.promo_until, today) : 'off';
    const gift = st.gift_name && Number(st.gift_price) > 0 ? offerState(st.gift_enabled, st.gift_from, st.gift_until, today) : 'off';
    el.textContent = [promo === 'on' ? `🎉 ${st.promo_label || 'خصم'} ${st.promo_percent}% يعمل الآن`
        : promo === 'scheduled' ? `⏳ ${st.promo_label || 'خصم'} ${st.promo_percent}% يبدأ ${st.promo_from}` : 'لا خصم يعمل الآن',
    gift === 'on' ? `🎁 ${st.gift_name} مع كل بوابة` : gift === 'scheduled' ? `⏳ هدية ${st.gift_name} تبدأ ${st.gift_from}` : 'لا هدية الآن'].join(' — ');
}

async function loadOffers() {
    try { const st = await api('GET', '/api/admin/settings'); fillPromo(st); fillGreeting(st); fillOccasions(st); } catch (err) { setStatus('promoStatus', err.message, 'err'); }
    loadPromoReminders();
}

/* «تقويم المناسبات»: the year's occasions; the dashboard warns a week before each. «جهّز عرضاً» / «تهنئة» fill
   the discount or the greeting with the occasion's name and day (nothing is saved until «حفظ» there). */
const daysUntil = (date, today = localDay()) => Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400_000);
const whenText = (n) => n === 0 ? 'اليوم' : n === 1 ? 'غداً' : n === 2 ? 'بعد يومين' : n <= 10 ? `بعد ${n} أيام` : `بعد ${n} يوماً`;
const occasionShort = (name) => String(name || '').split(' — ')[0].trim();
function fillOccasions(st) {
    const list = Array.isArray(st.occasions) ? st.occasions : [];
    $id('occasionRows').innerHTML = list.map((o) => occasionRow(o)).join('') || '';
    if (!list.length) addOccasion();
}
function occasionRow(o = { name: '', date: '' }) {
    const n = o.date ? daysUntil(o.date) : null;
    const when = n === null ? '' : n < 0 ? '<span class="muted">مضت</span>' : n <= 7 ? `<span class="badge warn">⚠️ ${whenText(n)}</span>` : whenText(n);
    return `<tr class="${n !== null && n < 0 ? 'past' : ''}"><td data-label="المناسبة"><input type="text" class="occ-name" maxlength="60" value="${esc(o.name)}" placeholder="اسم المناسبة"></td>
        <td data-label="التاريخ"><input type="date" class="occ-date" value="${esc(o.date)}"></td>
        <td data-label="متى" class="occ-when">${when}</td>
        <td class="occ-actions"><button type="button" class="btn btn-outline btn-sm" onclick="prepareOccasionOffer(this)"><i class="fas fa-tags"></i> جهّز عرضاً</button>
            <button type="button" class="btn btn-outline btn-sm" onclick="prepareOccasionGreeting(this)"><i class="fas fa-gift"></i> تهنئة</button>
            <button type="button" class="btn btn-outline btn-sm" title="حذف" aria-label="حذف" onclick="this.closest('tr').remove()"><i class="fas fa-xmark"></i></button></td></tr>`;
}
function addOccasion() {
    $id('occasionRows').insertAdjacentHTML('beforeend', occasionRow());
    const rows = $id('occasionRows').querySelectorAll('tr');
    rows[rows.length - 1].querySelector('.occ-name').focus();
}
const occasionOf = (btn) => {
    const tr = btn.closest('tr');
    return { name: tr.querySelector('.occ-name').value.trim(), date: tr.querySelector('.occ-date').value };
};
async function saveOccasions() {
    const list = [...$id('occasionRows').querySelectorAll('tr')].map((tr) => ({ name: tr.querySelector('.occ-name').value.trim(), date: tr.querySelector('.occ-date').value }))
        .filter((o) => o.name || o.date);
    if (list.some((o) => !o.name || !o.date)) return setStatus('occasionStatus', 'اكتب اسم وتاريخ كل مناسبة (أو احذف الصف الفارغ)', 'err');
    try {
        fillOccasions(await api('PUT', '/api/admin/settings', { occasions: list }));
        setStatus('occasionStatus', 'تم الحفظ ✓', 'ok');
    } catch (err) { setStatus('occasionStatus', err.message, 'err'); }
}
/* The discount card, filled for this occasion: its name, from its day to its day (change them, then «حفظ») */
function prepareOccasionOffer(btn) {
    const o = occasionOf(btn);
    if (!o.name || !o.date) return setStatus('occasionStatus', 'اكتب اسم المناسبة وتاريخها أولاً', 'err');
    $id('promoEnabled').checked = true;
    $id('promoLabel').value = `عرض ${occasionShort(o.name)}`.slice(0, 60);
    $id('promoFrom').value = o.date;
    $id('promoUntil').value = o.date;
    setStatus('promoStatus', 'عُبّئ من التقويم — حدّد النسبة والأجزاء، وعدّل أول وآخر يوم، ثم اضغط «حفظ»', '');
    $id('promoCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $id('promoPercent').focus({ preventScroll: true });
}
/* The greeting that suits an occasion: the religious ones (Isra & Mi'raj, Ramadan, the Eids, the Hijri new year,
   the Prophet's birthday, Dhu al-Hijjah) get a crescent and calm stars and their own wording; the others the flag and fireworks */
/* The Sultan's accession day (11 January 2020): «السابعة» in 2027, and so on */
const ORDINALS = ['', 'الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة',
    'الحادية عشرة', 'الثانية عشرة', 'الثالثة عشرة', 'الرابعة عشرة', 'الخامسة عشرة', 'السادسة عشرة', 'السابعة عشرة', 'الثامنة عشرة', 'التاسعة عشرة', 'العشرين'];
function occasionGreeting(name, date) {
    const n = String(name || '');
    if (/تولّي|تولي|مقاليد/.test(n)) {
        const nth = ORDINALS[Number(String(date || '').slice(0, 4)) - 2020] || '';
        return { style: 'accession', title: 'كل عام وعُمان بخير',
            text: `ردما للبوابات الإلكترونية ترفع أسمى التهاني لجلالة السلطان هيثم بن طارق المعظم بمناسبة الذكرى ${nth ? nth + ' ' : ''}لتولّيه مقاليد الحكم، حفظه الله ورعاه`.replace('الذكرى لتولّيه', 'ذكرى تولّيه') };
    }
    if (/الإسراء|الاسراء|المعراج/.test(n)) return { style: 'isra', title: 'كل عام وأنتم بخير', text: 'ردما للبوابات الإلكترونية تهنئكم بذكرى الإسراء والمعراج، أعادها الله علينا وعليكم بالخير واليُمن والبركات' };
    if (/رمضان/.test(n)) return { style: 'religious', title: 'رمضان كريم', text: 'ردما للبوابات الإلكترونية تهنئكم بحلول شهر رمضان المبارك، أعاده الله علينا وعليكم بالخير واليُمن والبركات' };
    if (/عيد|الهجرية|المولد|ذي الحجة|ذو الحجة/.test(n)) return { style: 'religious', title: /عيد/.test(n) ? 'عيدكم مبارك' : 'كل عام وأنتم بخير', text: `ردما للبوابات الإلكترونية تهنئكم بمناسبة ${n}، أعاده الله علينا وعليكم بالخير واليُمن والبركات` };
    return { style: 'national', title: /الوطني/.test(n) ? 'كل عام وعُمان بخير' : 'كل عام وأنتم بخير', text: `ردما للبوابات الإلكترونية تهنئكم بمناسبة ${n}` };
}
function prepareOccasionGreeting(btn) {
    const o = occasionOf(btn);
    if (!o.name || !o.date) return setStatus('occasionStatus', 'اكتب اسم المناسبة وتاريخها أولاً', 'err');
    const name = occasionShort(o.name);
    $id('greetingEnabled').checked = true;
    const g = occasionGreeting(name, o.date);
    $id('greetingTitle').value = g.title;
    $id('greetingText').value = g.text.slice(0, 160);
    $id('greetingStyle').value = g.style;
    $id('greetingFrom').value = o.date;
    $id('greetingUntil').value = o.date;
    setStatus('greetingStatus', 'عُبّئت من التقويم — راجع النص والأيام، ثم «حفظ» لتكون هي التهنئة، أو «جدولة» لتظهر في يومها وتبقى التهنئة الحالية', '');
    $id('greetingCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* «تهنئة العملاء في الحاسبات»: the wording, on/off and its last day (save first, then «معاينة» shows the saved one) */
function fillGreeting(st) {
    $id('greetingEnabled').checked = Boolean(st.greeting_enabled);
    $id('greetingTitle').value = st.greeting_title || '';
    $id('greetingText').value = st.greeting_text || '';
    $id('greetingFrom').value = st.greeting_from || '';
    $id('greetingUntil').value = st.greeting_until || '';
    $id('greetingStyle').value = GREETING_STYLES[st.greeting_style] ? st.greeting_style : 'national';
    fillGreetingSchedule(st);
    loadGreetingMedia();
    const state = offerState(st.greeting_enabled, st.greeting_from, st.greeting_until);
    setStatus('greetingStatus', {
        off: 'متوقفة', ended: 'انتهت (مرّ آخر يوم)',
        scheduled: `⏳ مجدولة: تظهر وحدها ${offerDays(st.greeting_from, st.greeting_until)}`,
        on: `تظهر الآن لزوار الحاسبات${st.greeting_until ? ` حتى ${st.greeting_until}` : ''}`
    }[state], state === 'on' || state === 'scheduled' ? 'ok' : '');
}
const GREETING_STYLES = { national: 'وطنية', religious: 'دينية', isra: 'الإسراء والمعراج', accession: 'يوم تولّي السلطان' };
/* «تهاني مجدولة»: greetings saved ahead with their own days, each shown on its days when the main one does not run */
let greetingSchedule = [];
function fillGreetingSchedule(st) {
    greetingSchedule = Array.isArray(st.greeting_schedule) ? st.greeting_schedule : [];
    const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
    $id('greetingScheduleRows').innerHTML = greetingSchedule.map((g, i) => `<tr class="${g.until < today ? 'past' : ''}">
        <td data-label="الأيام">${esc(g.from === g.until ? g.from : `${g.from} ← ${g.until}`)}${g.until < today ? ' <span class="muted">انتهت</span>' : g.from <= today ? ' <span class="badge ok">في أيامها</span>' : ''}</td>
        <td data-label="الشكل">${esc(GREETING_STYLES[g.style] || g.style)}</td>
        <td data-label="التهنئة"><b>${esc(g.title)}</b><div class="muted">${esc(g.text)}</div></td>
        <td class="occ-actions"><button type="button" class="btn btn-outline btn-sm" onclick="window.open('/?greeting=preview&slot=${i}', '_blank', 'noopener')"><i class="fas fa-eye"></i> معاينة</button>
            <button type="button" class="btn btn-outline btn-sm" title="حذف" aria-label="حذف" onclick="removeScheduledGreeting(${i})"><i class="fas fa-xmark"></i></button></td></tr>`).join('')
        || '<tr><td colspan="4" class="muted">لا توجد تهانٍ مجدولة — املأ التهنئة أعلاه بأول وآخر يوم ثم اضغط «جدولة».</td></tr>';
}
/* The accession day's picture and sound (uploaded as the raw file) */
function fillGreetingMedia(m) {
    const kb = (x) => `${Math.round(x.bytes / 1024)} ك.ب`;
    setStatus('greetingMediaStatus', [m.image ? `الصورة ✓ (${kb(m.image)})` : 'لا صورة', m.audio ? `الصوت ✓ (${kb(m.audio)})` : 'لا صوت'].join(' · '), m.image || m.audio ? 'ok' : '');
    $id('greetingImageDel').hidden = !m.image;
    $id('greetingAudioDel').hidden = !m.audio;
}
async function loadGreetingMedia() { try { fillGreetingMedia(await api('GET', '/api/admin/greeting-media')); } catch { /* not a manager */ } }
async function uploadGreetingMedia(kind, input) {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    setStatus('greetingMediaStatus', 'جاري الرفع...');
    try { fillGreetingMedia(await (await authFetch('PUT', '/api/admin/greeting-media/' + kind, file, { 'Content-Type': 'application/octet-stream' })).json()); }
    catch (err) { setStatus('greetingMediaStatus', err.message, 'err'); }
}
async function deleteGreetingMedia(kind) {
    try { fillGreetingMedia(await api('DELETE', '/api/admin/greeting-media/' + kind)); } catch (err) { setStatus('greetingMediaStatus', err.message, 'err'); }
}
async function saveGreetingSchedule(list) {
    try { fillGreeting(await api('PUT', '/api/admin/settings', { greeting_schedule: list })); setStatus('greetingStatus', 'تم حفظ الجدول ✓', 'ok'); } catch (err) { setStatus('greetingStatus', err.message, 'err'); }
}
/* «جدولة»: the card's greeting joins the schedule (the main greeting stays as it is) */
async function scheduleGreeting() {
    const g = { title: $id('greetingTitle').value.trim(), text: $id('greetingText').value.trim(), from: $id('greetingFrom').value,
        until: $id('greetingUntil').value, style: $id('greetingStyle').value };
    if (!g.title) return setStatus('greetingStatus', 'اكتب عنوان التهنئة', 'err');
    if (!g.from || !g.until) return setStatus('greetingStatus', 'حدّد أول وآخر يوم للتهنئة المجدولة', 'err');
    if (badDays(g.from, g.until)) return setStatus('greetingStatus', 'أول يوم بعد آخر يوم — صحّح التاريخين', 'err');
    await saveGreetingSchedule([...greetingSchedule, g]);
}
async function removeScheduledGreeting(i) { await saveGreetingSchedule(greetingSchedule.filter((_, k) => k !== i)); }
/* The first day must not come after the last one */
const badDays = (from, until) => Boolean(from && until && from > until);
async function saveGreeting() {
    const body = { greeting_enabled: $id('greetingEnabled').checked, greeting_title: $id('greetingTitle').value.trim(),
        greeting_text: $id('greetingText').value.trim(), greeting_from: $id('greetingFrom').value, greeting_until: $id('greetingUntil').value,
        greeting_style: $id('greetingStyle').value };
    if (body.greeting_enabled && !body.greeting_title) return setStatus('greetingStatus', 'اكتب عنوان التهنئة', 'err');
    if (badDays(body.greeting_from, body.greeting_until)) return setStatus('greetingStatus', 'أول يوم بعد آخر يوم — صحّح التاريخين', 'err');
    try { fillGreeting(await api('PUT', '/api/admin/settings', body)); } catch (err) { setStatus('greetingStatus', err.message, 'err'); }
}

/* «تذكير العملاء بانتهاء العرض»: who will get it (and who got it), and the button that sends it */
let promoReminders = null;
async function loadPromoReminders() {
    const box = $id('promoReminderRows');
    if (!box) return;
    try { promoReminders = await api('GET', '/api/admin/promo-reminders'); } catch (err) { setStatus('promoReminderStatus', err.message, 'err'); return; }
    const r = promoReminders;
    const offer = [r.promo && `«${r.promo.label}» حتى ${r.promo.until}`, r.gift && `هدية «${r.gift.name}» حتى ${r.gift.until}`].filter(Boolean).join(' و');
    const why = !r.promo && !r.gift ? 'لا يوجد عرض أو هدية يعمل الآن بتاريخ انتهاء — حدّد «آخر يوم» للعرض.'
        : !r.template ? 'قالب التذكير غير مضبوط (MAZBOT_PROMO_REMINDER_TEMPLATE_ID) — أضفه بعد اعتماده من Meta.'
            : !r.login ? 'حساب القوالب في MazBot غير مضبوط.' : '';
    setStatus('promoReminderStatus', why || `${offer} — سيصل التذكير لـ ${r.candidates.length} عميل${r.sent.length ? `، ووصل سابقاً لـ ${r.sent.length}` : ''}.`, why ? 'err' : '');
    // A row still to get it has its own «إرسال» (only when sending is possible at all)
    const row = (c, state, canSend) => `<tr id="promoRow${c.quote_id}"><td data-label="العميل">${esc(c.customer_name || '')}<br><small dir="ltr">${esc(c.phone)}</small></td>
        <td data-label="عرض السعر">${esc(c.ref)}</td><td data-label="التوفير">${money2(c.saving)} ر.ع</td><td data-label="ينتهي">${esc(c.until)}</td>
        <td data-label="الحالة" class="promo-state">${state}</td>
        <td>${canSend ? `<button class="btn btn-outline btn-sm" onclick="sendPromoReminderOne(${Number(c.quote_id)}, this)"><i class="fas fa-paper-plane"></i> إرسال</button>` : ''}</td></tr>`;
    box.innerHTML = [...r.candidates.map((c) => row(c, c.last_error ? `<span class="badge">لم يصل: ${esc(c.last_error.slice(0, 80))}</span>` : 'سيصله', !why)),
        ...r.sent.map((c) => row(c, `<span class="badge on">✓ وصله ${esc(muscatTime(c.sent_at))}</span>`, false))].join('')
        || '<tr><td colspan="6" class="status-text">لا يوجد عملاء لهذا العرض بعد.</td></tr>';
    $id('promoReminderSend').disabled = Boolean(why) || !r.candidates.length;
}
/* One customer: confirm with their name and number, then update only their row */
async function sendPromoReminderOne(quoteId, btn) {
    const c = promoReminders && promoReminders.candidates.find((x) => x.quote_id === quoteId);
    if (!c) return;
    if (!(await askYes(`إرسال تذكير بانتهاء العرض إلى ${c.customer_name || 'العميل'} (${c.phone})؟`, { okLabel: 'إرسال' }))) return;
    const tr = $id('promoRow' + quoteId);
    btn.disabled = true;
    try {
        const out = await api('POST', `/api/admin/promo-reminders/${quoteId}/send`);
        promoReminders = out.list;
        tr.querySelector('.promo-state').innerHTML = out.ok ? '<span class="badge on">✓ وصله الآن</span>' : `<span class="badge">لم يصل: ${esc(String(out.error || '').slice(0, 80))}</span>`;
        if (out.ok) btn.remove(); else btn.disabled = false;
    } catch (err) {
        tr.querySelector('.promo-state').innerHTML = `<span class="badge">${esc(err.message)}</span>`;
        btn.disabled = false;
    }
    $id('promoReminderSend').disabled = !promoReminders || !promoReminders.candidates.length;
}

async function sendPromoReminders() {
    const r = promoReminders;
    if (!r || !r.candidates.length) return;
    if (!(await askYes(`إرسال تذكير بانتهاء العرض إلى ${r.candidates.length} عميل على واتساب؟`, { okLabel: 'إرسال' }))) return;
    setStatus('promoReminderStatus', 'جاري الإرسال...');
    try {
        const out = await api('POST', '/api/admin/promo-reminders/send');
        await loadPromoReminders();
        setStatus('promoReminderStatus', `وصل ${out.sent}${out.failed ? `، ولم يصل ${out.failed} (السبب في القائمة)` : ''} ✓`, out.failed ? 'err' : 'ok');
    } catch (err) {
        setStatus('promoReminderStatus', err.message, 'err');
    }
}
const switchTabBeforeOffers = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeOffers(tabId);
    if (online && tabId === 'offers' && ME && ME.role === 'manager') loadOffers();
};

async function savePromo() {
    const scope = [...$id('promoScope').querySelectorAll('.promo-kind > label input:checked')].map((c) => c.value);
    const parts = {};
    for (const box of $id('promoScope').querySelectorAll('.promo-parts')) {
        parts[box.dataset.kind] = [...box.querySelectorAll('input:checked')].map((c) => c.value);
    }
    const body = {
        promo_enabled: $id('promoEnabled').checked, promo_label: $id('promoLabel').value.trim(),
        promo_percent: Number($id('promoPercent').value) || 0, promo_from: $id('promoFrom').value, promo_until: $id('promoUntil').value,
        promo_scope: scope, promo_parts: parts
    };
    if (badDays(body.promo_from, body.promo_until)) return setStatus('promoStatus', 'أول يوم بعد آخر يوم — صحّح التاريخين', 'err');
    if (body.promo_enabled && (!body.promo_percent || !scope.length)) return setStatus('promoStatus', 'اكتب النسبة واختر حاسبة واحدة على الأقل', 'err');
    if (body.promo_enabled && scope.some((k) => !parts[k].length)) return setStatus('promoStatus', 'اختر جزءاً واحداً على الأقل لكل حاسبة مختارة', 'err');
    try { fillPromo(await api('PUT', '/api/admin/settings', body)); } catch (err) { setStatus('promoStatus', err.message, 'err'); }
}

/* The gift (e.g. a GSM opener): its price, given in full with every gate */
function fillGift(st) {
    $id('giftEnabled').checked = Boolean(st.gift_enabled);
    $id('giftName').value = st.gift_name || '';
    $id('giftPrice').value = st.gift_price || '';
    $id('giftFrom').value = st.gift_from || '';
    $id('giftUntil').value = st.gift_until || '';
    $id('giftScope').querySelectorAll('input').forEach((c) => { c.checked = (st.gift_scope || []).includes(c.value); });
    const state = offerState(st.gift_enabled, st.gift_from, st.gift_until);
    setStatus('giftStatus', {
        off: 'متوقفة', ended: 'انتهت (مرّ آخر يوم)',
        scheduled: `⏳ مجدولة: ${st.gift_name} تبدأ وحدها في ${st.gift_from}${st.gift_until ? ` وتنتهي بعد ${st.gift_until}` : ''}`,
        on: `تعمل الآن: ${st.gift_name} (${Number(st.gift_price).toFixed(3)} ر.ع) مع كل بوابة${st.gift_until ? ` حتى ${st.gift_until}` : ''}`
    }[state], state === 'on' || state === 'scheduled' ? 'ok' : '');
}

async function saveGift() {
    const body = {
        gift_enabled: $id('giftEnabled').checked, gift_name: $id('giftName').value.trim(),
        gift_price: Number($id('giftPrice').value) || 0, gift_from: $id('giftFrom').value, gift_until: $id('giftUntil').value,
        gift_scope: [...$id('giftScope').querySelectorAll('input:checked')].map((c) => c.value)
    };
    if (badDays(body.gift_from, body.gift_until)) return setStatus('giftStatus', 'أول يوم بعد آخر يوم — صحّح التاريخين', 'err');
    if (body.gift_enabled && (!body.gift_name || !(body.gift_price > 0) || !body.gift_scope.length)) return setStatus('giftStatus', 'اكتب اسم الهدية وسعرها واختر حاسبة واحدة على الأقل', 'err');
    try { fillPromo(await api('PUT', '/api/admin/settings', body)); } catch (err) { setStatus('giftStatus', err.message, 'err'); }
}

async function saveQuoteValidity() {
    try {
        await api('PUT', '/api/admin/settings', { quote_validity_days: Number($id('quoteValidityDays').value), staff_free_lines: $id('staffFreeLines').checked });
        alert('تم الحفظ ✓ — تُطبَّق على العروض الجديدة');
    } catch (err) { alert(err.message); }
}

async function setQuoteStatus(id, status) {
    try { await api('PATCH', `/api/admin/quotes/${id}`, { status }); } catch (err) { alert(err.message); }
}

/* --------------------------- Integrations ------------------------- */

async function loadHooks() {
    const data = await api('GET', '/api/admin/webhooks');
    hookEvents = data.events;
    hooks = data.webhooks;
    $id('waStatus').textContent = data.whatsapp_configured ? 'مفعّل' : 'غير مفعّل';
    $id('waStatus').className = 'badge' + (data.whatsapp_configured ? ' on' : '');
    $id('waWebhookUrl').textContent = location.origin + '/webhooks/whatsapp';
    if (!$id('hookEvents').children.length) {
        $id('hookEvents').innerHTML = '<label><input type="checkbox" value="*" checked> كل الأحداث</label>' +
            hookEvents.map((e) => `<label><input type="checkbox" value="${e}"> ${e}</label>`).join('');
    }
    $id('hooksBody').innerHTML = data.webhooks.map((h) => `
        <tr>
            <td>${esc(h.name)}</td>
            <td style="direction:ltr; word-break:break-all">${esc(h.url)}</td>
            <td style="direction:ltr">${esc(h.events)}</td>
            <td>${h.active ? '<span class="badge on">مفعّل</span>' : '<span class="badge">متوقف</span>'}</td>
            <td style="white-space:nowrap">
                <button class="btn btn-outline btn-sm" onclick="testHook(${h.id})">اختبار</button>
                <button class="btn btn-outline btn-sm" onclick="editHook(${h.id})">تعديل</button>
                <button class="btn btn-danger btn-sm" onclick="deleteHook(${h.id})">حذف</button>
            </td>
        </tr>`).join('');
    $id('hooksEmpty').style.display = data.webhooks.length ? 'none' : 'block';
}

function resetHookForm() {
    for (const id of ['hookId', 'hookName', 'hookUrl', 'hookSecret']) $id(id).value = '';
    document.querySelectorAll('#hookEvents input').forEach((c) => { c.checked = c.value === '*'; });
    setStatus('hookStatus', '');
}

function editHook(id) {
    const h = hooks.find((x) => x.id === id);
    if (!h) return;
    $id('hookId').value = h.id;
    $id('hookName').value = h.name;
    $id('hookUrl').value = h.url;
    $id('hookSecret').value = h.secret || '';
    const events = h.events.split(',');
    document.querySelectorAll('#hookEvents input').forEach((c) => { c.checked = events.includes(c.value); });
}

async function saveHook() {
    const checked = [...document.querySelectorAll('#hookEvents input:checked')].map((c) => c.value);
    const id = $id('hookId').value;
    try {
        await api(id ? 'PUT' : 'POST', id ? `/api/admin/webhooks/${id}` : '/api/admin/webhooks', {
            name: $id('hookName').value,
            url: $id('hookUrl').value,
            secret: $id('hookSecret').value,
            events: checked.includes('*') || !checked.length ? '*' : checked.join(',')
        });
        resetHookForm();
        setStatus('hookStatus', 'تم الحفظ ✓', 'ok');
        await loadHooks();
    } catch (err) {
        setStatus('hookStatus', err.message, 'err');
    }
}

async function testHook(id) {
    setStatus('hookStatus', 'جارٍ الإرسال...');
    try {
        const r = await api('POST', `/api/admin/webhooks/${id}/test`);
        setStatus('hookStatus', r.ok ? `نجح الاختبار ✓ (HTTP ${r.status_code})` : `فشل: ${r.error}`, r.ok ? 'ok' : 'err');
    } catch (err) {
        setStatus('hookStatus', err.message, 'err');
    }
}

async function deleteHook(id) {
    if (!await askYes('حذف هذا الـ Webhook؟')) return;
    await api('DELETE', `/api/admin/webhooks/${id}`);
    await loadHooks();
}

async function previewPriceList() {
    const box = $id('priceListPreview');
    box.textContent = await api('GET', '/api/admin/price-list.txt');
    box.hidden = false;
}

/* ------------------------ Door configurator ------------------------ */

let configurator = { shutter_types: [], accessory_groups: [] };
let regions = [];
let governorates = [];

const productOptions = (filter, selected) => products.filter(filter)
    .map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}${p.type ? ' — ' + esc(p.type) : ''} (${p.unit_price.toFixed(3)} ر.ع/${esc(UNIT_NAMES[p.unit] || p.unit)})</option>`)
    .join('');

async function loadDoors() {
    [configurator, regions, governorates] = await Promise.all([
        api('GET', '/api/admin/configurator'), api('GET', '/api/admin/regions'), api('GET', '/api/admin/governorates')
    ]);
    $id('pvType').innerHTML = '<option value="">كل الأنواع</option>' +
        configurator.shutter_types.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
    const activeGov = governorates.filter((g) => g.active).map((g) => g.name);
    $id('pvRegion').innerHTML = '<option value="">— بدون —</option>' +
        regions.filter((r) => r.active && activeGov.includes(r.governorate)).map((r) => `<option value="${r.id}">${esc(r.name)} — ${esc(r.governorate)}</option>`).join('');
    const govOptions = governorates.map((g) => `<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('');
    const keep = $id('regionGovFilter').value;
    $id('regionGovFilter').innerHTML = '<option value="">كل المحافظات</option>' + govOptions;
    $id('regionGovFilter').value = keep;
    $id('newRegionGov').innerHTML = govOptions;
    renderTypes();
    renderGroups();
    renderGovernorates();
    renderRegions();
    if (!$id('variantRows').children.length && !$id('typeId').value) resetTypeForm();
    if (!$id('optionRows').children.length && !$id('groupId').value) resetGroupForm();
}

/* ---- Shutter types ---- */

function renderTypes() {
    $id('typesList').innerHTML = configurator.shutter_types.map((t) => `
        <div class="pkg-card" style="${t.active ? '' : 'opacity:0.55'}">
            <h4>${esc(t.name)}</h4>
            <div class="status-text">${esc(t.description || '')}</div>
            <ul>
                ${t.variants.map((v) => {
                    const p = products.find((x) => x.id === v.product_id);
                    const colors = t.colors.filter((c) => c.variant_id == null || c.variant_id === v.id);
                    return `<li><strong>${esc(v.label)}</strong> — ${p ? p.unit_price.toFixed(3) + ' ر.ع/' + esc(UNIT_NAMES[p.unit] || p.unit) : '؟'}
                        ${v.width_add_cm || v.height_add_cm ? ` <span class="badge">+${v.width_add_cm} عرض / +${v.height_add_cm} ارتفاع سم</span>` : ''}<br>
                        ${colors.map((c) => `<span class="swatch-dot" style="background:${esc(c.hex || '#ccc')}"></span> ${esc(c.name)}${c.price_per_m2 != null ? ` (${Number(c.price_per_m2).toFixed(3)}/م²)` : ''}${c.fixed_fee > 0 ? ` (+${c.fixed_fee} صبغ)` : ''}`).join('، ') || 'بدون اختيار لون'}</li>`;
                }).join('') || '<li style="color:var(--danger)">لا توجد سماكات — لن يظهر للعميل</li>'}
            </ul>
            <button class="btn btn-outline btn-sm" onclick="editType(${t.id})">تعديل</button>
            <button class="btn btn-danger btn-sm" onclick="deleteType(${t.id})">حذف</button>
        </div>`).join('') || '<div class="empty-message">لا توجد أنواع.</div>';
}

function addVariantRow(v = {}) {
    const tr = document.createElement('tr');
    tr.dataset.id = v.id || '';
    tr.innerHTML = `
        <td><input class="row-input v-label" value="${esc(v.label || '')}" style="width:110px" oninput="refreshColorVariantSelects()"></td>
        <td><select class="row-input v-product">${productOptions((p) => p.category === 'slat', v.product_id)}</select></td>
        <td><input class="row-input v-desc" value="${esc(v.description || '')}"></td>
        <td><input type="number" class="row-input v-addw" min="0" step="1" value="${v.width_add_cm || 0}" style="width:70px"></td>
        <td><input type="number" class="row-input v-addh" min="0" step="1" value="${v.height_add_cm || 0}" style="width:70px"></td>
        <td><button class="btn btn-danger btn-sm" onclick="this.closest('tr').remove(); refreshColorVariantSelects()">✕</button></td>`;
    $id('variantRows').appendChild(tr);
    refreshColorVariantSelects();
}

/* Each color row picks a thickness by its position in the thickness table ('' = all) */
function variantChoices() {
    return [...document.querySelectorAll('#variantRows tr')].map((tr, i) => ({ index: i, label: tr.querySelector('.v-label').value || `#${i + 1}` }));
}

function refreshColorVariantSelects() {
    const choices = variantChoices();
    document.querySelectorAll('#colorRows .c-variant').forEach((sel) => {
        const current = sel.value;
        sel.innerHTML = '<option value="">كل السماكات</option>' +
            choices.map((c) => `<option value="${c.index}">${esc(c.label)}</option>`).join('');
        sel.value = current !== '' && Number(current) < choices.length ? current : '';
    });
}

function addColorRow(c = {}, variantIndex = '') {
    const tr = document.createElement('tr');
    tr.dataset.id = c.id || '';
    tr.innerHTML = `
        <td><input class="row-input c-name" value="${esc(c.name || '')}" style="width:130px"></td>
        <td><input type="color" class="c-hex" value="${esc(c.hex || '#cccccc')}"></td>
        <td><select class="row-input c-variant"></select></td>
        <td><input type="number" class="row-input c-price" min="0" step="0.1" value="${c.price_per_m2 ?? ''}" placeholder="سعر السماكة" style="width:110px"></td>
        <td><input type="number" class="row-input c-fee" min="0" step="1" value="${c.fixed_fee || 0}" style="width:80px"></td>
        <td><button class="btn btn-danger btn-sm" onclick="this.closest('tr').remove()">✕</button></td>`;
    tr.dataset.surcharge = c.surcharge_per_m2 || 0;
    $id('colorRows').appendChild(tr);
    refreshColorVariantSelects();
    tr.querySelector('.c-variant').value = variantIndex === '' ? '' : String(variantIndex);
}

function resetTypeForm() {
    $id('typeId').value = '';
    $id('typeFormTitle').textContent = 'إضافة نوع بوابة';
    for (const id of ['typeName', 'typeImage', 'typeDesc']) $id(id).value = '';
    $id('typeSort').value = 0;
    $id('typeActive').checked = true;
    $id('variantRows').innerHTML = '';
    $id('colorRows').innerHTML = '';
    addVariantRow({ label: 'قياسي' });
    setStatus('typeStatus', '');
}

function editType(id) {
    const t = configurator.shutter_types.find((x) => x.id === id);
    if (!t) return;
    $id('typeId').value = t.id;
    $id('typeFormTitle').textContent = 'تعديل: ' + t.name;
    $id('typeName').value = t.name;
    $id('typeImage').value = t.image_url || '';
    $id('typeDesc').value = t.description || '';
    $id('typeSort').value = t.sort_order;
    $id('typeActive').checked = !!t.active;
    $id('variantRows').innerHTML = '';
    $id('colorRows').innerHTML = '';
    t.variants.forEach(addVariantRow);
    t.colors.forEach((c) => {
        const idx = t.variants.findIndex((v) => v.id === c.variant_id);
        addColorRow(c, idx >= 0 ? idx : '');
    });
    $id('typeFormTitle').scrollIntoView({ behavior: 'smooth' });
}

async function saveType() {
    const id = $id('typeId').value;
    const rows = (sel) => [...document.querySelectorAll(sel + ' tr')];
    try {
        await api(id ? 'PUT' : 'POST', id ? `/api/admin/shutter-types/${id}` : '/api/admin/shutter-types', {
            name: $id('typeName').value, description: $id('typeDesc').value, image_url: $id('typeImage').value,
            sort_order: $id('typeSort').value, active: $id('typeActive').checked,
            variants: rows('#variantRows').map((tr) => ({
                id: Number(tr.dataset.id) || undefined, label: tr.querySelector('.v-label').value,
                product_id: Number(tr.querySelector('.v-product').value), description: tr.querySelector('.v-desc').value,
                width_add_cm: tr.querySelector('.v-addw').value, height_add_cm: tr.querySelector('.v-addh').value
            })),
            colors: rows('#colorRows').map((tr) => ({
                id: Number(tr.dataset.id) || undefined, name: tr.querySelector('.c-name').value,
                hex: tr.querySelector('.c-hex').value, variant_index: tr.querySelector('.c-variant').value,
                price_per_m2: tr.querySelector('.c-price').value, fixed_fee: tr.querySelector('.c-fee').value,
                surcharge_per_m2: tr.dataset.surcharge
            }))
        });
        resetTypeForm();
        setStatus('typeStatus', 'تم الحفظ ✓', 'ok');
        await loadDoors();
    } catch (err) {
        setStatus('typeStatus', err.message, 'err');
    }
}

async function deleteType(id) {
    if (!await askYes('حذف هذا النوع؟ (لإخفائه فقط عدّله وألغِ «مفعّل»)')) return;
    await api('DELETE', `/api/admin/shutter-types/${id}`);
    await loadDoors();
}

/* ---- Accessory groups ---- */

function renderGroups() {
    $id('groupsList').innerHTML = configurator.accessory_groups.map((g) => `
        <div class="pkg-card" style="${g.active ? '' : 'opacity:0.55'}">
            <h4>${esc(g.name)} <span class="badge">${g.factor} ${esc(BASIS_NAMES[g.basis])}</span>${g.allow_none ? ` <span class="badge">${esc(g.none_label || 'يمكن الاستغناء')}</span>` : ''}</h4>
            <div class="status-text">${esc(g.description || '')}</div>
            <ul>${g.options.map((o) => {
                const p = products.find((x) => x.id === o.product_id);
                return `<li style="${o.active ? '' : 'opacity:0.5'}"><strong>${esc(o.label)}</strong> — ${p ? p.unit_price.toFixed(3) + ' ر.ع/' + esc(UNIT_NAMES[p.unit] || p.unit) : '؟'} — ${esc(o.details || '')}</li>`;
            }).join('')}</ul>
            <button class="btn btn-outline btn-sm" onclick="editGroup(${g.id})">تعديل</button>
            <button class="btn btn-danger btn-sm" onclick="deleteGroup(${g.id})">حذف</button>
        </div>`).join('') || '<div class="empty-message">لا توجد مجموعات.</div>';
}

function addOptionRow(o = {}) {
    const tr = document.createElement('tr');
    tr.dataset.id = o.id || '';
    tr.innerHTML = `
        <td><input class="row-input o-label" value="${esc(o.label || '')}" style="width:110px"></td>
        <td><select class="row-input o-product">${productOptions((p) => p.category !== 'slat', o.product_id)}</select></td>
        <td><input class="row-input o-details" value="${esc(o.details || '')}"></td>
        <td><input class="row-input o-image" value="${esc(o.image_url || '')}" placeholder="https://..." style="width:130px"></td>
        <td><input type="checkbox" class="o-active" ${o.active === 0 ? '' : 'checked'}></td>
        <td><button class="btn btn-danger btn-sm" onclick="this.closest('tr').remove()">✕</button></td>`;
    $id('optionRows').appendChild(tr);
}

function resetGroupForm() {
    $id('groupId').value = '';
    $id('groupFormTitle').textContent = 'إضافة مجموعة إكسسوارات';
    for (const id of ['groupName', 'groupDesc', 'groupNoneLabel']) $id(id).value = '';
    $id('groupBasis').value = 'fixed';
    $id('groupFactor').value = 1;
    $id('groupSort').value = 0;
    $id('groupNone').checked = false;
    $id('groupNoneLabel').disabled = true;
    $id('groupActive').checked = true;
    $id('optionRows').innerHTML = '';
    ['Class A', 'Class B', 'Class C'].forEach((label) => addOptionRow({ label }));
    setStatus('groupStatus', '');
}

function editGroup(id) {
    const g = configurator.accessory_groups.find((x) => x.id === id);
    if (!g) return;
    $id('groupId').value = g.id;
    $id('groupFormTitle').textContent = 'تعديل: ' + g.name;
    $id('groupName').value = g.name;
    $id('groupDesc').value = g.description || '';
    $id('groupBasis').value = g.basis;
    $id('groupFactor').value = g.factor;
    $id('groupSort').value = g.sort_order;
    $id('groupNone').checked = !!g.allow_none;
    $id('groupNoneLabel').disabled = !g.allow_none;
    $id('groupNoneLabel').value = g.none_label || '';
    $id('groupActive').checked = !!g.active;
    $id('optionRows').innerHTML = '';
    g.options.forEach(addOptionRow);
    $id('groupFormTitle').scrollIntoView({ behavior: 'smooth' });
}

async function saveGroup() {
    const id = $id('groupId').value;
    try {
        await api(id ? 'PUT' : 'POST', id ? `/api/admin/accessory-groups/${id}` : '/api/admin/accessory-groups', {
            name: $id('groupName').value, description: $id('groupDesc').value, basis: $id('groupBasis').value,
            factor: $id('groupFactor').value, sort_order: $id('groupSort').value, allow_none: $id('groupNone').checked,
            none_label: $id('groupNoneLabel').value, active: $id('groupActive').checked,
            options: [...document.querySelectorAll('#optionRows tr')].map((tr) => ({
                id: Number(tr.dataset.id) || undefined, label: tr.querySelector('.o-label').value,
                product_id: Number(tr.querySelector('.o-product').value), details: tr.querySelector('.o-details').value,
                image_url: tr.querySelector('.o-image').value, active: tr.querySelector('.o-active').checked
            }))
        });
        resetGroupForm();
        setStatus('groupStatus', 'تم الحفظ ✓', 'ok');
        await loadDoors();
    } catch (err) {
        setStatus('groupStatus', err.message, 'err');
    }
}

async function deleteGroup(id) {
    if (!await askYes('حذف هذه المجموعة وفئاتها؟')) return;
    await api('DELETE', `/api/admin/accessory-groups/${id}`);
    await loadDoors();
}

/* ---- Preview ---- */

async function previewDoor() {
    const qs = new URLSearchParams({
        width_cm: $id('pvWidth').value, height_cm: $id('pvHeight').value, count: $id('pvCount').value,
        shutter_type_id: $id('pvType').value, region_id: $id('pvRegion').value
    });
    try {
        const { range, compare } = await api('GET', '/api/admin/configurator/preview?' + qs);
        if (!range.available) { $id('pvResult').innerHTML = `<div class="range-box">${esc(range.message)}</div>`; return; }
        const byType = range.by_type.map((t) => `<li>${esc(t.shutter_type)}: من ${t.from.toFixed(3)} إلى ${t.to.toFixed(3)} ر.ع</li>`).join('');
        const details = compare ? `
            <div class="pkg-card" style="margin-top:10px;">
                <h4>${esc(compare.shutter_type.name)} — تفاصيل الفروقات (شاملة الضريبة)</h4>
                <ul>
                    ${compare.thickness_options.map((v) => `<li>شرائح ${esc(v.label)}: ${v.colors.map((c) => `${esc(c.name)} ${c.slats_price_with_vat.toFixed(3)}`).join('، ')} ر.ع</li>`).join('')}
                </ul>
                ${compare.accessories.map((g) => `<strong>${esc(g.group)}</strong><ul>${g.classes.map((c) => `<li>${esc(c.label)}: ${c.price_with_vat.toFixed(3)} ر.ع</li>`).join('')}${g.can_skip ? `<li>${esc(g.skip_label)}: 0.00</li>` : ''}</ul>`).join('')}
            </div>` : '';
        $id('pvResult').innerHTML = `
            <div class="range-box">النطاق: <strong>من ${range.from.toFixed(3)} إلى ${range.to.toFixed(3)} ر.ع</strong>
                شامل الضريبة — المساحة ${range.area_m2} م² — ${esc(range.delivery_installation)}<ul style="margin-top:6px; padding-inline-start:20px">${byType}</ul></div>${details}`;
    } catch (err) {
        $id('pvResult').innerHTML = `<div class="range-box" style="color:var(--danger)">${esc(err.message)}</div>`;
    }
}

/* ---- Governorates & wilayat ---- */

function renderGovernorates() {
    $id('govToggles').innerHTML = governorates.map((g) =>
        `<label><input type="checkbox" ${g.active ? 'checked' : ''} onchange="toggleGovernorate(${g.id}, this.checked)"> ${esc(g.name)}</label>`).join('');
}

async function toggleGovernorate(id, active) {
    try {
        const g = await api('PUT', `/api/admin/governorates/${id}`, { active });
        governorates[governorates.findIndex((x) => x.id === id)] = g;
    } catch (err) {
        alert(err.message);
    }
}

function renderRegions() {
    const gov = $id('regionGovFilter').value;
    const f = $id('regionFilter').value.trim();
    $id('regionsBody').innerHTML = regions
        .filter((r) => (!gov || r.governorate === gov) && (!f || r.name.includes(f)))
        .map((r) => `
        <tr>
            <td>${esc(r.governorate || '')}</td>
            <td>${esc(r.name)}</td>
            <td><input type="checkbox" id="ra${r.id}" ${r.active ? 'checked' : ''}></td>
            <td><input type="number" min="0" step="0.5" id="ri${r.id}" value="${r.installation_fee ?? ''}" placeholder="بعد المعاينة" style="width:110px"></td>
            <td><input type="number" min="0" step="0.5" id="rd${r.id}" value="${r.delivery_fee ?? ''}" placeholder="—" style="width:90px"></td>
            <td><button class="btn btn-outline btn-sm" onclick="saveRegion(${r.id}, this)">حفظ</button></td>
        </tr>`).join('');
}

async function saveRegion(id, btn) {
    try {
        const r = await api('PUT', `/api/admin/regions/${id}`, {
            installation_fee: $id('ri' + id).value, delivery_fee: $id('rd' + id).value, active: $id('ra' + id).checked
        });
        regions[regions.findIndex((x) => x.id === id)] = r;
        btn.textContent = '✓';
        setTimeout(() => { btn.textContent = 'حفظ'; }, 1500);
    } catch (err) {
        alert(err.message);
    }
}

async function addRegion() {
    try {
        await api('POST', '/api/admin/regions', { name: $id('newRegionName').value, governorate: $id('newRegionGov').value });
        $id('newRegionName').value = '';
        await loadDoors();
    } catch (err) {
        alert(err.message);
    }
}

/* --------------------------- Knowledge base ------------------------- */

const KB_KINDS = { faq: 'سؤال وجواب', info: 'معلومة', document: 'مستند' };
let kbItems = [];

function renderKnowledge(data) {
    kbItems = data.items;
    $id('kbStats').textContent = `— الحجم المفعّل: ${data.active_chars.toLocaleString(APP_LOCALE)} حرف` +
        (data.mode === 'full' ? ' (يقرأها المساعد كاملة)' : ' (كبيرة: يبحث فيها المساعد عند كل سؤال)');
    $id('kbRows').innerHTML = kbItems.map((i) => `
        <tr>
            <td>${esc(KB_KINDS[i.kind] || i.kind)}</td>
            <td>${esc(i.title)}${i.source_name ? `<br><small class="status-text">${esc(i.source_name)}</small>` : ''}</td>
            <td>${i.content.length.toLocaleString(APP_LOCALE)}</td>
            <td><input type="checkbox" ${i.active ? 'checked' : ''} onchange="toggleKnowledge(${i.id}, this.checked)"></td>
            <td>
                <button class="btn btn-outline btn-sm" onclick="editKnowledge(${i.id})">تعديل</button>
                <button class="btn btn-outline btn-sm" onclick="deleteKnowledge(${i.id})">حذف</button>
            </td>
        </tr>`).join('') || '<tr><td colspan="5">لا توجد عناصر بعد — أضف سؤالاً وجواباً أو ارفع مستنداً.</td></tr>';
}

async function loadKnowledge() {
    renderKnowledge(await api('GET', '/api/admin/knowledge'));
}

function kbKindChanged() {
    const faq = $id('kbKind').value === 'faq';
    $id('kbTitleLabel').textContent = faq ? 'السؤال' : 'العنوان';
    $id('kbContentLabel').textContent = faq ? 'الجواب' : 'المحتوى';
}

function resetKnowledgeForm() {
    $id('kbId').value = '';
    $id('kbKind').value = 'faq';
    $id('kbTitle').value = '';
    $id('kbContent').value = '';
    $id('kbSaveBtn').textContent = 'إضافة';
    kbKindChanged();
}

function editKnowledge(id) {
    const i = kbItems.find((x) => x.id === id);
    if (!i) return;
    $id('kbId').value = i.id;
    $id('kbKind').value = i.kind;
    $id('kbTitle').value = i.title;
    $id('kbContent').value = i.content;
    $id('kbSaveBtn').textContent = 'حفظ التعديل';
    kbKindChanged();
    $id('kbTitle').focus();
}

async function saveKnowledge() {
    const body = { kind: $id('kbKind').value, title: $id('kbTitle').value, content: $id('kbContent').value };
    const id = $id('kbId').value;
    try {
        renderKnowledge(await api(id ? 'PUT' : 'POST', '/api/admin/knowledge' + (id ? '/' + id : ''), body));
        setStatus('kbStatus', 'تم الحفظ ✓', 'ok');
        resetKnowledgeForm();
    } catch (err) {
        setStatus('kbStatus', err.message, 'err');
    }
}

async function toggleKnowledge(id, active) {
    try { renderKnowledge(await api('PUT', '/api/admin/knowledge/' + id, { active })); } catch (err) { alert(err.message); }
}

async function deleteKnowledge(id) {
    const i = kbItems.find((x) => x.id === id);
    if (!await askYes(`حذف «${i ? i.title : ''}» من قاعدة المعرفة؟`)) return;
    try { renderKnowledge(await api('DELETE', '/api/admin/knowledge/' + id)); } catch (err) { alert(err.message); }
}

async function uploadKnowledge(input) {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    setStatus('kbStatus', 'جاري قراءة الملف...');
    try {
        const res = await authFetch('POST', '/api/admin/knowledge/upload', file,
            { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) });
        renderKnowledge(await res.json());
        setStatus('kbStatus', `تمت إضافة «${file.name}» ✓ — راجع النص المستخرج بزر «تعديل»`, 'ok');
    } catch (err) {
        setStatus('kbStatus', err.message, 'err');
    }
}

/* --------------------------- Backup / restore ------------------------ */

const BACKUP_KINDS = { auto: 'تلقائية يومية', 'before-restore': 'قبل الاستعادة', manual: 'يدوية' };

async function authFetch(method, url, body, headers = {}) {
    let token = '';
    try { token = localStorage.getItem('adminToken') || ''; } catch { /* storage blocked */ }
    const res = await fetch(url, { method, body, headers: { Authorization: 'Bearer ' + token, ...headers } });
    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'تعذر تنفيذ العملية');
    }
    return res;
}

async function saveBlob(res, fallbackName) {
    const name = (/filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '') || [])[1] || fallbackName;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function downloadBackup() {
    setStatus('backupStatus', 'جاري التجهيز...');
    try {
        await saveBlob(await authFetch('GET', '/api/admin/backup.xlsx'), 'radma-backup.xlsx');
        setStatus('backupStatus', 'تم التنزيل ✓', 'ok');
    } catch (err) {
        setStatus('backupStatus', err.message, 'err');
    }
}

async function loadBackups() {
    const list = await api('GET', '/api/admin/backups');
    $id('backupsBody').innerHTML = list.map((b) => `
        <tr>
            <td dir="ltr" style="text-align:right"><small>${esc(b.name)}</small></td>
            <td>${esc(BACKUP_KINDS[b.kind] || b.kind)}</td>
            <td>${esc(new Date(b.created_at).toLocaleString(APP_LOCALE))}</td>
            <td>${(b.size / 1024).toFixed(0)} KB</td>
            <td>
                <button class="btn btn-outline btn-sm" onclick="downloadSaved('${esc(b.name)}')">تنزيل</button>
                <button class="btn btn-outline btn-sm" onclick="restoreSaved('${esc(b.name)}')">استعادة</button>
            </td>
        </tr>`).join('') || '<tr><td colspan="5">لا توجد نسخ محفوظة بعد.</td></tr>';
    loadOffsite().catch((err) => { $id('offsiteBox').textContent = err.message; });
}

async function downloadSaved(name) {
    try { await saveBlob(await authFetch('GET', '/api/admin/backups/' + encodeURIComponent(name)), name); } catch (err) { alert(err.message); }
}

/* Restoring replaces all current data — ask the admin to type a confirmation word */
async function confirmRestore(what) {
    const word = await askText(`سيتم استبدال كل البيانات الحالية بمحتوى ${what}.\n` +
        'تُحفظ نسخة من البيانات الحالية تلقائياً قبل الاستعادة.\n\nللمتابعة اكتب: استعادة');
    return word != null && word.trim() === 'استعادة';
}

async function afterRestore(r) {
    const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
    // Every staff session ended with the restore: a staff manager signs in again
    if (r.signed_out && ME && !ME.owner) {
        await tell(`تمت الاستعادة ✓ (${total} سجل)\nانتهت كل جلسات الدخول — سجّل الدخول من جديد.`);
        try { localStorage.removeItem('adminToken'); } catch { /* ignore */ }
        return location.reload();
    }
    applySettings(await api('GET', '/api/admin/settings'));
    await Promise.all([loadProducts(), loadPurchases(), loadHooks()]); // afterRestore: managers only
    await Promise.all([loadDoors(), loadBackups()]);
    setStatus('backupStatus', `تمت الاستعادة ✓ (${total} سجل)`, 'ok');
}

async function restoreFromFile(input) {
    const file = input.files[0];
    input.value = '';
    if (!file || !(await confirmRestore(`الملف «${file.name}»`))) return;
    setStatus('backupStatus', 'جاري الاستعادة...');
    try {
        const res = await authFetch('POST', '/api/admin/restore', file, { 'Content-Type': 'application/octet-stream', 'X-Confirm-Restore': 'yes' });
        await afterRestore(await res.json());
    } catch (err) {
        setStatus('backupStatus', err.message, 'err');
    }
}

async function restoreSaved(name) {
    if (!(await confirmRestore(`النسخة «${name}»`))) return;
    setStatus('backupStatus', 'جاري الاستعادة...');
    try {
        const res = await authFetch('POST', '/api/admin/backups/' + encodeURIComponent(name) + '/restore', undefined, { 'X-Confirm-Restore': 'yes' });
        await afterRestore(await res.json());
    } catch (err) {
        setStatus('backupStatus', err.message, 'err');
    }
}

/* --------------------------- Overhead gates ------------------------ */

let overheadData = { sizes: [], motors: [], regions: [] };

async function loadOverhead() {
    overheadData = await api('GET', '/api/admin/overhead');
    // The cost columns: only for whoever may see purchase prices
    document.querySelectorAll('.oh-cost').forEach((el) => { el.hidden = !overheadData.sees_cost; });
    $id('ohSizeRows').innerHTML = '';
    overheadData.sizes.forEach(addOhSizeRow);
    $id('ohMotorRows').innerHTML = '';
    overheadData.motors.forEach(addOhMotorRow);
    renderOhTypeDescs(overheadData.type_descriptions || {});
    const keep = $id('ohGovFilter').value;
    const govs = [...new Set(overheadData.regions.map((r) => r.governorate).filter(Boolean))];
    $id('ohGovFilter').innerHTML = '<option value="">كل المحافظات</option>' + govs.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    $id('ohGovFilter').value = keep;
    renderOhRegions();
}

const cell = (cls, value, type = 'number', width = 100) =>
    `<td><input class="${cls}" type="${type}" ${type === 'number' ? 'min="0" step="0.5"' : ''} value="${esc(value ?? '')}" style="width:${width}px"></td>`;

function addOhSizeRow(s = {}) {
    const tr = document.createElement('tr');
    tr.innerHTML = cell('s-type', s.gate_type, 'text', 120) + cell('s-width', s.width_cm) + cell('s-height', s.height_cm) +
        cell('s-from', s.price_from) + cell('s-to', s.price_to) +
        (overheadData.sees_cost ? cell('s-cost', s.cost) : '') +
        `<td><input class="s-active" type="checkbox" ${s.active === 0 ? '' : 'checked'}></td>
         <td><button class="btn btn-outline btn-sm" onclick="this.closest('tr').remove()">حذف</button></td>`;
    $id('ohSizeRows').appendChild(tr);
}

/* One description per gate type (the types are those written in the sizes table) */
function ohTypeDescValues() {
    return Object.fromEntries([...$id('ohTypeDescs').querySelectorAll('textarea')].map((t) => [t.dataset.type, t.value]));
}
function renderOhTypeDescs(saved) {
    const current = { ...saved, ...($id('ohTypeDescs').children.length ? ohTypeDescValues() : {}) };
    const types = [...new Set([...$id('ohSizeRows').querySelectorAll('.s-type')].map((i) => i.value.trim()).filter(Boolean))];
    $id('ohTypeDescs').innerHTML = types.length ? types.map((t) => `<label class="oh-type-desc"><span>${esc(t)}</span>
        <textarea rows="2" maxlength="600" data-type="${esc(t)}" placeholder="مثال: بوابة مقطعية معزولة بسماكة 40 ملم، ألواح مجلفنة مطلية…">${esc(current[t] || '')}</textarea></label>`).join('')
        : '<p class="status-text">أضف المقاسات أولاً، ثم يظهر هنا مربع لوصف كل نوع.</p>';
}
$id('ohSizeRows').addEventListener('change', (e) => { if (e.target.classList.contains('s-type')) renderOhTypeDescs({}); });

function addOhMotorRow(m = {}) {
    const tr = document.createElement('tr');
    tr.innerHTML = cell('m-name', m.name, 'text', 240) + cell('m-desc', m.description, 'text', 280) + cell('m-price', m.price) +
        (overheadData.sees_cost ? cell('m-cost', m.cost) : '') +
        `<td><input class="m-active" type="checkbox" ${m.active === 0 ? '' : 'checked'}></td>
         <td><button class="btn btn-outline btn-sm" onclick="this.closest('tr').remove()">حذف</button></td>`;
    $id('ohMotorRows').appendChild(tr);
}

async function saveOverhead() {
    const val = (tr, cls) => tr.querySelector('.' + cls).value;
    const sizes = [...$id('ohSizeRows').children].map((tr) => ({
        gate_type: val(tr, 's-type'), width_cm: val(tr, 's-width'), height_cm: val(tr, 's-height'),
        price_from: val(tr, 's-from'), price_to: val(tr, 's-to'), active: tr.querySelector('.s-active').checked,
        ...(overheadData.sees_cost ? { cost: val(tr, 's-cost') } : {})
    }));
    const motors = [...$id('ohMotorRows').children].map((tr) => ({
        name: val(tr, 'm-name'), description: val(tr, 'm-desc'), price: val(tr, 'm-price'), active: tr.querySelector('.m-active').checked,
        ...(overheadData.sees_cost ? { cost: val(tr, 'm-cost') } : {})
    }));
    try {
        await api('PUT', '/api/admin/overhead', { sizes, motors, type_descriptions: ohTypeDescValues() });
        setStatus('ohStatus', 'تم الحفظ ✓', 'ok');
        await loadOverhead();
    } catch (err) {
        setStatus('ohStatus', err.message, 'err');
    }
}

function renderOhRegions() {
    const gov = $id('ohGovFilter').value;
    $id('ohRegionsBody').innerHTML = overheadData.regions
        .filter((r) => !gov || r.governorate === gov)
        .map((r) => `
        <tr>
            <td>${esc(r.governorate || '')}</td>
            <td>${esc(r.name)}</td>
            <td>${r.active ? '✓' : '—'}</td>
            <td><input type="number" min="0" step="0.5" id="oi${r.id}" value="${r.overhead_installation_fee ?? ''}" placeholder="غير متاح" style="width:110px"></td>
            <td><input type="number" min="0" step="0.5" id="od${r.id}" value="${r.overhead_delivery_fee ?? ''}" placeholder="بدون" style="width:90px"></td>
            <td><button class="btn btn-outline btn-sm" onclick="saveOhRegion(${r.id}, this)">حفظ</button></td>
        </tr>`).join('');
}

async function saveOhRegion(id, btn) {
    try {
        const r = await api('PUT', `/api/admin/regions/${id}`, { overhead_installation_fee: $id('oi' + id).value, overhead_delivery_fee: $id('od' + id).value });
        const i = overheadData.regions.findIndex((x) => x.id === id);
        overheadData.regions[i] = { ...overheadData.regions[i], overhead_installation_fee: r.overhead_installation_fee, overhead_delivery_fee: r.overhead_delivery_fee };
        btn.textContent = '✓';
        setTimeout(() => { btn.textContent = 'حفظ'; }, 1500);
    } catch (err) {
        alert(err.message);
    }
}

/* --------------------------- Gate motors -------------------------- */

let motorsData = { sections: [], items: [], extra_fees: [], regions: [], kinds: {}, units: {} };

const options = (map, value) => Object.entries(map).map(([k, label]) => `<option value="${k}" ${k === String(value) ? 'selected' : ''}>${esc(label)}</option>`).join('');
const sectionMap = () => Object.fromEntries(motorsData.sections.map((x) => [x.id, x.name + (x.active ? '' : ' (موقوف)')]));

async function loadMotors(data) {
    motorsData = data || await api('GET', '/api/admin/motors');
    document.querySelectorAll('.mt-cost').forEach((el) => { el.hidden = motorsData.sees_cost === false; });
    $id('mtProfit').value = motorsData.profit_percent;
    $id('mtSectionRows').innerHTML = '';
    motorsData.sections.forEach(addMtSectionRow);
    $id('mtRows').innerHTML = '';
    motorsData.items.forEach(addMtRow);
    $id('mtFeeRows').innerHTML = '';
    motorsData.extra_fees.forEach(addMtFeeRow);
    const keep = $id('mtSectionFilter').value;
    $id('mtSectionFilter').innerHTML = '<option value="">كل الأقسام</option>' + options(sectionMap(), keep);
    filterMtRows();
    const keepGov = $id('mtGovFilter').value;
    const govs = [...new Set(motorsData.regions.map((r) => r.governorate).filter(Boolean))];
    $id('mtGovFilter').innerHTML = '<option value="">كل المحافظات</option>' + govs.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    $id('mtGovFilter').value = keepGov;
    renderMtRegions();
}

function addMtSectionRow(x = {}) {
    const tr = document.createElement('tr');
    if (x.id) tr.dataset.id = x.id;
    tr.innerHTML = cell('x-name', x.name, 'text', 220) + cell('x-desc', x.description, 'text', 360) + cell('x-extra', x.install_extra ?? 0, 'number', 100) +
        `<td><input class="x-active" type="checkbox" ${x.active === 0 ? '' : 'checked'}></td>
         <td><button class="btn btn-outline btn-sm" onclick="this.closest('tr').remove()">حذف</button></td>`;
    $id('mtSectionRows').appendChild(tr);
}

async function saveMtSections() {
    const val = (tr, cls) => tr.querySelector('.' + cls).value;
    const sections = [...$id('mtSectionRows').children].map((tr) => ({
        id: tr.dataset.id ? Number(tr.dataset.id) : null, name: val(tr, 'x-name'), description: val(tr, 'x-desc'),
        install_extra: val(tr, 'x-extra'), active: tr.querySelector('.x-active').checked
    }));
    try {
        await loadMotors(await api('PUT', '/api/admin/motors/sections', { sections }));
        setStatus('mtSectionStatus', 'تم الحفظ ✓', 'ok');
    } catch (err) {
        setStatus('mtSectionStatus', err.message, 'err');
    }
}

function addMtRow(m = {}) {
    const tr = document.createElement('tr');
    if (m.id) tr.dataset.id = m.id;
    const section = m.section_id ?? ($id('mtSectionFilter').value || (motorsData.sections[0] || {}).id);
    tr.innerHTML = `
        <td><select class="i-section">${options(sectionMap(), section)}</select></td>
        <td><select class="i-kind">${options(motorsData.kinds, m.kind || 'kit')}</select></td>` +
        cell('i-name', m.name, 'text', 200) + cell('i-desc', m.description, 'text', 260) +
        `<td><select class="i-unit">${options(motorsData.units, m.unit || (m.kind === 'part' ? 'piece' : 'set'))}</select></td>` +
        (motorsData.sees_cost === false ? '' : cell('i-cost', m.cost, 'number', 90)) +
        `<td><input class="i-profit" type="number" min="0" step="0.5" value="${esc(m.profit_percent ?? '')}" placeholder="${esc(motorsData.profit_percent)}" style="width:70px"></td>` +
        cell('i-price', m.price, 'number', 90) +
        `<td class="i-sell" dir="ltr">${m.sell_price != null ? Number(m.sell_price).toFixed(3) : '—'}</td>
         <td><input class="i-active" type="checkbox" ${m.active === 0 ? '' : 'checked'}></td>` +
        cell('i-link', m.link, 'url', 160) +
        `<td><button class="btn btn-outline btn-sm" onclick="this.closest('tr').remove()">حذف</button></td>`;
    // Without the cost column the browser can't compute cost + profit: it keeps the server's price while the
    // profit and the fixed price are as loaded, and says «عند الحفظ» once they change (the server computes it)
    tr.dataset.loaded = JSON.stringify([m.profit_percent ?? '', m.price ?? '', m.sell_price ?? null, motorsData.profit_percent ?? '']);
    $id('mtRows').appendChild(tr);
}

/* The server's sellPrice (src/motors.js) in the browser: fixed price if set, else cost + profit (the item's, else
   the default); null = no price yet. Lets «سعر البيع» follow the profit % and the fixed price as they are typed. */
const mtNum = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const mtRound2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
function mtSellPrice({ cost, profit, price, defaultProfit }) {
    if (mtNum(price) != null) return mtRound2(mtNum(price));
    if (mtNum(cost) == null) return null;
    const p = mtNum(profit) ?? mtNum(defaultProfit) ?? 0;
    return mtRound2(mtNum(cost) * (1 + p / 100));
}

function refreshMtSell(tr) {
    const val = (cls) => tr.querySelector('.' + cls).value;
    const out = tr.querySelector('.i-sell');
    const show = (n) => { out.textContent = n != null ? Number(n).toFixed(3) : '—'; };
    if (tr.querySelector('.i-cost') || mtNum(val('i-price')) != null) {
        show(mtSellPrice({ cost: tr.querySelector('.i-cost') ? val('i-cost') : '', profit: val('i-profit'),
            price: val('i-price'), defaultProfit: $id('mtProfit').value }));
        return;
    }
    const [profit, price, sell, def] = JSON.parse(tr.dataset.loaded || '[]');
    const unchanged = String(profit) === val('i-profit') && String(price) === val('i-price') &&
        (val('i-profit') !== '' || String(def) === $id('mtProfit').value);
    if (unchanged) show(sell);
    else out.textContent = 'عند الحفظ';
}

function refreshAllMtSell() {
    const def = $id('mtProfit').value;
    for (const tr of $id('mtRows').children) {
        tr.querySelector('.i-profit').placeholder = def;
        refreshMtSell(tr);
    }
}

/* Show one section's items; hidden rows are still saved */
function filterMtRows() {
    const f = $id('mtSectionFilter').value;
    for (const tr of $id('mtRows').children) tr.hidden = Boolean(f) && tr.querySelector('.i-section').value !== f;
}

function addMtFeeRow(f = {}) {
    const tr = document.createElement('tr');
    if (f.id) tr.dataset.id = f.id;
    tr.innerHTML = `<td><select class="f-section"><option value="">كل الأقسام</option>${options(sectionMap(), f.section_id ?? '')}</select></td>` +
        cell('f-name', f.name, 'text', 340) + cell('f-amount', f.amount, 'number', 100) +
        `<td><input class="f-active" type="checkbox" ${f.active === 0 ? '' : 'checked'}></td>
         <td><button class="btn btn-outline btn-sm" onclick="this.closest('tr').remove()">حذف</button></td>`;
    $id('mtFeeRows').appendChild(tr);
}

async function saveMotors() {
    const val = (tr, cls) => tr.querySelector('.' + cls).value;
    const id = (tr) => (tr.dataset.id ? Number(tr.dataset.id) : null);
    const items = [...$id('mtRows').children].map((tr) => ({
        id: id(tr), section_id: Number(val(tr, 'i-section')), kind: val(tr, 'i-kind'), name: val(tr, 'i-name'),
        description: val(tr, 'i-desc'), unit: val(tr, 'i-unit'),
        ...(motorsData.sees_cost === false ? {} : { cost: val(tr, 'i-cost') }),
        profit_percent: val(tr, 'i-profit'),
        price: val(tr, 'i-price'), link: val(tr, 'i-link'), active: tr.querySelector('.i-active').checked
    }));
    const extra_fees = [...$id('mtFeeRows').children].map((tr) => ({
        id: id(tr), section_id: val(tr, 'f-section') || null, name: val(tr, 'f-name'), amount: val(tr, 'f-amount'),
        active: tr.querySelector('.f-active').checked
    }));
    try {
        await loadMotors(await api('PUT', '/api/admin/motors', { items, extra_fees, profit_percent: $id('mtProfit').value }));
        setStatus('mtStatus', 'تم الحفظ ✓', 'ok');
    } catch (err) {
        setStatus('mtStatus', err.message, 'err');
    }
}

function renderMtRegions() {
    const gov = $id('mtGovFilter').value;
    $id('mtRegionsBody').innerHTML = motorsData.regions
        .filter((r) => !gov || r.governorate === gov)
        .map((r) => `
        <tr>
            <td>${esc(r.governorate || '')}</td>
            <td>${esc(r.name)}</td>
            <td>${r.active ? '✓' : '—'}</td>
            <td><input type="number" min="0" step="0.5" id="mi${r.id}" value="${r.motor_installation_fee ?? ''}" placeholder="بعد المعاينة" style="width:110px"></td>
            <td><input type="number" min="0" step="0.5" id="md${r.id}" value="${r.motor_delivery_fee ?? ''}" placeholder="بدون" style="width:90px"></td>
            <td><button class="btn btn-outline btn-sm" onclick="saveMtRegion(${r.id}, this)">حفظ</button></td>
        </tr>`).join('');
}

async function saveMtRegion(id, btn) {
    try {
        const r = await api('PUT', `/api/admin/regions/${id}`, { motor_installation_fee: $id('mi' + id).value, motor_delivery_fee: $id('md' + id).value });
        const i = motorsData.regions.findIndex((x) => x.id === id);
        motorsData.regions[i] = { ...motorsData.regions[i], motor_installation_fee: r.motor_installation_fee, motor_delivery_fee: r.motor_delivery_fee };
        btn.textContent = '✓';
        setTimeout(() => { btn.textContent = 'حفظ'; }, 1500);
    } catch (err) {
        alert(err.message);
    }
}

async function copyMtInstallation(from) {
    try {
        const r = await api('POST', '/api/admin/motors/copy-installation', { from });
        motorsData = r;
        renderMtRegions();
        setStatus('mtCopyStatus', `تم نسخ ${r.copied} سعر ✓`, 'ok');
    } catch (err) {
        setStatus('mtCopyStatus', err.message, 'err');
    }
}

/* --------------------------- Agent console ------------------------- */

const chatSession = 'admin-' + Math.random().toString(36).slice(2, 8);

function bubble(kind, content) {
    const div = document.createElement('div');
    div.className = 'bubble ' + kind;
    if (content instanceof Node) div.appendChild(content); else div.textContent = content;
    $id('chatLog').appendChild(div);
    $id('chatLog').scrollTop = $id('chatLog').scrollHeight;
}

async function loadAgentStatus() {
    const s = await api('GET', '/api/admin/agent/status');
    const who = s.provider === 'openai' ? 'OpenAI' : 'Claude';
    $id('agentStatus').textContent = s.configured ? `مفعّل ${who}` : 'غير مفعّل — أضف OPENAI_API_KEY (أو ANTHROPIC_API_KEY) في متغيرات البيئة';
    $id('agentStatus').className = 'badge' + (s.configured ? ' on' : '');
    $id('agentModel').textContent = s.configured ? `النموذج: ${s.model}${s.reasoning_effort ? ` — الاستدلال: ${s.reasoning_effort}` : ''}` : '';
}

async function loadMazbotStatus() {
    const s = await api('GET', '/api/admin/mazbot/status');
    const label = (on) => (on ? (s.dry_run ? 'وضع تجريبي (لا يرسل)' : 'مفعّل') : 'غير مفعّل');
    $id('mazbotStatus').textContent = 'الرولينج شتر: ' + label(s.configured);
    $id('mazbotStatus').className = 'badge' + (s.configured ? ' on' : '');
    $id('mazbotOverheadStatus').textContent = 'الأوفرهيد: ' + label(s.overhead_configured);
    $id('mazbotOverheadStatus').className = 'badge' + (s.overhead_configured ? ' on' : '');
    $id('mazbotMotorsStatus').textContent = 'المكائن: ' + label(s.motors_configured);
    $id('mazbotMotorsStatus').className = 'badge' + (s.motors_configured ? ' on' : '');
    // Templates to customers (invoice, payment, reminder); every template goes through the templates account when set
    const c = s.customer || {};
    const ready = c.login && (c.invoice || c.payment || c.balance);
    $id('mazbotCustomerStatus').textContent = 'قوالب العملاء: ' + (ready ? `${label(true)} (${['invoice', 'payment', 'balance'].filter((k) => c[k]).length}/3)` : 'غير مفعّل')
        + (c.separate_account ? ' — كل القوالب من حساب القوالب' : '');
    $id('mazbotCustomerStatus').className = 'badge' + (ready ? ' on' : '');
    // Phone confirmation in the calculators: really asked only with the templates account's webhook
    const pv = s.phone_verify || {};
    $id('verifyStatus').textContent = pv.required ? '✅ مفعّل — يصل العميل رمز تحقق على واتساب (قالب MazBot) ويكتبه في الحاسبة قبل إرسال الطلب.'
        : !pv.template ? 'غير مفعّل: يحتاج قالب رمز التحقق MAZBOT_VERIFY_TEMPLATE_ID (بعد اعتماده من Meta) — بدونه لا يُطلب التأكيد حتى لا تتوقف الطلبات.'
            : !pv.login ? 'غير مفعّل: تعذر الدخول لحساب القوالب في MazBot.'
                : 'القالب جاهز — ضع العلامة واضغط «حفظ» للتفعيل.';
    // The last 24 hours, and why the latest code did not go out (MazBot's words)
    const v24 = pv.last_24h || {};
    if (v24.sent || v24.failed) $id('verifyStatus').textContent += ` — آخر 24 ساعة: أُرسل ${v24.sent}، تأكّد ${v24.verified}${v24.failed ? `، فشل ${v24.failed}` : ''}`;
    if (pv.last_error) $id('verifyStatus').textContent += `\n⚠️ آخر فشل في الإرسال (${pv.last_error.at}): ${pv.last_error.error}`;
    // Rating requests: ready only with their template; the last 30 days at a glance
    const rt = s.ratings || {};
    const r30 = rt.last_30_days || {};
    $id('ratingStatus').textContent = !rt.template ? 'غير مفعّل: يحتاج قالب التقييم MAZBOT_RATING_TEMPLATE_ID (بعد اعتماده من Meta).'
        : !rt.enabled ? 'متوقف — ضع العلامة واضغط «حفظ».'
            : `✅ مفعّل — آخر 30 يوماً: أُرسل ${r30.sent || 0}، قيّم ${r30.rated || 0}${r30.average ? `، المتوسط ${r30.average} من 5` : ''}${r30.low ? `، منخفض (1–3): ${r30.low}` : ''}${rt.google ? '' : ' — أضف رابط Google ليصل لمن يقيّم 4 أو 5.'}`;
    // Work order notices: which templates are set, and the templates account's webhook (for «إيقاف الإشعارات» / «تتبع»)
    const w = s.work_orders || {};
    const names = { scheduled: 'الموعد', on_the_way: 'في الطريق', started: 'بدء العمل', done: 'الاكتمال' };
    const set = Object.keys(names).filter((k) => w[k]);
    $id('woNoticesStatus').textContent = (set.length ? `القوالب المضبوطة: ${set.map((k) => names[k]).join('، ')} (${set.length}/4)` : 'لا توجد قوالب لإشعارات أوامر العمل بعد (MAZBOT_WO_*_TEMPLATE_ID)')
        + (s.templates_webhook_path ? ` — Webhook حساب القوالب: ${location.origin}${s.templates_webhook_path}` : ' — Webhook حساب القوالب غير مضبوط (MAZBOT_TEMPLATES_WEBHOOK_SECRET)');
}

/* The latest requests from a MazBot account, with what happened to each */
const SIGNATURE_WHY = {
    missing: 'لا يوجد سرّ توقيع في متغيرات البيئة', no_header: 'MazBot لم يرسل ترويسة التوقيع (X-Mazbot-Signature)',
    mismatch: 'السرّ في متغيرات البيئة لا يطابق سرّ هذا الرابط في MazBot', bad: 'السرّ لا يطابق'
};
function renderInbound(listId, events, STATUS, replied = {}) {
    const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };
    const statusLabel = (st, e) => {
        if (!st) return '—';
        if (st === 'bad_signature' && SIGNATURE_WHY[e.signature]) return `${STATUS[st] || st} — ${SIGNATURE_WHY[e.signature]}`;
        const failed = /^(\w+)_failed: ?(.*)$/.exec(st);
        if (failed) return `${STATUS[failed[1]] || failed[1]} — ⚠️ لم يصل الرد: ${failed[2]}`;
        return (STATUS[st] || st) + (replied[st] ? ` — ${replied[st]}` : '');
    };
    const summaryOf = (e) => {
        try {
            const j = JSON.parse(e.body);
            const c = (j.data && j.data.contact) || {};
            const m = (j.data && j.data.message) || {};
            const choice = j.data && j.data.selection && (j.data.selection.title || j.data.selection.id);
            return [j.type, c.name, c.phone, (m.value || choice) && String(m.value || choice).slice(0, 60)].filter(Boolean).join(' — ');
        } catch { return e.method + ' — ' + (e.content_type || ''); }
    };
    // The text sent back (templates account: {text}; main account: the replies it sent)
    const replyText = (e) => {
        try {
            const r = JSON.parse(e.reply_json || 'null');
            if (!r) return '';
            if (typeof r.text === 'string') return r.text;
            return Array.isArray(r) ? r.map((x) => x.text || x.message || '').filter(Boolean).join('\n—\n') : '';
        } catch { return ''; }
    };
    const signatureHeaders = (e) => {
        try {
            const h = JSON.parse(e.headers_json || '{}');
            // The signature header(s) MazBot sent (an HMAC, not the secret), and who sent the request
            return Object.entries(h).filter(([k]) => /signature|^x-mazbot|^x-webhook|^user-agent$/i.test(k)).map(([k, v]) => `${k}: ${v}`).join('\n') || 'لا توجد ترويسة توقيع في الطلب';
        } catch { return ''; }
    };
    $id(listId).innerHTML = events.length ? events.map((e) => `
        <details style="margin-bottom:6px; border:1px solid var(--border); border-radius:8px; padding:8px 12px">
            <summary>${esc(e.received_at)} — <strong>${esc(statusLabel(e.status, e))}</strong> — ${esc(summaryOf(e))}</summary>
            <pre dir="ltr" style="white-space:pre-wrap; word-break:break-all; font-size:12px; color:var(--text-light)">${esc(signatureHeaders(e))}</pre>
            ${replyText(e) ? `<p class="status-text" style="margin:4px 0">الرد المرسل:</p><pre style="white-space:pre-wrap; word-break:break-word; font-size:12px; background:#f4fbf6; padding:6px 8px; border-radius:6px">${esc(replyText(e))}</pre>` : ''}
            <pre dir="ltr" style="white-space:pre-wrap; word-break:break-all; font-size:12px; max-height:320px; overflow:auto">${esc(pretty(e.body || ''))}</pre>
        </details>`).join('') : '<p class="status-text">لم تصل أي رسالة بعد.</p>';
}

async function loadInbound() {
    const r = await api('GET', '/api/admin/mazbot/inbound');
    $id('mazbotWebhookUrl').value = r.webhook_path ? location.origin + r.webhook_path : 'غير مفعّل — أضف MAZBOT_WEBHOOK_SECRET (16 حرفاً أو أكثر) في متغيرات البيئة';
    renderInbound('inboundList', r.events, {
        replied: '✅ تم الرد', queued: '⏳ قيد الرد', agent_off: '⏸ المساعد متوقف', duplicate: 'مكرر (تم تجاهله)',
        bad_signature: '⛔ توقيع غير صحيح'
    });
    loadTemplatesInbound().catch(() => {});
}

/* The templates account (its own webhook): «إيقاف الإشعارات» and «تتبع» */
async function loadTemplatesInbound() {
    const r = await api('GET', '/api/admin/mazbot/inbound?source=mazbot_templates');
    $id('tplWebhookUrl').value = r.templates_webhook_path ? location.origin + r.templates_webhook_path
        : 'غير مفعّل — أضف MAZBOT_TEMPLATES_WEBHOOK_SECRET (16 حرفاً أو أكثر) في متغيرات البيئة ثم أعد التشغيل';
    $id('tplWebhookHint').textContent = r.templates_webhook_path
        ? (r.templates_signed ? 'الصق الرابط في MazBot (حساب القوالب) ← Setting ← Webhook، بالحدثين message.received و interactive.selected. التوقيع مضبوط ✓'
            : 'الصق الرابط في MazBot (حساب القوالب) ← Setting ← Webhook، ثم ضع سرّ التوقيع في MAZBOT_TEMPLATES_SIGNING_SECRET — بدونه تُرفض الرسائل.')
        : '';
    renderInbound('tplInboundList', r.events, {
        muted: '🔕 أوقف الإشعارات 48 ساعة', track: '📦 طلب التتبع', track_none: '📦 طلب التتبع — لا طلبات بهذا الرقم',
        ignored: 'تم تجاهلها (ليست «تتبع» أو «إيقاف الإشعارات»)', duplicate: 'مكرر (تم تجاهله)', bad_signature: '⛔ توقيع غير صحيح'
    }, { muted: '✓ أُرسل له التأكيد', track: '✓ أُرسلت له روابط طلباته', track_none: '✓ أُرسل له «لم نجد طلبات»' });
}

function copyTplWebhookUrl() {
    const input = $id('tplWebhookUrl');
    input.select();
    navigator.clipboard.writeText(input.value).catch(() => document.execCommand('copy'));
}

function copyChatSnippet() {
    const input = $id('chatSnippet');
    input.select();
    navigator.clipboard.writeText(input.value).catch(() => document.execCommand('copy'));
}

function copyWebhookUrl() {
    const input = $id('mazbotWebhookUrl');
    input.select();
    navigator.clipboard.writeText(input.value).catch(() => document.execCommand('copy'));
}

async function testMazbot(calculator) {
    setStatus('mazbotTestStatus', 'جاري الإرسال...');
    try {
        const r = await api('POST', '/api/admin/mazbot/test?calculator=' + calculator);
        const failed = r.results.filter((x) => !x.ok);
        setStatus('mazbotTestStatus', `تم الإرسال إلى ${r.sent} من ${r.total}` +
            (failed.length ? ' — فشل: ' + failed.map((x) => `${x.mobile} (${x.error})`).join('، ') : ' ✓'), failed.length ? 'err' : 'ok');
    } catch (err) {
        setStatus('mazbotTestStatus', err.message, 'err');
    }
}

/* Sign in to each MazBot account now, and say in plain words what is wrong */
async function checkMazbotAccounts() {
    const box = $id('mazbotAccountsStatus');
    box.textContent = 'جاري الفحص...';
    const why = (r) => {
        if (r.ok) return '✅ يعمل';
        if (r.error === 'missing') return `❌ متغيرات ناقصة: ${(r.missing || []).join('، ')}`;
        if (/http_401|http_403/.test(r.error)) return `❌ رفض MazBot الدخول — مفتاح API أو بريد/كلمة مرور الموظف غير صحيحة (هل أُعيد توليد المفتاح أو تغيّرت كلمة المرور؟). التفاصيل: ${r.error}`;
        if (/http_429/.test(r.error)) return '⏳ محاولات دخول كثيرة — انتظر دقيقة ثم أعد الفحص';
        return `❌ ${r.error}`;
    };
    try {
        const r = await api('GET', '/api/admin/mazbot/check-accounts');
        box.textContent = `الحساب الرئيسي (الرسائل الواردة والردود): ${why(r.main)}\n`
            + `حساب القوالب (الحاسبات والفواتير والتقييم): ${r.templates.same_as_main ? 'نفس الحساب الرئيسي' : why(r.templates)}`;
    } catch (err) {
        box.textContent = err.message;
    }
}

async function sendChat() {
    const input = $id('chatInput');
    const message = input.value.trim();
    if (!message) return;
    input.value = '';
    bubble('user', message);
    $id('chatSend').disabled = true;
    try {
        const r = await api('POST', '/api/admin/agent/chat', { session: chatSession, message });
        bubble('bot', r.reply);
        for (const e of r.events) {
            if (e.type === 'quote_created') {
                const a = document.createElement('a');
                a.href = e.pdf_url; a.target = '_blank'; a.rel = 'noopener';
                a.textContent = `📄 عرض سعر ${e.ref} — ${e.total.toFixed(3)} ر.ع (فتح PDF)`;
                bubble('event', a);
            } else if (e.type === 'human_requested') {
                bubble('event', '🙋 طلب تحويل لموظف: ' + e.summary);
            }
        }
    } catch (err) {
        bubble('event', '⚠️ ' + err.message);
    } finally {
        $id('chatSend').disabled = false;
        input.focus();
    }
}

async function resetChat() {
    await api('POST', '/api/admin/agent/reset', { session: chatSession });
    $id('chatLog').innerHTML = '';
}

/* ------------------- Your address / proxy check ------------------- */

const FORGED_ADDRESS = '203.0.113.99'; // a documentation-only address that no real customer has
const isLocalAddress = (ip) => /^(127\.|::1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fc|fd)/i.test(ip);

/* Two separate steps, each with its own result, so one failing (e.g. a browser that refuses the test
   header) never hides the other */
async function checkMyAddress() {
    const box = $id('addrResult');
    const rows = [];
    const row = (level, title, detail) => rows.push(`<div class="diag-check ${level}"><span class="d-icon">${level === 'ok' ? '✓' : level === 'bad' ? '✕' : '!'}</span>
        <div><div class="d-title">${esc(title)}</div><div class="d-detail">${esc(detail)}</div></div></div>`);
    const show = () => { box.innerHTML = rows.join(''); };
    rows.push('<div class="status-text">جاري الفحص…</div>');
    show();
    rows.length = 0;
    setStatus('addrStatus', '');

    let normal;
    try {
        normal = await api('GET', '/api/admin/me/address');
    } catch (err) {
        row('bad', 'تعذر الفحص', err.message);
        return show();
    }
    row('ok', 'عنوانك كما يراه النظام: ' + normal.ip, `يمر عبر: ${normal.peer}${normal.peer_trusted ? ' (وكيل موثوق)' : ''} — TRUSTED_PROXIES: ${normal.trusted_proxies.join(', ') || 'فارغ'}`);
    show();

    let forged = null;
    let forgedError = null;
    try {
        const res = await fetch('/api/admin/me/address', { headers: { Authorization: 'Bearer ' + storedToken(), 'X-Forwarded-For': FORGED_ADDRESS }, cache: 'no-store' });
        forged = await res.json();
        if (!res.ok) forgedError = forged.error || `HTTP ${res.status}`;
    } catch (err) {
        forgedError = err.message || String(err);
    }

    if (forgedError || !forged || !forged.ip) {
        row('warn', 'لم يكتمل اختبار العنوان المزيّف', `المتصفح أو الشبكة منعت الطلب التجريبي (${forgedError || 'لا رد'}). نتيجة عنوانك أعلاه صحيحة؛ أعد اختبار العنوان المزيّف من متصفح آخر (مثلاً Chrome) إن أردت.`);
    } else if (forged.ip === FORGED_ADDRESS) {
        row('bad', 'خطر: النظام صدّق عنواناً مزيّفاً', 'الوكيل يمرر ما يكتبه الزائر كما هو، فيستطيع أي شخص تجاوز حد محاولات الدخول. احذف TRUSTED_PROXIES من متغيرات البيئة وأعد النشر، وأخبر الدعم الفني.');
    } else if (!normal.peer_trusted) {
        row('warn', 'الوكيل غير موثوق بعد', `النظام لا يعرف عنوان العميل الحقيقي، فيظهر كل الزوار بالعنوان ${normal.ip}. أضف ${normal.peer} إلى TRUSTED_PROXIES إذا تأكدت أنه وكيل الاستضافة.`);
    } else if (isLocalAddress(normal.ip)) {
        row('warn', 'العنوان الظاهر داخلي', `الوكيل موثوق، لكن العنوان الظاهر (${normal.ip}) عنوان داخلي وليس عنوانك على الإنترنت — ربما يوجد وكيل آخر قبله. أرسل صورة هذه النتيجة للدعم الفني.`);
    } else {
        row('ok', 'الإعداد صحيح وآمن ✓', `النظام تجاهل العنوان المزيّف (${FORGED_ADDRESS}) واحتفظ بعنوانك الحقيقي ${forged.ip}. للتأكد النهائي: افتح الصفحة من شبكة أخرى، يجب أن يظهر عنوان مختلف.`);
    }
    show();
    if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ------------------- WhatsApp diagnostics (MazBot) ------------------- */

const fmtWhen = (t) => new Date(String(t).replace(' ', 'T') + 'Z').toLocaleString(APP_LOCALE, { dateStyle: 'medium', timeStyle: 'short' });

async function runDiagnose() {
    setStatus('diagStatus', 'جاري الفحص…');
    try {
        const r = await api('GET', '/api/admin/mazbot/diagnose');
        $id('diagSummary').hidden = false;
        $id('diagSummary').className = 'diag-summary ' + (r.ok ? 'ok' : 'bad');
        $id('diagSummary').textContent = r.summary;
        const icon = { ok: '✓', warn: '!', bad: '✕' };
        $id('diagChecks').innerHTML = r.checks.map((c) => `<div class="diag-check ${esc(c.level)}">
            <span class="d-icon">${icon[c.level] || '•'}</span>
            <div><div class="d-title">${esc(c.title)}</div><div class="d-detail">${esc(c.detail)}</div>
            ${c.fix ? `<div class="d-fix">${esc(c.fix)}</div>` : ''}
            ${c.key === 'switch' && c.level === 'bad' ? '<button class="btn btn-success btn-sm" style="margin-top:6px" onclick="enableWhatsappAgent()">تفعيل الرد الآن</button>' : ''}
            ${c.key === 'webhook' && r.webhook_path ? `<div class="d-detail" dir="ltr" style="margin-top:4px"><code>${esc(location.origin + r.webhook_path)}</code></div>` : ''}</div></div>`).join('');
        const manual = r.pauses.filter((p) => p.kind === 'manual');
        const auto = r.pauses.filter((p) => p.kind !== 'manual');
        const pauseRow = (p) => `<div class="pause-row"><span dir="ltr">+${esc(p.phone)}</span>${p.name ? `<strong>${esc(p.name)}</strong>` : ''}
            <span class="status-text">${p.forever ? 'دائماً' : 'حتى ' + esc(fmtWhen(p.until))}${p.reason ? ' — ' + esc(p.reason) : ''}${p.created_by ? ' — ' + esc(p.created_by) : ''}</span>
            <button class="btn btn-outline btn-sm" onclick="resumeWhatsappAgent('${esc(p.phone)}')">${p.kind === 'manual' ? 'تشغيل الرد الآلي' : 'ليرد المساعد عليه الآن'}</button></div>`;
        $id('diagPauses').innerHTML = (manual.length ? `<p class="sub-heading">⏸ أرقام أوقف الموظفون الرد الآلي عليها</p>${manual.map(pauseRow).join('')}` : '')
            + (auto.length ? `<p class="sub-heading">أرقام متوقف عنها المساعد مؤقتاً (طلبت موظفاً أو ردّ عليها موظف — ${esc(12)} ساعة)</p>${auto.map(pauseRow).join('')}
            ${auto.length > 1 ? '<button class="btn btn-outline btn-sm" onclick="resumeWhatsappAgent()">استئناف الرد على كل الأرقام المتوقفة مؤقتاً</button>' : ''}` : '');
        $id('diagMessages').innerHTML = r.messages.length ? `<p class="sub-heading">آخر رسائل العملاء التي وصلت من MazBot وما حدث لكل منها</p>
            ${r.messages.map((m) => `<div class="diag-msg"><span class="m-when">${esc(fmtWhen(m.at))}</span>
                <span>${m.test ? '<span class="pill">تجربة من اللوحة</span> ' : ''}<strong>${esc(m.name || '')}</strong> <span dir="ltr">${m.phone ? '+' + esc(m.phone) : ''}</span>: ${esc(m.text || '')}
                    ${m.signature === 'verified' ? '<span class="pill st-won">توقيع سليم</span>' : m.signature === 'unchecked' ? '<span class="pill">بلا تحقق</span>' : ''}</span>
                <span></span><span class="m-note ${esc(m.level)}">${esc(m.note)}</span>
                ${(m.mazbot_reply || []).map((x) => `<span></span><span class="status-text" dir="auto">↩︎ رد MazBot على الإرسال: ${x.ok ? 'قُبل' : 'رُفض'} (HTTP ${esc(x.http)}) — الجهة ${esc(x.receiver_id)}${x.message_id ? ' — رقم الرسالة ' + esc(x.message_id) : ''}${x.mazbot_status ? ' — «' + esc(x.mazbot_status) + '»' : ''}${x.error ? ' — ' + esc(x.error) : ''}</span>`).join('')}</div>`).join('')}` : '';
        $id('diagMessages').innerHTML += r.other_events && r.other_events.length ? `<p class="sub-heading">أحداث أخرى من MazBot (حالة التسليم، الأخطاء…)</p>
            ${r.other_events.map((e) => `<div class="diag-msg"><span class="m-when">${esc(fmtWhen(e.at))}</span>
                <span><strong dir="ltr">${esc(e.raw_summary.type)}</strong>${e.raw_summary.status ? ' — ' + esc(e.raw_summary.status) : ''}${e.raw_summary.error ? ' — <span class="m-note bad">' + esc(e.raw_summary.error) + '</span>' : ''}</span>
                <span></span><span class="status-text" dir="ltr" style="word-break:break-all">${esc(e.raw_summary.text)}</span></div>`).join('')}` : '';
        setStatus('diagStatus', 'آخر فحص: ' + new Date().toLocaleTimeString(APP_LOCALE, { hour: '2-digit', minute: '2-digit' }));
    } catch (err) {
        setStatus('diagStatus', err.message, 'err');
    }
}

async function simulateWhatsapp() {
    $id('diagSimResult').innerHTML = '<p class="status-text">جاري التجربة… (قد تستغرق حتى 30 ثانية)</p>';
    try {
        const r = await api('POST', '/api/admin/mazbot/diagnose/simulate', { phone: $id('diagPhone').value, text: $id('diagText').value });
        $id('diagSimResult').innerHTML = `<div class="diag-check ${r.level === 'ok' ? 'ok' : 'bad'}" style="margin-top:8px">
            <span class="d-icon">${r.level === 'ok' ? '✓' : '✕'}</span>
            <div><div class="d-title">${r.level === 'ok' ? 'أُرسل الرد إلى +' + esc(r.phone) + ' — تأكد من وصوله على واتساب' : 'لم يكتمل الرد'}</div>
            <div class="d-detail">${esc(r.note)}</div></div></div>`;
        runDiagnose();
    } catch (err) {
        $id('diagSimResult').innerHTML = `<div class="diag-check bad" style="margin-top:8px"><span class="d-icon">✕</span><div><div class="d-detail">${esc(err.message)}</div></div></div>`;
    }
}

async function stopNumber() {
    const body = { phone: $id('stopPhone').value.trim(), forever: $id('stopMode').value === 'forever', until: $id('stopUntil').value, reason: $id('stopReason').value.trim() };
    try {
        await api('POST', '/api/admin/mazbot/pauses', body);
        setStatus('stopStatus', 'أُوقف الرد الآلي على هذا الرقم ✓', 'ok');
        for (const id of ['stopPhone', 'stopReason', 'stopUntil']) $id(id).value = '';
        runDiagnose();
    } catch (err) {
        setStatus('stopStatus', err.message, 'err');
    }
}

async function resumeWhatsappAgent(phone) {
    try {
        await api('DELETE', '/api/admin/mazbot/pauses' + (phone ? '?phone=' + encodeURIComponent(phone) : ''));
        runDiagnose();
    } catch (err) { alert(err.message); }
}

async function enableWhatsappAgent() {
    try {
        await api('PUT', '/api/admin/mazbot/agent', { enabled: true });
        $id('mazbotAgentEnabled').checked = true;
        runDiagnose();
    } catch (err) { alert(err.message); }
}

/* ------------------------------ Boot ------------------------------ */

const baseSwitchTab = switchTab;
window.switchTab = function (tabId) {
    baseSwitchTab(tabId);
    if (!online) return;
    if (tabId === 'quotes') loadQuotes();
    if (tabId === 'products') renderProducts();
    if (tabId === 'doors') loadDoors();
    if (tabId === 'backup' && ME && ME.role === 'manager') loadBackups().catch((err) => setStatus('backupStatus', err.message, 'err'));
    if (tabId === 'overhead') loadOverhead();
    if (tabId === 'motors') loadMotors();
    if (tabId === 'integrations') { loadInbound().catch(() => {}); runDiagnose(); if (ME && ME.role === 'manager' && typeof loadPanorama === 'function') loadPanorama(); }
    if (tabId === 'agent') loadKnowledge().catch(() => {});
};

/* Red/yellow banner when the server is misconfigured (e.g. DB_FILE missing after re-linking the app) */
async function loadSystemStatus() {
    const s = await api('GET', '/api/admin/system-status');
    const box = $id('systemWarnings');
    box.hidden = !s.warnings.length;
    box.innerHTML = s.warnings.map((w) => `
        <div role="alert" style="margin: 0 0 14px; padding: 14px 18px; border-radius: 10px; line-height: 1.8; font-weight: 700;
            ${w.level === 'danger' ? 'background:#fdecea; color:#a93226; border:2px solid #e74c3c;' : 'background:#fff7e6; color:#8a5a00; border:2px solid #f5b041;'}">
            ${w.level === 'danger' ? '⛔' : '⚠️'} ${esc(w.text)}
        </div>`).join('');
}

async function initAdmin() {
    ME = (await api('GET', '/api/admin/me')).user;
    if (typeof applyAccountLanguage === 'function') applyAccountLanguage(ME);
    if (ME.must_setup_2fa) {
        // Manager accounts: nothing else until two-step sign-in is on (the server refuses the rest)
        $id('meName').textContent = ME.display_name;
        openTwoStep(true);
        return;
    }
    applyPermissions();
    applySettings(await api('GET', '/api/admin/settings'));
    online = true;
    if (ME.role === 'manager') loadSystemStatus().catch(() => {});
    // Load only what this account may see (the server refuses the rest anyway)
    const jobs = [];
    if (canSee('products') || canSee('purchases')) jobs.push(loadProducts());
    if (canSee('purchases')) jobs.push(loadPurchases());
    if (canSee('integrations')) jobs.push(loadMazbotStatus());
    if (ME.role === 'manager') jobs.push(loadHooks());
    if (canSee('agent')) jobs.push(loadAgentStatus());
    await Promise.all(jobs);
    document.dispatchEvent(new Event('admin-ready'));
}

/* Show only the sections of this account; open the first one it may use */
function applyPermissions() {
    const manager = ME.role === 'manager';
    if (!manager) {
        $id('pPurchaseGroup').hidden = !canSee('purchases');
        $id('pProfitGroup').hidden = !canSee('purchases');
    }
    document.querySelectorAll('.sidebar .tab-btn[data-tab]').forEach((b) => {
        const tab = b.dataset.tab;
        // «العهدة»: every account has its own book (the general manager only the managers' view)
        b.hidden = tab === 'wallet' ? false : tab === 'hr' ? !(canSee('hr') || canSee('hr_violations') || canSee('payroll')) : tab === 'suppliers' ? !canSee('purchases') : tab === 'inventory' ? !(canSee('inventory') || (canSee('work_orders') && !(ME && ME.role === 'technician'))) : tab === 'profit' ? !manager : ['users', 'audit', 'backup', 'team', 'offers', 'bonuses'].includes(tab) ? !manager : !canSee(tab);
    });
    document.querySelectorAll('.manager-only').forEach((el) => { el.hidden = !manager; });
    // Where customers and sales alerts go: only managers change them (the server ignores them from staff)
    for (const id of ['companyWhatsapp', 'publicBaseUrl', 'mazbotRecipients']) {
        const el = $id(id);
        el.disabled = !manager;
        el.title = manager ? '' : 'يغيّره المدير فقط';
    }
    document.querySelectorAll('.sidebar .nav-group').forEach((g) => {
        let el = g.nextElementSibling;
        let any = false;
        while (el && !el.classList.contains('nav-group')) { if (!el.hidden) any = true; el = el.nextElementSibling; }
        g.hidden = !any;
    });
    $id('meName').textContent = ME.display_name;
    $id('meRole').textContent = ME.owner ? 'المدير العام' : ME.role === 'manager' ? 'مدير' : ME.role === 'technician' ? 'فني' : ME.role === 'marketer' ? 'مسوق' : 'موظف';
    document.querySelectorAll('.office-only').forEach((el) => { el.hidden = ME.role === 'technician'; });
    $id('mePwd').hidden = Boolean(ME.owner);
    $id('me2fa').hidden = Boolean(ME.owner);
    $id('me2fa').style.color = ME.totp_enabled ? 'var(--success)' : '';
    $id('me2fa').title = ME.totp_enabled ? 'التحقق بخطوتين مفعّل' : 'تفعيل التحقق بخطوتين';
    // A technician / marketer: the working-day bar (sharing their place on shift)
    if (typeof initShift === 'function' && !applyPermissions.shiftReady) { applyPermissions.shiftReady = true; initShift(); }
    const active = document.querySelector('.sidebar .tab-btn.active');
    if (!active || active.hidden) {
        const first = document.querySelector('.sidebar .tab-btn[data-tab]:not([hidden])');
        if (first) switchTab(first.dataset.tab);
    }
}

async function changeMyPassword() {
    const current = await askText('كلمة المرور الحالية:');
    if (current === null) return;
    const next = await askText('كلمة المرور الجديدة (8 أحرف على الأقل):');
    if (next === null) return;
    try {
        await api('POST', '/api/admin/me/password', { current, password: next });
        // The server ended every session of this account (here and on other devices)
        await tell('تم تغيير كلمة المرور ✓\nخرجت من كل الأجهزة — سجّل الدخول من جديد بكلمة المرور الجديدة.');
        try { localStorage.removeItem('adminToken'); } catch { /* ignore */ }
        location.reload();
    } catch (err) {
        alert(err.message);
    }
}

(async function boot() {
    $id('buyDate').value = new Date().toISOString().slice(0, 10);
    resetProductForm();
    renderSlatRows();
    if (location.protocol === 'file:') {
        setStatus('settingsStatus', 'وضع بدون اتصال — شغّل الخادم لحفظ الأسعار في قاعدة البيانات');
        return;
    }
    try {
        await initAdmin();
        setStatus('settingsStatus', 'متصل بقاعدة البيانات ✓', 'ok');
    } catch (err) {
        setStatus('settingsStatus', err.message, 'err');
    }
})();
