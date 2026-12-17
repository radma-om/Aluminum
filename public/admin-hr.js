/* =============================================================
   «الموارد البشرية» (3.75.0, phase 1): the employees, each one's file (details, service history,
   contracts, documents with their files and renewals, bank account and its review), the documents
   that need action, and the document types with their alert days. The server checks every right;
   this page only follows (src/hr.js, /api/admin/hr/*).
   Uses api(), $id(), esc(), setStatus(), askText(), askYes(), muscatTime(), ME, online from the other admin scripts.
   ============================================================= */
let hrMeta = null;
let hrCurrent = null;
let hrTimer = null;
const hrMoney = (n) => (n == null ? '—' : Number(n).toFixed(3));
/* The session, for the raw file requests (api() sends JSON only) */
const hrAuth = () => { let t = ''; try { t = localStorage.getItem('adminToken') || ''; } catch { /* storage blocked */ } return { Authorization: 'Bearer ' + t }; };

async function hrEnsureMeta() {
    if (hrMeta) return hrMeta;
    hrMeta = await api('GET', '/api/admin/hr/meta');
    $id('hrStatus').innerHTML = '<option value="">الحالي (بدون المؤرشفين)</option>' + Object.entries(hrMeta.statuses).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    $id('hrAttType').innerHTML = '<option value="">كل الأنواع</option>' + hrMeta.types.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
    return hrMeta;
}

function hrView(view) {
    document.querySelectorAll('#hrViews .chip').forEach((c) => c.classList.toggle('on', c.dataset.view === view));
    $id('hrEmployeesView').hidden = view !== 'employees';
    $id('hrAttentionView').hidden = view !== 'attention';
    $id('hrTypesView').hidden = view !== 'types';
    if (view === 'attention') loadHrAttention();
    if (view === 'types') renderHrTypes();
}

function hrSchedule() { clearTimeout(hrTimer); hrTimer = setTimeout(loadHr, 300); }

async function loadHr() {
    try {
        await hrEnsureMeta();
        const q = new URLSearchParams({ q: $id('hrSearch').value.trim(), status: $id('hrStatus').value, department: $id('hrDept').value });
        const [r, s] = await Promise.all([api('GET', '/api/admin/hr/employees?' + q), api('GET', '/api/admin/hr/summary')]);
        const dept = $id('hrDept').value;
        $id('hrDept').innerHTML = '<option value="">كل الأقسام</option>' + r.departments.map((d) => `<option ${d === dept ? 'selected' : ''}>${esc(d)}</option>`).join('');
        $id('hrSummary').innerHTML = `<div><small>موظفون فعّالون</small><strong>${s.active}</strong></div>
            <div><small>في إجازة</small><strong>${s.on_leave}</strong></div>
            <div><small>وثائق منتهية</small><strong style="color:${s.docs_expired ? '#a93226' : 'inherit'}">${s.docs_expired}</strong></div>
            <div><small>وثائق قريبة الانتهاء</small><strong style="color:${s.docs_expiring ? '#b9770e' : 'inherit'}">${s.docs_expiring}</strong></div>
            ${hrMeta.full_bank ? `<div><small>حسابات بنكية بانتظار المراجعة</small><strong>${s.bank_pending}</strong></div>` : ''}`;
        const badge = s.docs_expired + s.docs_expiring;
        $id('hrBadge').hidden = !badge;
        $id('hrBadge').textContent = badge;
        $id('hrList').innerHTML = r.employees.length ? `<table class="stack-table"><thead><tr><th>الرقم</th><th>الاسم</th><th>القسم / المسمى</th><th>الجوال</th><th>التعيين</th><th>الحالة</th><th></th></tr></thead><tbody>
            ${r.employees.map((e) => `<tr><td data-label="الرقم">${esc(e.emp_no)}</td>
                <td data-label="الاسم"><b>${esc(e.name_ar)}</b>${e.name_en ? `<br><small dir="ltr">${esc(e.name_en)}</small>` : ''}${e.user_id ? ' <span class="badge on" title="مرتبط بحساب دخول">حساب</span>' : ''}</td>
                <td data-label="القسم">${esc(e.department || '—')}<br><small>${esc(e.job_title || '')}</small></td>
                <td data-label="الجوال"><small dir="ltr">${esc(e.phone || '—')}</small></td>
                <td data-label="التعيين">${esc(e.hire_date || '—')}</td>
                <td data-label="الحالة">${esc(e.status_label)}${e.docs_expired ? ` <span class="badge" style="background:#fdecea;color:#a93226">${e.docs_expired} وثيقة منتهية</span>` : ''}</td>
                <td><button class="btn btn-outline btn-sm" onclick="hrOpen(${Number(e.id)})">الملف</button></td></tr>`).join('')}</tbody></table>`
            : '<p class="status-text">لا يوجد موظفون بهذه التصفية. أضف أول موظف من «إضافة موظف».</p>';
        setStatus('hrStatusMsg', '');
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

async function loadHrAttention() {
    try {
        await hrEnsureMeta();
        const q = new URLSearchParams({ type: $id('hrAttType').value, state: $id('hrAttState').value });
        const r = await api('GET', '/api/admin/hr/documents/attention?' + q);
        const color = { expired: '#a93226', expiring: '#b9770e', renewing: '#1f618d' };
        $id('hrAttention').innerHTML = r.documents.length ? `<table class="stack-table"><thead><tr><th>الموظف</th><th>الوثيقة</th><th>الانتهاء</th><th>الحالة</th><th>تكلفة التجديد</th><th></th></tr></thead><tbody>
            ${r.documents.map((d) => `<tr><td data-label="الموظف">${esc(d.employee_name)} <small>(${esc(d.emp_no)})</small><br><small>${esc(d.department || '')}</small></td>
                <td data-label="الوثيقة">${esc(d.type_name)}</td>
                <td data-label="الانتهاء">${esc(d.expiry_date || '—')}${d.days_left != null ? `<br><small>${d.days_left < 0 ? `منذ ${-d.days_left} يوماً` : d.days_left === 0 ? 'اليوم' : `بعد ${d.days_left} يوماً`}</small>` : ''}</td>
                <td data-label="الحالة"><b style="color:${color[d.state] || 'inherit'}">${esc(d.state_label)}</b></td>
                <td data-label="تكلفة التجديد">${hrMoney(d.renewal_cost)}</td>
                <td><button class="btn btn-outline btn-sm" onclick="hrOpen(${Number(d.employee_id)})">الملف</button></td></tr>`).join('')}</tbody></table>`
            : '<p class="status-text">لا توجد وثائق تحتاج إجراءً ✓</p>';
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

function renderHrTypes() {
    $id('hrTypes').innerHTML = `<table class="stack-table"><thead><tr><th>النوع</th><th>أيام التنبيه</th><th>فعّال</th><th></th></tr></thead><tbody>
        ${hrMeta.types.map((t) => `<tr><td data-label="النوع">${esc(t.name)}</td><td data-label="أيام التنبيه" dir="ltr">${esc(t.alert_days.join(', '))}</td>
            <td data-label="فعّال">${t.active ? '✓' : '—'}</td>
            <td><button class="link-btn" onclick="hrEditType(${Number(t.id)})">تعديل</button></td></tr>`).join('')}</tbody></table>
        <button class="btn btn-outline btn-sm" style="margin-top:8px" onclick="hrEditType(null)"><i class="fas fa-plus"></i> نوع جديد</button>`;
}

async function hrEditType(id) {
    const t = id ? hrMeta.types.find((x) => x.id === id) : { name: '', alert_days: [90, 60, 30, 7, 0], active: true };
    const name = await askText('اسم نوع الوثيقة:', t.name);
    if (name === null) return;
    const days = await askText('أيام التنبيه قبل الانتهاء (مفصولة بفواصل، 0 = يوم الانتهاء):', t.alert_days.join(', '));
    if (days === null) return;
    const active = id ? await askYes('هل النوع فعّال (يظهر عند إضافة وثيقة)؟', { okLabel: 'فعّال' }) : true;
    try {
        const r = await api(id ? 'PUT' : 'POST', '/api/admin/hr/document-types' + (id ? `/${id}` : ''), { name, alert_days: days, active });
        hrMeta.types = r.types;
        renderHrTypes();
        hrMeta = null;
        await hrEnsureMeta();
    } catch (err) { tell(err.message); }
}

/* ------------------------------ The employee's file ------------------------------ */

const HR_FIELDS = [
    ['name_ar', 'الاسم بالعربية *'], ['name_en', 'الاسم بالإنجليزية'], ['emp_no', 'الرقم الوظيفي (تلقائي إن تُرك)'],
    ['civil_id', 'رقم البطاقة المدنية / المقيم'], ['nationality', 'الجنسية'], ['birth_date', 'تاريخ الميلاد', 'date'],
    ['phone', 'الجوال', 'tel'], ['email', 'البريد', 'email'], ['address', 'العنوان'], ['emergency_contact', 'جهة اتصال للطوارئ'],
    ['branch', 'الفرع'], ['department', 'القسم'], ['job_title', 'المسمى الوظيفي'], ['cost_center', 'مركز التكلفة'], ['work_location', 'موقع العمل'],
    ['hire_date', 'تاريخ التعيين', 'date'], ['start_date', 'تاريخ المباشرة', 'date']
];

function hrForm(e = {}) {
    const users = hrMeta.users.map((u) => `<option value="${u.id}" ${e.user_id === u.id ? 'selected' : ''}>${esc(u.display_name)}</option>`).join('');
    return `<div class="form-grid">${HR_FIELDS.map(([k, label, type]) => `<div class="form-group"><label>${esc(label)}</label>
            <input id="hrf_${k}" type="${type || 'text'}" value="${esc(e[k] ?? '')}" ${['phone', 'email', 'civil_id', 'emp_no', 'name_en'].includes(k) ? 'dir="ltr"' : ''}></div>`).join('')}
        <div class="form-group"><label>الحالة</label><select id="hrf_status">${Object.entries(hrMeta.statuses).map(([k, v]) => `<option value="${k}" ${(e.status || 'active') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
        <div class="form-group"><label>حساب الدخول (اختياري)</label><select id="hrf_user_id"><option value="">— بدون حساب —</option>${users}</select></div>
        ${e.id ? `<div class="form-group"><label>تاريخ سريان تغيير القسم / المسمى / الحالة</label><input id="hrf_effective_date" type="date"></div>` : ''}
        <div class="form-group" style="grid-column:1/-1"><label>ملاحظات داخلية</label><textarea id="hrf_notes" rows="2">${esc(e.notes || '')}</textarea></div></div>`;
}

function hrReadForm(isNew) {
    const body = {};
    for (const [k] of HR_FIELDS) body[k] = $id('hrf_' + k).value.trim();
    body.status = $id('hrf_status').value;
    body.user_id = $id('hrf_user_id').value || null;
    body.notes = $id('hrf_notes').value.trim();
    if (!isNew && $id('hrf_effective_date')) body.effective_date = $id('hrf_effective_date').value || undefined;
    if (isNew && !body.emp_no) delete body.emp_no;
    return body;
}

async function hrNew() {
    await hrEnsureMeta();
    hrCurrent = null;
    $id('hrFileCard').hidden = false;
    $id('hrFileTitle').textContent = 'موظف جديد';
    $id('hrFile').innerHTML = `${hrForm()}<div class="db-actions"><button class="btn btn-accent" onclick="hrSaveNew()">حفظ</button><span class="status-text" id="hrFileStatus"></span></div>`;
    $id('hrFileCard').scrollIntoView({ behavior: 'smooth' });
}

async function hrSaveNew() {
    try {
        const r = await api('POST', '/api/admin/hr/employees', hrReadForm(true));
        hrCurrent = r;
        renderHrFile();
        loadHr();
    } catch (err) { setStatus('hrFileStatus', err.message, 'err'); }
}

async function hrOpen(id) {
    try {
        await hrEnsureMeta();
        hrCurrent = await api('GET', `/api/admin/hr/employees/${id}`);
        renderHrFile();
        $id('hrFileCard').hidden = false;
        $id('hrFileCard').scrollIntoView({ behavior: 'smooth' });
    } catch (err) { tell(err.message); }
}

function hrCloseFile() { $id('hrFileCard').hidden = true; hrCurrent = null; }

function renderHrFile() {
    const { employee: e, contracts, documents, history } = hrCurrent;
    $id('hrFileCard').hidden = false;
    $id('hrFileTitle').textContent = `${e.name_ar} — ${e.emp_no}`;
    const bank = e.bank_account ? `${esc(e.bank_name || '')} — ${esc(e.bank_holder || '')} — <span dir="ltr">${esc(e.bank_account)}</span>${e.bank_reviewed_by ? ` <small>(روجع: ${esc(e.bank_reviewed_by)})</small>` : ''}` : 'لا يوجد حساب معتمد';
    const pending = e.bank_pending ? `<div class="status-text" style="color:#b9770e;margin-top:6px">⏳ تغيير بانتظار المراجعة: ${esc(e.bank_pending.bank_name || '')} — <span dir="ltr">${esc(e.bank_pending.bank_account)}</span> — طلبه ${esc(e.bank_pending.requested_by)}
        ${hrMeta.full_bank ? `<button class="btn btn-sm btn-accent" onclick="hrBankReview(true)">اعتماد</button> <button class="btn btn-sm btn-outline" onclick="hrBankReview(false)">رفض</button>` : ''}</div>` : '';
    const docRow = (d) => `<tr style="${d.state === 'renewed' ? 'opacity:.55' : ''}"><td data-label="النوع">${esc(d.type_name)}${d.previous_id ? ' <small>(تجديد)</small>' : ''}</td>
        <td data-label="الرقم" dir="ltr">${esc(d.doc_number || '—')}</td>
        <td data-label="الإصدار / الانتهاء">${esc(d.issue_date || '—')} ← ${esc(d.expiry_date || '—')}</td>
        <td data-label="الحالة"><b>${esc(d.state_label)}</b>${d.days_left != null && d.state !== 'renewed' ? ` <small>(${d.days_left} يوماً)</small>` : ''}${d.verified ? ' ✓' : ''}</td>
        <td data-label="التكلفة">${hrMoney(d.renewal_cost)}</td>
        <td data-label="الملفات">${d.files.map((f) => `<a href="#" onclick="hrOpenFile(${d.id}, ${f.id});return false">${esc(f.name)}</a>`).join('<br>') || '—'}</td>
        <td>${d.state === 'renewed' ? '' : `<button class="link-btn" onclick="hrUpload(${d.id})">رفع ملف</button><br><button class="link-btn" onclick="hrRenew(${d.id})">تجديد</button><br>
            <button class="link-btn" onclick="hrDocStatus(${d.id}, '${d.status === 'renewing' ? 'active' : 'renewing'}')">${d.status === 'renewing' ? 'إلغاء «قيد التجديد»' : 'قيد التجديد'}</button>
            ${d.verified ? '' : `<br><button class="link-btn" onclick="hrDocVerify(${d.id})">تم التحقق</button>`}
            ${d.renewal_cost ? `<br><button class="link-btn" data-doc-cost hidden onclick="hrNewExpense(${d.id}, ${Number(d.renewal_cost)})">سجّل التكلفة مصروفاً</button>` : ''}`}</td></tr>`;
    $id('hrFile').innerHTML = `
        <h4>البيانات</h4>${hrForm(e)}
        <div class="db-actions"><button class="btn btn-accent" onclick="hrSave()">حفظ البيانات</button><span class="status-text" id="hrFileStatus"></span></div>
        <h4>الحساب البنكي</h4><p>${bank}</p>${pending}
        <button class="btn btn-outline btn-sm" onclick="hrBankRequest()">${e.bank_account ? 'طلب تغيير الحساب' : 'إضافة حساب'}</button>
        <p class="status-text">أي تغيير في الحساب البنكي يُعتمد بمراجعة مدير غير الذي طلبه، ولا يُستخدم قبل ذلك.${hrMeta.full_bank ? '' : ' يظهر لك الرقم مخفياً.'}</p>
        <h4>العقود</h4>
        ${contracts.length ? `<table class="stack-table"><thead><tr><th>الإصدار</th><th>النوع</th><th>البداية</th><th>النهاية</th><th>نهاية التجربة</th><th>أضافه</th></tr></thead><tbody>
            ${contracts.map((c) => `<tr><td data-label="الإصدار">${c.version}</td><td data-label="النوع">${esc(c.type_label)}</td><td data-label="البداية">${esc(c.start_date)}</td>
                <td data-label="النهاية">${esc(c.end_date || '—')}</td><td data-label="التجربة">${esc(c.probation_end || '—')}</td><td data-label="أضافه">${esc(c.created_by || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="status-text">لا توجد عقود مسجلة.</p>'}
        <button class="btn btn-outline btn-sm" onclick="hrAddContract()"><i class="fas fa-plus"></i> عقد جديد (إصدار)</button>
        <h4>الوثائق</h4>
        ${documents.length ? `<table class="stack-table"><thead><tr><th>النوع</th><th>الرقم</th><th>الإصدار ← الانتهاء</th><th>الحالة</th><th>تكلفة التجديد</th><th>الملفات</th><th></th></tr></thead><tbody>${documents.map(docRow).join('')}</tbody></table>` : '<p class="status-text">لا توجد وثائق.</p>'}
        <button class="btn btn-outline btn-sm" onclick="hrAddDocument()"><i class="fas fa-plus"></i> وثيقة جديدة</button>
        <h4>سجل الخدمة</h4>
        ${history.length ? `<ul class="status-text">${history.map((h) => `<li>${esc(h.effective_date)} — ${esc(h.field_label)}: ${esc(h.old_label || '—')} ← ${esc(h.new_label || '—')} <small>(${esc(h.by_name || '')} — ${esc(muscatTime(h.at))})</small></li>`).join('')}</ul>` : '<p class="status-text">لا تغييرات بعد.</p>'}`;
}

async function hrRefresh(r) { hrCurrent = r; renderHrFile(); loadHr(); }

async function hrSave() {
    try { await hrRefresh(await api('PATCH', `/api/admin/hr/employees/${hrCurrent.employee.id}`, hrReadForm(false))); setStatus('hrFileStatus', 'تم الحفظ ✓', 'ok'); }
    catch (err) { setStatus('hrFileStatus', err.message, 'err'); }
}

async function hrBankRequest() {
    const bank_name = await askText('اسم البنك:', hrCurrent.employee.bank_name || '');
    if (bank_name === null) return;
    const bank_holder = await askText('اسم صاحب الحساب (كما في البنك):', hrCurrent.employee.bank_holder || hrCurrent.employee.name_en || '');
    if (bank_holder === null) return;
    const bank_account = await askText('رقم الحساب أو IBAN:', '');
    if (!bank_account) return;
    try { await hrRefresh(await api('POST', `/api/admin/hr/employees/${hrCurrent.employee.id}/bank`, { bank_name, bank_holder, bank_account })); }
    catch (err) { tell(err.message); }
}

async function hrBankReview(approve) {
    if (!await askYes(approve ? 'اعتماد الحساب البنكي الجديد؟ سيُستخدم في الرواتب.' : 'رفض التغيير البنكي؟', { danger: !approve })) return;
    try { await hrRefresh(await api('POST', `/api/admin/hr/employees/${hrCurrent.employee.id}/bank/review`, { approve })); }
    catch (err) { tell(err.message); }
}

async function hrAddContract() {
    const types = Object.entries(hrMeta.contract_types).map(([k, v]) => `${k} = ${v}`).join('\n');
    const contract_type = await askText(`نوع العقد (اكتب الرمز):\n${types}`, 'unlimited');
    if (contract_type === null) return;
    const start_date = await askText('تاريخ بداية العقد (YYYY-MM-DD):', '');
    if (start_date === null) return;
    const end_date = await askText('تاريخ النهاية (فارغ لغير محدد المدة):', '');
    if (end_date === null) return;
    const probation_end = await askText('نهاية فترة التجربة (اختياري):', '');
    if (probation_end === null) return;
    try { await hrRefresh(await api('POST', `/api/admin/hr/employees/${hrCurrent.employee.id}/contracts`, { contract_type: contract_type.trim(), start_date, end_date, probation_end })); }
    catch (err) { tell(err.message); }
}

async function hrAddDocument() {
    const active = hrMeta.types.filter((t) => t.active);
    const pick = await askText(`نوع الوثيقة (اكتب رقمه):\n${active.map((t, i) => `${i + 1}) ${t.name}`).join('\n')}`, '1');
    if (pick === null) return;
    const type = active[Number(pick) - 1];
    if (!type) return tell('اختر رقماً من القائمة');
    const doc_number = await askText('رقم الوثيقة (اختياري):', '');
    if (doc_number === null) return;
    const issue_date = await askText('تاريخ الإصدار (YYYY-MM-DD، اختياري):', '');
    if (issue_date === null) return;
    const expiry_date = await askText('تاريخ الانتهاء (YYYY-MM-DD، اختياري):', '');
    if (expiry_date === null) return;
    const renewal_cost = await askText('تكلفة التجديد (ر.ع، اختياري):', '');
    if (renewal_cost === null) return;
    try { await hrRefresh(await api('POST', `/api/admin/hr/employees/${hrCurrent.employee.id}/documents`, { type_id: type.id, doc_number, issue_date, expiry_date, renewal_cost })); }
    catch (err) { tell(err.message); }
}

async function hrRenew(docId) {
    const expiry_date = await askText('تاريخ الانتهاء الجديد (YYYY-MM-DD):', '');
    if (!expiry_date) return;
    const issue_date = await askText('تاريخ الإصدار الجديد (اختياري):', '');
    if (issue_date === null) return;
    const doc_number = await askText('رقم الوثيقة الجديد (اتركه فارغاً لنفس الرقم):', '');
    if (doc_number === null) return;
    const renewal_cost = await askText('تكلفة التجديد (ر.ع، اختياري):', '');
    if (renewal_cost === null) return;
    try { await hrRefresh(await api('POST', `/api/admin/hr/documents/${docId}/renew`, { expiry_date, issue_date, renewal_cost, ...(doc_number ? { doc_number } : {}) })); }
    catch (err) { tell(err.message); }
}

async function hrDocStatus(docId, status) {
    try { await hrRefresh(await api('PATCH', `/api/admin/hr/documents/${docId}`, { status })); } catch (err) { tell(err.message); }
}
async function hrDocVerify(docId) {
    try { await hrRefresh(await api('PATCH', `/api/admin/hr/documents/${docId}`, { verified: true })); } catch (err) { tell(err.message); }
}

/* A PDF or a photo, sent as the file itself (3 MB at most), with the signed-in session */
function hrUpload(docId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,image/jpeg,image/png,image/webp';
    input.onchange = async () => {
        const f = input.files[0];
        if (!f) return;
        if (f.size > 3 * 1024 * 1024) return tell('الملف أكبر من 3 ميجابايت');
        try {
            const res = await fetch(`/api/admin/hr/documents/${docId}/files`, { method: 'POST',
                headers: { ...hrAuth(), 'Content-Type': f.type, 'X-File-Name': encodeURIComponent(f.name) }, body: f });
            const r = await res.json();
            if (!res.ok) throw new Error(r.error || 'تعذر الرفع');
            await hrRefresh(r);
        } catch (err) { tell(err.message); }
    };
    input.click();
}

async function hrOpenFile(docId, fileId) {
    try {
        const res = await fetch(`/api/admin/hr/documents/${docId}/files/${fileId}`, { headers: hrAuth() });
        if (!res.ok) throw new Error('تعذر فتح الملف');
        const url = URL.createObjectURL(await res.blob());
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) { tell(err.message); }
}

const switchTabBeforeHr = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeHr(tabId);
    if (typeof online !== 'undefined' && !online) return;
    if (tabId === 'hr') loadHr();
};

/* ============================================================= 
   Phase 2 (3.76.0): expenses and claims, advances, the employee's statement, assets (src/hr-finance.js)
   ============================================================= */
let hrFin = null;
const hrPick = async (title, map, def = '') => {
    const keys = Object.keys(map);
    const v = await askText(`${title}\n${keys.map((k, i) => `${i + 1}) ${map[k]}`).join('\n')}`, def);
    if (v === null) return null;
    const k = keys[Number(v) - 1] || (map[v] ? v : null);
    if (!k) { tell('اختر رقماً من القائمة'); return null; }
    return k;
};
const hrList = (arr) => Object.fromEntries(arr.map((x) => [x, x]));

async function hrFinMeta(force = false) {
    if (!hrFin || force) hrFin = await api('GET', '/api/admin/hr/finance/meta');
    return hrFin;
}

const switchHrViewBeforeFin = hrView;
hrView = function (view) {
    switchHrViewBeforeFin(view);
    $id('hrMoneyView').hidden = view !== 'money';
    $id('hrAssetsView').hidden = view !== 'assets';
    if (view === 'money') loadHrMoney();
    if (view === 'assets') loadHrAssets();
};

/* What waits for a decision or a payment, across the employees */
async function loadHrMoney() {
    try {
        const m = await hrFinMeta(true);
        const [x, a] = await Promise.all([api('GET', '/api/admin/hr/expenses'), api('GET', '/api/admin/hr/advances')]);
        const s = m.summary;
        $id('hrMoney').innerHTML = `<div class="money-grid">
                <div><small>مصروفات بانتظار الاعتماد</small><strong>${s.expenses_pending}</strong></div>
                <div><small>مطالبات معتمدة لم تُدفع</small><strong>${hrMoney(s.claims_unpaid_bz / 1000)}</strong></div>
                <div><small>سلف بانتظار الاعتماد أو الصرف</small><strong>${s.advances_pending}</strong></div>
                <div><small>أرصدة السلف القائمة</small><strong>${hrMoney(s.advances_outstanding_bz / 1000)}</strong></div></div>
            <h4>المصروفات والمطالبات</h4>${hrExpenseTable(x.expenses, true)}
            <h4>السلف</h4>${hrAdvanceTable(a.advances, true)}`;
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

function hrExpenseTable(rows, withName) {
    if (!rows.length) return '<p class="status-text">لا توجد مصروفات.</p>';
    return `<table class="stack-table"><thead><tr>${withName ? '<th>الموظف</th>' : ''}<th>التاريخ</th><th>النوع</th><th>الفئة / السبب</th><th>المبلغ</th><th>الحالة</th><th></th></tr></thead><tbody>
        ${rows.map((x) => `<tr>${withName ? `<td data-label="الموظف">${esc(x.employee_name)}</td>` : ''}<td data-label="التاريخ">${esc(x.expense_date)}</td>
            <td data-label="النوع">${esc(x.kind_label)}</td><td data-label="الفئة">${esc(x.category)}<br><small>${esc(x.reason)}</small></td>
            <td data-label="المبلغ">${hrMoney(x.amount)}</td>
            <td data-label="الحالة">${esc(x.status_label)}${x.requested_by ? `<br><small>طلبه ${esc(x.requested_by)}${x.reviewed_by ? ` — اعتمده ${esc(x.reviewed_by)}` : ''}</small>` : ''}</td>
            <td>${x.status === 'submitted' && hrFin && hrFin.manager ? `<button class="link-btn" onclick="hrExpenseDo(${x.id}, 'approve')">اعتماد</button><br><button class="link-btn" onclick="hrExpenseDo(${x.id}, 'reject')">رفض</button>` : ''}
                ${x.status === 'approved' && hrFin && hrFin.manager ? `<button class="link-btn" onclick="hrExpenseDo(${x.id}, 'pay')">تسجيل الدفع</button>` : ''}
                ${['submitted', 'approved'].includes(x.status) ? `<br><button class="link-btn" onclick="hrExpenseDo(${x.id}, 'cancel')">إلغاء</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
}

function hrAdvanceTable(rows, withName) {
    if (!rows.length) return '<p class="status-text">لا توجد سلف.</p>';
    return `<table class="stack-table"><thead><tr>${withName ? '<th>الموظف</th>' : ''}<th>المبلغ</th><th>الأقساط</th><th>المسدد / المتبقي</th><th>الحالة</th><th></th></tr></thead><tbody>
        ${rows.map((a) => `<tr>${withName ? `<td data-label="الموظف">${esc(a.employee_name)}</td>` : ''}<td data-label="المبلغ">${hrMoney(a.amount)}</td>
            <td data-label="الأقساط">${a.installment_count} × من ${esc(a.first_month)}<br><small>${esc(String(a.agreement || '').slice(0, 80))}</small></td>
            <td data-label="المسدد">${hrMoney(a.repaid)} / <b>${hrMoney(a.outstanding)}</b></td>
            <td data-label="الحالة">${esc(a.status_label)}</td>
            <td>${a.status === 'requested' && hrFin && hrFin.manager ? `<button class="link-btn" onclick="hrAdvanceDo(${a.id}, 'approve')">اعتماد</button><br><button class="link-btn" onclick="hrAdvanceDo(${a.id}, 'reject')">رفض</button>` : ''}
                ${a.status === 'approved' && hrFin && hrFin.manager ? `<button class="link-btn" onclick="hrAdvanceDo(${a.id}, 'disburse')">تسجيل الصرف</button>` : ''}
                ${a.status === 'disbursed' ? `<button class="link-btn" onclick="hrAdvanceDo(${a.id}, 'repay')">تسجيل سداد</button>` : ''}
                ${a.repayments.some((r) => !r.reversed) && hrFin && hrFin.manager ? `<br><button class="link-btn" onclick="hrAdvanceReverse(${a.id})">عكس سداد</button>` : ''}
                ${['requested', 'approved'].includes(a.status) ? `<br><button class="link-btn" onclick="hrAdvanceDo(${a.id}, 'cancel')">إلغاء</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
}

async function hrAfterMoney() {
    if (!$id('hrMoneyView').hidden) await loadHrMoney();
    if (hrCurrent && hrCurrent.employee) await hrLoadLedger(hrCurrent.employee.id);
}

async function hrExpenseDo(id, action) {
    const body = {};
    if (action === 'reject' || action === 'cancel') { body.note = await askText(action === 'reject' ? 'سبب الرفض:' : 'سبب الإلغاء:', ''); if (!body.note) return; }
    if (action === 'pay') {
        body.method = await hrPick('طريقة الدفع:', hrFin.pay_methods, '1'); if (!body.method) return;
        body.reference = await askText('رقم المرجع (اختياري):', ''); if (body.reference === null) return;
    }
    try { await api('POST', `/api/admin/hr/expenses/${id}/${action}`, body); await hrAfterMoney(); } catch (err) { tell(err.message); }
}

async function hrAdvanceDo(id, action) {
    const body = {};
    if (action === 'reject' || action === 'cancel') { body.note = await askText(action === 'reject' ? 'سبب الرفض:' : 'سبب الإلغاء:', ''); if (!body.note) return; }
    if (action === 'disburse' || action === 'repay') {
        if (action === 'repay') { body.amount = await askText('مبلغ السداد (ر.ع):', ''); if (!body.amount) return; }
        body.method = await hrPick(action === 'repay' ? 'طريقة السداد (الخصم من الراتب يأتي مع مسير الرواتب):' : 'طريقة الصرف:', hrFin.pay_methods, '1'); if (!body.method) return;
        body.reference = await askText('رقم المرجع (اختياري):', ''); if (body.reference === null) return;
    }
    if (action === 'approve' && !await askYes('اعتماد السلفة وفق الاتفاق والأقساط المسجلة؟')) return;
    try { await api('POST', `/api/admin/hr/advances/${id}/${action}`, body); await hrAfterMoney(); } catch (err) { tell(err.message); }
}

async function hrAdvanceReverse(id) {
    try {
        const a = (await api('GET', `/api/admin/hr/advances?employee=${hrCurrent ? hrCurrent.employee.id : ''}`)).advances.find((x) => x.id === id)
            || (await api('GET', '/api/admin/hr/advances')).advances.find((x) => x.id === id);
        const live = a.repayments.filter((r) => !r.reversed);
        const pick = await askText(`أي سداد تعكس؟\n${live.map((r, i) => `${i + 1}) ${r.paid_on} — ${hrMoney(r.amount)} — ${r.method_label}`).join('\n')}`, '1');
        const r = live[Number(pick) - 1];
        if (!r) return;
        const reason = await askText('سبب العكس:', '');
        if (!reason) return;
        await api('POST', `/api/admin/hr/advances/${id}/reverse`, { repayment_id: r.id, reason });
        await hrAfterMoney();
    } catch (err) { tell(err.message); }
}

/* In the employee's file: the statement, then the lists, with «new expense» and «new advance» */
async function hrLoadLedger(employeeId) {
    const box = $id('hrLedger');
    if (!box) return;
    try {
        await hrFinMeta();
        const r = await api('GET', `/api/admin/hr/employees/${employeeId}/ledger`);
        const l = r.ledger;
        box.innerHTML = `<div class="money-grid">
                <div><small>مستحق للموظف (مطالبات معتمدة)</small><strong>${hrMoney(l.owed_to_employee.claims_approved_unpaid)}</strong></div>
                <div><small>مطالبات بانتظار الاعتماد</small><strong>${hrMoney(l.owed_to_employee.claims_pending)}</strong></div>
                <div><small>على الموظف (أرصدة السلف)</small><strong>${hrMoney(l.owed_by_employee.advances_outstanding)}</strong></div>
                <div><small>رصيد العهدة النقدية</small><strong>${l.custody.petty_cash_balance == null ? '<small>لا حساب مرتبط</small>' : hrMoney(l.custody.petty_cash_balance)}</strong></div>
                <div><small>مصروفات دفعتها الشركة</small><strong>${hrMoney(l.company_costs.expenses_paid)}</strong></div></div>
            ${l.custody.assets.length ? `<p class="status-text">العهد العينية: ${l.custody.assets.map((a) => `${esc(a.code)} — ${esc(a.description)}${a.due_return ? ` (الإرجاع ${esc(a.due_return)})` : ''}`).join('، ')}</p>` : ''}
            <button class="btn btn-outline btn-sm" onclick="hrNewExpense()"><i class="fas fa-plus"></i> مصروف / مطالبة</button>
            <button class="btn btn-outline btn-sm" onclick="hrNewAdvance()"><i class="fas fa-plus"></i> سلفة</button>
            <h5>المصروفات والمطالبات</h5>${hrExpenseTable(r.expenses, false)}
            <h5>السلف</h5>${hrAdvanceTable(r.advances, false)}
            <h5>الحركة</h5>${l.lines.length ? `<ul class="status-text">${l.lines.map((x) => `<li>${esc(x.date)} — ${esc(x.label)} — <b>${hrMoney(x.amount)}</b> — ${esc(x.status)} <small>(${esc(x.ref)})</small></li>`).join('')}</ul>` : '<p class="status-text">لا حركة بعد.</p>'}`;
    } catch (err) { box.innerHTML = `<p class="status-text">${esc(err.message)}</p>`; }
}

const renderHrFileBeforeFin = renderHrFile;
renderHrFile = function () {
    renderHrFileBeforeFin();
    $id('hrFile').insertAdjacentHTML('beforeend', '<h4>المصروفات والسلف وكشف الحساب</h4><div id="hrLedger"><p class="status-text">…</p></div>');
    hrLoadLedger(hrCurrent.employee.id);
    // A document's renewal cost → one company expense
    document.querySelectorAll('#hrFile [data-doc-cost]').forEach((b) => { b.hidden = false; });
};

async function hrNewExpense(documentId = null, cost = '') {
    await hrFinMeta();
    const kind = documentId ? 'company' : await hrPick('النوع:', hrFin.expense_kinds, '1');
    if (!kind) return;
    const category = documentId ? 'تصاريح وتجديد وثائق' : await hrPick('الفئة:', hrList(hrFin.categories), '1');
    if (!category) return;
    const amount = await askText('المبلغ (ر.ع):', String(cost || ''));
    if (!amount) return;
    const reason = await askText('السبب / التفاصيل:', documentId ? 'تكلفة تجديد وثيقة' : '');
    if (!reason) return;
    const expense_date = await askText('التاريخ (YYYY-MM-DD، فارغ = اليوم):', '');
    if (expense_date === null) return;
    try {
        await api('POST', `/api/admin/hr/employees/${hrCurrent.employee.id}/expenses`, { kind, category, amount, reason, expense_date, ...(documentId ? { document_id: documentId } : {}) });
        await hrAfterMoney();
    } catch (err) { tell(err.message); }
}

async function hrNewAdvance() {
    const amount = await askText('مبلغ السلفة (ر.ع):', '');
    if (!amount) return;
    const installments = await askText('عدد الأقساط:', '1');
    if (!installments) return;
    const first_month = await askText('شهر أول قسط (YYYY-MM):', new Date(Date.now() + 4 * 3600_000 + 31 * 86400000).toISOString().slice(0, 7));
    if (!first_month) return;
    const agreement = await askText('نص الاتفاق مع الموظف (المبلغ، الأقساط، طريقة السداد) — بلا فوائد:', '', { multiline: true });
    if (!agreement) return;
    try {
        await api('POST', `/api/admin/hr/employees/${hrCurrent.employee.id}/advances`, { amount, installments: Number(installments), first_month, agreement });
        await hrAfterMoney();
    } catch (err) { tell(err.message); }
}

/* ------------------------------ Assets ------------------------------ */

async function loadHrAssets() {
    try {
        const m = await hrFinMeta();
        const sel = $id('hrAssetStatus');
        if (!sel.options.length) sel.innerHTML = '<option value="">كل الأصول</option><option value="overdue">متأخرة الإرجاع</option>' + Object.entries(m.asset_states).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
        const r = await api('GET', '/api/admin/hr/assets?status=' + encodeURIComponent(sel.value));
        $id('hrAssets').innerHTML = r.assets.length ? `<table class="stack-table"><thead><tr><th>الرمز</th><th>الوصف</th><th>الحالة</th><th>مع</th><th></th></tr></thead><tbody>
            ${r.assets.map((a) => `<tr><td data-label="الرمز" dir="ltr">${esc(a.code)}</td><td data-label="الوصف">${esc(a.description)}<br><small>${esc(a.category)}${a.serial ? ` — ${esc(a.serial)}` : ''}${a.value != null ? ` — ${hrMoney(a.value)} ر.ع` : ''}</small></td>
                <td data-label="الحالة">${esc(a.status_label)}${a.overdue ? ' <span class="badge" style="background:#fdecea;color:#a93226">متأخر الإرجاع</span>' : ''}</td>
                <td data-label="مع">${a.holder ? `${esc(a.holder.employee_name)}<br><small>منذ ${esc(a.holder.assigned_on)}${a.holder.due_return ? ` — الإرجاع ${esc(a.holder.due_return)}` : ''}</small>` : '—'}</td>
                <td>${a.status === 'available' ? `<button class="link-btn" onclick="hrAssetDo(${a.id}, 'assign')">تسليم</button>` : ''}
                    ${a.holder && a.status === 'assigned' ? `<button class="link-btn" onclick="hrAssetDo(${a.id}, 'return')">إرجاع</button><br><button class="link-btn" onclick="hrAssetDo(${a.id}, 'transfer')">نقل لموظف آخر</button>` : ''}
                    <br><button class="link-btn" onclick="hrAssetDo(${a.id}, 'status')">تغيير الحالة</button>
                    <br><button class="link-btn" onclick="hrAssetHistory(${a.id})">السجل</button></td></tr>`).join('')}</tbody></table>`
            : '<p class="status-text">لا توجد أصول بهذه التصفية.</p>';
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

async function hrPickEmployee() {
    const r = await api('GET', '/api/admin/hr/employees?status=active');
    const list = r.employees;
    const v = await askText(`الموظف (اكتب رقمه):\n${list.map((e, i) => `${i + 1}) ${e.name_ar} (${e.emp_no})`).join('\n')}`, '');
    const e = list[Number(v) - 1];
    if (v !== null && !e) tell('اختر رقماً من القائمة');
    return e || null;
}

async function hrNewAsset() {
    const m = await hrFinMeta();
    const code = await askText('رمز الأصل (أحرف وأرقام):', '');
    if (!code) return;
    const description = await askText('الوصف:', '');
    if (!description) return;
    const category = await hrPick('الفئة:', hrList(m.asset_categories), '1');
    if (!category) return;
    const serial = await askText('الرقم التسلسلي (اختياري):', '');
    if (serial === null) return;
    const value = await askText('القيمة (ر.ع، اختياري):', '');
    if (value === null) return;
    try { await api('POST', '/api/admin/hr/assets', { code, description, category, serial, value }); await loadHrAssets(); } catch (err) { tell(err.message); }
}

async function hrAssetDo(id, action) {
    const body = {};
    if (action === 'assign' || action === 'transfer') {
        const e = await hrPickEmployee();
        if (!e) return;
        body.employee_id = e.id;
        if (action === 'transfer') { body.condition_in = await askText('حالة الأصل عند استلامه من الحائز الحالي:', 'سليم'); if (body.condition_in === null) return; }
        body.condition = await askText('حالة الأصل عند التسليم:', 'سليم'); if (body.condition === null) return;
        body.due_return = await askText('موعد الإرجاع (YYYY-MM-DD، اختياري):', ''); if (body.due_return === null) return;
        body.acknowledged = await askYes('هل وقّع الموظف إقرار الاستلام؟', { okLabel: 'نعم' });
    } else if (action === 'return') {
        body.condition_in = await askText('حالة الأصل عند الإرجاع:', 'سليم'); if (body.condition_in === null) return;
    } else if (action === 'status') {
        const m = await hrFinMeta();
        const states = Object.fromEntries(Object.entries(m.asset_states).filter(([k]) => ['available', 'maintenance', 'damaged', 'lost', 'retired'].includes(k)));
        body.status = await hrPick('الحالة الجديدة:', states, '');
        if (!body.status) return;
        body.note = await askText(['damaged', 'lost'].includes(body.status) ? 'ماذا حدث؟ (تُفتح مراجعة، ولا خصم تلقائي)' : 'ملاحظة (اختياري):', '');
        if (body.note === null) return;
    }
    try { await api('POST', `/api/admin/hr/assets/${id}/${action}`, body); await loadHrAssets(); } catch (err) { tell(err.message); }
}

async function hrAssetHistory(id) {
    try {
        const a = (await api('GET', `/api/admin/hr/assets/${id}`)).asset;
        tell(`${a.code} — ${a.description}\n\nالتسليم والإرجاع:\n${a.assignments.map((s) => `• ${s.employee_name}: ${s.assigned_on} ← ${s.returned_on || 'معه الآن'}${s.condition_out ? ` (عند التسليم: ${s.condition_out})` : ''}${s.condition_in ? ` (عند الإرجاع: ${s.condition_in})` : ''}${s.acknowledged ? ' ✓ إقرار' : ''}`).join('\n') || '—'}\n\nالسجل:\n${a.events.map((e) => `• ${muscatTime(e.at)} — ${e.event}${e.note ? `: ${e.note}` : ''} (${e.by_name || ''})`).join('\n')}`);
    } catch (err) { tell(err.message); }
}
