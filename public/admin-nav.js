/* =============================================================
   The side menu as in Daftra (3.90.0): main sections that fold open, each holding its
   sub-sections (the same tab buttons, permissions and counters as before).
   - The section of the page on screen opens by itself; the others open on a click and are
     remembered on this device.
   - A section none of whose sub-sections this account may open is hidden (admin-ui.css, :has).
   - The page title shows where you are: «المبيعات ‹ الفواتير والمدفوعات».
   - Folded to icons (sb-collapsed): the sections disappear and the sub-sections show as icons.
   ============================================================= */
const NAV_KEY = 'navOpen';
const navOpenSet = () => { try { return new Set(JSON.parse(localStorage.getItem(NAV_KEY) || '[]')); } catch { return new Set(); } };
const navSave = (set) => { try { localStorage.setItem(NAV_KEY, JSON.stringify([...set])); } catch { /* storage blocked */ } };

function navSetOpen(sec, open) {
    if (!sec) return;
    sec.classList.toggle('open', open);
    const head = sec.querySelector('.nav-head');
    if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function navToggle(key) {
    const sec = document.querySelector(`.nav-sec[data-sec="${key}"]`);
    if (!sec) return;
    const open = !sec.classList.contains('open');
    navSetOpen(sec, open);
    const set = navOpenSet();
    if (open) set.add(key); else set.delete(key);
    navSave(set);
}

/* The section of a tab, opened; the page title with its section */
function navShow(tabId) {
    const btn = document.querySelector(`.tab-btn[data-tab="${tabId}"]`);
    if (!btn) return;
    const sec = btn.closest('.nav-sec');
    if (sec) navSetOpen(sec, true);
    const title = $id('pageTitle');
    const label = btn.querySelector('.t-label').textContent;
    if (!sec) { title.textContent = label; return; }
    title.innerHTML = `<span class="crumb">${esc(sec.querySelector('.nav-head .t-label').textContent)}</span><span class="crumb-sep" aria-hidden="true"></span><span>${esc(label)}</span>`;
}

const switchTabBeforeNav = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeNav(tabId);
    navShow(tabId);
};

// At start: the sections opened before, and the one of the page on screen
(function () {
    const set = navOpenSet();
    document.querySelectorAll('.nav-sec').forEach((sec) => navSetOpen(sec, set.has(sec.dataset.sec)));
    const active = document.querySelector('.tab-btn.active');
    if (active) navShow(active.dataset.tab);
})();

/* «أمر عمل جديد» from the menu: the work orders page, then the new order window (the office only) */
function navNewWorkOrder() {
    switchTab('work_orders');
    if (typeof newWorkOrder === 'function') newWorkOrder();
}

/* Quick tiles on the dashboard, as in Daftra: only what this account may open (its tab is shown) */
const NAV_TILES = [
    { tab: 'quotes', label: 'إنشاء عرض سعر', icon: 'fa-plus', cls: 't-blue', run: () => openQuoteBuilder() },
    { tab: 'quotes', label: 'عروض الأسعار', icon: 'fa-file-invoice-dollar', cls: 't-violet' },
    { tab: 'invoices', label: 'الفواتير', icon: 'fa-receipt', cls: 't-teal' },
    { tab: 'customers', label: 'العملاء', icon: 'fa-users', cls: 't-green' },
    { tab: 'work_orders', label: 'أوامر العمل', icon: 'fa-screwdriver-wrench', cls: 't-orange' },
    { tab: 'inventory', label: 'المخزون', icon: 'fa-boxes-stacked', cls: 't-red' }
];
function navTiles() {
    const box = $id('quickTiles');
    if (!box) return;
    const shown = (tab) => { const b = document.querySelector(`.tab-btn[data-tab="${tab}"]`); return b && !b.hidden; };
    const tiles = NAV_TILES.filter((t) => shown(t.tab));
    box.innerHTML = tiles.map((t, i) => `<button type="button" class="quick-tile ${t.cls}" data-i="${NAV_TILES.indexOf(t)}"><i class="fas ${t.icon}"></i><span>${esc(t.label)}</span></button>`).join('');
    box.hidden = !tiles.length;
    box.querySelectorAll('.quick-tile').forEach((b) => b.addEventListener('click', () => { const t = NAV_TILES[Number(b.dataset.i)]; if (t.run) t.run(); else switchTab(t.tab); }));
    // A technician does not open new work orders: the menu's action follows
    const act = document.querySelector('.nav-act[data-for="work_orders"]');
    if (act) act.hidden = typeof ME !== 'undefined' && ME && ME.role === 'technician';
}
const switchTabBeforeTiles = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeTiles(tabId);
    if (tabId === 'dashboard') navTiles();
};
