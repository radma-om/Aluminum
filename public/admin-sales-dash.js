/* =============================================================
   «المبيعات» on the dashboard (3.92.0), as in Daftra: four tabs —
   الفواتير (daily invoices + paid/unpaid ring), الربح والخسارة (12 months,
   managers), أحدث الفواتير and فواتير متأخرة عن الدفع (with their count).
   Data: GET /api/admin/dashboard/sales (src/sales-dashboard.js).
   Uses api(), $id(), esc(), ME, switchTab() from admin.js and fmt2, niceScale,
   shortDate, longDate, compact, SVG, dashDays from admin-crm.js.
   ============================================================= */

let salesDash = null;
let sdTab = 'invoices';
let sdBasis = 'accrual';

const SD_INV_SERIES = [
    { key: 'returned', label: 'مرتجع', color: '#6a6fe0' },
    { key: 'unpaid', label: 'غير مدفوعة', color: '#e06c6c' },
    { key: 'paid', label: 'مدفوعة', color: '#18a974' },
    { key: 'total', label: 'الإجمالي', color: '#2bb3e0' }
];
const SD_PL = { revenue: { label: 'إجمالي الإيراد', color: '#18a974' }, expenses: { label: 'إجمالي المصروفات', color: '#e06c6c' }, profit: { label: 'إجمالي الربح', color: '#2bb3e0' } };
const SD_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const sdMoney = (n) => fmt2.format(Number(n || 0));
const sdDate = (iso) => { const [y, m, d] = String(iso || '').split('-'); return d ? `${d}/${m}/${y}` : ''; };
const sdMonth = (ym) => { const [y, m] = ym.split('-'); return `${SD_MONTHS[Number(m) - 1]} ${y.slice(2)}`; };
const sdLegend = (items) => items.map((s) => `<span><span class="sw" style="background:${s.color}"></span>${esc(s.label)}</span>`).join('');

async function loadSalesDash() {
    const box = $id('salesDash');
    if (!box || !online || (typeof canSee === 'function' && !canSee('invoices'))) { if (box) box.hidden = true; return; }
    try {
        salesDash = await api('GET', '/api/admin/dashboard/sales?days=' + (typeof dashDays === 'number' ? dashDays : 30));
    } catch { box.hidden = true; return; }
    box.hidden = false;
    // «الربح والخسارة»: managers only (the server sends nothing to the others)
    const plTab = box.querySelector('[data-sd="profit"]');
    plTab.hidden = !salesDash.profit;
    if (!salesDash.profit && sdTab === 'profit') sdTab = 'invoices';
    const c = $id('sdOverdueCount');
    c.hidden = !salesDash.overdue.count;
    c.textContent = salesDash.overdue.count;
    showSalesTab(sdTab);
}

function showSalesTab(tab) {
    sdTab = tab;
    const box = $id('salesDash');
    box.querySelectorAll('[data-sd]').forEach((b) => { b.classList.toggle('on', b.dataset.sd === tab); b.setAttribute('aria-selected', String(b.dataset.sd === tab)); });
    box.querySelectorAll('.sd-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
    if (!salesDash) return;
    if (tab === 'invoices') renderSalesInvoices();
    else if (tab === 'profit') renderSalesProfit();
    else if (tab === 'latest') $id('sdLatest').innerHTML = sdInvoiceList(salesDash.latest, 'لا توجد فواتير بعد');
    else if (tab === 'overdue') $id('sdOverdue').innerHTML = sdInvoiceList(salesDash.overdue.items, 'لا توجد فواتير متأخرة عن الدفع 👍')
        + (salesDash.overdue.count > salesDash.overdue.items.length ? `<div class="sd-more"><button type="button" class="link-btn" onclick="sdOpenOverdue()">عرض كل المتأخرة (${fmt.format(salesDash.overdue.count)})</button></div>` : '');
}

/* «عرض كل المتأخرة»: the invoices list filtered on overdue only, from its first page (Codex #310) */
function sdOpenOverdue() {
    if (typeof invList !== 'undefined') {
        invRestored = true; // the saved filters must not replace this one
        $id('invSearch').value = '';
        $id('invState').value = '';
        $id('invOverdue').checked = true;
    }
    switchTab('invoices');
    if (typeof invList !== 'undefined') invList.refilter();
}

/* ---- الفواتير: one line per series over the period (RTL: the newest day on the left) + the paid/unpaid ring ---- */
function renderSalesInvoices() {
    const inv = salesDash.invoices;
    $id('sdInvTitle').textContent = `الفواتير من ${sdDate(inv.from)} إلى ${sdDate(inv.to)}`;
    $id('sdInvLegend').innerHTML = sdLegend(SD_INV_SERIES);
    const wrap = $id('sdInvChart');
    const data = inv.per_day;
    const W = Math.max(300, wrap.clientWidth || 640);
    const H = 230;
    const m = { top: 12, right: 44, bottom: 26, left: 16 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;
    const { max, ticks } = niceScale(Math.max(0, ...data.map((d) => d.total)));
    const x = (i) => m.left + iw - (data.length > 1 ? (i / (data.length - 1)) * iw : iw / 2);
    const y = (v) => m.top + ih - (v / max) * ih;
    const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 70))));
    const paths = SD_INV_SERIES.map((s) => {
        const pts = data.map((d, i) => `${x(i).toFixed(1)},${y(d[s.key]).toFixed(1)}`);
        const line = 'M' + pts.join(' L');
        return `<path d="${line} L${x(data.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z" fill="${s.color}" opacity="0.16"></path>
            <path d="${line}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"></path>
            ${data.length <= 62 ? data.map((d, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(d[s.key]).toFixed(1)}" r="2.6" fill="${s.color}"></circle>`).join('') : ''}`;
    }).join('');
    wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" tabindex="0" aria-label="${esc($id('sdInvTitle').textContent)} — الإجمالي ${esc(sdMoney(inv.totals.total))} ر.ع">
        ${ticks.map((t) => `<line class="gridline" x1="${m.left}" x2="${m.left + iw}" y1="${y(t)}" y2="${y(t)}"></line>
            <text class="tick" x="${m.left + iw + 6}" y="${y(t) + 4}" text-anchor="start">${esc(compact(t))}</text>`).join('')}
        ${data.map((d, i) => (i % every === 0 || i === data.length - 1 ? `<text class="tick" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(shortDate(d.date))}</text>` : '')).join('')}
        ${paths}
        <line class="crosshair sd-cross" y1="${m.top}" y2="${m.top + ih}" visibility="hidden"></line>
        <rect x="${m.left}" y="${m.top}" width="${iw}" height="${ih}" fill="transparent"></rect>
    </svg><div class="tooltip" hidden></div>`;
    const svg = wrap.querySelector('svg');
    const tip = wrap.querySelector('.tooltip');
    const cross = svg.querySelector('.sd-cross');
    svg.addEventListener('pointermove', (e) => {
        const r = svg.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width) * W;
        const i = Math.max(0, Math.min(data.length - 1, Math.round(((m.left + iw - px) / iw) * (data.length - 1))));
        const d = data[i];
        cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
        const scale = r.width / W;
        tip.hidden = false;
        tip.style.left = x(i) * scale + 'px';
        tip.style.top = y(d.total) * scale + 'px';
        tip.innerHTML = `<div class="t-label">${esc(longDate(d.date))} — ${fmt.format(d.count)} فاتورة</div>`
            + SD_INV_SERIES.slice().reverse().map((s) => `<div class="t-label"><span class="sw" style="background:${s.color}"></span>${esc(s.label)}: <b>${esc(sdMoney(d[s.key]))}</b></div>`).join('');
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
    $id('sdInvDonut').innerHTML = sdDonut(inv.totals);
}

/* The paid / unpaid ring */
function sdDonut(t) {
    const whole = t.paid + t.unpaid;
    if (whole <= 0.0005) return '<div class="empty-chart">لا توجد فواتير في هذه الفترة</div>';
    const R = 84, r0 = 48, C = 90;
    const parts = [{ v: t.paid, pct: t.paid_pct, color: '#18a974', label: 'مدفوعة' }, { v: t.unpaid, pct: t.unpaid_pct, color: '#e06c6c', label: 'غير مدفوعة' }];
    let a = -Math.PI / 2;
    const arcs = parts.filter((p) => p.v > 0.0005).map((p) => {
        const sweep = Math.min((p.v / whole) * Math.PI * 2, Math.PI * 2 - 1e-4);
        const a2 = a + sweep;
        const pt = (rad, ang) => `${(C + rad * Math.cos(ang)).toFixed(2)},${(C + rad * Math.sin(ang)).toFixed(2)}`;
        const big = sweep > Math.PI ? 1 : 0;
        const mid = a + sweep / 2;
        const lab = sweep > 0.35 ? `<text x="${(C + (R + r0) / 2 * Math.cos(mid)).toFixed(1)}" y="${(C + (R + r0) / 2 * Math.sin(mid) + 4).toFixed(1)}" text-anchor="middle" class="sd-donut-pct">${p.pct}%</text>` : '';
        const d = `M${pt(R, a)} A${R},${R} 0 ${big} 1 ${pt(R, a2)} L${pt(r0, a2)} A${r0},${r0} 0 ${big} 0 ${pt(r0, a)} Z`;
        a = a2;
        return `<path d="${d}" fill="${p.color}"><title>${esc(`${p.label}: ${sdMoney(p.v)} ر.ع (${p.pct}%)`)}</title></path>${lab}`;
    }).join('');
    return `<svg viewBox="0 0 180 180" class="sd-donut" role="img" aria-label="${esc(`مدفوعة ${t.paid_pct}% — غير مدفوعة ${t.unpaid_pct}%`)}">${arcs}</svg>
        <div class="sd-legend center">${sdLegend(parts)}</div>
        <div class="sd-donut-figs"><span>مدفوعة <b>${sdMoney(t.paid)}</b></span><span>غير مدفوعة <b>${sdMoney(t.unpaid)}</b></span>
            ${t.returned > 0.0005 ? `<span>مرتجع <b>${sdMoney(t.returned)}</b></span>` : ''}<span>${fmt.format(t.count)} فاتورة — الإجمالي <b>${sdMoney(t.total)}</b></span></div>`;
}

/* ---- الربح والخسارة: revenue and expenses bars per month, the profit as a line ---- */
function renderSalesProfit() {
    const pl = salesDash.profit[sdBasis];
    $id('sdBasis').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.basis === sdBasis));
    $id('sdPlNote').textContent = sdBasis === 'accrual'
        ? 'تقديري — الإيراد: الفواتير قبل الضريبة بعد المرتجعات حسب تاريخ الفاتورة؛ المصروفات: المواد المصروفة للمشاريع والعمولات المعتمدة (الرواتب والمصاريف العامة غير محمّلة بعد)'
        : 'تقديري — الإيراد: الدفعات المستلمة من العملاء بعد المبالغ المستردة؛ المصروفات: المدفوع للموردين، حسب تاريخ الدفع';
    $id('sdPlLegend').innerHTML = sdLegend([SD_PL.expenses, SD_PL.revenue, SD_PL.profit]);
    const wrap = $id('sdPlChart');
    const data = pl.months;
    const W = Math.max(300, wrap.clientWidth || 700);
    const H = 260;
    const m = { top: 14, right: 48, bottom: 28, left: 12 };
    const iw = W - m.left - m.right;
    const ih = H - m.top - m.bottom;
    const hi = Math.max(0, ...data.flatMap((d) => [d.revenue, d.expenses, d.profit]));
    const lo = Math.min(0, ...data.map((d) => d.profit));
    // At least 1 OMR on the axis: niceScale rounds its ticks to 2 decimals, so a tiny maximum gave a zero step (Codex #310)
    const top = niceScale(Math.max(hi, -lo, 1));
    const step = Math.max(top.ticks[1] - top.ticks[0], 0.25);
    const bottom = lo < 0 ? -Math.ceil(-lo / step) * step : 0;
    const ticks = [];
    for (let v = bottom; v <= top.max + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000);
    const y = (v) => m.top + ih - ((v - bottom) / (top.max - bottom)) * ih;
    const band = iw / data.length;
    // RTL: the oldest month on the right
    const cx = (i) => m.left + iw - band * (i + 0.5);
    const bw = Math.max(3, Math.min(22, band * 0.3));
    const bars = data.map((d, i) => [['revenue', cx(i) + 1], ['expenses', cx(i) - bw - 1]].map(([k, bx]) => {
        const v = d[k];
        const y0 = y(Math.max(0, v));
        return `<rect x="${(k === 'revenue' ? bx : bx).toFixed(1)}" y="${y0.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, Math.abs(y(v) - y(0))).toFixed(1)}" fill="${SD_PL[k].color}" rx="2"><title>${esc(`${sdMonth(d.month)} — ${SD_PL[k].label}: ${sdMoney(v)} ر.ع`)}</title></rect>`;
    }).join('')).join('');
    const line = data.map((d, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(d.profit).toFixed(1)}`).join(' ');
    wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="الربح والخسارة — إجمالي الربح ${esc(sdMoney(pl.totals.profit))} ر.ع">
        ${ticks.map((t) => `<line class="${t === 0 ? 'baseline' : 'gridline'}" x1="${m.left}" x2="${m.left + iw}" y1="${y(t)}" y2="${y(t)}"></line>
            <text class="tick" x="${m.left + iw + 6}" y="${y(t) + 4}" text-anchor="start">${esc(compact(t))}</text>`).join('')}
        ${data.map((d, i) => `<text class="tick" x="${cx(i)}" y="${H - 8}" text-anchor="middle">${esc(sdMonth(d.month))}</text>`).join('')}
        ${bars}
        <path d="${line}" fill="none" stroke="${SD_PL.profit.color}" stroke-width="2"></path>
        ${data.map((d, i) => `<circle cx="${cx(i).toFixed(1)}" cy="${y(d.profit).toFixed(1)}" r="3.5" fill="${SD_PL.profit.color}"><title>${esc(`${sdMonth(d.month)} — ${SD_PL.profit.label}: ${sdMoney(d.profit)} ر.ع`)}</title></circle>`).join('')}
    </svg>`;
    const t = pl.totals;
    $id('sdPlTotals').innerHTML = `<details><summary><i class="fas fa-clipboard-list"></i> إجماليات الفترات</summary>
        <table class="mini"><thead><tr><th>الشهر</th><th>الإيراد</th><th>المصروفات</th><th>الربح</th></tr></thead><tbody>
        ${data.slice().reverse().map((d) => `<tr><td>${esc(sdMonth(d.month))}</td><td class="num">${sdMoney(d.revenue)}</td><td class="num">${sdMoney(d.expenses)}</td><td class="num${d.profit < 0 ? ' neg' : ''}">${sdMoney(d.profit)}</td></tr>`).join('')}
        <tr class="sum"><td>المجموع</td><td class="num">${sdMoney(t.revenue)}</td><td class="num">${sdMoney(t.expenses)}</td><td class="num${t.profit < 0 ? ' neg' : ''}">${sdMoney(t.profit)}</td></tr></tbody></table></details>`;
}

/* ---- أحدث الفواتير / المتأخرة: the customer, number and date, who issued it, the amount and its state ---- */
const SD_STATE_ICONS = { paid: 'fa-circle-check', partial: 'fa-hourglass-half', unpaid: 'fa-xmark' };
function sdInvoiceList(list, empty) {
    if (!list.length) return `<div class="empty-chart">${esc(empty)}</div>`;
    return `<div class="table-wrapper"><table class="sd-list"><thead><tr><th>رقم الفاتورة</th><th>أنشئ بواسطة</th><th>المبلغ</th><th></th></tr></thead><tbody>
        ${list.map((i) => `<tr>
            <td><b>${esc(i.customer_name)}</b><div class="muted">#${esc(i.number)} - ${esc(sdDate(i.issue_date))}${i.due_date ? ` <small>(تستحق ${esc(sdDate(i.due_date))})</small>` : ''}</div>${i.customer_city ? `<div class="muted">${esc(i.customer_city)}</div>` : ''}</td>
            <td>${esc(i.created_by || '—')}</td>
            <td><b>${sdMoney(i.total)} ر.ع</b><div><span class="badge st-${esc(i.state)}"><i class="fas ${SD_STATE_ICONS[i.state] || 'fa-circle'}"></i> ${esc(i.state_label)}</span></div>
                ${i.state === 'partial' ? `<small>المبلغ المستحق: ${sdMoney(i.balance)} ر.ع</small>` : ''}</td>
            <td><button type="button" class="btn btn-outline btn-sm" title="فتح الفاتورة" aria-label="فتح الفاتورة" data-inv="${Number(i.id)}"><b aria-hidden="true">•••</b></button></td>
        </tr>`).join('')}</tbody></table></div>`;
}

(function wireSalesDash() {
    const box = $id('salesDash');
    if (!box) return;
    $id('salesDashTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-sd]'); if (b) showSalesTab(b.dataset.sd); });
    $id('sdBasis').addEventListener('click', (e) => { const b = e.target.closest('[data-basis]'); if (b && salesDash && salesDash.profit) { sdBasis = b.dataset.basis; renderSalesProfit(); } });
    box.addEventListener('click', (e) => {
        const b = e.target.closest('[data-inv]');
        if (!b) return;
        switchTab('invoices');
        openInvoice(Number(b.dataset.inv));
    });
    let t = null;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (salesDash && !box.hidden && (sdTab === 'invoices' || sdTab === 'profit')) showSalesTab(sdTab); }, 150); });
})();

// The dashboard opens without switchTab (it is the first tab): load the sales card whenever the dashboard loads
if (typeof loadDashboard === 'function') {
    const loadDashboardBeforeSales = loadDashboard;
    loadDashboard = async function (...args) {
        const r = await loadDashboardBeforeSales(...args);
        loadSalesDash();
        return r;
    };
}
