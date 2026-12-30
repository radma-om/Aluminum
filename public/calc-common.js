/* Shared by the customer calculators (rolling shutter, overhead): company texts,
   status messages and embedding in the company site (iframe via embed.js). */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n).toFixed(3);
// Isolate each part so mixed Arabic/Latin labels ("العماني Napco" — "1.5 ملم") keep their order
const parts = (...list) => list.filter(Boolean).map((p) => `<bdi>${esc(p)}</bdi>`).join(' — ');
const NOTE_ICONS = ['fa-info-circle', 'fa-exclamation-triangle', 'fa-shield-alt', 'fa-check-circle'];

function setStatus(kind, message) {
    const el = $('submitStatus');
    el.className = 'submit-status' + (kind ? ' status-' + kind : '');
    el.innerHTML = message || '';
}

/* Company name, notices, notes and footer from the admin settings */
function renderCompany(conf, title) {
    document.querySelectorAll('[data-bind]').forEach((el) => { el.textContent = conf[el.dataset.bind] || ''; });
    document.title = title + ' | ' + conf.company_name;
    const notice = conf.calculator_notice || '';
    $('topNotice').textContent = notice ? '🏷️' + notice + '🏷️' : '';
    $('bottomNotice').textContent = notice;
    $('notesBox').innerHTML = String(conf.calculator_notes || '').split('\n').filter((l) => l.trim())
        .map((l, i) => `<i class="fas ${NOTE_ICONS[i % NOTE_ICONS.length]}"></i> ${esc(l.trim())}`).join('<br>');
    const site = (conf.company_website || '').trim();
    if (site) {
        const href = /^https?:\/\//.test(site) ? site : 'https://' + site;
        $('siteLink').href = href; $('siteLink').textContent = site.replace(/^https?:\/\//, ''); $('siteLink').hidden = false;
        const a = $('footSite').querySelector('a'); a.href = href; a.textContent = $('siteLink').textContent; $('footSite').hidden = false;
    }
    if (conf.company_phone) {
        const a = $('footPhone').querySelector('a');
        a.href = 'tel:' + conf.company_phone.replace(/[^\d+]/g, '');
        a.textContent = conf.company_phone; $('footPhone').hidden = false;
    }
    if (conf.company_address) { $('footAddress').querySelector('span').textContent = conf.company_address; $('footAddress').hidden = false; }
    $('year').textContent = new Date().getFullYear();
}

/* ---------- Embedding (radma.co iframe via embed.js) ---------- */
const embedded = window.self !== window.top || new URLSearchParams(location.search).has('embed');
const tellParent = (msg) => { if (window.parent !== window) window.parent.postMessage({ source: 'radma-calculator', ...msg }, '*'); };

/* Inside an iframe, ask the host page to scroll; otherwise scroll this page */
function scrollToEl(el) {
    if (embedded) tellParent({ type: 'scroll', top: el === document.body ? 0 : el.getBoundingClientRect().top + window.scrollY - 40 });
    else if (el === document.body) window.scrollTo({ top: 0, behavior: 'smooth' });
    else el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

if (embedded) {
    document.documentElement.classList.add('embedded');
    // Keep the iframe exactly as tall as the calculator, so the host page never shows a scrollbar inside it
    // Measure the content (body), not the document: inside an iframe the document is never shorter than the frame
    const report = () => tellParent({ type: 'height', height: Math.ceil(document.body.getBoundingClientRect().height) });
    new ResizeObserver(report).observe(document.body);
    window.addEventListener('load', report);
}

/* ---- Customer discount (a promotion the company switched on) ---- */

/* «🎉 عرض الشتاء: خصم 10% …» and «🎁 هدية …» under the page title, when they cover this calculator */
function showPromoBanner(conf, kind) {
    const p = conf && conf.promotion;
    const header = document.querySelector('.calc-header');
    if (!p || !header || document.getElementById('promoBanner')) return;
    const mine = (p.applies_to || []).find((a) => a.key === kind);
    const gift = p.gift && p.gift.applies_to.some((a) => a.key === kind) ? p.gift : null;
    const lines = [];
    if (mine && p.percent) lines.push(`🎉 ${p.label}: خصم ${p.percent}%${mine.parts ? ` على ${mine.parts.join(' و')}` : ''}${p.until ? ` حتى ${p.until}` : ''} — يظهر في السعر تلقائياً`);
    if (gift) lines.push(`🎁 هدية مع كل بوابة: ${gift.name} (قيمتها ${Number(gift.price).toFixed(3)} ر.ع)${gift.until ? ` حتى ${gift.until}` : ''}`);
    if (!lines.length) return;
    const div = document.createElement('div');
    div.id = 'promoBanner';
    div.className = 'promo-banner';
    div.textContent = lines.join(' — ');
    header.appendChild(div);
}

/* The price before the discount, the promotion and the gift, for the breakdown (live price or saved quote) */
function promoRows(p) {
    const pr = p.promo || null;
    const d = p.details || {};
    const total = pr ? pr.amount : d.discount_total;
    if (!(total > 0)) return '';
    const gift = pr ? (pr.gift ? pr.gift.amount : 0) : Number(d.gift_amount) || 0;
    const giftName = pr ? (pr.gift ? pr.gift.name : '') : d.gift_name;
    const label = pr ? (pr.percent ? pr.label : '') : d.promo_label;
    const percent = pr ? pr.percent : d.promo_percent;
    const parts = pr ? pr.parts : d.promo_parts;
    const gross = pr ? pr.gross_subtotal : d.gross_subtotal;
    const grossTo = pr ? pr.gross_subtotal_to : d.gross_subtotal_to;
    const totalTo = pr ? pr.amount_to : d.discount_total_to;
    const cut = Math.round((total - gift) * 100) / 100;
    const cutTo = totalTo != null ? Math.round((totalTo - gift) * 100) / 100 : null;
    const span = (a, b) => (b != null && b !== a ? `${money(a)} - ${money(b)}` : money(a));
    const safe = (t) => String(t || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return `<div><span>المجموع قبل الخصم</span><span dir="ltr">${span(gross, grossTo)}</span></div>`
        + (label && cut > 0 ? `<div class="promo-row"><span>🎉 ${safe(label)} — خصم ${percent}%${parts && parts.length ? ` (${safe(parts.join(' و'))})` : ''}</span><span dir="ltr">-${span(cut, cutTo)}</span></div>` : '')
        + (gift > 0 ? `<div class="promo-row"><span>🎁 هدية: ${safe(giftName)} — خصم 100%</span><span dir="ltr">-${money(gift)}</span></div>` : '');
}

/* ---------- Confirming the mobile before the request (when the company asks for it) ----------
   The company sends a 4-digit code to the number on WhatsApp; the customer types it here and the request
   is sent. Remembered in this browser for 30 days for that number. */
const VERIFY_KEY = 'radmaPhoneVerified';
const normPhone = (p) => { let d = String(p || '').replace(/\D/g, '').replace(/^00/, ''); if (d.length === 8) d = '968' + d; return d; };
function savedVerify(phone) {
    try {
        const v = JSON.parse(localStorage.getItem(VERIFY_KEY) || 'null');
        if (v && v.phone === normPhone(phone) && Date.parse(String(v.until).replace(' ', 'T') + 'Z') > Date.now()) return v.token;
    } catch { /* private mode: ask again */ }
    return null;
}
const forgetVerify = () => { try { localStorage.removeItem(VERIFY_KEY); } catch { /* ignore */ } };

function verifyBox() {
    let box = $('verifyBox');
    if (!box) {
        box = document.createElement('div');
        box.id = 'verifyBox';
        box.style.cssText = 'margin:14px 0;padding:16px;border:2px solid #25d366;border-radius:14px;background:#f2fdf6;text-align:center;line-height:1.8';
        $('submitStatus').insertAdjacentElement('afterend', box);
    }
    return box;
}

const postJson = async (url, body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
};

/* Resolves with a confirmed token; rejects when the customer cancels or the code can't be sent */
async function verifyPhone(phone) {
    const send = async () => {
        const r = await postJson('/api/public/verify/start', { phone });
        if (!r.ok) throw new Error(r.data.error || 'تعذر إرسال رمز التحقق');
        return r.data;
    };
    let started = await send();
    return new Promise((resolve, reject) => {
        const box = verifyBox();
        box.hidden = false;
        box.innerHTML = `
            <div style="font-weight:700;font-size:1.1rem;margin-bottom:6px">📱 تأكيد رقم الجوال</div>
            <div>أرسلنا رمز تحقق من 6 أرقام على واتساب إلى <b dir="ltr">+${esc(normPhone(phone))}</b></div>
            <input id="verifyCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" placeholder="••••••"
                   style="display:block;margin:12px auto;width:220px;padding:10px;font-size:1.6rem;letter-spacing:8px;text-align:center;border:2px solid #25d366;border-radius:12px">
            <button type="button" id="verifyOk" style="display:block;margin:0 auto;width:100%;max-width:240px;padding:12px;border:0;border-radius:12px;background:#25d366;color:#fff;font:inherit;font-weight:700;font-size:1.05rem;cursor:pointer">تأكيد وإرسال الطلب</button>
            <div id="verifyState" style="margin-top:10px;font-weight:700;color:#8a5a00"></div>
            <button type="button" id="verifyResend" style="all:unset;display:inline-block;margin-top:8px;padding:4px 8px;color:#1a5276;text-decoration:underline;cursor:pointer;font-size:.95rem">إعادة إرسال الرمز</button>
            <button type="button" id="verifyCancel" style="all:unset;display:inline-block;margin-top:8px;padding:4px 8px;color:#a93226;text-decoration:underline;cursor:pointer;font-size:.95rem">إلغاء</button>`;
        scrollToEl(box);
        const state = (text, ok) => { $('verifyState').style.color = ok ? '#1e8449' : '#a93226'; $('verifyState').textContent = text; };
        const input = $('verifyCode');
        input.focus();
        let busy = false;
        async function confirm() {
            const code = input.value.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '');
            if (busy || code.length !== 6) { if (!busy) state('اكتب الرمز المكوّن من 6 أرقام.'); return; }
            busy = true;
            const r = await postJson('/api/public/verify/confirm', { token: started.token, code }).catch(() => ({ ok: false, data: {} }));
            busy = false;
            if (r.ok && r.data.status === 'verified') {
                try { localStorage.setItem(VERIFY_KEY, JSON.stringify({ phone: r.data.phone, token: started.token, until: r.data.until })); } catch { /* ignore */ }
                state('✅ تم تأكيد رقمك — جاري إرسال الطلب…', true);
                setTimeout(() => { box.hidden = true; }, 1500);
                resolve(started.token);
            } else {
                state('⚠️ ' + (r.data.error || 'تعذر التحقق — حاول مرة أخرى.'));
                input.select();
            }
        }
        $('verifyOk').onclick = confirm;
        input.addEventListener('input', () => { if (input.value.replace(/\D/g, '').length === 6 || /^[٠-٩]{6}$/.test(input.value)) confirm(); });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirm(); });
        $('verifyResend').onclick = async () => {
            try { started = await send(); input.value = ''; state('📩 أرسلنا رمزاً جديداً.', true); } catch (err) { state('⚠️ ' + err.message); }
        };
        $('verifyCancel').onclick = () => { box.hidden = true; reject(new Error('تم إلغاء تأكيد الرقم — لم يُرسل الطلب.')); };
    });
}

/* POST a calculator request; confirms the mobile first when the company asks for it */
async function calcSendQuote(url, body) {
    const post = (b) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    let cfg = { required: false };
    try { cfg = await (await fetch('/api/public/verify/config')).json(); } catch { /* the server checks anyway */ }
    if (!cfg.required) return post(body);
    let token = savedVerify(body.customer_phone);
    if (!token) {
        setStatus('pending', 'أرسلنا رمز تحقق على واتساب — اكتبه بالأسفل لإرسال الطلب ⬇️');
        token = await verifyPhone(body.customer_phone);
        setStatus('pending', 'جاري احتساب السعر وإرسال الطلب...');
    }
    let res = await post({ ...body, verify_token: token });
    if (res.status === 403) {
        const d = await res.clone().json().catch(() => ({}));
        if (d.need_verification) {
            // The confirmation kept in this browser is no longer valid: once more
            forgetVerify();
            setStatus('pending', 'أرسلنا رمز تحقق على واتساب — اكتبه بالأسفل لإرسال الطلب ⬇️');
            token = await verifyPhone(body.customer_phone);
            res = await post({ ...body, verify_token: token });
        }
    }
    return res;
}

/* ---------- The company's greeting (e.g. the National Day), with fireworks ----------
   Switched on and worded by the manager in «العروض والهدايا». Like a news site's National Day greeting:
   the page stays visible behind a dark veil, gold-and-white fireworks with long falling trails burst over the
   top of the screen, and a gold title with a thin gold rule and the text appear in the middle. Shown by itself
   once per visitor per greeting (a new wording is a new greeting), closed by a tap, Escape or after a few
   seconds; a small round flag button in the corner shows it again while the greeting runs. Not inside the
   company site's frame; no fireworks for visitors who asked their device for less motion.
   A «religious» greeting (Isra & Mi'raj, Ramadan, the Eids…) has a crescent instead of the flag and calm,
   slowly twinkling gold stars instead of the fireworks; an «isra» one (Isra & Mi'raj) adds a night scene with the
   Kaaba, the Dome of the Rock and a path of light over the clouds; an «accession» one (the Sultan's accession day,
   11 January) a festive night over an Omani fort with the flag waving on its tower, the Sultan Qaboos Grand Mosque, the Hajar mountains, palms and
   strings of lights, under red, green, white and gold fireworks.
   ?greeting=preview always shows it (and ?greeting=preview&slot=N a scheduled greeting). */
(function greeting() {
    const preview = new URLSearchParams(location.search).get('greeting') === 'preview';
    if (embedded && !preview) return;
    const KEY = 'radmaGreetingSeen';
    const seen = (id) => { try { return localStorage.getItem(KEY) === id; } catch { return false; } };
    const remember = (id) => { try { localStorage.setItem(KEY, id); } catch { /* private mode */ } };
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const religious = (g) => g.style === 'religious' || g.style === 'isra';
    const mark = (g) => religious(g) ? '🌙' : '🇴🇲';

    let fontLoad = null;
    const calligraphy = () => fontLoad || (fontLoad = (async () => {
        if (!window.FontFace || !document.fonts) return;
        try {
            const f = new FontFace('Aref Ruqaa', "url('/fonts/aref-ruqaa-arabic-700.woff2') format('woff2')", { weight: '700', display: 'swap' });
            document.fonts.add(f);
            await f.load();
        } catch { /* the default font then */ }
    })());

    async function start() {
        let g;
        const slot = new URLSearchParams(location.search).get('slot');
        const q = preview ? '?preview=1' + (/^\d{1,2}$/.test(slot || '') ? '&slot=' + slot : '') : '';
        try { g = (await (await fetch('/api/public/greeting' + q)).json()).greeting; } catch { return; }
        if (!g) return;
        badge(g);
        if (!preview && seen(g.id)) return;
        remember(g.id);
        // The calligraphy font of the Isra & Mi'raj scene (waits at most 1.5 s for it)
        if (g.style === 'isra' || g.style === 'accession') await Promise.race([calligraphy(), new Promise((r) => setTimeout(r, 1500))]);
        show(g);
    }

    /* The small round flag button (bottom corner): shows the greeting again */
    function badge(g) {
        if (document.getElementById('greetingBadge')) return;
        const b = document.createElement('button');
        b.id = 'greetingBadge';
        b.type = 'button';
        b.title = g.title;
        b.setAttribute('aria-label', g.title);
        b.textContent = mark(g);
        b.style.cssText = 'all:unset;position:fixed;left:14px;bottom:14px;z-index:9998;width:52px;height:52px;border-radius:50%;display:flex;'
            + 'align-items:center;justify-content:center;font-size:26px;cursor:pointer;background:rgba(17,24,39,.88);'
            + 'box-shadow:0 0 0 3px rgba(232,184,74,.55),0 6px 18px rgba(0,0,0,.3)';
        b.addEventListener('click', () => show(g));
        document.body.appendChild(b);
    }

    function show(g) {
        if (document.getElementById('greetingOverlay')) return;
        const box = document.createElement('div');
        box.id = 'greetingOverlay';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-label', g.title);
        // The page stays visible, dimmed, behind the veil
        box.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;flex-direction:column;'
            + 'background:radial-gradient(ellipse 75% 45% at 50% 52%, rgba(10,14,26,.97), rgba(10,14,26,.9) 70%), rgba(10,14,26,.88);'
            + 'cursor:pointer;opacity:0;transition:opacity .6s;padding:24px';
        const canvas = document.createElement('canvas');
        canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
        const card = document.createElement('div');
        card.style.cssText = 'position:relative;text-align:center;max-width:560px;color:#fff;font-family:inherit;'
            + 'transform:translateY(14px) scale(.96);opacity:0;transition:transform .9s cubic-bezier(.2,.8,.2,1) .25s, opacity .9s .25s';
        card.innerHTML = `
            <div class="g-title" style="font-size:clamp(2.1rem,10vw,3.6rem);font-weight:800;line-height:1.35;
                background:linear-gradient(180deg,#fff6d6 0%,#f0c75e 45%,#c9952e 75%,#f3d27a 100%);-webkit-background-clip:text;background-clip:text;color:transparent;
                filter:drop-shadow(0 2px 10px rgba(232,184,74,.35))"></div>
            <div style="width:68%;height:1px;margin:16px auto;background:linear-gradient(90deg,transparent,#d9b25a,transparent)"></div>
            <div class="g-text" style="font-size:clamp(1.05rem,4.6vw,1.35rem);line-height:1.8;color:#f6f2e6;text-shadow:0 1px 8px rgba(0,0,0,.6)"></div>
            <div class="g-mark" style="margin-top:20px;font-size:2.4rem" aria-hidden="true"></div>
            <button type="button" style="all:unset;margin-top:18px;padding:8px 24px;border:1px solid rgba(217,178,90,.6);border-radius:999px;color:#f6f2e6;font-size:.95rem;cursor:pointer">إغلاق</button>`;
        card.querySelector('.g-title').textContent = g.title;
        card.querySelector('.g-text').textContent = g.text;
        card.querySelector('.g-mark').textContent = mark(g);
        if (g.style === 'isra') {
            // The scene fills the screen; the text sits in the sky above the clouds
            box.style.background = 'linear-gradient(180deg,#0e2433 0%,#143a4a 45%,#2d7b77 100%)';
            box.style.justifyContent = 'flex-start';
            box.style.paddingTop = 'max(24px, calc(7vh + clamp(64px,13vw,110px) + 18px))';
            card.querySelector('.g-mark').remove();
            // «الإسراء والمعراج» in Aref Ruqaa calligraphy (gold), under the greeting's title
            calligraphy();
            const head = card.querySelector('.g-title');
            head.style.fontFamily = "'Aref Ruqaa', serif";
            head.style.fontSize = 'clamp(1.5rem,6.5vw,2.3rem)';
            const big = document.createElement('div');
            big.textContent = 'الإسراء والمعراج';
            big.style.cssText = "font-family:'Aref Ruqaa',serif;font-weight:700;font-size:clamp(2.6rem,13vw,4.8rem);line-height:1.5;margin-top:-6px;"
                + 'background:linear-gradient(180deg,#fff6d6 0%,#f0c75e 45%,#c9952e 75%,#f3d27a 100%);-webkit-background-clip:text;background-clip:text;color:transparent;'
                + 'filter:drop-shadow(0 2px 10px rgba(232,184,74,.45))';
            head.after(big);
            box.append(israScene(), canvas, card);
        } else if (g.style === 'accession') {
            // A festive night over an Omani fort; the text sits in the sky, the fireworks around it
            box.style.background = 'linear-gradient(180deg,#081226 0%,#121c3d 40%,#3b1730 72%,#6e2228 100%)';
            box.style.justifyContent = 'flex-start';
            box.style.paddingTop = 'max(18px, 4vh)';
            card.querySelector('.g-mark').remove();
            calligraphy();
            const head = card.querySelector('.g-title');
            head.style.fontFamily = "'Aref Ruqaa', serif";
            head.style.fontSize = g.image ? 'clamp(1.3rem,5.4vw,2rem)' : 'clamp(1.5rem,6.5vw,2.3rem)';
            const big = document.createElement('div');
            big.style.cssText = `font-family:'Aref Ruqaa',serif;font-weight:700;font-size:${g.image ? 'clamp(1.6rem,7vw,2.8rem)' : 'clamp(1.9rem,8.6vw,3.4rem)'};line-height:1.45;margin-top:-4px;`
                + 'background:linear-gradient(180deg,#fff6d6 0%,#f0c75e 45%,#c9952e 75%,#f3d27a 100%);-webkit-background-clip:text;background-clip:text;color:transparent;'
                + 'filter:drop-shadow(0 2px 10px rgba(232,184,74,.45))';
            big.innerHTML = 'ذكرى تولّي جلالة السلطان<br>مقاليد الحكم';
            const day = document.createElement('div');
            day.textContent = '١١ يناير';
            day.style.cssText = 'display:inline-block;margin-top:4px;padding:2px 16px;border:1px solid rgba(217,178,90,.55);border-radius:999px;color:#f3d27a;font-size:.95rem;letter-spacing:.5px';
            head.after(big, day);
            if (g.image) {
                // The portrait the manager uploaded, unaltered, in its own gold arched frame above the text (never blended into the scene)
                const frame = document.createElement('div');
                frame.className = 'g-portrait';
                frame.style.cssText = 'margin:0 auto 10px;width:max-content;max-width:80vw;padding:5px;border-radius:999px 999px 14px 14px;'
                    + 'background:linear-gradient(180deg,#fff1c2,#d4a43a 45%,#9c6f1c);box-shadow:0 0 0 1px rgba(255,240,200,.5),0 10px 30px rgba(0,0,0,.45),0 0 40px rgba(232,184,74,.25)';
                const img = document.createElement('img');
                img.src = g.image;
                img.alt = '';
                img.style.cssText = 'display:block;height:clamp(120px,22vh,250px);width:auto;max-width:76vw;object-fit:contain;border-radius:999px 999px 10px 10px;background:radial-gradient(ellipse at 50% 38%,#33477f 0%,#16224a 60%,#0d1730 100%)';
                frame.append(img);
                card.prepend(frame);
            }
            if (g.audio) {
                // Browsers play sound only after a tap: the visitor starts it with this button
                const audio = new Audio(g.audio);
                audio.preload = 'none';
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'g-sound';
                // On a phone the shorter label keeps both buttons on one line
                const PLAY = window.matchMedia('(max-width: 480px)').matches ? '🔊 السلام الوطني العماني' : '🔊 تشغيل السلام الوطني العماني';
                btn.textContent = PLAY;
                btn.style.cssText = 'all:unset;display:inline-block;margin:14px 6px 0;padding:8px 18px;border-radius:999px;cursor:pointer;color:#1a1206;font-weight:700;font-size:.95rem;'
                    + 'background:linear-gradient(180deg,#fff1c2,#e2b04a)';
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (audio.paused) { audio.play().catch(() => {}); btn.textContent = '⏸ إيقاف'; } else { audio.pause(); btn.textContent = PLAY; }
                });
                audio.addEventListener('ended', () => { btn.textContent = PLAY; });
                const closeBtn = card.querySelector('button:not(.g-sound)');
                const row = document.createElement('div');
                closeBtn.before(row);
                row.append(btn, closeBtn);
                box.gAudio = audio;
            }
            // On a wide screen the portrait goes in the middle, under the buttons (the owner's choice): the title
            // takes one line, the portrait a little smaller and the fort lower, so the two never overlap
            const wide = Boolean(g.image) && window.matchMedia('(min-width: 900px)').matches;
            let frame = null;
            if (wide) {
                // The portrait stands on its own in the middle of the scene: its foot a little above the ground, its top just
                // under the buttons (sized after the text is laid out), in front of the scene and never part of it
                big.innerHTML = 'ذكرى تولّي جلالة السلطان مقاليد الحكم';
                frame = card.querySelector('.g-portrait');
                frame.style.cssText += ';position:absolute;left:50%;bottom:7vh;margin:0;z-index:3;opacity:0;transform:translate(-50%,24px);transition:opacity 1.4s ease .6s,transform 1.4s cubic-bezier(.2,.8,.2,1) .6s';
                frame.querySelector('img').style.maxWidth = '40vw';
            }
            box.append(accessionScene(wide), canvas, card);
            if (frame) {
                box.insertBefore(frame, card);
                const img = frame.querySelector('img');
                const fit = (rising = 0) => {
                    const row = card.querySelector('.g-sound') ? card.querySelector('.g-sound').parentElement : card.lastElementChild;
                    const top = row.getBoundingClientRect().bottom - rising + 18;
                    const room = window.innerHeight * 0.93 - top - 10;
                    img.style.height = Math.max(180, Math.round(room)) + 'px';
                };
                requestAnimationFrame(() => { fit(14); frame.style.opacity = '1'; frame.style.transform = 'translate(-50%,0)'; });
                setTimeout(() => fit(), 1300);   // after the card has risen into place
                window.addEventListener('resize', () => fit());
            }
        } else box.append(canvas, card);
        document.body.appendChild(box);
        requestAnimationFrame(() => {
            box.style.opacity = '1';
            card.style.opacity = '1';
            card.style.transform = 'none';
        });

        const stop = still ? () => {} : religious(g) ? stars(canvas)
            : fireworks(canvas, g.style === 'accession' ? { palettes: [['#d52b1e', '#ff6b5e', '#ffffff'], ['#2e8b3a', '#5fd16f', '#ffffff'], ['#f5d06b', '#ffe9a8', '#ffffff']], top: 0.06, span: 0.4 } : null);
        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            box.style.opacity = '0';
            if (box.gAudio) box.gAudio.pause();
            setTimeout(() => { stop(); box.remove(); }, 600);
        };
        box.addEventListener('click', close);
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); }, { once: true });
        // The accession scene builds up slowly (14 s); while the anthem plays it stays open
        const later = () => (box.gAudio && !box.gAudio.paused ? setTimeout(later, 3000) : close());
        setTimeout(later, g.style === 'accession' ? 14000 : 10000);
    }

    /* «الإسراء والمعراج»: an original night scene behind the text — a teal night sky with the moon, the Kaaba on one
       side and the Dome of the Rock on the other, a path of light between them, over a desert with palms (the Kaaba's side) and olive groves (Palestine's side), with a few clouds. Pure
       SVG and CSS (no image file), so it loads with the page and stays sharp on any screen. */
    function israScene() {
        const scene = document.createElement('div');
        scene.setAttribute('aria-hidden', 'true');
        scene.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
        // Sparkling four-pointed stars (they grow and fade) and a few birds gliding across the sky with flapping wings
        const sparkles = [[8, 9, 1.2], [22, 4, .8], [31, 16, 1], [70, 5, 1.1], [83, 13, .9], [93, 4, .7], [14, 30, .8], [88, 32, 1],
            [6, 52, .9], [36, 48, .7], [64, 50, .8], [95, 56, .9], [48, 3, .6], [58, 22, .7]]
            .map(([x, y, k], i) => `<svg class="g-spark" viewBox="0 0 20 20" style="left:${x}%;top:${y}%;width:${Math.round(18 * k)}px;animation-delay:-${(i * 0.37) % 2.6}s;animation-duration:${2 + (i % 4) * 0.5}s">
                <path d="M10 0 Q11 9 20 10 Q11 11 10 20 Q9 11 0 10 Q9 9 10 0 Z" fill="${i % 3 ? '#fff6d6' : '#ffffff'}"/></svg>`).join('');
        const birds = [[55, -7, 1.1], [58, -8.5, .9], [57, -10.2, .8], [61, -7.6, .75], [53, -16, 1], [56, -17.6, .8]]
            .map(([y, d, k], i) => `<div class="g-bird" style="top:${y}%;animation-delay:${d}s;animation-duration:${22 + i * 1.3}s"><svg viewBox="0 0 40 16" style="width:${Math.round(34 * k)}px">
                <path class="g-wing" d="M0 6 Q10 -2 20 9 Q30 -2 40 6 Q30 3 20 13 Q10 3 0 6 Z" fill="rgba(240,246,250,.82)" style="animation-delay:-${i * 0.21}s"/></svg></div>`).join('');
        // A desert with palm trees beside the Kaaba, and the olive groves of Palestine around the Dome of the Rock
        const palm = (k, flip) => `<svg viewBox="0 0 64 120" style="width:${k};height:auto${flip ? ';transform:scaleX(-1)' : ''}">
                <path d="M33 120 Q27 84 34 42" stroke="#5e4428" stroke-width="5" fill="none" stroke-linecap="round"/>
                <path d="M33 120 Q27 84 34 42" stroke="#7a5a35" stroke-width="5" fill="none" stroke-dasharray="2 5"/>
                <g fill="#2b5a3a">${[-15, 25, 65, 115, 155, 195].map((a) => `<path d="M34 42 Q18 28 2 38 Q18 35 34 45 Z" transform="rotate(${a} 34 42)"/>`).join('')}</g>
                <g fill="#c08a2e"><circle cx="31" cy="46" r="2.4"/><circle cx="36" cy="47" r="2.4"/></g></svg>`;
        const olive = (k) => `<svg viewBox="0 0 64 100" style="width:${k};height:auto">
                <path d="M31 100 Q25 82 32 68 Q37 60 30 50 M32 70 Q42 62 44 54" stroke="#4d3b29" stroke-width="5" fill="none" stroke-linecap="round"/>
                <g fill="#6c8150"><circle cx="17" cy="44" r="13"/><circle cx="32" cy="33" r="16"/><circle cx="47" cy="43" r="13"/><circle cx="31" cy="49" r="13"/></g>
                <g fill="#97ab78" opacity=".55"><circle cx="26" cy="28" r="6"/><circle cx="44" cy="37" r="5"/><circle cx="14" cy="40" r="4"/></g></svg>`;
        const at = (left, bottom, html, z = 1) => `<div style="position:absolute;left:${left};bottom:${bottom};z-index:${z};line-height:0">${html}</div>`;
        const palms = at('29vw', '9%', palm('clamp(46px,10vw,100px)')) + at('36vw', '12%', palm('clamp(36px,7.5vw,76px)', true))
            + at('22vw', '4%', palm('clamp(30px,6vw,60px)', true), 2);
        const olives = at('56vw', '9%', olive('clamp(40px,8vw,84px)')) + at('63vw', '5%', olive('clamp(48px,9.5vw,96px)'), 2)
            + at('92vw', '5%', olive('clamp(36px,7vw,72px)'), 2) + at('76vw', '3%', olive('clamp(42px,8vw,86px)'), 2);
        // A few soft clouds drifting slowly across the moonlit sky
        const cloud = (top, left, w, o, dur, d) => `<svg class="g-cloud" viewBox="0 0 200 70" style="top:${top};left:${left};width:${w};opacity:${o};animation-duration:${dur}s;animation-delay:-${d}s">
                <path d="M20 60 Q0 60 4 46 Q8 32 28 36 Q30 14 56 16 Q72 0 98 10 Q118 -2 136 16 Q160 10 168 30 Q196 30 196 48 Q196 62 176 60 Z" fill="#e8eef3"/>
                <path d="M20 60 Q60 50 100 56 Q150 50 176 60 Z" fill="#b9c7d3" opacity=".6"/></svg>`;
        const clouds = cloud('20%', '4%', 'clamp(110px,22vw,240px)', .35, 70, 10) + cloud('13%', '64%', 'clamp(90px,17vw,190px)', .28, 90, 40)
            + cloud('47%', '70%', 'clamp(100px,20vw,220px)', .3, 80, 25) + cloud('58%', '-6%', 'clamp(120px,24vw,260px)', .32, 100, 60);
        scene.innerHTML = `
            <style>
                #greetingOverlay .g-spark{position:absolute;height:auto;filter:drop-shadow(0 0 4px rgba(255,240,190,.9));animation:gTwinkle 2.4s ease-in-out infinite}
                #greetingOverlay .g-cloud{position:absolute;height:auto;filter:blur(1.5px);animation:gDrift 80s ease-in-out infinite alternate}
                #greetingOverlay .g-bird{position:absolute;right:-60px;animation:gFly 24s linear infinite}
                #greetingOverlay .g-wing{transform-origin:20px 9px;animation:gFlap .9s ease-in-out infinite}
                @keyframes gTwinkle{0%,100%{opacity:.15;transform:scale(.45) rotate(0)}50%{opacity:1;transform:scale(1) rotate(20deg)}}
                @keyframes gFly{0%{transform:translateX(0) translateY(0)}50%{transform:translateX(calc(-50vw - 30px)) translateY(-14px)}100%{transform:translateX(calc(-100vw - 120px)) translateY(0)}}
                @keyframes gDrift{from{transform:translateX(0)}to{transform:translateX(-14vw)}}
                @keyframes gFlap{0%,100%{transform:scaleY(1)}50%{transform:scaleY(-.55)}}
                @media (prefers-reduced-motion: reduce){#greetingOverlay .g-spark,#greetingOverlay .g-wing,#greetingOverlay .g-cloud{animation:none}#greetingOverlay .g-bird{animation:none;right:auto;left:62%}}
            </style>
            ${sparkles}${clouds}${birds}
            <svg viewBox="0 0 120 120" style="position:absolute;top:5%;left:50%;width:clamp(80px,15vw,130px);height:auto;transform:translateX(-50%) rotate(-25deg);overflow:visible">
                <defs><radialGradient id="gMoonGlow"><stop offset="0" stop-color="rgba(255,244,200,.3)"/><stop offset="1" stop-color="rgba(255,244,200,0)"/></radialGradient></defs>
                <circle cx="60" cy="60" r="60" fill="url(#gMoonGlow)"/>
                <path d="M52.6 18.7 A42 42 0 1 0 100 72.8 A36 36 0 0 1 52.6 18.7 Z" fill="#fff6d8" style="filter:drop-shadow(0 0 8px rgba(255,236,170,.85))"/>
            </svg>
            <svg viewBox="0 0 260 270" style="position:absolute;left:0;bottom:18%;width:clamp(150px,33vw,330px);height:auto">
                <defs>
                    <pattern id="gKiswa" width="16" height="16" patternUnits="userSpaceOnUse">
                        <path d="M0 8 Q4 2 8 8 T16 8" stroke="#1c1c1f" stroke-width="1.4" fill="none"/>
                        <path d="M2 14 h4 M10 3 h4" stroke="#18181b" stroke-width="1.2"/>
                    </pattern>
                    <linearGradient id="gFront" x1="0" x2="1"><stop offset="0" stop-color="#0d0d0f"/><stop offset=".5" stop-color="#050506"/><stop offset="1" stop-color="#101012"/></linearGradient>
                    <linearGradient id="gBelt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3d27a"/><stop offset=".5" stop-color="#d4a43a"/><stop offset="1" stop-color="#a9791f"/></linearGradient>
                </defs>
                <!-- minaret behind -->
                <g fill="#cfd3da" stroke="#e8b84a" stroke-width="1"><path d="M58 2 l3 9 h-6 z"/><path d="M50 13 q8-9 16 0 v6 h-16 z"/><rect x="47" y="19" width="22" height="5"/><rect x="51" y="24" width="14" height="14"/><rect x="47" y="38" width="22" height="5"/><rect x="52" y="43" width="12" height="40"/></g>
                <!-- roof -->
                <polygon points="0,86 70,72 214,84 150,100" fill="#26262a" stroke="#f5f5f5" stroke-width="2.2" stroke-linejoin="round"/>
                <!-- side face -->
                <polygon points="150,100 214,84 214,236 150,252" fill="#151517"/>
                <polygon points="150,100 214,84 214,236 150,252" fill="url(#gKiswa)" opacity=".9"/>
                <!-- front face -->
                <polygon points="0,86 150,100 150,252 0,252" fill="url(#gFront)"/>
                <polygon points="0,86 150,100 150,252 0,252" fill="url(#gKiswa)"/>
                <path d="M30 92 v150 M70 95 v150 M110 99 v150" stroke="#000" stroke-width="5" opacity=".35"/>
                <!-- the gold belt (hizam) with its panels -->
                <polygon points="0,116 150,128 150,150 0,138" fill="url(#gBelt)"/>
                <polygon points="150,128 214,114 214,136 150,150" fill="#b98a2a"/>
                <path d="M0 119 L150 131 M0 135 L150 147 M150 131 L214 117 M150 147 L214 133" stroke="#7a5512" stroke-width=".9"/>
                <g stroke="#6b4a10" stroke-width="1.3" fill="none" stroke-linecap="round">
                    <path d="M6 128 q4-4 8 0 t8 0 M26 129 q3-5 7 0 q4-5 8 1 M48 131 q4-4 8 0 t8 0 M70 133 q3-5 7 0 q4-5 8 1 M92 135 q4-4 8 0 t8 0 M114 137 q3-5 7 0 q4-5 8 1 M134 138 q4-4 8 0"/>
                    <path d="M156 138 q3-4 6 -1 t6 -1 M172 134 q3-4 6 -1 t6 -1 M190 130 q3-4 6 -1 t6 -1"/>
                </g>
                <g stroke="#7a5512" stroke-width="1"><path d="M22 120 v20 M44 122 v20 M66 124 v20 M88 126 v20 M110 128 v20 M132 129 v20 M171 125 v20 M192 120 v20"/></g>
                <!-- gold medallions under the belt -->
                <g fill="#d6a83f">${[14, 46, 78, 110, 138].map((x, i) => `<path d="M${x} ${158 + i * 2.6} l5 7 l-5 7 l-5 -7 z"/><circle cx="${x}" cy="${173 + i * 2.6}" r="2"/>`).join('')}
                    ${[166, 186, 204].map((x, i) => `<path d="M${x} ${151 - i * 4} l4 6 l-4 6 l-4 -6 z"/>`).join('')}</g>
                <!-- the door and its embroidered curtain -->
                <rect x="104" y="170" width="30" height="48" rx="2" fill="#c99a33" stroke="#f3d27a" stroke-width="1.5"/>
                <path d="M107 174 h24 v40 h-24 z M119 174 v40 M107 188 h24 M107 202 h24" stroke="#8a6416" stroke-width="1" fill="none"/>
                <g fill="#f3d27a"><circle cx="113" cy="181" r="2"/><circle cx="125" cy="181" r="2"/><circle cx="113" cy="195" r="2"/><circle cx="125" cy="195" r="2"/></g>
                <!-- the stone base (shadharwan) -->
                <polygon points="0,236 150,244 150,262 0,262" fill="#8b6a4a"/>
                <polygon points="150,244 214,232 214,250 150,262" fill="#6f5338"/>
                <path d="M0 244 L150 251 M0 253 L150 258 M150 251 L214 240 M150 258 L214 246 M20 237 v25 M50 239 v23 M80 240 v22 M110 242 v20 M140 243 v19 M172 241 v18 M196 237 v18" stroke="#5a412a" stroke-width="1"/>
                <!-- the white cloth, raised and draped above the base -->
                <path d="M0 214 C10 236 24 238 34 224 C42 238 58 240 68 226 C76 240 92 242 102 228 C104 230 104 234 104 240 L134 240 C136 236 138 232 140 230 C144 240 148 244 150 244 L150 252 L0 244 Z" fill="#f4f4f2"/>
                <path d="M150 244 C158 240 164 236 170 228 C176 236 184 236 192 226 C198 232 206 232 214 222 L214 232 L150 252 Z" fill="#dcdcd8"/>
                <path d="M10 226 q8 10 14 4 M44 228 q8 10 14 4 M78 230 q8 10 14 4 M160 236 q6 -2 8 -6 M184 232 q6 -2 8 -6" stroke="#b9bcc0" stroke-width="1" fill="none"/>
                <path d="M0 214 C10 236 24 238 34 224 C42 238 58 240 68 226 C76 240 92 242 102 228" stroke="#d6a83f" stroke-width="1.2" fill="none" opacity=".7"/>
                <!-- white edges, like the picture -->
                <path d="M0 86 L150 100 L150 252 M150 100 L214 84" stroke="#f5f5f5" stroke-width="2.2" fill="none" stroke-linejoin="round"/>
            </svg>
            <svg viewBox="0 0 320 270" style="position:absolute;right:0;bottom:18%;width:clamp(160px,36vw,360px);height:auto">
                <defs>
                    <radialGradient id="gDome" cx=".38" cy=".3" r=".8"><stop offset="0" stop-color="#fff1b0"/><stop offset=".35" stop-color="#f7c843"/><stop offset=".75" stop-color="#d99a1c"/><stop offset="1" stop-color="#a86f0c"/></radialGradient>
                    <pattern id="gTiles" width="12" height="12" patternUnits="userSpaceOnUse">
                        <rect width="12" height="12" fill="#2f6fb5"/><path d="M6 0 L12 6 L6 12 L0 6 Z" fill="#3f86cf"/><path d="M6 3 L9 6 L6 9 L3 6 Z" fill="#9fd0ef"/>
                    </pattern>
                    <pattern id="gTilesSide" width="12" height="12" patternUnits="userSpaceOnUse">
                        <rect width="12" height="12" fill="#255b96"/><path d="M6 0 L12 6 L6 12 L0 6 Z" fill="#2f6fb5"/><path d="M6 3 L9 6 L6 9 L3 6 Z" fill="#7fb6dc"/>
                    </pattern>
                </defs>
                <!-- finial: rod, balls and crescent -->
                <path d="M176 6 v30" stroke="#e8b84a" stroke-width="2.2"/>
                <circle cx="176" cy="30" r="3.2" fill="#f2b52c"/><circle cx="176" cy="22" r="2.4" fill="#f2b52c"/>
                <path d="M183 8 a8 8 0 1 1 -12 -5 a6.2 6.2 0 1 0 12 5 z" fill="#f2b52c"/>
                <!-- the golden dome with its ribs -->
                <path d="M118 96 C118 48 150 34 176 34 C202 34 234 48 234 96 Z" fill="url(#gDome)" stroke="#fff3c4" stroke-width="1.5"/>
                <path d="M138 96 C136 66 150 44 176 36 M158 96 C156 66 164 44 176 36 M194 96 C196 66 188 44 176 36 M214 96 C216 66 202 44 176 36" stroke="#b27812" stroke-width="1" fill="none" opacity=".5"/>
                <rect x="114" y="94" width="124" height="6" rx="2" fill="#c9891a"/>
                <!-- the drum: an inscription band and tiled windows -->
                <rect x="112" y="100" width="128" height="10" fill="#1d3f78"/>
                <path d="M116 105 q3-3 6 0 t6 0 M132 105 q3-3 6 0 t6 0 M148 105 q3-3 6 0 t6 0 M164 105 q3-3 6 0 t6 0 M180 105 q3-3 6 0 t6 0 M196 105 q3-3 6 0 t6 0 M212 105 q3-3 6 0 t6 0 M226 105 q3-3 6 0" stroke="#f0f4fa" stroke-width="1.1" fill="none"/>
                <rect x="112" y="110" width="128" height="36" fill="url(#gTiles)" stroke="#fff" stroke-width="1"/>
                <g>${[122, 146, 170, 194, 218].map((x) => `<rect x="${x}" y="115" width="14" height="26" rx="7" fill="#f8f3e2" stroke="#e8b84a" stroke-width="1"/><path d="M${x + 7} 119 l5 9 l-5 9 l-5 -9 z" fill="#2a8ca0"/><path d="M${x + 7} 124 l2.4 4 l-2.4 4 l-2.4 -4 z" fill="#f2c14e"/>`).join('')}</g>
                <!-- the parapet over the octagon -->
                <polygon points="22,146 300,146 314,156 8,156" fill="#dfe7ef" stroke="#fff" stroke-width="1.2"/>
                <!-- the octagon: two side faces and the front face -->
                <polygon points="8,156 70,156 70,262 8,252" fill="url(#gTilesSide)"/>
                <polygon points="252,156 314,156 314,252 252,262" fill="url(#gTilesSide)"/>
                <rect x="70" y="156" width="182" height="106" fill="url(#gTiles)"/>
                <!-- the inscription band on the octagon -->
                <polygon points="8,156 314,156 314,166 8,166" fill="#163a70"/>
                <path d="M14 161 q4-4 8 0 t8 0 M36 161 q4-4 8 0 t8 0 M58 161 q4-4 8 0 t8 0 M80 161 q4-4 8 0 t8 0 M102 161 q4-4 8 0 t8 0 M124 161 q4-4 8 0 t8 0 M146 161 q4-4 8 0 t8 0 M168 161 q4-4 8 0 t8 0 M190 161 q4-4 8 0 t8 0 M212 161 q4-4 8 0 t8 0 M234 161 q4-4 8 0 t8 0 M256 161 q4-4 8 0 t8 0 M278 161 q4-4 8 0 t8 0 M298 161 q4-4 8 0" stroke="#f0f4fa" stroke-width="1.1" fill="none"/>
                <!-- arched windows with grilles -->
                <g>${[82, 106, 130, 176, 200, 224].map((x) => `<path d="M${x} 206 v-24 a9 9 0 0 1 18 0 v24 z" fill="#f6f1df" stroke="#e8b84a" stroke-width="1.2"/><path d="M${x + 9} 176 v30 M${x} 190 h18 M${x} 198 h18" stroke="#2a8ca0" stroke-width="1"/>`).join('')}
                    ${[20, 44, 264, 288].map((x) => `<path d="M${x} 206 v-22 a7 7 0 0 1 14 0 v22 z" fill="#e8e2cf" stroke="#d4a43a" stroke-width="1"/><path d="M${x + 7} 180 v26" stroke="#2a8ca0" stroke-width="1"/>`).join('')}</g>
                <!-- the entrance porch -->
                <rect x="150" y="190" width="22" height="72" fill="#f8f5ec" stroke="#d4a43a" stroke-width="1"/>
                <path d="M152 262 v-50 a9 9 0 0 1 18 0 v50 z" fill="#2b4f7a"/><path d="M146 190 h30 l-4 -8 h-22 z" fill="#d4a43a"/>
                <!-- the marble lower part -->
                <polygon points="8,222 70,224 70,262 8,252" fill="#eef2f6" opacity=".92"/>
                <polygon points="252,224 314,222 314,252 252,262" fill="#eef2f6" opacity=".92"/>
                <path d="M70 224 h80 M172 224 h80" stroke="#c9d3de" stroke-width="1"/>
                <rect x="70" y="224" width="80" height="38" fill="#f3f6f9"/><rect x="172" y="224" width="80" height="38" fill="#f3f6f9"/>
                <g fill="#d9e1ea">${[78, 100, 122, 180, 202, 224].map((x) => `<path d="M${x} 258 v-20 a8 8 0 0 1 16 0 v20 z"/>`).join('')}</g>
                <path d="M70 156 V262 M252 156 V262" stroke="#fff" stroke-width="1.5"/>
            </svg>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%">
                <path d="M17 66 Q58 67 86 58" stroke="#fff" stroke-width="16" fill="none" opacity=".16" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
                <path d="M17 66 Q58 67 86 58" stroke="#fffdf2" stroke-width="4" fill="none" opacity=".9" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
            </svg>
            <svg viewBox="0 0 1000 260" preserveAspectRatio="none" style="position:absolute;left:0;right:0;bottom:0;width:100%;height:24%">
                <defs>
                    <linearGradient id="gLandBack" x1="0" x2="1"><stop offset="0" stop-color="#b48a55"/><stop offset=".42" stop-color="#a27a47"/><stop offset=".6" stop-color="#617a44"/><stop offset="1" stop-color="#4f6838"/></linearGradient>
                    <linearGradient id="gLandFront" x1="0" x2="1"><stop offset="0" stop-color="#8e683a"/><stop offset=".44" stop-color="#7d5b31"/><stop offset=".6" stop-color="#46602f"/><stop offset="1" stop-color="#3a5228"/></linearGradient>
                </defs>
                <path d="M0 70 Q120 20 260 62 Q380 98 500 66 Q620 30 760 58 Q880 82 1000 48 V260 H0 Z" fill="url(#gLandBack)"/>
                <path d="M0 150 Q160 92 330 140 Q460 176 560 140 Q700 96 840 128 Q930 148 1000 120 V260 H0 Z" fill="url(#gLandFront)"/>
                <path d="M40 200 Q200 170 380 205 M600 210 Q760 180 960 200" stroke="rgba(255,240,210,.12)" stroke-width="3" fill="none"/>
            </svg>
            ${palms}${olives}`;
        return scene;
    }

    /* «يوم تولّي السلطان مقاليد الحكم»: an original festive night — an Omani fort (a great round tower and crenellated
       walls with its wooden door and lit windows) with the flag of Oman waving on its tower, the Hajar mountains behind,
       palms on both sides and strings of red, green and white lights that twinkle. Pure SVG and CSS, like the Isra scene. */
    function accessionScene(compact) {
        const scene = document.createElement('div');
        scene.setAttribute('aria-hidden', 'true');
        scene.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
        const sparkles = [[6, 8, 1], [18, 3, .7], [88, 6, .9], [95, 18, .7], [4, 30, .7], [93, 36, .8], [12, 47, .6], [84, 50, .7]]
            .map(([x, y, k], i) => `<svg class="g-spark" viewBox="0 0 20 20" style="left:${x}%;top:${y}%;width:${Math.round(16 * k)}px;animation-delay:-${(i * 0.41) % 2.6}s;animation-duration:${2 + (i % 3) * 0.6}s">
                <path d="M10 0 Q11 9 20 10 Q11 11 10 20 Q9 11 0 10 Q9 9 10 0 Z" fill="#fff6d6"/></svg>`).join('');
        const palm = (w, flip) => `<svg viewBox="0 0 64 120" style="width:${w};height:auto${flip ? ';transform:scaleX(-1)' : ''}">
                <path d="M33 120 Q27 84 34 42" stroke="#24170f" stroke-width="5" fill="none" stroke-linecap="round"/>
                <g fill="#0f2418">${[-15, 25, 65, 115, 155, 195].map((a) => `<path d="M34 42 Q18 28 2 38 Q18 35 34 45 Z" transform="rotate(${a} 34 42)"/>`).join('')}</g>
                <g fill="#8a5a1e"><circle cx="31" cy="46" r="2.4"/><circle cx="36" cy="47" r="2.4"/></g></svg>`;
        const at = (left, bottom, html, z = 3) => `<div style="position:absolute;left:${left};bottom:${bottom};z-index:${z};line-height:0">${html}</div>`;
        const fortW = compact ? 'clamp(300px,min(34vw,62vh),640px)' : 'clamp(260px,min(50vw,58vh),520px)';
        const fortAt = compact ? 'right:2vw' : `left:50%;margin-left:calc(${fortW} / -2)`;
        // The palms stand in the gaps (on a computer with the portrait: between the mosque, the portrait and the fort)
        const palms = compact
            ? at('33vw', '3%', palm('clamp(40px,5vw,90px)')) + at('36vw', '2%', palm('clamp(30px,3.6vw,64px)', true))
                + at('61vw', '2%', palm('clamp(36px,4.4vw,80px)', true))
            : at('1vw', '2%', palm('clamp(40px,8vw,90px)')) + at('21vw', '1%', palm('clamp(32px,6vw,66px)', true))
                + at('88vw', '2%', palm('clamp(40px,8vw,90px)', true)) + at('72vw', '1%', palm('clamp(30px,5.5vw,62px)'));
        // A famous landmark of Oman, an original drawing, fading in from the side: the Sultan Qaboos Grand Mosque (left)
        // On a computer with the portrait (the owner's layout): the portrait in the middle, the mosque bigger on the
        // left and the fort bigger on the right, all on the same ground
        const mosqueW = compact ? 'clamp(260px,min(30vw,52vh),560px)' : 'clamp(130px,27vw,300px)';
        const mosque = `<svg viewBox="0 0 300 220" style="width:${mosqueW};height:auto">
                <defs><linearGradient id="aStone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4ecdb"/><stop offset="1" stop-color="#cbbd9f"/></linearGradient>
                    <radialGradient id="aMDome" cx=".4" cy=".3" r=".8"><stop offset="0" stop-color="#fff7df"/><stop offset=".6" stop-color="#e6d8b8"/><stop offset="1" stop-color="#b9a57c"/></radialGradient></defs>
                <!-- the main minaret -->
                <g fill="url(#aStone)"><rect x="40" y="40" width="16" height="170"/><rect x="36" y="70" width="24" height="6"/><rect x="36" y="120" width="24" height="6"/><path d="M38 40 q10 -22 20 0 z"/></g>
                <path d="M48 8 v12" stroke="#e8b84a" stroke-width="2"/><circle cx="48" cy="20" r="3" fill="#e8b84a"/>
                <!-- the small minarets -->
                <g fill="url(#aStone)">${[248, 280].map((x) => `<rect x="${x - 6}" y="110" width="12" height="100"/><path d="M${x - 7} 110 q7 -16 14 0 z"/><rect x="${x - 8}" y="140" width="16" height="4"/>`).join('')}</g>
                <!-- the great dome on its drum, with a gold crescent finial -->
                <rect x="104" y="112" width="110" height="26" fill="url(#aStone)"/>
                <g fill="#7a6a50" opacity=".5">${[112, 128, 144, 160, 176, 192].map((x) => `<path d="M${x} 134 v-12 a4 4 0 0 1 8 0 v12 z"/>`).join('')}</g>
                <path d="M100 114 C100 60 132 42 159 42 C186 42 218 60 218 114 Z" fill="url(#aMDome)"/>
                <path d="M120 114 C118 76 138 52 159 44 M198 114 C200 76 180 52 159 44 M159 44 V114" stroke="#a89470" stroke-width="1" fill="none" opacity=".5"/>
                <path d="M159 20 v22" stroke="#e8b84a" stroke-width="2"/><circle cx="159" cy="34" r="3" fill="#e8b84a"/><path d="M165 16 a6 6 0 1 1 -9 -4 a4.6 4.6 0 1 0 9 4 z" fill="#e8b84a"/>
                <!-- the prayer hall and its arcade, lit from inside -->
                <rect x="70" y="138" width="200" height="72" fill="url(#aStone)"/>
                <g fill="#ffd27a" class="g-glow">${[82, 106, 130, 154, 178, 202, 226, 250].map((x) => `<path d="M${x} 204 v-34 a8 8 0 0 1 16 0 v34 z"/>`).join('')}</g>
                <path d="M66 138 h208" stroke="#e8b84a" stroke-width="2"/>
            </svg>`;
        // Strings of lights: little bulbs hanging in an arc, red, green and white in turn
        const COLORS = ['#ff4d3d', '#46d160', '#ffffff', '#ffd76a'];
        const lights = (x1, y1, x2, y2, sag, n) => Array.from({ length: n }, (_, i) => {
            const t = (i + 0.5) / n;
            const x = x1 + (x2 - x1) * t;
            const y = y1 + (y2 - y1) * t + sag * 4 * t * (1 - t);
            return `<circle class="g-bulb" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="${COLORS[i % COLORS.length]}" style="animation-delay:-${((i * 0.29) % 1.8).toFixed(2)}s"/>`;
        }).join('');
        const wire = (x1, y1, x2, y2, sag) => `<path d="M${x1} ${y1} Q${(x1 + x2) / 2} ${(y1 + y2) / 2 + sag * 2} ${x2} ${y2}" stroke="rgba(255,240,200,.35)" stroke-width="1.2" fill="none"/>`;
        // Omani merlons: the small pointed crenellations along a wall top
        const merlons = (x1, x2, y, w = 12) => Array.from({ length: Math.floor((x2 - x1) / w) }, (_, i) => {
            const x = x1 + i * w;
            return `<path d="M${x + 1} ${y} v-6 l${w / 2 - 1} -6 l${w / 2 - 1} 6 v6 z"/>`;
        }).join('');
        scene.innerHTML = `
            <style>
                #greetingOverlay .g-spark{position:absolute;height:auto;filter:drop-shadow(0 0 4px rgba(255,240,190,.9));animation:gTwinkle 2.4s ease-in-out infinite}
                #greetingOverlay .g-bulb{animation:gBulb 1.8s ease-in-out infinite;filter:drop-shadow(0 0 3px currentColor)}
                #greetingOverlay .g-glow{animation:gGlow 3s ease-in-out infinite alternate}
                #greetingOverlay .g-in{opacity:0;animation:gIn 1.8s cubic-bezier(.2,.8,.2,1) forwards}
                #greetingOverlay .g-from-l{--gx:-60px}#greetingOverlay .g-from-r{--gx:60px}#greetingOverlay .g-from-b{--gx:0px;--gy:40px}
                @keyframes gIn{from{opacity:0;transform:translate(var(--gx,0),var(--gy,0))}to{opacity:1;transform:none}}
                @keyframes gTwinkle{0%,100%{opacity:.15;transform:scale(.45) rotate(0)}50%{opacity:1;transform:scale(1) rotate(20deg)}}
                @keyframes gBulb{0%,100%{opacity:.35}50%{opacity:1}}
                @keyframes gGlow{from{opacity:.55}to{opacity:1}}
                @media (prefers-reduced-motion: reduce){#greetingOverlay .g-spark,#greetingOverlay .g-bulb,#greetingOverlay .g-glow,#greetingOverlay .g-in{animation:none;opacity:1}}
            </style>
            ${sparkles}
            <svg viewBox="0 0 1000 300" preserveAspectRatio="none" style="position:absolute;left:0;right:0;bottom:0;width:100%;height:38%">
                <defs>
                    <linearGradient id="aMtnBack" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3a2340"/><stop offset="1" stop-color="#24162c"/></linearGradient>
                    <linearGradient id="aMtnFront" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a1a2c"/><stop offset="1" stop-color="#170e1b"/></linearGradient>
                    <linearGradient id="aGround" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a3a28"/><stop offset="1" stop-color="#2c1b12"/></linearGradient>
                </defs>
                <!-- the Hajar mountains, two ridges -->
                <path d="M0 120 L70 70 L120 100 L190 40 L260 95 L330 60 L400 110 L470 55 L540 100 L620 45 L700 105 L770 65 L850 110 L920 50 L1000 90 V300 H0 Z" fill="url(#aMtnBack)" opacity=".9"/>
                <path d="M0 170 L90 120 L160 155 L250 105 L340 160 L430 125 L520 165 L610 115 L700 160 L800 120 L880 165 L1000 125 V300 H0 Z" fill="url(#aMtnFront)"/>
                <!-- the ground -->
                <path d="M0 238 Q250 222 500 232 Q760 242 1000 226 V300 H0 Z" fill="url(#aGround)"/>
            </svg>
            <div class="g-in g-from-l" style="position:absolute;left:${compact ? '2vw' : '0'};bottom:${compact ? '6%' : '9%'};z-index:1;line-height:0;animation-delay:1.2s">${mosque}</div>
            <div class="g-in g-from-b" style="position:absolute;${fortAt};bottom:4%;width:${fortW};z-index:2;line-height:0;animation-delay:.2s">
            <svg viewBox="0 0 460 300" style="width:100%;height:auto;overflow:visible">
                <defs>
                    <linearGradient id="aWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9a86a"/><stop offset="1" stop-color="#a8743f"/></linearGradient>
                    <linearGradient id="aWallShade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b8864f"/><stop offset="1" stop-color="#875a2e"/></linearGradient>
                    <linearGradient id="aTower" x1="0" x2="1"><stop offset="0" stop-color="#9a6a39"/><stop offset=".35" stop-color="#e0b274"/><stop offset=".7" stop-color="#c8955a"/><stop offset="1" stop-color="#8a5c30"/></linearGradient>
                    <radialGradient id="aFlood"><stop offset="0" stop-color="rgba(255,190,90,.32)"/><stop offset="1" stop-color="rgba(255,190,90,0)"/></radialGradient>
                    <radialGradient id="aLamp"><stop offset="0" stop-color="#fff1b8"/><stop offset=".5" stop-color="#ffc44d"/><stop offset="1" stop-color="rgba(255,170,40,0)"/></radialGradient>
                </defs>
                <!-- warm floodlight behind the fort -->
                <ellipse class="g-glow" cx="230" cy="190" rx="260" ry="120" fill="url(#aFlood)"/>
                <!-- the flag of Oman on the tower: a red band at the hoist (with a small emblem), white over red over green, waving -->
                <path d="M300 2 V92" stroke="#e8e2d0" stroke-width="2.6"/>
                <circle cx="300" cy="2" r="3" fill="#f2c14e"/>
                <g>
                    <path fill="#d52b1e" d="M301 6 h18 v44 h-18 z"/>
                    <path fill="#ffffff" d="M319 6 Q340 0 360 6 T400 6 V20 Q380 14 360 20 T319 20 Z">
                        <animate attributeName="d" dur="2.4s" repeatCount="indefinite" values="M319 6 Q340 0 360 6 T400 6 V20 Q380 14 360 20 T319 20 Z;M319 6 Q340 12 360 6 T400 6 V20 Q380 26 360 20 T319 20 Z;M319 6 Q340 0 360 6 T400 6 V20 Q380 14 360 20 T319 20 Z"/></path>
                    <path fill="#d52b1e" d="M319 20 Q340 14 360 20 T400 20 V35 Q380 29 360 35 T319 35 Z">
                        <animate attributeName="d" dur="2.4s" repeatCount="indefinite" values="M319 20 Q340 14 360 20 T400 20 V35 Q380 29 360 35 T319 35 Z;M319 20 Q340 26 360 20 T400 20 V35 Q380 41 360 35 T319 35 Z;M319 20 Q340 14 360 20 T400 20 V35 Q380 29 360 35 T319 35 Z"/></path>
                    <path fill="#2e8b3a" d="M319 35 Q340 29 360 35 T400 35 V50 Q380 44 360 50 T319 50 Z">
                        <animate attributeName="d" dur="2.4s" repeatCount="indefinite" values="M319 35 Q340 29 360 35 T400 35 V50 Q380 44 360 50 T319 50 Z;M319 35 Q340 41 360 35 T400 35 V50 Q380 56 360 50 T319 50 Z;M319 35 Q340 29 360 35 T400 35 V50 Q380 44 360 50 T319 50 Z"/></path>
                    <g stroke="#ffffff" stroke-width="1.1" fill="none" stroke-linecap="round"><path d="M304 9 L316 19 M316 9 L304 19"/><path d="M310 10 v9 q0 3 -3 4"/></g>
                </g>
                <!-- the great round tower -->
                <path d="M245 92 h110 v170 h-110 z" fill="url(#aTower)"/>
                <path d="M241 92 h118 v-6 h-118 z" fill="#c8955a"/>
                <g fill="#d9a86a">${merlons(241, 359, 86, 13)}</g>
                <path d="M245 130 h110 M245 200 h110" stroke="#8a5c30" stroke-width="2" opacity=".6"/>
                <g fill="#1d0f08">${[262, 292, 322].map((x) => `<path d="M${x} 118 v-10 a5 5 0 0 1 10 0 v10 z"/>`).join('')}</g>
                <g fill="#ffcf6b" class="g-glow">${[272, 312].map((x) => `<path d="M${x} 170 v-14 a6 6 0 0 1 12 0 v14 z"/>`).join('')}</g>
                <!-- the walls -->
                <path d="M40 150 h205 v112 h-205 z" fill="url(#aWall)"/>
                <path d="M355 160 h75 v102 h-75 z" fill="url(#aWallShade)"/>
                <g fill="#d9a86a">${merlons(40, 245, 150, 12)}</g>
                <g fill="#b8864f">${merlons(355, 430, 160, 12)}</g>
                <!-- the square corner tower on the left -->
                <path d="M14 118 h56 v144 h-56 z" fill="url(#aWallShade)"/>
                <g fill="#b8864f">${merlons(14, 70, 118, 14)}</g>
                <g fill="#ffcf6b" class="g-glow"><path d="M34 160 v-12 a6 6 0 0 1 12 0 v12 z"/></g>
                <!-- lit windows along the wall -->
                <g fill="#ffcf6b" class="g-glow">${[92, 130, 206].map((x) => `<rect x="${x}" y="178" width="10" height="14" rx="2"/>`).join('')}${[378, 404].map((x) => `<rect x="${x}" y="186" width="9" height="13" rx="2"/>`).join('')}</g>
                <!-- the arched gate with its wooden door and studs -->
                <path d="M146 262 v-52 a22 22 0 0 1 44 0 v52 z" fill="#6b3f1d" stroke="#3d2210" stroke-width="3"/>
                <path d="M168 190 v72" stroke="#3d2210" stroke-width="2"/>
                <g fill="#e8b84a">${[214, 226, 238, 250].map((y) => `<circle cx="156" cy="${y}" r="1.6"/><circle cx="180" cy="${y}" r="1.6"/>`).join('')}</g>
                <!-- lamps either side of the gate -->
                <circle class="g-glow" cx="134" cy="206" r="16" fill="url(#aLamp)"/><circle cx="134" cy="206" r="3" fill="#fff1b8"/>
                <circle class="g-glow" cx="202" cy="206" r="16" fill="url(#aLamp)"/><circle cx="202" cy="206" r="3" fill="#fff1b8"/>
                <!-- strings of lights from the tower to the walls -->
                ${wire(245, 100, 40, 152, 18)}${lights(245, 100, 40, 152, 18, 16)}
                ${wire(355, 100, 430, 162, 12)}${lights(355, 100, 430, 162, 12, 7)}
                ${wire(14, 120, 245, 140, 26)}${lights(14, 120, 245, 140, 26, 18)}
                <path d="M0 262 h460" stroke="#2c1b12" stroke-width="4"/>
            </svg></div>
            ${palms}`;
        return scene;
    }

    /* Calm gold and white stars that twinkle slowly over the whole screen (no bursts, no falling sparks) —
       for a religious occasion; returns a stop function */
    function stars(canvas) {
        const ctx = canvas.getContext('2d');
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const fit = () => { canvas.width = canvas.clientWidth * dpr; canvas.height = canvas.clientHeight * dpr; };
        fit();
        window.addEventListener('resize', fit);
        const COLORS = ['#f5d06b', '#ffe9a8', '#ffffff', '#f7dd8f'];
        const list = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: (0.6 + Math.random() * 1.6) * dpr,
            phase: Math.random() * Math.PI * 2, speed: 0.01 + Math.random() * 0.02, color: COLORS[Math.floor(Math.random() * COLORS.length)] }));
        let raf;
        const tick = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            for (const s of list) {
                s.phase += s.speed;
                ctx.globalAlpha = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(s.phase));
                ctx.fillStyle = s.color;
                ctx.beginPath();
                ctx.arc(s.x * canvas.width, s.y * canvas.height, s.r, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1;
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', fit); };
    }

    /* Gold and white bursts over the top of the screen; each spark leaves a long trail and falls slowly
       (a «willow» firework), with a few red and green ones; returns a stop function. «look» (the accession day):
       bursts in the flag's red, green and white and in gold, each burst in one palette, a little lower and wider */
    function fireworks(canvas, look) {
        const ctx = canvas.getContext('2d');
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const fit = () => { canvas.width = canvas.clientWidth * dpr; canvas.height = canvas.clientHeight * dpr; };
        fit();
        window.addEventListener('resize', fit);
        const GOLD = ['#f5d06b', '#e8b84a', '#ffe9a8', '#ffffff', '#f7dd8f'];
        const ACCENT = ['#d52b1e', '#2e8b3a'];
        const sparks = [];
        let frame = 0;
        let raf;
        const burst = () => {
            const x = canvas.width * (0.12 + Math.random() * 0.76);
            const y = canvas.height * ((look ? look.top : 0.1) + Math.random() * (look ? look.span : 0.28));
            const palette = look ? look.palettes[Math.floor(Math.random() * look.palettes.length)] : Math.random() < 0.18 ? ACCENT : GOLD;
            const n = 60 + Math.floor(Math.random() * 30);
            const speed = (2.2 + Math.random() * 1.6) * dpr;
            for (let i = 0; i < n; i++) {
                const a = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.12;
                const v = speed * (0.55 + Math.random() * 0.45);
                sparks.push({ x, y, px: x, py: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1,
                    fade: 0.006 + Math.random() * 0.006, color: palette[Math.floor(Math.random() * palette.length)] });
            }
        };
        const tick = () => {
            frame++;
            if ((frame === 8 || frame % 46 === 0) && frame < 60 * 9) burst();
            if (frame % 46 === 23 && frame < 60 * 9 && Math.random() < 0.6) burst();
            // A soft fade leaves the trails behind each spark
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = 'rgba(0,0,0,0.12)';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.globalCompositeOperation = 'lighter';
            ctx.lineCap = 'round';
            for (let i = sparks.length - 1; i >= 0; i--) {
                const p = sparks[i];
                p.px = p.x;
                p.py = p.y;
                p.vx *= 0.975;
                p.vy = p.vy * 0.975 + 0.03 * dpr;   // slow fall: the willow trails
                p.x += p.vx;
                p.y += p.vy;
                p.life -= p.fade;
                if (p.life <= 0) { sparks.splice(i, 1); continue; }
                ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.2));
                ctx.strokeStyle = p.color;
                ctx.lineWidth = 1.5 * dpr;
                ctx.beginPath();
                ctx.moveTo(p.px, p.py);
                ctx.lineTo(p.x, p.y);
                ctx.stroke();
                if (Math.random() < 0.05) {   // a twinkle
                    ctx.fillStyle = '#fff';
                    ctx.fillRect(p.x, p.y, 1.6 * dpr, 1.6 * dpr);
                }
            }
            ctx.globalAlpha = 1;
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', fit); };
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
