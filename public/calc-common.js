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
   Kaaba, the Dome of the Rock and a path of light over the clouds.
   ?greeting=preview always shows it. */
(function greeting() {
    const preview = new URLSearchParams(location.search).get('greeting') === 'preview';
    if (embedded && !preview) return;
    const KEY = 'radmaGreetingSeen';
    const seen = (id) => { try { return localStorage.getItem(KEY) === id; } catch { return false; } };
    const remember = (id) => { try { localStorage.setItem(KEY, id); } catch { /* private mode */ } };
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const religious = (g) => g.style === 'religious' || g.style === 'isra';
    const mark = (g) => religious(g) ? '🌙' : '🇴🇲';

    async function start() {
        let g;
        try { g = (await (await fetch('/api/public/greeting' + (preview ? '?preview=1' : ''))).json()).greeting; } catch { return; }
        if (!g) return;
        badge(g);
        if (!preview && seen(g.id)) return;
        remember(g.id);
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
            box.append(israScene(), canvas, card);
        } else box.append(canvas, card);
        document.body.appendChild(box);
        requestAnimationFrame(() => {
            box.style.opacity = '1';
            card.style.opacity = '1';
            card.style.transform = 'none';
        });

        const stop = still ? () => {} : religious(g) ? stars(canvas) : fireworks(canvas);
        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            box.style.opacity = '0';
            setTimeout(() => { stop(); box.remove(); }, 600);
        };
        box.addEventListener('click', close);
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); }, { once: true });
        setTimeout(close, 10000);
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
            <div style="position:absolute;top:7%;left:50%;width:clamp(64px,13vw,110px);height:clamp(64px,13vw,110px);transform:translateX(-50%);border-radius:50%;
                background:radial-gradient(circle at 42% 40%,#ffffff,#f4f1e4 70%);box-shadow:0 0 0 18px rgba(255,255,255,.08),0 0 0 38px rgba(255,255,255,.05),0 0 60px 20px rgba(255,248,220,.25)"></div>
            <svg viewBox="0 0 200 250" style="position:absolute;left:0;bottom:13%;width:clamp(130px,30vw,300px);height:auto">
                <path d="M54 4 l3 10 h-6 z M46 16 q8-10 16 0 v8 h-16 z M44 26 h20 l-2 8 h-16 z M48 34 h12 v12 l6 4 v8 h-24 v-8 l6-4 z M46 58 h16 v34 h-16 z" fill="#c9ccd3" stroke="#e8b84a" stroke-width="1.2"/>
                <polygon points="0,96 60,84 196,96 136,110" fill="#1f1f22" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>
                <polygon points="136,110 196,96 196,238 136,250" fill="#141416"/>
                <polygon points="0,96 136,110 136,250 0,250" fill="#050506" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>
                <polygon points="0,132 136,142 136,160 0,150" fill="#d6a83f"/>
                <polygon points="136,142 196,130 196,147 136,160" fill="#b88a2c"/>
                <g fill="#050506"><circle cx="22" cy="142" r="3"/><circle cx="58" cy="145" r="3"/><circle cx="94" cy="148" r="3"/><circle cx="122" cy="150" r="3"/></g>
                <path d="M0 200 q12-14 24 0 q12-14 24 0 q12-14 24 0 q12-14 24 0 q12-14 24 0 q8-10 16 0 v50 h-136 z" fill="#f2f2f2"/>
                <path d="M0 214 h136 M0 228 h136 M0 242 h136 M20 200 v50 M56 214 v36 M92 200 v50 M120 214 v36" stroke="#9aa3ad" stroke-width="1"/>
                <rect x="98" y="168" width="22" height="34" rx="2" fill="#d6a83f"/>
            </svg>
            <svg viewBox="0 0 240 200" style="position:absolute;right:0;bottom:15%;width:clamp(140px,32vw,320px);height:auto">
                <defs><linearGradient id="gDome" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffd76a"/><stop offset=".55" stop-color="#f2b52c"/><stop offset="1" stop-color="#c98b14"/></linearGradient></defs>
                <path d="M120 6 v22" stroke="#e8b84a" stroke-width="2"/>
                <path d="M126 8 a7 7 0 1 1 -10 -4 a5.5 5.5 0 1 0 10 4 z" fill="#f2b52c"/>
                <path d="M68 86 a52 56 0 0 1 104 0 z" fill="url(#gDome)" stroke="#fff" stroke-width="2"/>
                <rect x="62" y="86" width="116" height="34" fill="#2a8ca0" stroke="#fff" stroke-width="2"/>
                <g fill="#7cc9a6"><rect x="78" y="94" width="10" height="18" rx="4"/><rect x="152" y="94" width="10" height="18" rx="4"/></g>
                <rect x="112" y="92" width="16" height="22" rx="7" fill="#f2b52c"/>
                <rect x="10" y="120" width="230" height="18" fill="#3e7fc4" stroke="#fff" stroke-width="2"/>
                <rect x="10" y="138" width="230" height="62" fill="#eef3f8" stroke="#fff" stroke-width="2"/>
                <g fill="#f2c14e">${[24, 54, 84, 114, 144, 174, 204].map((x, i) => `<path d="M${x} 196 v-34 a10 10 0 0 1 20 0 v34 z" fill="${i % 2 ? '#7cc9a6' : '#f2c14e'}"/>`).join('')}</g>
            </svg>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%">
                <path d="M14 70 Q50 52 87 64" stroke="#fff" stroke-width="16" fill="none" opacity=".16" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
                <path d="M14 70 Q50 52 87 64" stroke="#fffdf2" stroke-width="4" fill="none" opacity=".9" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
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
       (a «willow» firework), with a few red and green ones; returns a stop function */
    function fireworks(canvas) {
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
            const y = canvas.height * (0.1 + Math.random() * 0.28);
            const palette = Math.random() < 0.18 ? ACCENT : GOLD;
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
