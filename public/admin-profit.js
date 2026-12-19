/* =============================================================
   «الربحية» (3.88.0, ERP phase 6): each project (invoice) — revenue before VAT less credit notes, the materials
   issued at their cost of the day (or the estimated cost before anything is issued), the approved commissions,
   the gross profit and margin — and the ERP summary of the period. Managers only (src/profitability.js).
   ============================================================= */
const pfM = (n) => Number(n || 0).toFixed(3);
const PF_BASIS = { issued: ['المصروف', 'ok'], issued_today_cost: ['المصروف (بعضه بتكلفة اليوم)', 'warn'], estimated: ['تقديري', 'warn'] };
const pfQuery = () => new URLSearchParams({ from: $id('pfFrom').value, to: $id('pfTo').value, q: $id('pfQ').value.trim() });

async function pfLoad() {
    try {
        const r = await api('GET', `/api/admin/profitability?${pfQuery()}`);
        const s = r.summary;
        const t = r.totals;
        const card = (label, value, note = '') => `<div class="pf-card"><small>${label}</small><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;
        $id('pfCards').innerHTML = [
            card('المبيعات قبل الضريبة', pfM(s.sales.net), `${s.sales.count} فاتورة`),
            card('المحصّل', pfM(s.collected)),
            card('على العملاء', pfM(s.owed_by_customers)),
            card('المشتريات المرحّلة', pfM(s.purchases)),
            card('للموردين', pfM(s.owed_to_suppliers)),
            card('المخزون بتكلفة اليوم', pfM(s.stock.value), s.stock.lines_without_cost ? `${s.stock.lines_without_cost} بند بلا تكلفة` : (s.stock.low ? `${s.stock.low} تحت حد الطلب` : '')),
            card('الربح الإجمالي', pfM(t.profit), t.margin == null ? '' : `الهامش ${t.margin}%`)
        ].join('');
        $id('pfBody').innerHTML = r.rows.map((x) => {
            const b = PF_BASIS[x.materials_basis] || ['', ''];
            return `<tr><td data-label="الفاتورة"><strong>${esc(x.number)}</strong><br><small>${esc(x.issue_date)}</small></td>
                <td data-label="العميل" class="no-i18n">${esc(x.customer_name)}</td>
                <td data-label="الإيراد" class="money">${pfM(x.revenue)}</td>
                <td data-label="المواد" class="money">${pfM(x.materials)} <span class="pill ${b[1]}">${b[0]}</span>${x.missing.length ? ' <span class="pill bad" title="تكلفة غير معروفة">⚠</span>' : ''}</td>
                <td data-label="العمولات" class="money">${x.commissions ? pfM(x.commissions) : '—'}</td>
                <td data-label="الربح" class="money"><b style="color:${x.profit < 0 ? '#a93226' : 'inherit'}">${pfM(x.profit)}</b></td>
                <td data-label="الهامش">${x.margin == null ? '—' : `${x.margin}%`}</td>
                <td data-label=""><button class="btn btn-outline btn-sm" onclick="pfDetail(${x.invoice_id})">التفاصيل</button></td></tr>`;
        }).join('') || '<tr><td colspan="8">لا فواتير في هذه الفترة.</td></tr>';
        $id('pfTotals').innerHTML = r.rows.length ? `<span>${t.count} مشروع:</span><span>الإيراد <b>${pfM(t.revenue)}</b></span><span>المواد <b>${pfM(t.materials)}</b></span><span>العمولات <b>${pfM(t.commissions)}</b></span><span>الربح <b>${pfM(t.profit)}</b>${t.margin == null ? '' : ` (${t.margin}%)`}</span>${t.estimated ? `<span>${t.estimated} بتكلفة تقديرية</span>` : ''}` : '';
        setStatus('pfStatus', '');
    } catch (e) { setStatus('pfStatus', e.message, 'err'); }
}

async function pfDetail(id) {
    try {
        const p = await api('GET', `/api/admin/profitability/${id}`);
        const b = PF_BASIS[p.materials_basis] || [''];
        stkOpen(`<h3><i class="fas fa-chart-pie"></i> ${esc(p.number)} — <span class="no-i18n">${esc(p.customer_name)}</span></h3>
            <div class="table-wrapper"><table class="stack-table"><tbody>
                <tr><td>الإيراد قبل الضريبة (بعد الإشعارات الدائنة)</td><td class="money"><b>${pfM(p.revenue)}</b></td></tr>
                <tr><td>المواد — ${b[0]}</td><td class="money"><bdi dir="ltr">− ${pfM(p.materials)}</bdi></td></tr>
                <tr><td>العمولات المعتمدة</td><td class="money"><bdi dir="ltr">− ${pfM(p.commissions)}</bdi></td></tr>
                <tr><td><b>الربح الإجمالي</b>${p.margin == null ? '' : ` (الهامش ${p.margin}%)`}</td><td class="money"><b>${pfM(p.profit)}</b></td></tr>
            </tbody></table></div>
            ${p.missing.length ? `<p class="status-text" style="color:#8a5a00">⚠ تكلفة غير معروفة (لم تُحسب): <span class="no-i18n">${p.missing.map(esc).join('، ')}</span> — أضف سعر الشراء في «المنتجات والأسعار».</p>` : ''}
            ${p.materials_lines.length ? `<h4>المواد المصروفة</h4><div class="table-wrapper"><table class="stack-table"><thead><tr><th>الصنف</th><th>الطول</th><th>العدد</th><th>التكلفة</th></tr></thead><tbody>
                ${p.materials_lines.map((l) => `<tr><td data-label="الصنف" class="no-i18n">${esc(l.name)}${l.type ? ` ${esc(l.type)}` : ''}</td><td data-label="الطول">${l.length_cm ? `${(l.length_cm / 100).toFixed(2)} م` : '—'}</td>
                    <td data-label="العدد">${esc(l.qty)}</td><td data-label="التكلفة" class="money">${pfM(l.cost)}</td></tr>`).join('')}</tbody></table></div>` : ''}
            <p class="status-text">أوامر العمل: ${p.work_orders.map((o) => esc(o.number)).join('، ') || '—'}. العمالة والمصاريف العامة غير محمّلة بعد (قرار الإدارة)، فهذا ربح إجمالي لا صافٍ.</p>`);
    } catch (e) { tell(e.message); }
}

/* The CSV needs the session token: fetched, then saved */
async function pfCsv() {
    try {
        let token = '';
        try { token = localStorage.getItem('adminToken') || ''; } catch { /* storage blocked */ }
        const res = await fetch(`/api/admin/profitability?${pfQuery()}&format=csv`, { headers: { Authorization: 'Bearer ' + token } });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'تعذّر التصدير');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = `profitability-${$id('pfFrom').value || 'all'}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { setStatus('pfStatus', e.message, 'err'); }
}
let pfTimer = null;
function pfSoon() { clearTimeout(pfTimer); pfTimer = setTimeout(pfLoad, 300); }

const switchTabBeforeProfit = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeProfit(tabId);
    if (!(online && tabId === 'profit')) return;
    if (!$id('pfFrom').value) {
        const d = new Date(Date.now() + 4 * 3600_000);
        $id('pfFrom').value = `${d.toISOString().slice(0, 7)}-01`;
        $id('pfTo').value = d.toISOString().slice(0, 10);
    }
    pfLoad();
};
