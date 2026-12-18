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
    ['hire_date', 'تاريخ التعيين', 'date'], ['start_date', 'تاريخ المباشرة', 'date'], ['service_end_date', 'تاريخ انتهاء الخدمة', 'date']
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

/* =============================================================
   Phase 3 (3.77.0): violations — their own stricter section «hr_violations» (src/hr-violations.js)
   ============================================================= */
let hrVio = null;

const hrViewBeforeVio = hrView;
hrView = function (view) {
    hrViewBeforeVio(view);
    $id('hrViolationsView').hidden = view !== 'violations';
    if (view === 'violations') loadHrViolations();
};

/* Whoever has only one of the two sections sees only its views */
function hrApplySections() {
    const full = canSee('hr');
    const vio = canSee('hr_violations');
    document.querySelectorAll('#hrViews .chip').forEach((c) => { c.hidden = c.dataset.view === 'violations' ? !vio : c.dataset.view === 'incentives' ? ME.role !== 'manager' : !full; });
    $id('hrSummary').hidden = !full;
    return { full, vio };
}

const loadHrBeforeVio = loadHr;
loadHr = async function () {
    const { full, vio } = hrApplySections();
    if (full) return loadHrBeforeVio();
    if (vio) hrView('violations');
};

async function loadHrViolations() {
    try {
        hrVio = await api('GET', '/api/admin/hr/violation-meta');
        const st = $id('hrVioStatus');
        if (!st.options.length) {
            st.innerHTML = '<option value="">كل الحالات</option>' + Object.entries(hrVio.states).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
            $id('hrVioNature').innerHTML = '<option value="">كل الطبائع</option>' + Object.entries(hrVio.natures).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
        }
        const q = new URLSearchParams({ status: st.value, nature: $id('hrVioNature').value });
        const r = await api('GET', '/api/admin/hr/violations?' + q);
        const s = hrVio.summary;
        $id('hrViolations').innerHTML = `<div class="money-grid"><div><small>مفتوحة</small><strong>${s.open}</strong></div><div><small>قرارات بانتظار الاعتماد</small><strong>${s.awaiting_approval}</strong></div>
            <div><small>معترض عليها</small><strong>${s.appealed}</strong></div><div><small>معتمدة للتسوية</small><strong>${s.to_settle}</strong></div><div><small>قواعد استقطاع معتمدة</small><strong>${s.rules_approved}</strong></div></div>
            ${r.violations.length ? `<table class="stack-table"><thead><tr><th>الرقم</th><th>الموظف</th><th>النوع / الطبيعة</th><th>الوقوع</th><th>الحالة</th><th>المسؤولية</th><th></th></tr></thead><tbody>
            ${r.violations.map((v) => `<tr><td data-label="الرقم">${esc(v.internal_no)}${v.external_no ? `<br><small dir="ltr">${esc(v.external_no)}</small>` : ''}</td>
                <td data-label="الموظف">${v.employees.map((p) => esc(p.name_ar)).join('، ')}</td>
                <td data-label="النوع">${esc(v.type_name)}<br><small>${esc(v.nature_label)}</small></td><td data-label="الوقوع">${esc(v.occurred_on)}</td>
                <td data-label="الحالة">${esc(v.status_label)}</td><td data-label="المسؤولية">${esc(v.liability_label || '—')}${v.decided ? ` — ${hrMoney(v.decided)}` : ''}</td>
                <td><button class="btn btn-outline btn-sm" onclick="hrOpenViolation(${v.id})">فتح</button></td></tr>`).join('')}</tbody></table>` : '<p class="status-text">لا توجد مخالفات بهذه التصفية.</p>'}`;
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

async function hrNewViolation() {
    const m = hrVio || await api('GET', '/api/admin/hr/violation-meta');
    const typeIdx = await askText(`نوع المخالفة:\n${m.types.map((t, i) => `${i + 1}) ${t.name}`).join('\n')}`, '1');
    const type = m.types[Number(typeIdx) - 1];
    if (!type) return;
    const nature = await hrPick('الطبيعة (لكل منها أساس وإجراء مختلف):', m.natures, '1');
    if (!nature) return;
    // Compensation for damaged custody names the asset
    let asset_id = null;
    if (nature === 'asset_damage') {
        if (!m.assets.length) return tell('لا توجد أصول مسجلة — أضف الأصل من «العهد والأصول» أولاً');
        const pick = await askText(`الأصل المعني:\n${m.assets.map((a, i) => `${i + 1}) ${a.code} — ${a.description}`).join('\n')}`, '');
        const asset = m.assets[Number(pick) - 1];
        if (!asset) return pick === null ? undefined : tell('اختر رقماً من القائمة');
        asset_id = asset.id;
    }
    const who = await askText(`الموظف أو الموظفون (أرقام مفصولة بفواصل):\n${m.employees.map((e, i) => `${i + 1}) ${e.name_ar} (${e.emp_no})`).join('\n')}`, '');
    if (!who) return;
    const employee_ids = who.split(/[,،\s]+/).map((n) => (m.employees[Number(n) - 1] || {}).id).filter(Boolean);
    const occurred_on = await askText('تاريخ الوقوع (YYYY-MM-DD):', '');
    if (!occurred_on) return;
    const description = await askText('وصف واقعي لما حدث:', '', { multiline: true });
    if (!description) return;
    const issuer = await askText('الجهة المصدرة (للمخالفات الخارجية، اختياري):', '');
    if (issuer === null) return;
    const external_no = await askText('رقم المخالفة الخارجي (اختياري):', '');
    if (external_no === null) return;
    const claimed = await askText('المبلغ المطالب به (ر.ع، اختياري):', '');
    if (claimed === null) return;
    try {
        const r = await api('POST', '/api/admin/hr/violations', { type_id: type.id, nature, employee_ids, occurred_on, description, issuer, external_no, claimed, ...(asset_id ? { asset_id } : {}) });
        await loadHrViolations();
        hrOpenViolation(r.violation.id);
    } catch (err) { tell(err.message); }
}

async function hrOpenViolation(id) {
    try {
        const v = (await api('GET', `/api/admin/hr/violations/${id}`)).violation;
        const can = (states) => states.includes(v.status);
        const btn = (label, fn) => `<button class="btn btn-outline btn-sm" onclick="${fn}">${esc(label)}</button>`;
        $id('hrViolation').innerHTML = `<div class="card" style="margin-top:12px"><div class="card-title">${esc(v.internal_no)} — ${esc(v.type_name)} <small>(${esc(v.nature_label)})</small>
                <button class="link-btn" style="margin-inline-start:auto" onclick="$id('hrViolation').innerHTML=''">إغلاق ✕</button></div>
            <p>${esc(v.description)}</p>
            <p class="status-text">الوقوع ${esc(v.occurred_on)}${v.notified_on ? ` — الإخطار ${esc(v.notified_on)}` : ''}${v.issuer ? ` — ${esc(v.issuer)}` : ''}${v.claimed != null ? ` — المطالب به ${hrMoney(v.claimed)}` : ''}${v.external_paid_on ? ` — سُددت للجهة ${esc(v.external_paid_on)}` : ''}</p>
            <p><b>الحالة:</b> ${esc(v.status_label)}${v.liability_label ? ` — <b>المسؤولية:</b> ${esc(v.liability_label)}${v.decision_reason ? ` (${esc(v.decision_reason)})` : ''}` : ''}${v.approved_by ? ` — اعتمده ${esc(v.approved_by)}` : ''}</p>
            <table class="stack-table"><thead><tr><th>الموظف</th><th>الحصة</th><th>مسدد</th><th>مصرّح للراتب</th><th>المتبقي</th></tr></thead><tbody>
                ${v.employees.map((p) => `<tr><td data-label="الموظف">${esc(p.name_ar)}</td><td data-label="الحصة">${hrMoney(p.share)}</td><td data-label="مسدد">${hrMoney(p.paid)}</td><td data-label="للراتب">${hrMoney(p.authorized)}</td><td data-label="المتبقي"><b>${hrMoney(p.outstanding)}</b></td></tr>`).join('')}</tbody></table>
            <div class="db-actions" style="flex-wrap:wrap">
                ${can(['recorded']) ? btn('إخطار الموظف', `hrVioDo(${v.id}, 'notify')`) : ''}
                ${can(['notified', 'investigating']) ? btn('دفاع الموظف', `hrVioDo(${v.id}, 'defence')`) + btn('نتيجة التحقيق', `hrVioDo(${v.id}, 'investigation')`) : ''}
                ${can(['recorded', 'notified', 'investigating']) ? btn('القرار', `hrVioDecide(${v.id})`) : ''}
                ${can(['decided']) && hrVio.manager && (v.decided_by_id ?? null) !== (ME.id ?? null) ? btn('اعتماد القرار', `hrVioDo(${v.id}, 'approve')`) : ''}
                ${can(['decided', 'approved']) ? btn('اعتراض الموظف', `hrVioDo(${v.id}, 'appeal')`) : ''}
                ${can(['appealed']) && hrVio.manager ? btn('البت في الاعتراض', `hrVioRule(${v.id})`) : ''}
                ${can(['approved']) ? btn('تسوية', `hrVioSettle(${v.id})`) : ''}
                ${v.nature === 'external_fine' && !v.external_paid_on ? btn('سُددت للجهة الخارجية', `hrVioDo(${v.id}, 'external_paid')`) : ''}
                ${can(['recorded', 'notified', 'investigating', 'decided']) ? btn('إلغاء', `hrVioDo(${v.id}, 'cancel')`) : ''}
                ${btn('ملاحظة', `hrVioDo(${v.id}, 'note')`)}</div>
            <h5>الإجراءات</h5><ul class="status-text">${v.steps.map((s) => `<li>${esc(muscatTime(s.at))} — <b>${esc(s.kind_label)}</b>${s.text ? `: ${esc(s.text)}` : ''} <small>(${esc(s.by_name || '')})</small></li>`).join('')}</ul>
            ${v.settlements.length ? `<h5>التسويات</h5><ul class="status-text">${v.settlements.map((s) => `<li style="${s.reversed ? 'text-decoration:line-through' : ''}">${esc(s.name_ar)} — ${hrMoney(s.amount)} — ${esc(s.method_label)} — ${s.status === 'authorized' ? 'مصرّح — ينتظر مسير الرواتب' : `مدفوع ${esc(s.paid_on || '')}`}${s.reversed ? ` (معكوسة: ${esc(s.reverse_reason)})` : hrVio.manager ? ` <button class="link-btn" onclick="hrVioReverse(${v.id}, ${s.id})">عكس</button>` : ''}</li>`).join('')}</ul>` : ''}
        </div>`;
        $id('hrViolation').scrollIntoView({ behavior: 'smooth' });
    } catch (err) { tell(err.message); }
}

async function hrVioRefresh(id) { await loadHrViolations(); await hrOpenViolation(id); }

async function hrVioDo(id, action) {
    const prompts = { notify: 'كيف أُخطر الموظف؟ (كتابياً، تسليم باليد…)', defence: 'دفاع الموظف كما قدّمه (أو امتناعه بعد إخطاره):', investigation: 'نتيجة التحقيق:',
        approve: 'ملاحظة الاعتماد (اختياري):', appeal: 'نص اعتراض الموظف:', cancel: 'سبب الإلغاء:', note: 'الملاحظة:', external_paid: 'مرجع السداد للجهة الخارجية:' };
    const text = await askText(prompts[action], '', { multiline: action !== 'external_paid' });
    if (text === null || (!text && !['approve'].includes(action))) return;
    const body = action === 'external_paid' ? { reference: text } : { text };
    if (action === 'notify') { body.date = await askText('تاريخ الإخطار (YYYY-MM-DD، فارغ = اليوم):', ''); if (body.date === null) return; }
    try { await api('POST', `/api/admin/hr/violations/${id}/${action}`, body); await hrVioRefresh(id); } catch (err) { tell(err.message); }
}

async function hrVioDecide(id) {
    const v = (await api('GET', `/api/admin/hr/violations/${id}`)).violation;
    const liability = await hrPick('من يتحمل؟', hrVio.liability, '');
    if (!liability) return;
    const body = { liability };
    if (liability === 'employee' || liability === 'split') {
        body.shares = {};
        for (const p of v.employees) {
            const amt = await askText(`المبلغ على ${p.name_ar} (ر.ع، 0 إن لا شيء):`, '');
            if (amt === null) return;
            body.shares[p.employee_id] = amt || '0';
        }
    }
    body.reason = await askText('مبررات القرار:', '', { multiline: true });
    if (!body.reason) return;
    try { await api('POST', `/api/admin/hr/violations/${id}/decide`, body); await hrVioRefresh(id); } catch (err) { tell(err.message); }
}

async function hrVioRule(id) {
    const outcome = await hrPick('البت في الاعتراض:', { upheld: 'تأييد القرار', redecide: 'إعادة القرار (يعود للتحقيق)', cancel: 'إلغاء المسؤولية' }, '');
    if (!outcome) return;
    const text = await askText('المبررات:', '', { multiline: true });
    if (!text) return;
    try { await api('POST', `/api/admin/hr/violations/${id}/rule_appeal`, { outcome, text }); await hrVioRefresh(id); } catch (err) { tell(err.message); }
}

async function hrVioSettle(id) {
    const v = (await api('GET', `/api/admin/hr/violations/${id}`)).violation;
    const owing = v.employees.filter((p) => p.outstanding > 0);
    if (!owing.length) return tell('لا شيء متبقٍ');
    const pick = owing.length === 1 ? '1' : await askText(`الموظف:\n${owing.map((p, i) => `${i + 1}) ${p.name_ar} — المتبقي ${hrMoney(p.outstanding)}`).join('\n')}`, '1');
    const p = owing[Number(pick) - 1];
    if (!p) return;
    const amount = await askText(`المبلغ (المتبقي ${hrMoney(p.outstanding)}):`, String(p.outstanding));
    if (!amount) return;
    const method = await hrPick('الطريقة:', hrVio.settle_methods, '1');
    if (!method) return;
    const reference = await askText('المرجع (إيصال، تحويل…):', '');
    if (reference === null) return;
    try { await api('POST', `/api/admin/hr/violations/${id}/settle`, { employee_id: p.employee_id, amount, method, reference }); await hrVioRefresh(id); } catch (err) { tell(err.message); }
}

async function hrVioReverse(id, sid) {
    const reason = await askText('سبب عكس التسوية:', '');
    if (!reason) return;
    try { await api('POST', `/api/admin/hr/violations/${id}/settlements/${sid}/reverse`, { reason }); await hrVioRefresh(id); } catch (err) { tell(err.message); }
}

/* The deduction rules: written by a manager with their legal reference, approved by another one */
async function hrRules() {
    try {
        const r = await api('GET', '/api/admin/hr/deduction-rules');
        const list = r.rules.map((x) => `• [${x.status === 'approved' ? 'معتمدة' : x.status === 'draft' ? 'مسودة' : 'ملغاة'}] #${x.id} ${x.title} — ${x.nature_label} — من ${x.effective_from}${x.effective_to ? ` إلى ${x.effective_to}` : ''}${x.max_percent ? ` — حد ${x.max_percent}%` : ''}\n  المرجع: ${x.legal_reference}`).join('\n') || 'لا توجد قواعد — لا يُستقطع شيء من الراتب.';
        const choice = await askText(`قواعد الاستقطاع:\n${list}\n\nاكتب «جديد» لإضافة قاعدة، أو «اعتماد 3» أو «إلغاء 3»:`, '');
        if (!choice) return;
        const [cmd, num] = choice.trim().split(/\s+/);
        if (cmd === 'جديد') {
            const nature = await hrPick('الطبيعة:', hrVio.natures, '');
            if (!nature) return;
            const title = await askText('عنوان القاعدة:', '');
            if (!title) return;
            const legal_reference = await askText('المرجع القانوني (المادة والقرار) بعد مراجعة مختص:', '', { multiline: true });
            if (!legal_reference) return;
            const effective_from = await askText('تاريخ السريان (YYYY-MM-DD):', '');
            if (!effective_from) return;
            const max_percent = await askText('الحد الأقصى % من الأجر (اختياري):', '');
            if (max_percent === null) return;
            await api('POST', '/api/admin/hr/deduction-rules', { nature, title, legal_reference, effective_from, max_percent });
        } else if (cmd === 'اعتماد' || cmd === 'إلغاء') {
            await api('POST', `/api/admin/hr/deduction-rules/${Number(num)}/${cmd === 'اعتماد' ? 'approve' : 'retire'}`);
        }
        await loadHrViolations();
    } catch (err) { tell(err.message); }
}

/* =============================================================
   Phase 4 (3.78.0): commission policies with versions, the month's calculation, approval (src/hr-incentives.js)
   ============================================================= */
let hrInc = null;

const hrViewBeforeInc = hrView;
hrView = function (view) {
    hrViewBeforeInc(view);
    $id('hrIncentivesView').hidden = view !== 'incentives';
    if (view === 'incentives') loadHrIncentives();
};

async function loadHrIncentives() {
    try {
        if (!$id('hrIncMonth').value) $id('hrIncMonth').value = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7);
        const month = $id('hrIncMonth').value;
        hrInc = await api('GET', '/api/admin/hr/incentives/meta?month=' + month);
        const [p, t] = await Promise.all([api('GET', '/api/admin/hr/incentives/policies'), api('GET', '/api/admin/hr/incentives/transactions?month=' + month)]);
        const s = hrInc.summary;
        const mine = (id) => (id ?? null) === (ME.id ?? null);
        const toApprove = t.transactions.filter((x) => x.status === 'calculated' && !mine(x.calculated_by_id));
        $id('hrIncentives').innerHTML = `<div class="money-grid"><div><small>السياسات</small><strong>${s.policies}</strong></div><div><small>إصدارات بانتظار الاعتماد</small><strong>${s.versions_draft}</strong></div>
                <div><small>معاملات بانتظار الاعتماد</small><strong>${s.to_approve}</strong></div><div><small>بانتظار التكلفة</small><strong>${s.pending_cost}</strong></div>
                <div><small>المعتمد هذا الشهر</small><strong>${hrMoney(s.approved_bz / 1000)}</strong></div></div>
            ${(() => { const c = hrInc.cutover; return `<div class="card" style="margin:8px 0;padding:10px"><b>مصدر العمولات:</b>
                ${c && c.approved_at ? `السياسات من <b>${esc(c.month)}</b> — ما قبله في «المكافآت والعمولات» (اعتمده ${esc(c.proposed_by)} و${esc(c.approved_by)})`
                : c ? `مقترح الانتقال من ${esc(c.month)} (${esc(c.proposed_by)}) — بانتظار مدير آخر ${(c.proposed_by_id ?? null) !== (ME.id ?? null) ? '<button class="link-btn" onclick="hrIncCutoverApprove()">اعتماد الانتقال</button>' : ''}`
                : 'لم يُحدَّد شهر الانتقال — «المكافآت والعمولات» هي المصدر، والسياسات لا تُحتسب بعد. <button class="link-btn" onclick="hrIncCutover()">اقتراح شهر الانتقال</button>'}</div>`; })()}
            ${hrInc.conflicts && hrInc.conflicts.length ? `<div class="card" style="margin:8px 0;padding:10px;border-inline-start:4px solid var(--danger,#c0392b)"><b>⛔ تعارض سياسات بنفس الأولوية (${hrInc.conflicts.length})</b> — لم يُحتسب شيء من المجموعة ولا تُعتمد عمولات الشهر حتى يُحدَّد: أنهِ إحدى السياسات، أو اجعلها «قابلة للجمع»، أو غيّر مجموعتها.
                <ul class="status-text">${hrInc.conflicts.map((c) => `<li>${esc(c.event_key)} — ${esc((hrInc.users.find((u) => u.id === c.user_id) || {}).display_name || c.user_id || '')} — ${c.policies.map((id) => esc((p.policies.find((x) => x.id === id) || {}).name || id)).join(' ↔ ')}</li>`).join('')}</ul></div>` : ''}
            <h4>السياسات</h4>
            ${p.policies.length ? p.policies.map((x) => `<div class="card" style="margin:8px 0;padding:10px"><b>${esc(x.name)}</b> <small>(${esc(x.kind_label)})</small>
                <button class="link-btn" onclick="hrIncNewVersion(${x.id})">إصدار جديد</button>
                <ul class="status-text">${x.versions.map((v) => `<li>الإصدار ${v.version} — <b>${v.status === 'approved' ? 'معتمد' : v.status === 'draft' ? 'مسودة' : 'منتهٍ'}</b> — ${esc(v.basis_label)}
                    — ${v.fixed != null ? `${hrMoney(v.fixed)} ر.ع` : v.tiers ? `شرائح (${v.tier_mode === 'whole' ? 'على الإجمالي' : 'هامشية'}): ${v.tiers.map((x) => `${hrMoney(x.from_bz / 1000)}+ → ${x.percent}%`).join('، ')}` : `${v.rate_percent}%`}
                    ${v.threshold ? ` — الهدف ${hrMoney(v.threshold)}` : ''}${v.cap != null ? ` — السقف ${hrMoney(v.cap)}` : ''}
                    — من ${esc(v.effective_from)}${v.effective_to ? ` إلى ${esc(v.effective_to)}` : ''} — ${esc([...v.scope_names, ...(v.scope.roles || []).map((r) => ({ staff: 'كل الموظفين', marketer: 'كل المسوقين', technician: 'كل الفنيين', manager: 'كل المديرين' })[r] || r)].join('، '))}
                    ${v.split ? ` — توزيع: ${v.split.map((s) => `${s.percent}%`).join(' / ')}` : ''}
                    — مجموعة: ${esc(v.conflict_group || 'افتراضية (النوع والأساس)')}${v.stackable ? ' — <b>قابلة للجمع</b>' : ' — حصرية'}
                    ${v.overlaps && v.overlaps.length ? `<br><small>⚠️ تتداخل مع: ${v.overlaps.map((o) => `${esc(o.name)} (إ${o.version}${o.stackable ? '، قابلة للجمع' : ''})`).join('، ')} — يُحتسب الأخص (المحدد بالاسم قبل الدور)، والتساوي تعارض</small>` : ''}
                    ${v.status === 'draft' && !mine(v.created_by_id) ? `<button class="link-btn" onclick="hrIncVersion(${v.id}, 'approve')">اعتماد</button>` : ''}
                    ${v.status !== 'retired' ? `<button class="link-btn" onclick="hrIncVersion(${v.id}, 'retire')">إنهاء</button>` : ''}</li>`).join('')}</ul></div>`).join('')
                : '<p class="status-text">لا توجد سياسات. أنشئ سياسة، أو استورد الخطط الحالية من «المكافآت والعمولات» (تُنشأ مسودات).</p>'}
            <h4>معاملات ${esc(month)}</h4>
            ${toApprove.length ? `<button class="btn btn-accent btn-sm" onclick="hrIncApprove([${toApprove.map((x) => x.id).join(',')}])">اعتماد ${toApprove.length} معاملة</button>` : ''}
            ${t.transactions.length ? `<table class="stack-table"><thead><tr><th>المستفيد</th><th>السياسة</th><th>المصدر</th><th>الأساس</th><th>العمولة</th><th>الحالة</th></tr></thead><tbody>
                ${t.transactions.map((x) => `<tr><td data-label="المستفيد">${esc(x.user_name)}</td><td data-label="السياسة">${esc(x.policy_name)} <small>(إ${esc(x.detail.version)})</small></td>
                    <td data-label="المصدر">${esc(x.detail.invoice || x.detail.order || x.detail.month || x.event_key)}${x.detail.share_percent && x.detail.share_percent !== 100 ? ` <small>حصة ${x.detail.share_percent}%</small>` : ''}${x.detail.missing && x.detail.missing.length ? `<br><small>تكلفة ناقصة: ${esc(x.detail.missing.join('، '))}</small>` : ''}</td>
                    <td data-label="الأساس">${hrMoney(x.basis)}</td><td data-label="العمولة"><b>${hrMoney(x.amount)}</b>${x.note ? `<br><small>${esc(x.note)}</small>` : ''}</td>
                    <td data-label="الحالة">${esc(x.status_label)}${x.is_reversal ? ' (عكس)' : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="status-text">لا معاملات لهذا الشهر — اضغط «احتساب الشهر» بعد اعتماد سياسة.</p>'}`;
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

async function hrIncAskVersion(defaults = {}) {
    const basis = await hrPick('أساس الاحتساب:', hrInc.bases, '');
    if (!basis) return null;
    const body = { basis };
    if (basis === 'fixed_per_job') { body.fixed = await askText('المبلغ لكل أمر تركيب (ر.ع):', ''); if (!body.fixed) return null; }
    else {
        body.rate_percent = await askText('النسبة % (اتركها فارغة لاستخدام الشرائح في الأسس الشهرية):', defaults.rate_percent ?? '');
        if (body.rate_percent === null) return null;
        if (basis.startsWith('monthly_')) {
            body.threshold = await askText('الهدف الشهري (ر.ع، 0 = بلا هدف):', '0'); if (body.threshold === null) return null;
            if (!body.rate_percent) {
                const t = await askText('الشرائح فوق الهدف: «من:نسبة» مفصولة بفواصل، مثل 0:2, 1000:4', ''); if (!t) return null;
                body.tiers = t.split(/[,،]/).map((x) => { const [from, percent] = x.split(':'); return { from: (from || '0').trim(), percent: Number(percent) }; });
                body.tier_mode = await hrPick('طريقة الشرائح:', { marginal: 'هامشية (كل جزء بنسبته)', whole: 'على الإجمالي (نسبة الشريحة المبلوغة على الكل)' }, '1'); if (!body.tier_mode) return null;
            }
        }
    }
    const who = await askText(`على من تنطبق؟ أرقام الحسابات مفصولة بفواصل:\n${hrInc.users.map((u, i) => `${i + 1}) ${u.display_name}`).join('\n')}\nأو اكتب دوراً: staff / marketer / technician`, '');
    if (!who) return null;
    body.user_ids = who.split(/[,،\s]+/).map((n) => (hrInc.users[Number(n) - 1] || {}).id).filter(Boolean);
    body.roles = who.split(/[,،\s]+/).filter((r) => ['staff', 'marketer', 'technician'].includes(r));
    if (!basis.startsWith('monthly_') && await askYes('توزيع العمولة على فريق (بنسب)؟', { okLabel: 'نعم، فريق' })) {
        const s = await askText('التوزيع «رقم الحساب:النسبة» مفصولة بفواصل، مثل 1:60, 2:40 (المجموع 100):', '');
        if (!s) return null;
        body.split = s.split(/[,،]/).map((x) => { const [n, p] = x.split(':'); return { user_id: (hrInc.users[Number(n) - 1] || {}).id, percent: Number(p) }; });
    }
    body.cap = await askText('سقف الفترة لكل شخص (ر.ع، اختياري):', ''); if (body.cap === null) return null;
    body.conflict_group = await askText('مجموعة التعارض (اختياري — فارغ = النوع والأساس). سياستان في نفس المجموعة لا تُجمعان على نفس الحدث:', defaults.conflict_group || '');
    if (body.conflict_group === null) return null;
    body.stackable = await askYes('هل تُجمع هذه السياسة فوق غيرها من نفس المجموعة؟ (الافتراضي: لا — حصرية)', { okLabel: 'نعم، قابلة للجمع', cancelLabel: 'لا، حصرية' });
    body.effective_from = await askText('شهر بداية السريان (YYYY-MM):', $id('hrIncMonth').value); if (!body.effective_from) return null;
    return body;
}

async function hrIncNewPolicy() {
    const name = await askText('اسم السياسة:', '');
    if (!name) return;
    const kind = await hrPick('النوع:', hrInc.kinds, '1');
    if (!kind) return;
    const v = await hrIncAskVersion();
    if (!v) return;
    try { await api('POST', '/api/admin/hr/incentives/policies', { name, kind, ...v }); await loadHrIncentives(); } catch (err) { tell(err.message); }
}

async function hrIncNewVersion(policyId) {
    const v = await hrIncAskVersion();
    if (!v) return;
    try { await api('POST', `/api/admin/hr/incentives/policies/${policyId}/versions`, v); await loadHrIncentives(); } catch (err) { tell(err.message); }
}

async function hrIncVersion(id, action) {
    if (!await askYes(action === 'approve' ? 'اعتماد الإصدار؟ سيُحتسب به من شهر بدايته.' : 'إنهاء الإصدار؟ لا يُحتسب به بعد ذلك (ما احتُسب يبقى).')) return;
    try { await api('POST', `/api/admin/hr/incentives/versions/${id}/${action}`); await loadHrIncentives(); } catch (err) { tell(err.message); }
}

async function hrIncImport() {
    const effective_from = await askText('تسري المسودات المستوردة من شهر (YYYY-MM):', $id('hrIncMonth').value);
    if (!effective_from) return;
    try {
        const r = await api('POST', '/api/admin/hr/incentives/import', { effective_from });
        const label = { new: 'سياسة جديدة (مسودة)', new_version: 'إصدار جديد (مسودة) — المعتمد يبقى حتى يُعتمد', none: 'بلا تغيير' };
        tell(`الاستيراد: ${r.made} سياسة جديدة، ${r.drafted} إصدار جديد — كلها مسودات تحتاج اعتماد مدير آخر.\n${(r.report || []).map((x) => `• ${x.user}: ${label[x.change] || x.change}`).join('\n')}`);
        await loadHrIncentives();
    } catch (err) { tell(err.message); }
}

async function hrIncCutover() {
    const month = await askText('شهر الانتقال (YYYY-MM): من هذا الشهر تُحتسب العمولات بالسياسات فقط، وما قبله يبقى في «المكافآت والعمولات». يعتمده مدير آخر:', $id('hrIncMonth').value);
    if (!month) return;
    try { await api('POST', '/api/admin/hr/incentives/cutover', { month }); await loadHrIncentives(); } catch (err) { tell(err.message); }
}

async function hrIncCutoverApprove() {
    if (!await askYes(`اعتماد الانتقال من ${hrInc.cutover.month}؟ بعدها لا يعتمد «المكافآت والعمولات» هذا الشهر وما بعده، وتعديل الخطة هناك يُنشئ مسودة إصدار.`)) return;
    try { await api('POST', '/api/admin/hr/incentives/cutover/approve'); await loadHrIncentives(); } catch (err) { tell(err.message); }
}

async function hrIncCalculate() {
    try {
        const r = await api('POST', '/api/admin/hr/incentives/calculate', { month: $id('hrIncMonth').value });
        const x = r.result;
        tell(`الاحتساب: ${x.added} جديدة، ${x.updated} محدّثة، ${x.pending_cost} بانتظار التكلفة، ${x.reversals} عكس، ${x.voided} لاغية.`);
        await loadHrIncentives();
    } catch (err) { tell(err.message); }
}

async function hrIncApprove(ids) {
    if (!await askYes(`اعتماد ${ids.length} معاملة عمولة؟`)) return;
    try { await api('POST', '/api/admin/hr/incentives/transactions/approve', { ids }); await loadHrIncentives(); } catch (err) { tell(err.message); }
}

/* =============================================================
   Phase 5 (3.79.0): payroll — structures, monthly runs, approval, the bank CSV, payments, payslips (src/hr-payroll.js)
   ============================================================= */
let hrPayMeta = null;
let hrPayRunId = null;

const hrViewBeforePay = hrView;
hrView = function (view) {
    hrViewBeforePay(view);
    $id('hrPayrollView').hidden = view !== 'payroll';
    if (view === 'payroll') loadHrPayroll();
};

/* The payroll section alone also opens the HR tab (on its own view) */
const hrApplySectionsBeforePay = hrApplySections;
hrApplySections = function () {
    const r = hrApplySectionsBeforePay();
    const chip = document.querySelector('#hrViews .chip[data-view="payroll"]');
    if (chip) chip.hidden = !canSee('payroll');
    const rchip = document.querySelector('#hrViews .chip[data-view="reports"]');
    if (rchip) rchip.hidden = !(canSee('hr') || canSee('payroll') || canSee('hr_violations'));
    return r;
};
const loadHrBeforePay = loadHr;
loadHr = async function () {
    const { full, vio } = hrApplySections();
    if (!full && !vio && canSee('payroll')) return hrView('payroll');
    return loadHrBeforePay();
};

/* A protected file (PDF / CSV) with the session's token: a PDF opens, anything else downloads */
async function hrDownload(url, name) {
    try {
        const res = await fetch(url, { headers: hrAuth() });
        if (!res.ok) { let m = 'تعذر فتح الملف'; try { m = (await res.json()).error || m; } catch { /* not JSON */ } throw new Error(m); }
        const blobUrl = URL.createObjectURL(await res.blob());
        if (name) { const a = document.createElement('a'); a.href = blobUrl; a.download = name; document.body.appendChild(a); a.click(); a.remove(); }
        else window.open(blobUrl, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (err) { tell(err.message); }
}

async function loadHrPayroll() {
    try {
        hrPayMeta = await api('GET', '/api/admin/hr/payroll/meta');
        const r = await api('GET', '/api/admin/hr/payroll/runs');
        const spf = hrPayMeta.rules.filter((x) => x.status === 'approved');
        $id('hrPayroll').innerHTML = `${spf.length ? '' : '<p class="status-text">⚠️ لا توجد قاعدة حماية اجتماعية معتمدة — الموظف المشمول بها يظهر بخطأ مانع حتى تُضاف القاعدة بمرجعها الرسمي ويعتمدها مدير آخر.</p>'}
            ${r.runs.length ? `<table class="stack-table"><thead><tr><th>الفترة</th><th>النوع</th><th>الموظفون</th><th>الإجمالي</th><th>الصافي</th><th>المدفوع</th><th>الحالة</th><th></th></tr></thead><tbody>
                ${r.runs.map((x) => `<tr><td data-label="الفترة">${esc(x.period)}</td><td data-label="النوع">${x.kind === 'supplementary' ? 'تكميلي' : 'أساسي'}</td><td data-label="الموظفون">${x.employees}</td>
                    <td data-label="الإجمالي">${hrMoney(x.gross)}</td><td data-label="الصافي"><b>${hrMoney(x.net)}</b></td><td data-label="المدفوع">${hrMoney(x.paid)}</td>
                    <td data-label="الحالة">${esc(x.status_label)}</td><td><button class="link-btn" onclick="hrPayOpen(${x.id})">فتح</button></td></tr>`).join('')}</tbody></table>`
                : '<p class="status-text">لا توجد مسيرات بعد. اعتمد هياكل الرواتب أولاً ثم أنشئ مسير الشهر.</p>'}`;
        if (hrPayRunId) await hrPayOpen(hrPayRunId);
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

async function hrPayNewRun() {
    const period = await askText('فترة المسير (YYYY-MM):', new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7));
    if (!period) return;
    const kind = await hrPick('نوع المسير:', { regular: 'أساسي (واحد لكل شهر)', supplementary: 'تكميلي (تصحيح بعد اعتماد الأساسي)' }, '1');
    if (!kind) return;
    const pay_date = await askText('تاريخ استحقاق الدفع (YYYY-MM-DD، اختياري):', '');
    if (pay_date === null) return;
    try {
        const r = await api('POST', '/api/admin/hr/payroll/runs', { period: period.trim(), kind, pay_date: pay_date.trim() || undefined });
        hrPayRunId = r.run.id;
        await api('POST', `/api/admin/hr/payroll/runs/${r.run.id}/calculate`);
        await loadHrPayroll();
    } catch (err) { tell(err.message); }
}

function hrPayLine(l, editable) {
    const src = { structure: 'الهيكل', incentive: 'عمولة معتمدة', advance: 'قسط سلفة', violation: 'استقطاع مأذون', rule: 'قاعدة معتمدة', manual: 'يدوي', leave: 'إجازة معتمدة', overtime: 'عمل إضافي معتمد' }[l.source_type] || l.source_type;
    return `<li>${esc(l.name)}: <b>${hrMoney(l.amount)}</b> <small>(${esc(src)}${l.note ? ` — ${esc(l.note)}` : ''})</small>
        ${editable && l.manual ? `<button class="link-btn" onclick="hrPayRemoveLine(${l.id})">حذف</button>` : ''}</li>`;
}

async function hrPayOpen(id) {
    try {
        const run = (await api('GET', `/api/admin/hr/payroll/runs/${id}`)).run;
        hrPayRunId = run.id;
        const editable = ['draft', 'calculated', 'review'].includes(run.status);
        const mgr = hrPayMeta && hrPayMeta.manager;
        const mine = (run.calculated_by_id ?? null) === (ME.id ?? null);
        const btn = (cond, label, fn, cls = 'btn-outline') => (cond ? `<button class="btn ${cls} btn-sm" onclick="${fn}">${label}</button>` : '');
        $id('hrPayrollRun').innerHTML = `<div class="card" style="margin:10px 0;padding:12px">
            <h4>مسير ${esc(run.period)} ${run.kind === 'supplementary' ? '(تكميلي)' : ''} — ${esc(run.status_label)}
                <button class="link-btn" onclick="hrPayRunId=null;$id('hrPayrollRun').innerHTML=''">إغلاق ✕</button></h4>
            <div class="money-grid"><div><small>الإجمالي</small><strong>${hrMoney(run.gross)}</strong></div><div><small>الصافي</small><strong>${hrMoney(run.net)}</strong></div>
                <div><small>تكلفة على الشركة</small><strong>${hrMoney(run.employer_cost)}</strong></div><div><small>المدفوع</small><strong>${hrMoney(run.paid)}</strong></div></div>
            <div class="filter-row">
                ${btn(editable, '<i class="fas fa-calculator"></i> إعادة الاحتساب', `hrPayDo('calculate')`, 'btn-accent')}
                ${btn(editable, '<i class="fas fa-plus"></i> بند يدوي', 'hrPayAddLine()')}
                ${btn(run.status === 'calculated', 'إرسال للمراجعة', `hrPayDo('submit')`)}
                ${btn(mgr && run.status === 'review', 'إعادة للتعديل', `hrPayDo('reopen')`)}
                ${btn(mgr && ['calculated', 'review'].includes(run.status) && !mine, '<i class="fas fa-check"></i> اعتماد وإقفال', `hrPayDo('approve')`, 'btn-accent')}
                ${btn(mgr && ['approved', 'exported', 'partially_paid'].includes(run.status) && !run.batches.some((b) => b.status === 'open'), '<i class="fas fa-file-csv"></i> دفعة بنك (CSV بالمتبقي)', 'hrPayBatch()')}
                ${btn(mgr && ['approved', 'exported', 'partially_paid'].includes(run.status), '<i class="fas fa-money-bill-transfer"></i> تسجيل دفع الكل', 'hrPayPay()')}
                ${btn(run.status === 'paid', 'إغلاق المسير', `hrPayDo('close')`)}
            </div>
            ${run.stale_reason ? `<div class="card" style="margin:8px 0;padding:10px;border-inline-start:4px solid var(--danger,#c0392b)">⛔ <b>يحتاج إعادة احتساب قبل الاعتماد:</b> ${esc(run.stale_reason)} <small>(${esc(run.stale_at || '')})</small></div>` : ''}
            ${editable && mine && mgr ? '<p class="status-text">احتسبت هذا المسير — يعتمده مدير آخر.</p>' : ''}
            ${run.employees.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>الموظف</th><th>البنود</th><th>الإجمالي</th><th>الخصومات</th><th>الصافي</th><th>ملاحظات</th><th></th></tr></thead><tbody>
                ${run.employees.map((e) => `<tr><td data-label="الموظف">${esc(e.name_ar)}<br><small>${esc(e.emp_no || '')} — ${e.days_paid ?? ''} يوم</small></td>
                    <td data-label="البنود" style="white-space:normal"><ul class="status-text" style="margin:0;padding-inline-start:16px">${e.lines.map((l) => hrPayLine(l, editable)).join('')}</ul></td>
                    <td data-label="الإجمالي">${hrMoney(e.gross)}</td><td data-label="الخصومات">${hrMoney(e.deductions)}</td>
                    <td data-label="الصافي"><b>${hrMoney(e.net)}</b>${e.paid ? `<br><small>مدفوع ${hrMoney(e.paid)}</small>` : ''}</td>
                    <td data-label="ملاحظات" style="white-space:normal;min-width:160px;max-width:320px"><div>${e.errors.map((x) => `<div style="color:var(--danger,#c0392b)">⛔ ${esc(x)}</div>`).join('')}${e.warnings.map((x) => `<div>⚠️ ${esc(x)}</div>`).join('')}
                        ${e.bank ? `<small>${esc(e.bank.bank_name || '')} ${esc(e.bank.account || '')}</small>` : ''}</div></td>
                    <td>${['draft', 'calculated', 'review'].includes(run.status) ? '' : `<button class="link-btn" onclick="hrDownload('/api/admin/hr/payroll/runs/${run.id}/payslips/${e.employee_id}.pdf')">القسيمة</button>`}
                        ${mgr && ['approved', 'exported', 'partially_paid'].includes(run.status) && e.paid < e.net ? `<br><button class="link-btn" onclick="hrPayPay(${e.employee_id}, ${e.net - e.paid})">دفع</button>
                            <br><button class="link-btn" onclick="hrPayInstruction(${e.employee_id})">تعديل تعليمات الدفع</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
                : '<p class="status-text">لا موظفين في المسير — اضغط «إعادة الاحتساب» بعد اعتماد هياكل الرواتب.</p>'}
            ${run.batches.length ? `<h4>دفعات البنك</h4>${run.batches.map((b) => `<div class="card" style="margin:6px 0;padding:8px">
                <b>دفعة #${b.id}</b> — ${esc(b.status_label)} — ${hrMoney(b.total)} — ${esc(b.created_at)} — ${esc(b.created_by || '')}
                <button class="link-btn" onclick="hrDownload('/api/admin/hr/payroll/runs/${run.id}/bank-batches/${b.id}.csv', 'payroll-${esc(run.period)}-batch-${b.id}.csv')">تنزيل النسخة</button>
                ${mgr && b.status === 'open' ? `<button class="link-btn" onclick="hrPayReconcile(${b.id})">مطابقة كشف البنك</button> <button class="link-btn" onclick="hrPayCancelBatch(${b.id})">إلغاء الدفعة</button>` : ''}
                <ul class="status-text" style="margin:4px 0">${b.items.map((i) => `<li>${esc(i.name_ar)} — ${hrMoney(i.amount)} — ${{ pending: 'بانتظار البنك', paid: 'مدفوع', failed: 'فشل', cancelled: 'ملغى' }[i.status] || esc(i.status)}${i.reference ? ` — ${esc(i.reference)}` : ''}</li>`).join('')}</ul>
                ${b.exceptions.length ? `<div class="status-text">استثناءات لم تدخل الملف:<ul>${b.exceptions.map((x) => `<li>⚠️ ${esc(x.name_ar)} (${hrMoney(x.remaining)}) — ${esc(x.reason)}</li>`).join('')}</ul></div>` : ''}</div>`).join('')}` : ''}
            ${run.instruction_changes.length ? `<h4>تعديلات تعليمات الدفع</h4><ul class="status-text">${run.instruction_changes.map((c) => `<li>${esc((run.employees.find((e) => e.employee_id === c.employee_id) || {}).name_ar || c.employee_id)} — ${esc(c.reason)} — ${{ requested: 'بانتظار اعتماد مستقل', approved: 'معتمد', rejected: 'مرفوض' }[c.status] || esc(c.status)} — ${esc(c.requested_by || '')}
                ${mgr && c.status === 'requested' ? `<button class="link-btn" onclick="hrPayDecideInstruction(${c.id}, 'approve')">اعتماد</button> <button class="link-btn" onclick="hrPayDecideInstruction(${c.id}, 'reject')">رفض</button>` : ''}</li>`).join('')}</ul>` : ''}
            ${run.payments.length ? `<h4>الدفعات</h4><ul class="status-text">${run.payments.map((p) => `<li>${p.reversed_at ? '<s>' : ''}${esc(p.paid_on)} — ${hrMoney(p.amount)} — ${esc(p.reference)} — ${esc(p.recorded_by || '')}${p.batch_id ? ` — دفعة #${p.batch_id}` : ''}${p.reversed_at ? `</s> <small>معكوسة: ${esc(p.reverse_reason || '')}</small>` : ''}
                ${mgr && !p.reversed_at && run.status !== 'closed' ? `<button class="link-btn" onclick="hrPayReverse(${p.id})">عكس (خطأ تسجيل)</button>` : ''}</li>`).join('')}</ul>` : ''}
        </div>`;
    } catch (err) { tell(err.message); }
}

async function hrPayDo(what) {
    const ask = { approve: 'اعتماد المسير؟ يُقفل بعدها، وتُرحّل إليه العمولات والاستقطاعات. أي تصحيح لاحق بمسير تكميلي.', close: 'إغلاق المسير نهائياً؟', reopen: 'إعادة المسير للتعديل؟' }[what];
    if (ask && !await askYes(ask)) return;
    try { await api('POST', `/api/admin/hr/payroll/runs/${hrPayRunId}/${what}`); await loadHrPayroll(); } catch (err) { tell(err.message); await hrPayOpen(hrPayRunId); }
}

async function hrPayPickEmployee(list) {
    const pick = await askText(`رقم الموظف:\n${list.map((e, i) => `${i + 1}) ${e.name_ar}${e.emp_no ? ` (${e.emp_no})` : ''}`).join('\n')}`, '');
    if (!pick) return null;
    const e = list[Number(pick) - 1];
    if (!e) { tell('رقم غير صحيح'); return null; }
    return e;
}

async function hrPayAddLine() {
    const run = (await api('GET', `/api/admin/hr/payroll/runs/${hrPayRunId}`)).run;
    const e = await hrPayPickEmployee(run.employees.length ? run.employees.map((x) => ({ id: x.employee_id, name_ar: x.name_ar, emp_no: x.emp_no })) : hrPayMeta.employees);
    if (!e) return;
    const names = Object.fromEntries(hrPayMeta.components.filter((c) => hrPayMeta.manual.includes(c.code)).map((c) => [c.code, c.name]));
    const component = await hrPick('البند:', names, '');
    if (!component) return;
    const amount = await askText('المبلغ (ر.ع):', '');
    if (!amount) return;
    const reason = await askText('السبب والمرجع (إلزامي):', '');
    if (!reason) return;
    const body = { employee_id: e.id, component, amount, reason };
    if ((hrPayMeta.components.find((c) => c.code === component) || {}).category === 'deduction') {
        // A text reason alone is not enough: an approved deduction rule with its legal reference, and the document
        const rules = hrPayMeta.deduction_rules || [];
        if (!rules.length) { tell('لا توجد قاعدة استقطاع معتمدة — تُضاف من «المخالفات ← قواعد الاستقطاع» وتعتمد من مدير آخر.'); return; }
        const rule = await hrPick('قاعدة الاستقطاع المعتمدة:', Object.fromEntries(rules.map((r) => [r.id, `${r.title} — حد ${r.max_percent ?? '—'}% — ${r.legal_reference || ''}`])), '');
        if (!rule) return;
        body.rule_id = Number(rule);
        body.document_ref = await askText('رقم المستند أو القرار الذي يجيز الاستقطاع (إلزامي):', '');
        if (!body.document_ref) return;
    }
    try { await api('POST', `/api/admin/hr/payroll/runs/${hrPayRunId}/lines`, body); await loadHrPayroll(); } catch (err) { tell(err.message); }
}

async function hrPayRemoveLine(lineId) {
    if (!await askYes('حذف البند اليدوي؟')) return;
    try { await api('DELETE', `/api/admin/hr/payroll/runs/${hrPayRunId}/lines/${lineId}`); await loadHrPayroll(); } catch (err) { tell(err.message); }
}

async function hrPayPay(employeeId, left) {
    // One key per dialog: a double click or a resend is recorded once (HR-F03)
    const body = { idempotency_key: (crypto.randomUUID ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`) };
    if (employeeId) {
        body.employee_id = employeeId;
        body.amount = await askText('المبلغ المدفوع (ر.ع):', hrMoney(left));
        if (!body.amount) return;
    } else if (!await askYes('تسجيل دفع كل الصوافي المتبقية؟ سجّل فقط بعد أن يؤكد البنك التحويل.')) return;
    body.reference = await askText('مرجع التحويل أو الدفع (إلزامي):', '');
    if (!body.reference) return;
    body.paid_on = await askText('تاريخ الدفع (YYYY-MM-DD):', new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10));
    if (!body.paid_on) return;
    try { await api('POST', `/api/admin/hr/payroll/runs/${hrPayRunId}/pay`, body); await loadHrPayroll(); } catch (err) { tell(err.message); }
}

/* 3.82.1 — bank batches by the remaining amount, bank-statement reconciliation, reversals, payment instructions */
const hrPayPost = async (path, body) => { try { await api('POST', `/api/admin/hr/payroll/runs/${hrPayRunId}${path}`, body); await loadHrPayroll(); await hrPayOpen(hrPayRunId); } catch (err) { tell(err.message); } };

async function hrPayBatch() {
    if (!await askYes('إنشاء دفعة بنك بالمتبقي لكل موظف؟ تُحفظ نسخة الملف، ولا يُسجَّل دفع إلا بعد مطابقة كشف البنك. (ملف CSV عادي — ليس WPS)')) return;
    try {
        const r = await api('POST', `/api/admin/hr/payroll/runs/${hrPayRunId}/bank-batches`);
        if (r.exceptions && r.exceptions.length) tell(`استثناءات لم تدخل الملف (تحتاج تصحيحاً قبل الدفع):\n${r.exceptions.map((x) => `• ${x.name_ar}: ${x.reason}`).join('\n')}`);
        await hrDownload(`/api/admin/hr/payroll/runs/${hrPayRunId}/bank-batches/${r.batch_id}.csv`, `payroll-batch-${r.batch_id}.csv`);
        await loadHrPayroll(); await hrPayOpen(hrPayRunId);
    } catch (err) { tell(err.message); }
}

async function hrPayReconcile(batchId) {
    const run = (await api('GET', `/api/admin/hr/payroll/runs/${hrPayRunId}`)).run;
    const b = run.batches.find((x) => x.id === batchId);
    const paid_on = await askText('تاريخ التحويل حسب كشف البنك (YYYY-MM-DD):', new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10));
    if (!paid_on) return;
    const results = [];
    for (const i of b.items.filter((x) => x.status === 'pending')) {
        const st = await hrPick(`${i.name_ar} — ${hrMoney(i.amount)}:`, { paid: 'مدفوع حسب كشف البنك', failed: 'فشل/مرفوض', skip: 'لم يظهر بعد (يبقى معلقاً)' }, '');
        if (!st) return;
        if (st === 'skip') continue;
        const reference = st === 'paid' ? await askText('مرجع التحويل في كشف البنك (إلزامي):', '') : '';
        if (st === 'paid' && !reference) return;
        results.push({ employee_id: i.employee_id, status: st, reference, paid_on });
    }
    if (results.length) await hrPayPost(`/bank-batches/${batchId}/reconcile`, { results });
}

async function hrPayCancelBatch(batchId) {
    const reason = await askText('سبب إلغاء الدفعة (لم تُرسل للبنك، أو رُفض الملف كاملاً):', '');
    if (reason) await hrPayPost(`/bank-batches/${batchId}/cancel`, { reason });
}

async function hrPayReverse(paymentId) {
    const reason = await askText('سبب عكس الدفعة (خطأ تسجيل — يبقى السجل الأصلي ظاهراً):', '');
    if (reason) await hrPayPost(`/payments/${paymentId}/reverse`, { reason });
}

async function hrPayInstruction(employeeId) {
    const reason = await askText('سبب تعديل تعليمات الدفع (يُستخدم الحساب المعتمد حالياً بعد موافقة حساب آخر):', '');
    if (reason) await hrPayPost('/instructions', { employee_id: employeeId, reason });
}

async function hrPayDecideInstruction(changeId, action) {
    if (await askYes(action === 'approve' ? 'اعتماد تعديل تعليمات الدفع؟' : 'رفض التعديل؟')) await hrPayPost(`/instructions/${changeId}/${action}`);
}

/* Salary structures: dated, approved by a manager other than their author */
async function hrPayStructures(employeeId) {
    if (!hrPayMeta) hrPayMeta = await api('GET', '/api/admin/hr/payroll/meta');
    const e = employeeId ? hrPayMeta.employees.find((x) => x.id === employeeId) : await hrPayPickEmployee(hrPayMeta.employees);
    if (!e) return;
    try {
        const s = (await api('GET', `/api/admin/hr/payroll/structures/${e.id}`)).structures;
        hrPayRunId = null;
        $id('hrPayrollRun').innerHTML = `<div class="card" style="margin:10px 0;padding:12px"><h4>هياكل راتب ${esc(e.name_ar)}
                <button class="link-btn" onclick="$id('hrPayrollRun').innerHTML=''">إغلاق ✕</button></h4>
            <button class="btn btn-outline btn-sm" onclick="hrPayNewStructure(${e.id})"><i class="fas fa-plus"></i> هيكل جديد</button>
            ${s.length ? `<ul class="status-text">${s.map((x) => `<li>من ${esc(x.effective_from)}${x.effective_to ? ` إلى ${esc(x.effective_to)}` : ''} — <b>${x.status === 'approved' ? 'معتمد' : 'مسودة'}</b>
                — ${x.lines.map((l) => `${esc(l.name)} ${hrMoney(l.amount)}`).join('، ')} — المجموع <b>${hrMoney(x.fixed_total)}</b>${x.social_protection ? ' — مشمول بالحماية الاجتماعية' : ''}
                ${x.status === 'draft' && hrPayMeta.manager && (x.created_by_id ?? null) !== (ME.id ?? null) ? `<button class="link-btn" onclick="hrPayApproveStructure(${x.id}, ${e.id})">اعتماد</button>` : ''}</li>`).join('')}</ul>`
                : '<p class="status-text">لا يوجد هيكل راتب لهذا الموظف.</p>'}</div>`;
    } catch (err) { tell(err.message); }
}

async function hrPayNewStructure(employeeId) {
    const effective_from = await askText('تاريخ السريان (YYYY-MM-DD):', new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 8) + '01');
    if (!effective_from) return;
    const lines = {};
    for (const c of hrPayMeta.components.filter((x) => x.category === 'earning_fixed' && x.active)) {
        const v = await askText(`${c.name} (ر.ع)${c.code === 'BASIC' ? ' — إلزامي' : ' — اتركه فارغاً إن لم يوجد'}:`, '');
        if (v === null) return;
        lines[c.code] = v.trim();
    }
    const social_protection = await askYes('هل الموظف مشمول بالحماية الاجتماعية (عُماني)؟ يحتاج قاعدة معتمدة بمرجعها.', { okLabel: 'نعم، مشمول' });
    try { await api('POST', `/api/admin/hr/payroll/structures/${employeeId}`, { effective_from, lines, social_protection }); await hrPayStructures(employeeId); } catch (err) { tell(err.message); }
}

async function hrPayApproveStructure(id, employeeId) {
    if (!await askYes('اعتماد هيكل الراتب؟ ينهي الهيكل السابق في اليوم السابق لسريانه.')) return;
    try { await api('POST', `/api/admin/hr/payroll/structures/${id}/approve`); await hrPayStructures(employeeId); } catch (err) { tell(err.message); }
}

/* Social protection: no rate by default — each rule carries its official reference and is approved by another manager */
async function hrPayRules() {
    if (!hrPayMeta) hrPayMeta = await api('GET', '/api/admin/hr/payroll/meta');
    const comp = { SPF_EMP: 'اشتراك الموظف (يُخصم)', SPF_ER: 'مساهمة صاحب العمل (تكلفة)' };
    hrPayRunId = null;
    $id('hrPayrollRun').innerHTML = `<div class="card" style="margin:10px 0;padding:12px"><h4>قواعد الحماية الاجتماعية
            <button class="link-btn" onclick="$id('hrPayrollRun').innerHTML=''">إغلاق ✕</button></h4>
        <p class="status-text">لا توجد نسب افتراضية. أدخل النسب من صندوق الحماية الاجتماعية مع المرجع الرسمي، ويعتمدها مدير غير الذي كتبها.</p>
        ${hrPayMeta.manager ? '<button class="btn btn-outline btn-sm" onclick="hrPayNewRule()"><i class="fas fa-plus"></i> قاعدة جديدة</button>' : ''}
        ${hrPayMeta.rules.length ? `<ul class="status-text">${hrPayMeta.rules.map((r) => `<li>${esc(comp[r.component] || r.component)} — ${r.percent}% من ${esc(r.base_components.join(' + '))}
            — من ${esc(r.effective_from)} — <b>${r.status === 'approved' ? 'معتمدة' : r.status === 'draft' ? 'مسودة' : 'منتهية'}</b><br><small>${esc(r.legal_reference)}</small>
            ${hrPayMeta.manager && r.status === 'draft' && (r.created_by_id ?? null) !== (ME.id ?? null) ? `<button class="link-btn" onclick="hrPayRule(${r.id}, 'approve')">اعتماد</button>` : ''}
            ${hrPayMeta.manager && r.status !== 'retired' ? `<button class="link-btn" onclick="hrPayRule(${r.id}, 'retire')">إنهاء</button>` : ''}</li>`).join('')}</ul>` : '<p class="status-text">لا توجد قواعد.</p>'}</div>`;
}

async function hrPayNewRule() {
    const component = await hrPick('القاعدة:', { SPF_EMP: 'اشتراك الموظف (يُخصم من الصافي)', SPF_ER: 'مساهمة صاحب العمل (تكلفة على الشركة)' }, '');
    if (!component) return;
    const percent = await askText('النسبة % (من الصندوق):', '');
    if (!percent) return;
    const base = await askText('بنود أجر الاشتراك (رموز مفصولة بفواصل):', 'BASIC, HOUSING');
    if (!base) return;
    const legal_reference = await askText('المرجع الرسمي (القانون/القرار ورقم المادة) — إلزامي:', '');
    if (!legal_reference) return;
    const effective_from = await askText('شهر السريان (YYYY-MM):', new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7));
    if (!effective_from) return;
    try {
        await api('POST', '/api/admin/hr/payroll/rules', { component, percent: Number(percent), base_components: base.split(/[,،\s]+/).filter(Boolean).map((x) => x.toUpperCase()), legal_reference, effective_from });
        hrPayMeta = null; await hrPayRules();
    } catch (err) { tell(err.message); }
}

async function hrPayRule(id, action) {
    if (!await askYes(action === 'approve' ? 'اعتماد القاعدة؟ تُطبق على المسيرات من شهر سريانها.' : 'إنهاء القاعدة؟')) return;
    try { await api('POST', `/api/admin/hr/payroll/rules/${id}/${action}`); hrPayMeta = null; await hrPayRules(); } catch (err) { tell(err.message); }
}

/* «قسائم راتبي» in the wallet tab: the employee's own payslips of approved runs */
async function loadMyPayslips() {
    try {
        const r = await api('GET', '/api/admin/hr/me');
        const list = r.file && r.file.payslips ? r.file.payslips : [];
        $id('myPayslipsCard').hidden = !list.length;
        $id('myPayslips').innerHTML = list.map((p) => `<div class="filter-row"><span>${esc(p.period)}${p.kind === 'supplementary' ? ' (تكميلي)' : ''} — الصافي <b>${hrMoney(p.net)}</b> ${p.paid ? '✓ مدفوع' : ''}</span>
            <button class="link-btn" onclick="hrDownload('/api/admin/hr/me/payslips/${p.run_id}.pdf')">القسيمة PDF</button></div>`).join('');
    } catch { $id('myPayslipsCard').hidden = true; }
}
const switchTabBeforePay = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforePay(tabId);
    if (typeof online !== 'undefined' && !online) return;
    if (tabId === 'wallet') loadMyPayslips();
};

/* =============================================================
   Phase 6 (3.80.0): attendance, leave and balances, overtime, end of service (src/hr-time.js)
   ============================================================= */
let hrTm = null;
let hrTmTab = 'leaves';
const hrThisMonth = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7);
const hrToday = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);

const hrViewBeforeTime = hrView;
hrView = function (view) {
    hrViewBeforeTime(view);
    $id('hrTimeView').hidden = view !== 'time';
    if (view === 'time') loadHrTime();
};

function hrTimeTab(t) {
    hrTmTab = t;
    document.querySelectorAll('#hrTimeTabs .chip').forEach((c) => c.classList.toggle('on', c.dataset.t === t));
    loadHrTime();
}

const hrTmBtn = (label, fn, cls = 'btn-outline') => `<button class="btn ${cls} btn-sm" onclick="${fn}">${label}</button>`;
const hrTmMine = (id) => (id ?? null) === (ME.id ?? null);

async function loadHrTime() {
    try {
        if (!$id('hrTimeMonth').value) $id('hrTimeMonth').value = hrThisMonth();
        const month = $id('hrTimeMonth').value;
        hrTm = await api('GET', '/api/admin/hr/time/meta');
        const s = hrTm.summary;
        const head = `<div class="money-grid"><div><small>إجازات بانتظار المراجعة</small><strong>${s.leave_requested}</strong></div><div><small>عمل إضافي بانتظار الاعتماد</small><strong>${s.overtime_requested}</strong></div>
            <div><small>تسويات نهاية خدمة (مسودة)</small><strong>${s.settlements_draft}</strong></div></div>
            ${s.rest_days_set ? '' : '<p class="status-text">⚠️ لم تُحدد أيام الراحة الأسبوعية — تُحسب أيام الإجازة بكل أيام الأسبوع حتى تُضبط في «الإعدادات والقواعد».</p>'}`;
        let body = '';
        if (hrTmTab === 'leaves') {
            const r = await api('GET', '/api/admin/hr/time/leaves?month=' + month);
            body = `<div class="filter-row">${hrTmBtn('<i class="fas fa-plus"></i> طلب إجازة لموظف', 'hrTmNewLeave()', 'btn-accent')}${hrTmBtn('رصيد إجازات', 'hrTmAllocate()')}${hrTmBtn('أرصدة موظف', 'hrTmBalances()')}</div>
                ${r.leaves.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>الموظف</th><th>النوع</th><th>الفترة</th><th>أيام العمل</th><th>الحالة</th><th></th></tr></thead><tbody>
                ${r.leaves.map((l) => `<tr><td data-label="الموظف">${esc(l.name_ar)}</td><td data-label="النوع">${esc(l.type_name)} <small>(${l.pay_percent}% أجر)</small></td>
                    <td data-label="الفترة"><div>${esc(l.from_date)} ← ${esc(l.to_date)}<br><small>${l.calendar_days} يوماً تقويمياً</small>${l.reason ? `<br><small>${esc(l.reason)}</small>` : ''}</div></td><td data-label="أيام العمل">${l.work_days}</td>
                    <td data-label="الحالة"><div>${esc(l.status_label)}${l.decided_by ? `<br><small>${esc(l.decided_by)}${l.decision_note ? ` — ${esc(l.decision_note)}` : ''}</small>` : ''}</div></td>
                    <td>${l.status === 'requested' && !hrTmMine(l.requested_by_id) ? `<button class="link-btn" onclick="hrTmLeave(${l.id}, 'approve')">اعتماد</button> <button class="link-btn" onclick="hrTmLeave(${l.id}, 'reject')">رفض</button>` : ''}
                        ${['requested', 'approved'].includes(l.status) ? `<button class="link-btn" onclick="hrTmLeave(${l.id}, 'cancel')">إلغاء</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
                : '<p class="status-text">لا إجازات في هذا الشهر.</p>'}`;
        } else if (hrTmTab === 'attendance') {
            const r = await api('GET', '/api/admin/hr/time/attendance?month=' + month);
            body = `<div class="filter-row">${hrTmBtn('<i class="fas fa-plus"></i> تسجيل / تصحيح يوم', 'hrTmAttendance()', 'btn-accent')}${hrTmBtn('<i class="fas fa-file-import"></i> استيراد CSV', 'hrTmImport()')}</div>
                ${r.summary.length ? `<h4>ملخص الشهر (للمراجعة — لا خصم تلقائي)</h4><ul class="status-text">${r.summary.map((x) => `<li><b>${esc(x.name_ar)}</b>: حضور ${x.present}، تأخر ${x.late}، غياب ${x.absent}، بعذر ${x.excused}
                    ${x.uncovered_absences.length ? ` — <span style="color:var(--danger,#c0392b)">غياب بلا إجازة معتمدة: ${esc(x.uncovered_absences.join('، '))}</span>` : ''}</li>`).join('')}</ul>` : ''}
                ${r.rows.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>التاريخ</th><th>الموظف</th><th>الحضور</th><th>الانصراف</th><th>الحالة</th><th>المصدر</th></tr></thead><tbody>
                ${r.rows.map((a) => `<tr><td data-label="التاريخ">${esc(a.work_date)}</td><td data-label="الموظف">${esc(a.name_ar)}</td><td data-label="الحضور">${esc(a.check_in || '—')}</td><td data-label="الانصراف">${esc(a.check_out || '—')}</td>
                    <td data-label="الحالة"><div>${esc(a.status_label)}${a.note ? `<br><small>${esc(a.note)}</small>` : ''}${a.changes.length ? `<br><small>صُحّح ${a.changes.length} مرة — آخر سبب: ${esc(a.changes[a.changes.length - 1].reason)}</small>` : ''}</div></td>
                    <td data-label="المصدر">${a.source === 'import' ? 'استيراد' : 'يدوي'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="status-text">لا سجلات حضور لهذا الشهر.</p>'}`;
        } else if (hrTmTab === 'overtime') {
            const r = await api('GET', '/api/admin/hr/time/overtime?month=' + month);
            body = `<div class="filter-row">${hrTmBtn('<i class="fas fa-plus"></i> تسجيل عمل إضافي', 'hrTmOvertime()', 'btn-accent')}</div>
                ${r.overtime.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>الموظف</th><th>التاريخ</th><th>الساعات</th><th>السبب</th><th>الحالة</th><th></th></tr></thead><tbody>
                ${r.overtime.map((o) => `<tr><td data-label="الموظف">${esc(o.name_ar)}</td><td data-label="التاريخ"><div>${esc(o.work_date)}<br><small>${esc(o.kind_label)}</small></div></td><td data-label="الساعات">${o.hours}</td>
                    <td data-label="السبب"><div>${esc(o.reason)}<br><small>${esc(o.requested_by || '')}</small></div></td><td data-label="الحالة">${esc(o.status_label)}</td>
                    <td>${o.status === 'requested' && hrTm.manager && !hrTmMine(o.requested_by_id) ? `<button class="link-btn" onclick="hrTmOt(${o.id}, 'approve')">اعتماد</button> <button class="link-btn" onclick="hrTmOt(${o.id}, 'reject')">رفض</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
                : '<p class="status-text">لا عمل إضافي في هذا الشهر. القيمة تُحسب في المسير بالقاعدة المعتمدة.</p>'}`;
        } else if (hrTmTab === 'eos') {
            const r = await api('GET', '/api/admin/hr/time/settlements');
            body = `<div class="filter-row">${hrTmBtn('<i class="fas fa-plus"></i> إعداد تسوية نهائية', 'hrTmNewSettlement()', 'btn-accent')}</div>
                ${r.settlements.length ? r.settlements.map((x) => hrTmSettlementCard(x)).join('') : '<p class="status-text">لا توجد تسويات.</p>'}`;
        } else {
            const st = hrTm.settings;
            body = `<h4>أيام الراحة الأسبوعية والعطلات</h4>
                <p>${st.rest_days.length ? st.rest_days.map((d) => esc(st.weekdays[d])).join('، ') : 'غير محددة'} ${hrTm.manager ? `<button class="link-btn" onclick="hrTmRestDays()">تعديل</button>` : ''}</p>
                <ul class="status-text">${st.holidays.map((h) => `<li>${esc(h.holiday_on)} — ${esc(h.name)} ${hrTm.manager ? `<button class="link-btn" onclick="hrTmHoliday(${h.id})">حذف</button>` : ''}</li>`).join('')}</ul>
                ${hrTm.manager ? hrTmBtn('إضافة عطلة', 'hrTmHoliday()') : ''}
                <h4>أنواع الإجازات</h4><ul class="status-text">${hrTm.leave_types.map((t) => `<li><b>${esc(t.name)}</b> — ${t.pay_percent}% أجر — ${t.balance_tracked ? 'برصيد' : 'بلا رصيد'}${t.active ? '' : ' (موقوف)'}${t.legal_reference ? `<br><small>${esc(t.legal_reference)}</small>` : ''}
                    ${hrTm.manager ? `<button class="link-btn" onclick="hrTmTypeToggle(${t.id}, ${!t.active})">${t.active ? 'إيقاف' : 'تفعيل'}</button>` : ''}</li>`).join('')}</ul>
                ${hrTm.manager ? hrTmBtn('نوع إجازة جديد', 'hrTmNewType()') : ''}
                <h4>قواعد العمل الإضافي</h4>${hrTmRules(hrTm.overtime_rules, 'overtime-rules', (r) => `${esc(r.kind_label)} — × ${r.multiplier} — أجر الساعة = (${esc(r.base_components.join(' + '))}) ÷ ${r.hours_per_month} — من ${esc(r.effective_from)}`)}
                ${hrTm.manager ? hrTmBtn('قاعدة عمل إضافي', 'hrTmNewOtRule()') : ''}
                <h4>قواعد مكافأة نهاية الخدمة</h4>${hrTmRules(hrTm.eos_rules, 'eos-rules', (r) => `${esc(r.category_label)} — ${r.tiers.map((t) => `من السنة ${t.from_year}: ${t.days_per_year} يوماً/سنة`).join('، ')} — الأجر (${esc(r.base_components.join(' + '))}) ÷ ${r.days_per_month} — من ${esc(r.effective_from)}`)}
                ${hrTm.manager ? hrTmBtn('قاعدة نهاية خدمة', 'hrTmNewEosRule()') : ''}`;
        }
        $id('hrTime').innerHTML = head + body;
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

const hrTmRules = (rules, path, text) => (rules.length ? `<ul class="status-text">${rules.map((r) => `<li>${text(r)} — <b>${r.status === 'approved' ? 'معتمدة' : r.status === 'draft' ? 'مسودة' : 'منتهية'}</b><br><small>${esc(r.legal_reference)}</small>
    ${hrTm.manager && r.status === 'draft' && !hrTmMine(r.created_by_id) ? `<button class="link-btn" onclick="hrTmRule('${path}', ${r.id}, 'approve')">اعتماد</button>` : ''}
    ${hrTm.manager && r.status !== 'retired' ? `<button class="link-btn" onclick="hrTmRule('${path}', ${r.id}, 'retire')">إنهاء</button>` : ''}</li>`).join('')}</ul>` : '<p class="status-text">لا توجد قواعد — لا يُحسب المبلغ حتى تُعتمد قاعدة بمرجعها.</p>');

async function hrTmDo(method, url, body) { try { const r = await api(method, url, body); await loadHrTime(); return r; } catch (err) { tell(err.message); return null; } }
async function hrTmEmployee() { return hrPayPickEmployee(hrTm.employees); }

async function hrTmNewLeave() {
    const e = await hrTmEmployee(); if (!e) return;
    const type_id = await hrPick('نوع الإجازة:', Object.fromEntries(hrTm.leave_types.filter((t) => t.active).map((t) => [t.id, `${t.name} (${t.pay_percent}% أجر)`])), '');
    if (!type_id) return;
    const from_date = await askText('من (YYYY-MM-DD):', hrToday()); if (!from_date) return;
    const to_date = await askText('إلى (YYYY-MM-DD):', from_date); if (!to_date) return;
    const reason = await askText('السبب (اختياري):', ''); if (reason === null) return;
    await hrTmDo('POST', '/api/admin/hr/time/leaves', { employee_id: e.id, type_id: Number(type_id), from_date, to_date, reason });
}

async function hrTmLeave(id, action) {
    const body = {};
    if (action === 'reject' || action === 'cancel') { body.note = await askText(action === 'reject' ? 'سبب الرفض:' : 'سبب الإلغاء (اختياري):', ''); if (body.note === null || (action === 'reject' && !body.note)) return; }
    else if (!await askYes('اعتماد الإجازة؟ يُخصم من الرصيد، والإجازة بأجر ناقص تُخصم في المسير.')) return;
    await hrTmDo('POST', `/api/admin/hr/time/leaves/${id}/${action}`, body);
}

async function hrTmAllocate() {
    const e = await hrTmEmployee(); if (!e) return;
    const tracked = hrTm.leave_types.filter((t) => t.balance_tracked);
    const type_id = await hrPick('النوع:', Object.fromEntries(tracked.map((t) => [t.id, t.name])), '1'); if (!type_id) return;
    const year = await askText('السنة:', hrToday().slice(0, 4)); if (!year) return;
    const days = await askText('عدد الأيام (السالب للتصحيح):', ''); if (!days) return;
    const reason = await askText('السبب والمرجع (العقد، الاستحقاق المعتمد، رصيد مُرحّل):', ''); if (!reason) return;
    await hrTmDo('POST', '/api/admin/hr/time/allocations', { employee_id: e.id, type_id: Number(type_id), year: Number(year), days: Number(days), reason });
}

async function hrTmBalances() {
    const e = await hrTmEmployee(); if (!e) return;
    try {
        const r = await api('GET', `/api/admin/hr/time/balances/${e.id}?year=${hrToday().slice(0, 4)}`);
        tell(r.balances.length ? r.balances.map((b) => `${b.name}: الرصيد ${b.allocated} — المأخوذ ${b.taken} — قيد الطلب ${b.pending} — المتبقي ${b.left}`).join('\n') : 'لا أنواع برصيد');
    } catch (err) { tell(err.message); }
}

async function hrTmAttendance() {
    const e = await hrTmEmployee(); if (!e) return;
    const work_date = await askText('التاريخ (YYYY-MM-DD):', hrToday()); if (!work_date) return;
    const status = await hrPick('الحالة:', hrTm.attendance_states, '1'); if (!status) return;
    const check_in = ['present', 'late'].includes(status) ? await askText('وقت الحضور (HH:MM):', '') : '';
    if (check_in === null) return;
    const check_out = ['present', 'late'].includes(status) ? await askText('وقت الانصراف (HH:MM، اختياري):', '') : '';
    if (check_out === null) return;
    const reason = await askText('إن كان تصحيحاً ليوم مسجل: السبب الموثق (وإلا اتركه فارغاً):', ''); if (reason === null) return;
    await hrTmDo('POST', '/api/admin/hr/time/attendance', { employee_id: e.id, work_date, status, check_in, check_out, reason });
}

function hrTmImport() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.onchange = async () => {
        const f = input.files[0];
        if (!f) return;
        if (f.size > 1024 * 1024) { tell('الملف أكبر من 1MB'); return; }
        const csv = await f.text();
        try {
            const dry = await api('POST', '/api/admin/hr/time/attendance/import', { csv, dry_run: true });
            const msg = `سيُضاف ${dry.added} يوماً، ويتجاهل ${dry.duplicates} موجوداً، و${dry.errors.length} سطراً فيه خطأ:\n${dry.errors.slice(0, 15).map((x) => `سطر ${x.line}: ${x.error}`).join('\n')}`;
            if (!dry.added) { tell(msg); return; }
            if (!await askYes(msg + '\n\nاستيراد الأيام الصحيحة؟')) return;
            const r = await api('POST', '/api/admin/hr/time/attendance/import', { csv });
            tell(`أُضيف ${r.added} يوماً.`);
            await loadHrTime();
        } catch (err) { tell(err.message); }
    };
    input.click();
}

async function hrTmOvertime() {
    const e = await hrTmEmployee(); if (!e) return;
    const work_date = await askText('تاريخ العمل (YYYY-MM-DD):', hrToday()); if (!work_date) return;
    const hours = await askText('الساعات (أرباع الساعة):', ''); if (!hours) return;
    const kind = await hrPick('اليوم:', hrTm.overtime_kinds, '1'); if (!kind) return;
    const reason = await askText('السبب ومن كلّف به:', ''); if (!reason) return;
    await hrTmDo('POST', '/api/admin/hr/time/overtime', { employee_id: e.id, work_date, hours: Number(hours), kind, reason });
}

async function hrTmOt(id, action) {
    if (!await askYes(action === 'approve' ? 'اعتماد العمل الإضافي؟ يُحسب في مسير الشهر بالقاعدة المعتمدة.' : 'رفض العمل الإضافي؟')) return;
    await hrTmDo('POST', `/api/admin/hr/time/overtime/${id}/${action}`);
}

async function hrTmRule(path, id, action) {
    if (!await askYes(action === 'approve' ? 'اعتماد القاعدة؟' : 'إنهاء القاعدة؟')) return;
    await hrTmDo('POST', `/api/admin/hr/time/${path}/${id}/${action}`);
}

async function hrTmRestDays() {
    const v = await askText(`أرقام أيام الراحة مفصولة بفواصل:\n${hrTm.settings.weekdays.map((d, i) => `${i}) ${d}`).join('\n')}`, hrTm.settings.rest_days.join(','));
    if (v === null) return;
    await hrTmDo('POST', '/api/admin/hr/time/settings', { rest_days: v.split(/[,،\s]+/).filter((x) => x !== '').map(Number) });
}

async function hrTmHoliday(removeId) {
    if (removeId) { if (await askYes('حذف العطلة؟')) await hrTmDo('POST', '/api/admin/hr/time/settings', { remove_holiday: removeId }); return; }
    const date = await askText('تاريخ العطلة (YYYY-MM-DD):', ''); if (!date) return;
    const name = await askText('اسم العطلة:', ''); if (!name) return;
    await hrTmDo('POST', '/api/admin/hr/time/settings', { add_holiday: { date, name } });
}

async function hrTmNewType() {
    const name = await askText('اسم نوع الإجازة:', ''); if (!name) return;
    const pay_percent = await askText('نسبة الأجر أثناء الإجازة (0–100):', ''); if (!pay_percent) return;
    const balance_tracked = await askYes('هل لهذا النوع رصيد يُخصم منه؟', { okLabel: 'نعم، برصيد' });
    const legal_reference = await askText('المرجع (مادة القانون أو السياسة المعتمدة) — إلزامي:', ''); if (!legal_reference) return;
    await hrTmDo('POST', '/api/admin/hr/time/leave-types', { name, pay_percent: Number(pay_percent), balance_tracked, legal_reference });
}

async function hrTmTypeToggle(id, active) { await hrTmDo('POST', '/api/admin/hr/time/leave-types', { id, active }); }

async function hrTmAskBase(def) {
    const v = await askText(`بنود الأجر (رموز مفصولة بفواصل):\n${hrTm.components.map((c) => `${c.code} = ${c.name}`).join('\n')}`, def);
    return v ? v.split(/[,،\s]+/).filter(Boolean).map((x) => x.toUpperCase()) : null;
}

async function hrTmNewOtRule() {
    const kind = await hrPick('اليوم:', hrTm.overtime_kinds, '1'); if (!kind) return;
    const multiplier = await askText('معامل الأجر (مثل 1.25):', ''); if (!multiplier) return;
    const base_components = await hrTmAskBase('BASIC'); if (!base_components) return;
    const hours_per_month = await askText('ساعات العمل الشهرية التي يُقسم عليها الأجر:', ''); if (!hours_per_month) return;
    const legal_reference = await askText('المرجع الرسمي (مادة قانون العمل أو العقد) — إلزامي:', ''); if (!legal_reference) return;
    const effective_from = await askText('شهر السريان (YYYY-MM):', hrThisMonth()); if (!effective_from) return;
    await hrTmDo('POST', '/api/admin/hr/time/overtime-rules', { kind, multiplier: Number(multiplier), base_components, hours_per_month: Number(hours_per_month), legal_reference, effective_from });
}

async function hrTmNewEosRule() {
    const category = await hrPick('الفئة:', hrTm.eos_categories, ''); if (!category) return;
    const t = await askText('الشرائح «من سنة:أيام لكل سنة» مفصولة بفواصل، تبدأ من 0 (مثال للشكل فقط: 0:15, 3:30):', ''); if (!t) return;
    const tiers = t.split(/[,،]/).map((x) => { const [from_year, days_per_year] = x.split(':'); return { from_year: Number(from_year), days_per_year: Number(days_per_year) }; });
    const base_components = await hrTmAskBase('BASIC'); if (!base_components) return;
    const days_per_month = await askText('أيام الشهر التي يُقسم عليها الأجر:', ''); if (!days_per_month) return;
    const legal_reference = await askText('المرجع الرسمي — إلزامي (بعد التحقق من المختص):', ''); if (!legal_reference) return;
    const effective_from = await askText('تاريخ السريان (YYYY-MM-DD):', ''); if (!effective_from) return;
    await hrTmDo('POST', '/api/admin/hr/time/eos-rules', { category, tiers, base_components, days_per_month: Number(days_per_month), legal_reference, effective_from });
}

function hrTmSettlementCard(x) {
    const s = x.snapshot;
    const act = (a, label) => `<button class="link-btn" onclick="hrTmSettle(${x.id}, '${a}')">${label}</button>`;
    return `<div class="card" style="margin:8px 0;padding:10px"><b>${esc(x.name_ar)}</b> — آخر يوم ${esc(x.end_date)} — ${esc(x.reason_label)} — <b>${esc(x.status_label)}</b>
        <ul class="status-text">
            <li>مدة الخدمة: ${s.service_years ?? '—'} سنة — الفئة: ${esc(x.category_label)}</li>
            <li>مكافأة نهاية الخدمة: ${x.gratuity == null ? '<b>تحتاج قاعدة معتمدة / مراجعة قانونية</b>' : `<b>${hrMoney(x.gratuity)}</b> ر.ع (${s.gratuity.days} يوماً على أجر ${hrMoney(s.gratuity.wage)})`}</li>
            <li>مطالبات معتمدة للموظف: ${hrMoney(s.claims_owed_to_employee)} — عمولات لم تُرحَّل: ${hrMoney(s.commissions_unposted)}</li>
            <li>سلف غير مسددة: ${hrMoney(s.advances.reduce((t, a) => t + a.outstanding, 0))} — مخالفات غير مسوّاة: ${hrMoney(s.violations_outstanding)}</li>
            <li>عهد لم تُسترجع: ${s.assets.length ? esc(s.assets.map((a) => `${a.name} (${a.code})`).join('، ')) : 'لا يوجد'}</li>
            ${s.leave_left.length ? `<li>رصيد الإجازات: ${esc(s.leave_left.map((b) => `${b.name}: ${b.left}`).join('، '))}</li>` : ''}
        </ul>
        ${s.review.length ? `<p class="status-text">تحتاج مراجعة:</p><ul class="status-text">${s.review.map((r) => `<li>⚠️ ${esc(r)}</li>`).join('')}</ul>` : ''}
        ${x.status === 'draft' ? act('refresh', 'تحديث من السجلات') + ' ' + act('cancel', 'إلغاء') : ''}
        ${x.status === 'draft' && hrTm.manager && !hrTmMine(x.created_by_id) ? ' ' + act('approve', 'اعتماد') : ''}
        ${x.status === 'approved' && hrTm.manager && x.gratuity != null ? ' ' + act('pay', 'تسجيل دفع المكافأة') : ''}
        ${['approved', 'paid'].includes(x.status) ? ` <button class="link-btn" onclick="hrDownload('/api/admin/hr/time/settlements/${x.id}/statement.pdf')">كشف التسوية PDF</button>
            <button class="link-btn" onclick="hrDownload('/api/admin/hr/time/settlements/${x.id}/certificate.pdf')">شهادة خدمة PDF</button>` : ''}</div>`;
}

async function hrTmNewSettlement() {
    const e = await hrTmEmployee(); if (!e) return;
    const end_date = await askText('آخر يوم عمل (YYYY-MM-DD):', hrToday()); if (!end_date) return;
    const reason = await hrPick('سبب الانتهاء:', hrTm.eos_reasons, ''); if (!reason) return;
    const category = await hrPick('الفئة (لقاعدة المكافأة):', { omani: 'عماني', non_omani: 'غير عماني' }, ''); if (!category) return;
    const disable_login = await askYes('تعطيل دخول الموظف إلى النظام عند اعتماد التسوية؟ (السجلات تبقى)', { okLabel: 'نعم، عطّل الدخول' });
    const notes = await askText('ملاحظات (اختياري):', ''); if (notes === null) return;
    await hrTmDo('POST', '/api/admin/hr/time/settlements', { employee_id: e.id, end_date, reason, category, disable_login, notes });
}

async function hrTmSettle(id, action) {
    const body = {};
    if (action === 'approve' && !await askYes('اعتماد التسوية؟ تُعاد قراءة السجلات الآن، ويصبح الموظف «منتهية الخدمة» بتاريخه.')) return;
    if (action === 'cancel' && !await askYes('إلغاء مسودة التسوية؟')) return;
    if (action === 'pay') { body.reference = await askText('مرجع التحويل أو الدفع:', ''); if (!body.reference) return; }
    await hrTmDo('POST', `/api/admin/hr/time/settlements/${id}/${action}`, body);
}

/* «إجازاتي» in the wallet tab: the employee's balances, requests and overtime */
async function loadMyLeave() {
    try {
        const r = await api('GET', '/api/admin/hr/me/leave');
        window.__myLeaveTypes = r.types;
        $id('myLeaveCard').hidden = false;
        $id('myLeave').innerHTML = `${r.balances.length ? `<p>${r.balances.map((b) => `${esc(b.name)}: المتبقي <b>${b.left}</b> من ${b.allocated}${b.pending ? ` (قيد الطلب ${b.pending})` : ''}`).join(' — ')}</p>` : ''}
            <button class="btn btn-outline btn-sm" onclick="myLeaveRequest()"><i class="fas fa-plus"></i> طلب إجازة</button>
            ${r.leaves.length ? `<ul class="status-text">${r.leaves.slice(0, 10).map((l) => `<li>${esc(l.type_name)}: ${esc(l.from_date)} ← ${esc(l.to_date)} — <b>${esc(l.status_label)}</b>${l.decision_note ? ` (${esc(l.decision_note)})` : ''}
                ${l.status === 'requested' ? `<button class="link-btn" onclick="myLeaveCancel(${l.id})">إلغاء</button>` : ''}</li>`).join('')}</ul>` : ''}
            ${r.overtime.length ? `<p class="status-text">العمل الإضافي: ${r.overtime.slice(0, 5).map((o) => `${esc(o.work_date)} ${o.hours} س (${esc(o.status_label)})`).join('، ')}</p>` : ''}`;
    } catch { $id('myLeaveCard').hidden = true; }
}

async function myLeaveRequest() {
    const type_id = await hrPick('نوع الإجازة:', Object.fromEntries((window.__myLeaveTypes || []).map((t) => [t.id, t.name])), '');
    if (!type_id) return;
    const from_date = await askText('من (YYYY-MM-DD):', hrToday()); if (!from_date) return;
    const to_date = await askText('إلى (YYYY-MM-DD):', from_date); if (!to_date) return;
    const reason = await askText('السبب (اختياري):', ''); if (reason === null) return;
    try { await api('POST', '/api/admin/hr/me/leave', { type_id: Number(type_id), from_date, to_date, reason }); tell('أُرسل الطلب للمراجعة.'); await loadMyLeave(); } catch (err) { tell(err.message); }
}

async function myLeaveCancel(id) {
    if (!await askYes('إلغاء طلب الإجازة؟')) return;
    try { await api('POST', `/api/admin/hr/me/leave/${id}/cancel`); await loadMyLeave(); } catch (err) { tell(err.message); }
}

const switchTabBeforeTime = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforeTime(tabId);
    if (typeof online !== 'undefined' && !online) return;
    if (tabId === 'wallet') loadMyLeave();
};

/* =============================================================
   Phase 7 (3.81.0): dashboard, actual cost, reports, performance indicators, the employee's portal (src/hr-reports.js)
   ============================================================= */
const hrViewBeforeReports = hrView;
hrView = function (view) {
    hrViewBeforeReports(view);
    $id('hrReportsView').hidden = view !== 'reports';
    if (view === 'reports') loadHrReports();
};

const hrCard = (label, value, warn) => `<div><small>${label}</small><strong${warn ? ' style="color:var(--danger,#c0392b)"' : ''}>${value}</strong></div>`;

async function loadHrReports() {
    try {
        if (!$id('hrRepMonth').value) $id('hrRepMonth').value = hrThisMonth();
        const month = $id('hrRepMonth').value;
        const [d, list] = await Promise.all([api('GET', '/api/admin/hr/reports/dashboard?month=' + month), api('GET', '/api/admin/hr/reports')]);
        let html = '';
        if (d.people) {
            html += `<h4>الموظفون والوثائق</h4><div class="money-grid">${hrCard('فعّالون', d.people.active)}${hrCard('في إجازة', d.people.on_leave)}${hrCard('وثائق منتهية', d.people.docs_expired, d.people.docs_expired)}
                ${hrCard('وثائق قريبة الانتهاء', d.people.docs_expiring)}${hrCard('عقود تنتهي خلال 60 يوماً', d.people.contracts_ending)}${hrCard('حسابات بنكية بانتظار المراجعة', d.people.bank_pending)}</div>
                <p class="status-text">حسب القسم: ${d.people.by_department.map((x) => `${esc(x.name)} ${x.n}`).join('، ') || '—'} — حسب الفرع: ${d.people.by_branch.map((x) => `${esc(x.name)} ${x.n}`).join('، ') || '—'}</p>
                <h4>المال والعهد والدوام</h4><div class="money-grid">${hrCard('سلف غير مسددة', hrMoney(d.money.advances_outstanding))}${hrCard('مطالبات مفتوحة', hrMoney(d.money.claims_open))}
                ${hrCard('مصروفات الشركة هذا الشهر', hrMoney(d.money.expenses_month))}${hrCard('أصول مسلّمة', d.assets.assigned)}${hrCard('أصول تالفة/مفقودة', d.assets.review, d.assets.review)}
                ${hrCard('إجازات بانتظار المراجعة', d.time.leave_requested)}${hrCard('عمل إضافي بانتظار الاعتماد', d.time.overtime_requested)}${hrCard('في إجازة اليوم', d.time.on_leave_today)}</div>`;
        }
        if (d.payroll) {
            html += `<h4>الرواتب — ${esc(month)}</h4><div class="money-grid">${hrCard('الإجمالي المعتمد', hrMoney(d.payroll.gross))}${hrCard('الصافي', hrMoney(d.payroll.net))}${hrCard('المدفوع', hrMoney(d.payroll.paid))}
                ${hrCard('غير المدفوع', hrMoney(d.payroll.unpaid))}${hrCard('متأخر عن تاريخ الاستحقاق', hrMoney(d.payroll.late), d.payroll.late > 0)}${hrCard('حصة صاحب العمل', hrMoney(d.payroll.employer_cost))}
                ${hrCard('مسيرات غير معتمدة', d.payroll.runs_not_approved)}</div>
                <p class="status-text">تكلفة آخر 6 أشهر: ${d.cost_trend.map((x) => `${esc(x.month)}: ${hrMoney(x.total)}${x.incomplete ? ' (غير مكتمل)' : ''}`).join(' — ')}</p>
                <button class="btn btn-outline btn-sm" onclick="hrRepCost()"><i class="fas fa-coins"></i> تكلفة الموظفين لهذا الشهر</button><div id="hrRepCost"></div>`;
        }
        if (d.payroll) {
            try {
                const rd = await api('GET', '/api/admin/hr/reports/readiness');
                const icon = { ok: '✅', todo: '⛔', info: 'ℹ️' };
                html += `<details${rd.ready ? '' : ' open'}><summary><b>جاهزية التشغيل ${rd.ready ? '✅' : '— قرارات مطلوبة قبل أول مسير'}</b></summary>
                    <ul class="status-text">${rd.items.map((i) => `<li>${icon[i.status]} <b>${esc(i.label)}</b> — ${esc(i.detail)}${i.status !== 'ok' && i.where !== '—' ? ` <small>(${esc(i.where)})</small>` : ''}</li>`).join('')}</ul></details>`;
            } catch { /* readiness is optional on this screen */ }
            html += `<button class="btn btn-outline btn-sm" onclick="hrIntegrity()"><i class="fas fa-shield-halved"></i> تقرير السلامة المالية (للقراءة فقط)</button><div id="hrIntegrityBox"></div>`;
        }
        if (d.incentives) html += `<h4>العمولات — ${esc(month)}</h4><div class="money-grid">${hrCard('محسوبة بانتظار الاعتماد', hrMoney(d.incentives.calculated))}${hrCard('معتمدة', hrMoney(d.incentives.approved))}${hrCard('مدفوعة', hrMoney(d.incentives.paid))}${hrCard('غير مسددة (كل الفترات)', hrMoney(d.incentives.unpaid_all))}</div>`;
        if (d.violations) html += `<h4>المخالفات</h4><div class="money-grid">${hrCard('مفتوحة', d.violations.open)}${hrCard('بانتظار الاعتماد', d.violations.awaiting_approval)}${hrCard('اعتراضات', d.violations.appealed)}${hrCard('المبالغ المعتمدة', hrMoney(d.violations.approved_amount))}${hrCard('المسوّى', hrMoney(d.violations.settled_amount))}</div>`;
        if (canSee('hr')) html += `<h4>مؤشرات الأداء</h4><button class="btn btn-outline btn-sm" onclick="hrKpis()"><i class="fas fa-bullseye"></i> مؤشرات ${esc(month)}</button><div id="hrKpiBox"></div>`;
        html += `<h4>التقارير (CSV)</h4><div class="filter-row"><label>من <input type="month" id="hrRepFrom" value="${month}"></label><label>إلى <input type="month" id="hrRepTo" value="${month}"></label></div>
            <ul class="status-text">${list.reports.map((r) => `<li>${esc(r.title)}${r.period ? '' : ' <small>(الحالي)</small>'} — <button class="link-btn" onclick="hrRepPreview('${r.key}')">عرض</button>
                <button class="link-btn" onclick="hrRepCsv('${r.key}')">تنزيل CSV</button></li>`).join('')}</ul><div id="hrRepPreview"></div>`;
        $id('hrReports').innerHTML = html;
    } catch (err) { setStatus('hrStatusMsg', err.message, 'err'); }
}

const hrRepQuery = () => `from=${encodeURIComponent($id('hrRepFrom').value)}&to=${encodeURIComponent($id('hrRepTo').value)}`;
function hrRepCsv(key) { hrDownload(`/api/admin/hr/reports/${key}.csv?${hrRepQuery()}`, `hr-${key}.csv`); }

async function hrRepPreview(key) {
    try {
        const r = await api('GET', `/api/admin/hr/reports/${key}?${hrRepQuery()}`);
        $id('hrRepPreview').innerHTML = `<h4>${esc(r.title)} <small>(${r.total_rows} سطراً${r.total_rows > r.rows.length ? ` — يُعرض أول ${r.rows.length}، والكامل في CSV` : ''})</small></h4>
            ${r.rows.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr>${r.columns.map((c) => `<th>${esc(c[1])}</th>`).join('')}</tr></thead><tbody>
            ${r.rows.slice(0, 100).map((row) => `<tr>${r.columns.map((c) => `<td data-label="${esc(c[1])}">${esc(row[c[0]] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="status-text">لا بيانات للفترة.</p>'}`;
    } catch (err) { tell(err.message); }
}

async function hrRepCost() {
    try {
        const c = await api('GET', '/api/admin/hr/reports/cost-summary?month=' + $id('hrRepMonth').value);
        $id('hrRepCost').innerHTML = `${c.incomplete ? '<p class="status-text">⚠️ بعض الموظفين بلا مسير معتمد لهذا الشهر — الإجمالي غير مكتمل، لا يُبنى عليه حكم ربحية.</p>' : ''}
            <div class="money-grid">${hrCard('التكلفة (استحقاق)', hrMoney(c.total))}${hrCard('المدفوع نقداً (للمقارنة)', hrMoney(c.cash_paid))}</div>
            <p class="status-text">حسب القسم: ${c.by_department.map((x) => `${esc(x.name)} ${hrMoney(x.total)}`).join('، ')} — حسب مركز التكلفة: ${c.by_cost_center.map((x) => `${esc(x.name)} ${hrMoney(x.total)}`).join('، ')}</p>
            <div class="table-wrapper"><table class="stack-table"><thead><tr><th>الموظف</th><th>الأجور</th><th>صاحب العمل</th><th>مصروفات</th><th>تعويضات</th><th>الإجمالي</th><th>نقداً</th></tr></thead><tbody>
            ${c.employees.map((e) => `<tr><td data-label="الموظف">${esc(e.name_ar)}${e.incomplete ? ' <small>(غير مكتمل)</small>' : ''}</td><td data-label="الأجور">${hrMoney(e.wages)}</td><td data-label="صاحب العمل">${hrMoney(e.employer_cost)}</td>
                <td data-label="مصروفات">${hrMoney(e.expenses)}</td><td data-label="تعويضات">${hrMoney(e.claims)}</td><td data-label="الإجمالي"><b>${hrMoney(e.total)}</b></td><td data-label="نقداً">${hrMoney(e.cash_paid)}</td></tr>`).join('')}</tbody></table></div>`;
    } catch (err) { tell(err.message); }
}

let hrKpiData = null;
async function hrKpis() {
    try {
        const period = $id('hrRepMonth').value;
        hrKpiData = await api('GET', '/api/admin/hr/kpis?period=' + period);
        const mine = (id) => (id ?? null) === (ME.id ?? null);
        $id('hrKpiBox').innerHTML = `<p class="status-text">المؤشر يُقرأ من مصدره، أو يُدخل يدوياً بمرجعه. البيانات الناقصة «غير كافية» ولا تعني أداءً ضعيفاً، ولا يترتب على المؤشر جزاء.</p>
            <div class="filter-row"><button class="btn btn-outline btn-sm" onclick="hrKpiNew()">مؤشر جديد</button><button class="btn btn-accent btn-sm" onclick="hrKpiSet()">نتيجة موظف</button></div>
            <ul class="status-text">${hrKpiData.kpis.map((k) => `<li><b>${esc(k.name)}</b>${k.unit ? ` (${esc(k.unit)})` : ''} — ${esc(k.source_label)}${k.active ? '' : ' (موقوف)'}</li>`).join('') || '<li>لا مؤشرات بعد.</li>'}</ul>
            ${hrKpiData.results.length ? `<div class="table-wrapper"><table class="stack-table"><thead><tr><th>الموظف</th><th>المؤشر</th><th>المستهدف</th><th>الفعلي</th><th>الإنجاز</th><th>الحالة</th><th></th></tr></thead><tbody>
            ${hrKpiData.results.map((r) => `<tr><td data-label="الموظف">${esc(r.name_ar)}</td><td data-label="المؤشر">${esc(r.kpi_name)}</td><td data-label="المستهدف">${r.target ?? '—'}</td>
                <td data-label="الفعلي"><div>${r.actual ?? '<b>بيانات غير كافية</b>'}${r.data_note ? `<br><small>${esc(r.data_note)}</small>` : ''}</div></td><td data-label="الإنجاز">${r.achievement != null ? r.achievement + '%' : '—'}</td>
                <td data-label="الحالة">${esc(r.status_label)}</td><td>${r.status === 'draft' && r.actual != null && !mine(r.created_by_id) ? `<button class="link-btn" onclick="hrKpiApprove(${r.id})">اعتماد</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
    } catch (err) { tell(err.message); }
}

async function hrKpiNew() {
    const name = await askText('اسم المؤشر:', ''); if (!name) return;
    const source = await hrPick('مصدر البيانات:', hrKpiData.sources, ''); if (!source) return;
    const unit = await askText('الوحدة (اختياري):', ''); if (unit === null) return;
    const department = await askText('القسم (اختياري):', ''); if (department === null) return;
    try { await api('POST', '/api/admin/hr/kpis', { name, source, unit, department }); await hrKpis(); } catch (err) { tell(err.message); }
}

async function hrKpiSet() {
    const e = await hrPayPickEmployee(hrKpiData.employees); if (!e) return;
    const kpi_id = await hrPick('المؤشر:', Object.fromEntries(hrKpiData.kpis.filter((k) => k.active).map((k) => [k.id, k.name])), ''); if (!kpi_id) return;
    const k = hrKpiData.kpis.find((x) => String(x.id) === String(kpi_id));
    const target = await askText('المستهدف:', ''); if (target === null) return;
    const weight = await askText('الوزن % (اختياري):', ''); if (weight === null) return;
    const body = { kpi_id: Number(kpi_id), employee_id: e.id, period: $id('hrRepMonth').value, target, weight };
    if (k.source === 'manual') {
        body.actual = await askText('القيمة الفعلية:', ''); if (body.actual === null) return;
        body.data_note = await askText('مصدر القيمة (تقرير، سجل، ملاحظة المشرف):', ''); if (body.data_note === null) return;
    }
    try { await api('POST', '/api/admin/hr/kpis/results', body); await hrKpis(); } catch (err) { tell(err.message); }
}

async function hrKpiApprove(id) {
    if (!await askYes('اعتماد النتيجة؟ لا تُعدَّل بعد ذلك.')) return;
    try { await api('POST', `/api/admin/hr/kpis/results/${id}/approve`); await hrKpis(); } catch (err) { tell(err.message); }
}

/* «ملفي الوظيفي» in the wallet tab: the employee's own advances, claims, custody, commissions, results and notified violations */
async function loadMyPortal() {
    try {
        const [p, me] = await Promise.all([api('GET', '/api/admin/hr/me/portal'), api('GET', '/api/admin/hr/me')]);
        const v = (me.file && me.file.violations) || [];
        const docs = (me.file && me.file.documents) || [];
        $id('myPortalCard').hidden = false;
        $id('myPortal').innerHTML = `<div class="filter-row"><button class="btn btn-outline btn-sm" onclick="myAdvance()">طلب سلفة</button><button class="btn btn-outline btn-sm" onclick="myClaim()">طلب تعويض مصروف</button></div>
            ${docs.length ? `<p class="status-text">وثائقي: ${docs.map((d) => `${esc(d.type_name || '')} ${d.expiry_date ? `(تنتهي ${esc(d.expiry_date)})` : ''}`).join('، ')}</p>` : ''}
            ${p.advances.length ? `<p class="status-text">سلفي: ${p.advances.map((a) => `#${a.id} ${hrMoney(a.amount)} — ${esc(a.status_label)}${a.outstanding ? ` — المتبقي ${hrMoney(a.outstanding)}` : ''}`).join('، ')}</p>` : ''}
            ${p.claims.length ? `<p class="status-text">تعويضاتي: ${p.claims.slice(0, 5).map((c) => `${esc(c.expense_date)} ${hrMoney(c.amount)} (${esc(c.status_label)})`).join('، ')}</p>` : ''}
            ${p.assets.length ? `<p class="status-text">العهد التي معي: ${p.assets.map((a) => `${esc(a.description)} (${esc(a.code)})`).join('، ')}</p>` : ''}
            ${p.commissions.length ? `<p class="status-text">عمولاتي: ${p.commissions.slice(0, 8).map((c) => `${esc(c.period)} ${esc(c.policy)}${c.basis ? ` — ${esc(c.basis)}` : ''}: ${hrMoney(c.amount)}`).join('، ')}</p>` : ''}
            ${p.kpis.length ? `<p class="status-text">مؤشراتي المعتمدة: ${p.kpis.slice(0, 6).map((k) => `${esc(k.period)} ${esc(k.name)}: ${k.actual}${k.target ? ` من ${k.target}` : ''}`).join('، ')}</p>` : ''}
            ${v.length ? `<h4>مخالفات أُبلغت بها</h4><ul class="status-text">${v.map((x) => `<li>${esc(x.internal_no || '#' + x.id)} — ${esc(x.type_name || '')} — ${esc(x.status_label)}${x.my_share ? ` — حصتي ${hrMoney(x.my_share)}` : ''}
                ${['notified', 'investigating'].includes(x.status) ? `<button class="link-btn" onclick="myVio(${x.id}, 'defence')">تقديم إفادتي</button>` : ''}
                ${['decided', 'approved'].includes(x.status) ? `<button class="link-btn" onclick="myVio(${x.id}, 'appeal')">اعتراض</button>` : ''}</li>`).join('')}</ul>` : ''}`;
    } catch { $id('myPortalCard').hidden = true; }
}

async function myAdvance() {
    const amount = await askText('مبلغ السلفة (ر.ع):', ''); if (!amount) return;
    const installments = await askText('عدد الأقساط المقترح:', '1'); if (!installments) return;
    const first_month = await askText('شهر أول قسط (YYYY-MM):', hrThisMonth()); if (!first_month) return;
    const reason = await askText('السبب:', ''); if (!reason) return;
    try { await api('POST', '/api/admin/hr/me/advance', { amount, installments: Number(installments), first_month, reason }); tell('أُرسل الطلب — يعتمده حساب آخر.'); await loadMyPortal(); } catch (err) { tell(err.message); }
}

async function myClaim() {
    const amount = await askText('المبلغ (ر.ع):', ''); if (!amount) return;
    const category = await askText('الفئة (مثل: نقل ووقود):', ''); if (!category) return;
    const expense_date = await askText('تاريخ المصروف (YYYY-MM-DD):', hrToday()); if (!expense_date) return;
    const reason = await askText('السبب:', ''); if (!reason) return;
    try { await api('POST', '/api/admin/hr/me/claim', { amount, category, expense_date, reason }); tell('أُرسلت المطالبة — سلّم الإيصال للموارد البشرية.'); await loadMyPortal(); } catch (err) { tell(err.message); }
}

async function myVio(id, action) {
    const text = await askText(action === 'defence' ? 'اكتب إفادتك (تُضاف إلى ملف المخالفة كما كتبتها):' : 'اكتب نص اعتراضك:', '');
    if (!text) return;
    try { await api('POST', `/api/admin/hr/me/violations/${id}/${action}`, { text }); tell('سُجّل نصك.'); await loadMyPortal(); } catch (err) { tell(err.message); }
}

const switchTabBeforePortal = window.switchTab;
window.switchTab = function (tabId) {
    switchTabBeforePortal(tabId);
    if (typeof online !== 'undefined' && !online) return;
    if (tabId === 'wallet') loadMyPortal();
};

/* 3.82.1 — financial integrity (managers, read-only): what needs a decision; nothing is reversed or deleted from here */
async function hrIntegrity() {
    try {
        const r = await api('GET', '/api/admin/hr/reports/integrity');
        const icon = { ok: '✅', blocker: '⛔', review: '⚠️', info: 'ℹ️' };
        const cell = (v) => (v && typeof v === 'object' ? esc(JSON.stringify(v)) : esc(v ?? ''));
        $id('hrIntegrityBox').innerHTML = `<div class="card" style="margin:8px 0;padding:10px"><b>${r.blockers ? `⛔ ${r.blockers} بند مانع` : '✅ لا بنود مانعة'}</b>
            <small>— للقراءة فقط: كل تصحيح تاريخي بقرار واعتماد مستقل، ولا يُعكس شيء تلقائياً.</small>
            <ul class="status-text">${r.findings.map((f) => `<li>${icon[f.level]} <b>${esc(f.finding)}</b>${f.count ? ` — ${f.count}` : ''}
                ${f.rows.length ? `<details><summary>التفاصيل</summary><ul>${f.rows.map((row) => `<li>${Object.entries(row).map(([k, v]) => `${esc(k)}: ${cell(k.endsWith('_bz') ? hrMoney(v / 1000) : v)}`).join(' — ')}</li>`).join('')}</ul></details>` : ''}</li>`).join('')}</ul></div>`;
    } catch (err) { tell(err.message); }
}
