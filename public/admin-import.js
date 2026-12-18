/* =============================================================
   «استيراد العملاء من دفترة» (3.83.0, managers): file → preview → review → apply → rollback.
   The server decides each row (src/customer-import.js); this screen shows the seven decisions,
   the notes, the columns found, the scope, and the rows one decision at a time, with the
   current value next to the proposed one. Conflicts and incomplete rows are handled one by one.
   Uses api(), $id(), esc(), askYes(), askText(), setStatus(), hrDownload() or a plain link.
   ============================================================= */

let impBatch = null;
let impView = { decision: 'conflict', flag: '', page: 1 };
const IMP_DECISIONS = [['new', 'جديد', 'ok'], ['link', 'ربط بعميل قائم', 'info'], ['update', 'تحديث معتمد', 'info'], ['same', 'مطابق بلا تغيير', ''], ['conflict', 'تعارض', 'bad'], ['incomplete', 'ناقص', 'warn'], ['excluded', 'مستبعد', '']];
const IMP_FIELDS = { external_id: 'رقم العميل', name: 'الاسم', first_name: 'الاسم الأول', last_name: 'اسم العائلة', email: 'البريد', address1: 'العنوان', address2: 'العنوان 2', city: 'المدينة / الولاية', state: 'المحافظة', mobile: 'الجوال', phone: 'الهاتف', country: 'الدولة', map: 'الموقع', category: 'التصنيف', staff: 'الموظف في المصدر' };
const IMP_STATUS = { preview: 'معاينة — لم يُطبَّق', applying: 'قيد التطبيق', applied: 'مطبّق', rolled_back: 'متراجَع عنه', discarded: 'ملغاة' };

function openImport() {
    impBatch = null;
    $id('impBody').innerHTML = '';
    $id('impFile').value = '';
    setStatus('impStatus', '');
    $id('impSheet').hidden = false;
    impHistory();
}

function impFileChosen() {
    const f = $id('impFile').files[0];
    const m = f && f.name.match(/backup_(\d+)/);
    if (m && !$id('impAccount').value) $id('impAccount').value = m[1];
}

async function impPreview(scope = null) {
    const f = $id('impFile').files[0];
    if (!f) return setStatus('impStatus', 'اختر الملف أولاً', 'err');
    const p = new URLSearchParams({ account: $id('impAccount').value.trim() });
    if (scope && scope.staff) p.set('staff', scope.staff.join(','));
    setStatus('impStatus', 'جارٍ قراءة الملف والمقارنة…');
    try {
        const r = await api('POST', `/api/admin/customers/import/preview?${p}`, await f.arrayBuffer(), { raw: true, type: f.type || 'application/octet-stream', headers: { 'X-File-Name': encodeURIComponent(f.name).slice(0, 200) } });
        impBatch = r.batch;
        impView = { decision: impBatch.counts.conflict ? 'conflict' : impBatch.counts.incomplete ? 'incomplete' : 'new', flag: '', page: 1 };
        setStatus('impStatus', '');
        impRender();
    } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impOpen(id) {
    try { impBatch = (await api('GET', `/api/admin/customers/import/batches/${id}`)).batch; impView = { decision: impBatch.status === 'preview' ? 'conflict' : 'new', flag: '', page: 1 }; impRender(); } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

function impRender() {
    const b = impBatch;
    const c = b.counts;
    const res = c.results || {};
    const cols = b.mapping.columns || {};
    const missing = Object.entries(cols).filter(([, v]) => !v).map(([k]) => IMP_FIELDS[k] || k);
    const staffFacet = Object.entries(b.facets.staff || {});
    $id('impBody').innerHTML = `
        <div class="card" style="margin:10px 0;padding:12px">
            <h4>الدفعة #${b.id} — <span class="pill ${b.status === 'applied' ? 'ok' : b.status === 'preview' ? 'warn' : ''}">${esc(IMP_STATUS[b.status] || b.status)}</span>
                <small class="status-text">${esc(b.file_name || '')} — حساب <bdi dir="ltr">${esc(b.source_account)}</bdi></small></h4>
            ${b.previously_applied ? `<p class="status-text">ℹ️ نفس الملف طُبّق سابقاً (الدفعة #${b.previously_applied}) — المتوقع «لا جديد».</p>` : ''}
            <p class="status-text">${b.balanced ? '✅' : '⛔'} السطور المقروءة <b>${c.read}</b> = مجموع القرارات السبعة. جهات الاتصال: ${b.contacts.read || 0} سطراً — ${b.contacts.attached || 0} مرتبطة بعملائها، ${b.contacts.same_as_customer || 0} نسخة من بيانات العميل نفسه، ${b.contacts.unlinked || 0} بلا عميل في الملف.</p>
            <div class="imp-cards">${IMP_DECISIONS.map(([k, label, cls]) => `<button type="button" class="${impView.decision === k && !impView.flag ? 'on' : ''}" onclick="impShow('${k}')"><span class="pill ${cls}">${esc(label)}</span><strong>${c[k] || 0}</strong></button>`).join('')}</div>
            ${b.status !== 'preview' && Object.keys(res).length ? `<p class="status-text">النتيجة: ${Object.entries(res).map(([k, n]) => `${esc({ applied: 'طُبّق', skipped: 'لم يُطبَّق (حسب القرار)', stale: 'تغيّر منذ المعاينة', failed: 'فشل' }[k] || k)} ${n}`).join(' — ')}</p>` : ''}
            ${b.flags.length ? `<div class="chips" style="margin:6px 0">${b.flags.map((f) => `<button type="button" class="chip ${impView.flag === f.key ? 'on' : ''}" onclick="impShow('', '${esc(f.key)}')">${esc(f.label)} <span class="n">${f.n}</span></button>`).join('')}</div>` : ''}
            <details><summary class="status-text">الأعمدة المستخدمة${missing.length ? ` — غير موجودة: ${esc(missing.join('، '))} (لا تُمحى القيم القائمة)` : ''}</summary>
                <ul class="status-text">${Object.entries(cols).map(([k, v]) => `<li>${esc(IMP_FIELDS[k] || k)} ← ${v ? `<bdi dir="ltr">${esc(v)}</bdi>` : '—'}</li>`).join('')}</ul></details>
            ${b.status === 'preview' && staffFacet.length > 1 ? `<details><summary class="status-text">النطاق: الموظف في دفترة (لا تفترض أن كل عملاء الحساب لردما)</summary>
                <div class="chips" style="margin:6px 0">${staffFacet.map(([k, n]) => `<label class="chip"><input type="checkbox" class="impStaff" value="${esc(k)}" ${!b.scope.staff || !b.scope.staff.length || b.scope.staff.includes(k) ? 'checked' : ''}> ${esc(k || '—')} <span class="n">${n}</span></label>`).join('')}</div>
                <button type="button" class="btn btn-outline btn-sm" onclick="impRescope()">معاينة بهذا النطاق</button></details>` : ''}
            <div class="form-buttons">
                ${b.status === 'preview' ? `<button type="button" class="btn btn-primary btn-sm" onclick="impApply()"><i class="fas fa-check"></i> اعتماد الاستيراد (${(c.new || 0) + (c.link || 0) + (c.update || 0)})</button>
                    <button type="button" class="btn btn-outline btn-sm" onclick="impDiscard()">إلغاء المعاينة</button>` : ''}
                ${b.status === 'applying' ? '<button type="button" class="btn btn-primary btn-sm" onclick="impApply(true)">استئناف التطبيق</button>' : ''}
                ${b.status === 'applied' ? '<button type="button" class="btn btn-outline btn-sm" style="color:#a93226" onclick="impRollback()">تراجع عن الدفعة</button>' : ''}
                <button type="button" class="btn btn-outline btn-sm" onclick="impReport()"><i class="fas fa-file-csv"></i> تقرير المراجعة (تعارض/ناقص/مستبعد)</button>
            </div>
        </div>
        <div id="impRows"></div>`;
    impRows();
}

function impShow(decision, flag = '') { impView = { decision, flag, page: 1 }; impRender(); }

async function impRows() {
    const b = impBatch;
    const p = new URLSearchParams({ page: impView.page, size: 50 });
    if (impView.flag) p.set('flag', impView.flag); else p.set('decision', impView.decision);
    try {
        const r = await api('GET', `/api/admin/customers/import/batches/${b.id}/rows?${p}`);
        const editable = b.status === 'preview';
        const phones = (d) => d.phones.map((x) => `<bdi dir="ltr">${esc(x.raw)}</bdi>${x.issue ? ' ⚠️' : ''}`).join('<br>') || '—';
        const diff = (x) => {
            if (!x.current || !x.proposed) return '';
            const keys = Object.keys(x.proposed);
            return keys.length ? `<div class="imp-diff"><span class="h">الحالي</span><span class="h">المقترح (حقول فارغة فقط)</span>${keys.map((k) => `<span>${esc(k)}: —</span><span>${esc(x.proposed[k])}</span>`).join('')}</div>` : '<small>لا تغيير</small>';
        };
        const actions = (x) => {
            if (!editable) return x.result ? `<small>${esc({ applied: 'طُبّق', skipped: 'لم يُطبَّق', stale: 'تغيّر منذ المعاينة', failed: 'فشل' }[x.result] || x.result)}${x.result_note ? ` — ${esc(x.result_note)}` : ''}</small>` : '';
            const out = [];
            if (x.decision === 'conflict') for (const c of x.candidates) out.push(`<button class="btn btn-outline btn-sm" onclick="impResolve(${x.id}, 'link', ${c.id})">ربط بـ ${esc(c.name || '—')} <bdi dir="ltr">+${esc(c.phone)}</bdi></button>`);
            if (x.decision === 'incomplete') out.push(`<button class="btn btn-outline btn-sm" onclick="impPhone(${x.id})">إضافة رقم</button>`);
            if (x.decision !== 'excluded') out.push(`<button class="btn btn-outline btn-sm" onclick="impResolve(${x.id}, 'exclude')">استبعاد</button>`);
            if (x.resolution) out.push(`<button class="btn btn-outline btn-sm" onclick="impResolve(${x.id}, 'reset')">إلغاء القرار</button>`);
            return out.join(' ');
        };
        const pages = Math.max(1, Math.ceil(r.total / r.size));
        $id('impRows').innerHTML = `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>السطر</th><th>الاسم</th><th>الأرقام كما وردت</th><th>الولاية / المحافظة</th><th>القرار والسبب</th><th>المقارنة والإجراء</th></tr></thead><tbody>
            ${r.rows.map((x) => `<tr><td data-label="السطر">${x.row_no}<br><small>رقم المصدر <bdi dir="ltr">${esc(x.external_id || '—')}</bdi></small></td>
                <td data-label="الاسم" class="no-i18n">${esc(x.data.name || '—')}${x.data.person ? `<br><small>${esc(x.data.person)}</small>` : ''}</td>
                <td data-label="الأرقام كما وردت">${phones(x.data)}</td>
                <td data-label="الولاية / المحافظة">${esc(x.data.city || '—')}${x.data.governorate ? `<br><small>${esc(x.data.governorate)}</small>` : ''}</td>
                <td data-label="القرار والسبب" style="white-space:normal"><div><span class="pill">${esc(x.decision_label)}</span> <small>${esc(x.reason || '')}</small>
                    ${x.flags.length ? `<div style="margin-top:4px">${x.flags.map((f) => `<span class="pill warn">${esc(f.label)}</span>`).join(' ')}</div>` : ''}</div></td>
                <td data-label="المقارنة والإجراء" style="white-space:normal;min-width:220px"><div>${diff(x)}<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">${actions(x)}</div></div></td></tr>`).join('') || '<tr><td colspan="6">لا سطور هنا.</td></tr>'}</tbody></table></div>
            <div class="list-pager"><span class="list-count">${r.total} سطراً</span>
                <button class="btn btn-outline btn-sm" ${r.page <= 1 ? 'disabled' : ''} onclick="impView.page -= 1; impRows()" aria-label="السابق">‹</button>
                <span class="status-text">صفحة ${r.page} / ${pages}</span>
                <button class="btn btn-outline btn-sm" ${r.page >= pages ? 'disabled' : ''} onclick="impView.page += 1; impRows()" aria-label="التالي">›</button></div>`;
    } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impResolve(rowId, action, customerId = null, phone = null) {
    try {
        await api('POST', `/api/admin/customers/import/rows/${rowId}/resolve`, { action, customer_id: customerId, phone });
        impBatch = (await api('GET', `/api/admin/customers/import/batches/${impBatch.id}`)).batch;
        impRender();
    } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impPhone(rowId) {
    const phone = await askText('رقم جوال العميل (يُتحقق منه ولا يُستكمل تلقائياً):', '');
    if (phone && phone.trim()) impResolve(rowId, 'phone', null, phone.trim());
}

function impRescope() {
    const staff = [...document.querySelectorAll('.impStaff:checked')].map((x) => x.value);
    impPreview({ staff });
}

async function impApply(resume = false) {
    const c = impBatch.counts;
    if (!resume && !await askYes(`اعتماد الاستيراد؟\n• جديد: ${c.new || 0}\n• ربط بعملاء قائمين: ${c.link || 0}\n• تحديث حقول فارغة: ${c.update || 0}\nلا يُطبَّق التعارض ولا الناقص ولا المستبعد. لا تُرسل رسائل. يمكن التراجع عن الدفعة لاحقاً.`, { okLabel: 'اعتماد' })) return;
    setStatus('impStatus', 'جارٍ التطبيق…');
    try { impBatch = (await api('POST', `/api/admin/customers/import/batches/${impBatch.id}/apply`)).batch; setStatus('impStatus', 'تم التطبيق.', 'ok'); impView = { decision: 'new', flag: '', page: 1 }; impRender(); impHistory(); if (typeof loadCustomers === 'function') loadCustomers(); } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impRollback() {
    if (!await askYes('التراجع عن هذه الدفعة؟ تُزال روابطها وجهات الاتصال وتُعاد القيم التي ملأتها. العميل الذي عُدّل بعد الاستيراد أو له مستندات يبقى.', { okLabel: 'تراجع' })) return;
    try {
        const r = (await api('POST', `/api/admin/customers/import/batches/${impBatch.id}/rollback`)).report;
        tell(`التراجع: حُذف ${r.removed} عميلاً أنشأته الدفعة، وأُعيدت قيم ${r.restored}، وأُزيل ${r.unlinked} ربطاً.${r.kept.length ? `\nبقي ${r.kept.length} لأنها عُدّلت بعد الاستيراد أو لها مستندات.` : ''}`);
        await impOpen(impBatch.id); impHistory(); if (typeof loadCustomers === 'function') loadCustomers();
    } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impDiscard() {
    if (!await askYes('إلغاء هذه المعاينة؟ لم يتغير شيء في العملاء.')) return;
    try { await api('POST', `/api/admin/customers/import/batches/${impBatch.id}/discard`); impBatch = null; $id('impBody').innerHTML = ''; impHistory(); } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impReport() {
    try {
        const token = (() => { try { return localStorage.getItem('adminToken') || ''; } catch { return ''; } })();
        const res = await fetch(`/api/admin/customers/import/batches/${impBatch.id}/report.csv`, { headers: { Authorization: 'Bearer ' + token } });
        if (!res.ok) throw new Error('تعذر التنزيل');
        const url = URL.createObjectURL(await res.blob());
        const a = Object.assign(document.createElement('a'), { href: url, download: `customer-import-${impBatch.id}.csv` });
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) { setStatus('impStatus', err.message, 'err'); }
}

async function impHistory() {
    try {
        const r = await api('GET', '/api/admin/customers/import/batches');
        $id('impHistory').innerHTML = r.batches.length ? `<p class="sub-heading">الدفعات السابقة</p><ul class="status-text">${r.batches.map((b) => `<li>#${b.id} — ${esc(IMP_STATUS[b.status] || b.status)} — ${esc(b.file_name || '')} — ${b.counts.read || 0} سطراً (جديد ${b.counts.new || 0}، ربط ${b.counts.link || 0}، تعارض ${b.counts.conflict || 0}) — ${esc(b.created_by || '')}
            <button class="link-btn" onclick="impOpen(${b.id})">فتح</button></li>`).join('')}</ul>` : '';
    } catch { /* the history is optional */ }
}
