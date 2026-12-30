/* =============================================================
   Database backup as an Excel file, and restore from it.
   - One sheet per table (Arabic sheet names; row 1 = column names).
   - Restore replaces all the data in one transaction; a copy of the
     current data is saved first, so a restore can always be undone.
   - Automatic daily backups are kept next to the database file.
   - Staff accounts are saved with their password HASHES only (never a
     password, never an environment secret, never a two-step sign-in
     secret); login sessions are not saved, and every session ends after a
     successful restore. Accounts and outgoing Webhooks keep their current
     live secrets when a backup is restored.
   Petty cash books and requests are saved, and the receipt photos in their
   own sheet (Base64 in pieces); a file without that sheet keeps the current photos.
   Logs (webhook deliveries, incoming webhook requests, AI conversation
   history, temporary agent pauses) are not included; the webhook delivery
   log is emptied when the webhooks are replaced, so it never points at a
   webhook of another backup.
   ============================================================= */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
// Loaded when a backup is made or read, not at start (it is the heaviest library)
let excel = null;
const xl = () => (excel = excel || require('exceljs'));
const { resolveDbPath } = require('./db');

/* Parents before children (insert order); delete runs in reverse */
const TABLES = [
    ['settings', 'الإعدادات'],
    ['products', 'المنتجات'],
    ['purchases', 'المشتريات'],
    ['price_history', 'سجل الأسعار'],
    ['quotes', 'عروض الأسعار'],
    ['invoices', 'الفواتير'],
    ['payments', 'الدفعات'],
    // 3.84.0: credit notes (returns) and cash refunds on invoices
    ['credit_notes', 'الإشعارات الدائنة'],
    ['invoice_refunds', 'استردادات العملاء'],
    // 3.85.0: suppliers and purchasing
    ['suppliers', 'الموردون'],
    ['purchase_orders', 'أوامر الشراء'],
    ['purchase_order_lines', 'بنود أوامر الشراء'],
    ['goods_receipts', 'استلامات المشتريات'],
    ['goods_receipt_lines', 'بنود الاستلامات'],
    ['supplier_bills', 'فواتير الموردين'],
    ['supplier_bill_lines', 'بنود فواتير الموردين'],
    ['supplier_payments', 'مدفوعات الموردين'],
    ['supplier_payment_allocations', 'توزيع مدفوعات الموردين'],
    // Inventory (3.86.0)
    ['warehouses', 'المستودعات'],
    ['stock_items', 'أصناف المخزون'],
    ['stock_docs', 'مستندات المخزون'],
    ['stock_moves', 'حركات المخزون'],
    ['stock_reservations', 'حجوزات المخزون'],
    ['stocktakes', 'الجرد'],
    ['stocktake_lines', 'بنود الجرد'],
    // The costs typed with the free lines of quotes (3.89.0)
    ['free_line_costs', 'تكلفة البنود الحرة'],
    // Materials lists (3.87.0)
    ['materials_settings', 'إعدادات قائمة المواد'],
    ['work_order_materials', 'قوائم مواد أوامر العمل'],
    ['invoice_revisions', 'تعديلات الفواتير'],
    ['work_orders', 'أوامر العمل'],
    ['work_order_events', 'سجل أوامر العمل'],
    ['service_requests', 'طلبات المواعيد'],
    ['webhooks', 'Webhooks'],
    ['shutter_types', 'أنواع البوابات'],
    ['shutter_variants', 'السماكات'],
    ['shutter_colors', 'الألوان'],
    ['accessory_groups', 'مجموعات الإكسسوارات'],
    ['accessory_options', 'فئات الإكسسوارات'],
    ['governorates', 'المحافظات'],
    ['regions', 'الولايات'],
    ['overhead_sizes', 'مقاسات الأوفرهيد'],
    ['overhead_motors', 'محركات الأوفرهيد'],
    ['overhead_types', 'أوصاف أنواع الأوفرهيد'],
    ['bonus_months', 'المكافآت المعتمدة'],
    ['knowledge_items', 'قاعدة المعرفة'],
    ['motor_sections', 'أقسام المكائن'],
    ['motor_items', 'مكائن البوابات'],
    ['motor_extra_fees', 'رسوم المكائن الإضافية'],
    ['staff_users', 'حسابات الموظفين'],
    ['wallet_requests', 'طلبات العهدة'],
    ['wallet_entries', 'دفاتر العهدة'],
    ['customers', 'العملاء'],
    ['leads', 'متابعة العملاء'],
    ['lead_assignments', 'سجل إسناد المتابعة'],
    ['lead_messages', 'رسائل العملاء'],
    ['lead_notes', 'تقارير المتابعة'],
    ['customer_external_refs', 'أرقام العملاء في الأنظمة الأخرى'],
    // 3.83.0: a customer's contacts, and the imports (each row's decision, for review and rollback)
    ['customer_contacts', 'جهات اتصال العملاء'],
    ['import_batches', 'دفعات استيراد العملاء'],
    ['import_rows', 'سطور استيراد العملاء'],
    // الموارد البشرية (3.75.0) — the documents' files are not in the workbook (see docs/hr)
    ['hr_document_types', 'أنواع وثائق الموظفين'],
    ['hr_employees', 'الموظفون'],
    ['hr_employee_history', 'سجل خدمة الموظفين'],
    ['hr_contracts', 'عقود الموظفين'],
    ['hr_documents', 'وثائق الموظفين'],
    // Phase 2 (3.76.0)
    ['hr_expenses', 'مصروفات الموظفين'],
    ['hr_advances', 'السلف'],
    ['hr_advance_installments', 'أقساط السلف'],
    ['hr_advance_repayments', 'سداد السلف'],
    ['hr_assets', 'الأصول'],
    ['hr_asset_assignments', 'تسليم الأصول'],
    ['hr_asset_events', 'سجل الأصول'],
    // Phase 3 (3.77.0)
    ['hr_violation_types', 'أنواع المخالفات'],
    ['hr_deduction_rules', 'قواعد الاستقطاع'],
    ['hr_violations', 'المخالفات'],
    ['hr_violation_employees', 'موظفو المخالفات'],
    ['hr_violation_steps', 'إجراءات المخالفات'],
    ['hr_violation_settlements', 'تسويات المخالفات'],
    // Phase 4 (3.78.0)
    ['hr_incentive_policies', 'سياسات العمولات'],
    ['hr_incentive_versions', 'إصدارات سياسات العمولات'],
    ['hr_incentive_txns', 'معاملات العمولات'],
    // 3.82.1: the cutover month and the policy conflicts
    ['hr_incentive_settings', 'إعدادات العمولات'],
    ['hr_incentive_conflicts', 'تعارضات العمولات'],
    // Phase 5 (3.79.0)
    ['hr_salary_components', 'بنود الرواتب'],
    ['hr_payroll_rules', 'قواعد المسير'],
    ['hr_salary_structures', 'هياكل الرواتب'],
    ['hr_salary_structure_lines', 'بنود هياكل الرواتب'],
    ['hr_payroll_runs', 'مسيرات الرواتب'],
    ['hr_payroll_employees', 'موظفو المسيرات'],
    ['hr_payroll_lines', 'بنود المسيرات'],
    ['hr_payroll_payments', 'دفعات الرواتب'],
    // 3.82.1: bank batches and their items, payment-instruction changes
    ['hr_payroll_export_batches', 'حزم ملف البنك'],
    ['hr_payroll_export_items', 'بنود حزم ملف البنك'],
    ['hr_payroll_instruction_changes', 'تغييرات تعليمات الدفع'],
    // Phase 6 (3.80.0)
    ['hr_time_settings', 'إعدادات الدوام'],
    ['hr_holidays', 'العطلات'],
    ['hr_leave_types', 'أنواع الإجازات'],
    ['hr_overtime_rules', 'قواعد العمل الإضافي'],
    ['hr_eos_rules', 'قواعد نهاية الخدمة'],
    ['hr_leave_allocations', 'أرصدة الإجازات'],
    ['hr_leave_requests', 'طلبات الإجازات'],
    ['hr_attendance', 'الحضور'],
    ['hr_attendance_changes', 'تصحيحات الحضور'],
    ['hr_overtime', 'العمل الإضافي'],
    ['hr_final_settlements', 'تسويات نهاية الخدمة'],
    // Phase 7 (3.81.0)
    ['hr_kpis', 'مؤشرات الأداء'],
    ['hr_kpi_results', 'نتائج مؤشرات الأداء']
];
const HR_PHASE6 = ['hr_leave_allocations', 'hr_leave_requests', 'hr_attendance', 'hr_attendance_changes', 'hr_overtime', 'hr_final_settlements'];
const HR_PHASE5 = ['hr_salary_structures', 'hr_salary_structure_lines', 'hr_payroll_runs', 'hr_payroll_employees', 'hr_payroll_lines', 'hr_payroll_payments'];
const HR_PHASE4 = ['hr_incentive_policies', 'hr_incentive_versions', 'hr_incentive_txns'];
const PURCHASING = ['suppliers', 'purchase_orders', 'purchase_order_lines', 'goods_receipts', 'goods_receipt_lines', 'supplier_bills', 'supplier_bill_lines', 'supplier_payments', 'supplier_payment_allocations'];
const INVENTORY = ['warehouses', 'stock_items', 'stock_docs', 'stock_moves', 'stock_reservations', 'stocktakes', 'stocktake_lines'];
const HR_BANK_BATCHES = ['hr_payroll_export_batches', 'hr_payroll_export_items', 'hr_payroll_instruction_changes'];
const HR_PHASE3 = ['hr_violations', 'hr_violation_employees', 'hr_violation_steps', 'hr_violation_settlements'];
// HR money and assets point at the employees: restored with them, or cleared when an older file brings employees without them
const HR_PHASE2 = ['hr_expenses', 'hr_advances', 'hr_advance_installments', 'hr_advance_repayments', 'hr_assets', 'hr_asset_assignments', 'hr_asset_events'];
/* Sheets added after the first backups: an older file without them keeps the current data */
const OPTIONAL = new Set(['invoice_revisions', 'overhead_sizes', 'overhead_motors', 'overhead_types', 'bonus_months', 'knowledge_items', 'motor_sections', 'motor_items', 'motor_extra_fees',
    'staff_users', 'leads', 'lead_assignments', 'lead_messages', 'lead_notes', 'invoices', 'payments', 'work_orders', 'work_order_events', 'customers', 'service_requests',
    'wallet_requests', 'wallet_entries', 'credit_notes', 'invoice_refunds', ...PURCHASING, ...INVENTORY, 'materials_settings', 'work_order_materials', 'free_line_costs', 'customer_external_refs', 'customer_contacts', 'import_batches', 'import_rows', 'hr_document_types', 'hr_employees', 'hr_employee_history', 'hr_contracts', 'hr_documents', ...HR_PHASE2, 'hr_violation_types', 'hr_deduction_rules', ...HR_PHASE3, ...HR_PHASE4, 'hr_salary_components', 'hr_payroll_rules', ...HR_PHASE5, ...HR_BANK_BATCHES, 'hr_incentive_settings', 'hr_incentive_conflicts', 'hr_time_settings', 'hr_holidays', 'hr_leave_types', 'hr_overtime_rules', 'hr_eos_rules', ...HR_PHASE6, 'hr_kpis', 'hr_kpi_results']);
/* Restored together or not at all (a customer without its messages, or messages of another
   backup's customers, would be inconsistent) */
const GROUPS = [['leads', 'lead_messages', 'lead_notes'], PURCHASING, INVENTORY, ['import_batches', 'import_rows'], ['invoices', 'payments'], ['work_orders', 'work_order_events'], ['wallet_requests', 'wallet_entries'], ['hr_employees', 'hr_employee_history', 'hr_contracts', 'hr_documents'], HR_PHASE2, HR_PHASE3, HR_PHASE4, HR_PHASE5, HR_BANK_BATCHES, HR_PHASE6, ['hr_kpis', 'hr_kpi_results']];
const INFO_SHEET = 'معلومات';
/* Receipt photos (wallet_receipts) are images: each one is written as Base64 text in pieces of
   at most 30,000 characters (an Excel cell holds 32,767), one piece per row, joined on restore. */
const RECEIPTS_SHEET = 'صور الإيصالات';
/* The greeting's uploaded picture and sound (greeting_media), in the same Base64 pieces */
const GREETING_MEDIA_SHEET = 'صورة وصوت التهنئة';
const PIECE = 30000;
const err400 = (message) => Object.assign(new Error(message), { status: 400 });

/* Never written to the file: two-step sign-in and outgoing Webhook secrets (a copy sent by email
   must not carry them). A restore keeps the current live secret when the same record is present. */
const NOT_EXPORTED = {
    staff_users: new Set(['totp_secret', 'totp_pending', 'totp_last_step']),
    // A backup may be emailed or copied outside the server. Webhook HMAC
    // secrets must never leave the live database in that file.
    webhooks: new Set(['secret'])
};
const columnsOf = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const exportedColumns = (db, table) => columnsOf(db, table).filter((c) => !(NOT_EXPORTED[table] && NOT_EXPORTED[table].has(c)));

/* passwords: false (the copy sent by email — audit 2026-12-01, finding 6) leaves the staff
   password hashes out: a copy of the mailbox gives nothing to crack. Restoring such a file keeps
   each account's current password; an account that no longer exists gets none (a reset link). */
async function exportWorkbook(db, { receipts = true, passwords = true } = {}) {
    require('./wallets').ensureTables(db);
    require('./hr-violations').ensureTables(db);
    require('./hr-reports').ensureTables(db);
    require('./customer-import').ensureTables(db);
    require('./purchasing').ensureTables(db);
    require('./inventory').ensureTables(db);
    require('./materials').ensureTables(db);
    require('./costs').ensureTable(db);
    const wb = new (xl().Workbook)();
    wb.creator = 'Radma pricing';
    wb.created = new Date();
    const info = wb.addWorksheet(INFO_SHEET, { views: [{ rightToLeft: true }] });
    info.columns = [{ header: 'البيان', width: 28 }, { header: 'القيمة', width: 40 }];
    info.addRow(['نسخة احتياطية من قاعدة البيانات', new Date().toISOString().replace('T', ' ').slice(0, 19)]);
    info.addRow(['إصدار النظام', require('../package.json').version]);
    info.addRow(['تنبيه', 'لا تغيّر أسماء الأوراق ولا الصف الأول (أسماء الأعمدة) إذا أردت الاستعادة من هذا الملف']);
    if (!passwords) info.addRow(['كلمات مرور الموظفين', 'غير مضمّنة في هذه النسخة — عند الاستعادة يبقى لكل حساب كلمة مروره الحالية']);
    info.getRow(1).font = { bold: true };

    for (const [table, label] of TABLES) {
        const cols = exportedColumns(db, table).filter((c) => passwords || !(table === 'staff_users' && c === 'password_hash'));
        const rows = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        info.addRow([label, `${rows.length} سجل`]);
        const ws = wb.addWorksheet(label, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
        ws.columns = cols.map((c) => ({ header: c, key: c, width: Math.min(40, Math.max(12, c.length + 4)) }));
        ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
        for (const row of rows) ws.addRow(cols.map((c) => row[c]));
    }
    if (receipts) {
        const photos = db.prepare('SELECT entry_id, mime, data FROM wallet_receipts ORDER BY entry_id').all();
        info.addRow([RECEIPTS_SHEET, `${photos.length} صورة`]);
        const ws = wb.addWorksheet(RECEIPTS_SHEET, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
        ws.columns = [{ header: 'entry_id', key: 'entry_id', width: 12 }, { header: 'mime', key: 'mime', width: 14 },
            { header: 'part', key: 'part', width: 8 }, { header: 'data', key: 'data', width: 60 }];
        ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
        for (const p of photos) {
            const b64 = Buffer.from(p.data).toString('base64');
            for (let i = 0, part = 1; i < b64.length; i += PIECE, part++) ws.addRow([p.entry_id, p.mime, part, b64.slice(i, i + PIECE)]);
        }
        const media = db.prepare('SELECT kind, mime, data FROM greeting_media ORDER BY kind').all();
        info.addRow([GREETING_MEDIA_SHEET, `${media.length} ملف`]);
        const wm = wb.addWorksheet(GREETING_MEDIA_SHEET, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
        wm.columns = [{ header: 'kind', key: 'kind', width: 10 }, { header: 'mime', key: 'mime', width: 14 },
            { header: 'part', key: 'part', width: 8 }, { header: 'data', key: 'data', width: 60 }];
        wm.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        wm.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
        for (const m of media) {
            const b64 = Buffer.from(m.data).toString('base64');
            for (let i = 0, part = 1; i < b64.length; i += PIECE, part++) wm.addRow([m.kind, m.mime, part, b64.slice(i, i + PIECE)]);
        }
    } else {
        info.addRow([RECEIPTS_SHEET, 'غير مضمّنة في هذه النسخة (الحجم) — تبقى الصور الحالية عند الاستعادة']);
        info.addRow([GREETING_MEDIA_SHEET, 'غير مضمّنة في هذه النسخة (الحجم) — تبقى الحالية عند الاستعادة']);
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
}

/* Excel cell → SQLite value (empty → NULL; dates, links, rich text → text) */
function cellValue(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date) return v.toISOString().replace('T', ' ').slice(0, 19);
    if (typeof v === 'object') {
        if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
        if ('result' in v) return cellValue(v.result);
        if ('text' in v) return cellValue(v.text);
        return JSON.stringify(v);
    }
    return v;
}

async function readWorkbook(buffer) {
    const wb = new (xl().Workbook)();
    try { await wb.xlsx.load(buffer); } catch { throw err400('الملف ليس ملف Excel صالحاً'); }
    const missing = TABLES.filter(([table, label]) => !OPTIONAL.has(table) && !wb.getWorksheet(label) && !wb.getWorksheet(table))
        .map(([, label]) => label);
    if (missing.length) throw err400('الملف ليس نسخة احتياطية من النظام — أوراق ناقصة: ' + missing.join('، '));
    const data = {};
    for (const [table, label] of TABLES) {
        const ws = wb.getWorksheet(label) || wb.getWorksheet(table);
        if (!ws) continue; // optional sheet missing
        const header = [];
        ws.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => { header[col] = String(cellValue(cell.value) ?? '').trim(); });
        const rows = [];
        ws.eachRow({ includeEmpty: false }, (row, n) => {
            if (n === 1) return;
            const obj = {};
            header.forEach((name, col) => { if (name) obj[name] = cellValue(row.getCell(col).value); });
            if (Object.values(obj).some((v) => v != null)) rows.push(obj);
        });
        data[table] = { header: header.filter(Boolean), rows };
    }
    const photos = wb.getWorksheet(RECEIPTS_SHEET);
    if (photos) {
        const byEntry = new Map();
        photos.eachRow({ includeEmpty: false }, (row, n) => {
            if (n === 1) return;
            const id = Number(cellValue(row.getCell(1).value));
            const mime = String(cellValue(row.getCell(2).value) || '');
            const part = Number(cellValue(row.getCell(3).value));
            const text = String(cellValue(row.getCell(4).value) || '');
            if (!Number.isInteger(id) || id <= 0 || !/^image\/(jpeg|png|webp)$/.test(mime) || !text) return;
            if (!byEntry.has(id)) byEntry.set(id, { mime, parts: [] });
            byEntry.get(id).parts.push([part, text]);
        });
        data.wallet_receipts = [...byEntry].map(([entry_id, p]) => ({
            entry_id, mime: p.mime,
            data: Buffer.from(p.parts.sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(''), 'base64')
        }));
    }
    const media = wb.getWorksheet(GREETING_MEDIA_SHEET);
    if (media) {
        const KINDS = require('./greeting-media').KINDS;
        const byKind = new Map();
        media.eachRow({ includeEmpty: false }, (row, n) => {
            if (n === 1) return;
            const kind = String(cellValue(row.getCell(1).value) || '');
            const mime = String(cellValue(row.getCell(2).value) || '');
            const part = Number(cellValue(row.getCell(3).value));
            const text = String(cellValue(row.getCell(4).value) || '');
            if (!KINDS[kind] || !KINDS[kind].types.some(([t]) => t === mime) || !text) return;
            if (!byKind.has(kind)) byKind.set(kind, { mime, parts: [] });
            byKind.get(kind).parts.push([part, text]);
        });
        data.greeting_media = [...byKind].map(([kind, m]) => ({
            kind, mime: m.mime,
            data: Buffer.from(m.parts.sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(''), 'base64')
        }));
    }
    return data;
}

/* Replace all the data with the workbook's; all-or-nothing */
async function restoreWorkbook(db, buffer) {
    require('./wallets').ensureTables(db);
    require('./hr-violations').ensureTables(db);
    require('./hr-reports').ensureTables(db);
    require('./customer-import').ensureTables(db);
    require('./purchasing').ensureTables(db);
    require('./inventory').ensureTables(db);
    require('./materials').ensureTables(db);
    require('./costs').ensureTable(db);
    const data = await readWorkbook(buffer);
    if (!data.settings.rows.length) throw err400('ورقة الإعدادات فارغة — الملف غير صالح للاستعادة');
    for (const group of GROUPS) {
        const have = group.filter((t) => data[t]);
        if (have.length && have.length !== group.length) {
            const label = (t) => TABLES.find(([x]) => x === t)[1];
            throw err400('الملف غير متسق: أوراق متابعة العملاء يجب أن تكون معاً — ناقص: ' + group.filter((t) => !data[t]).map(label).join('، '));
        }
    }
    const counts = {};
    db.exec('PRAGMA foreign_keys = OFF');
    try {
        db.exec('BEGIN');
        try {
            const present = TABLES.filter(([table]) => data[table]);
            // Logs and sessions that point at rows being replaced
            if (data.webhooks) db.prepare('DELETE FROM webhook_deliveries').run();
            db.prepare('DELETE FROM staff_sessions').run(); // everyone signs in again after a restore
            const twoStep = data.staff_users
                ? db.prepare('SELECT username, totp_secret, totp_last_step FROM staff_users WHERE totp_secret IS NOT NULL').all() : [];
            // A file without password hashes (the emailed copy): each account keeps its current password
            const noPasswords = Boolean(data.staff_users) && !data.staff_users.header.includes('password_hash');
            const livePasswords = noPasswords ? db.prepare('SELECT username, password_hash FROM staff_users').all() : [];
            const webhookSecrets = data.webhooks
                ? db.prepare('SELECT id, name, url, secret FROM webhooks WHERE secret IS NOT NULL').all() : [];
            // HR documents: what identifies each one before the restore (its files and alerts stay only on the same document)
            const docKey = (d) => [d.id, d.employee_id, d.type_id, d.doc_number || '', d.expiry_date || '', d.created_at || ''].join('|');
            const hrDocsBefore = data.hr_documents ? new Set(db.prepare('SELECT * FROM hr_documents').all().map(docKey)) : null;
            for (const [table] of [...present].reverse()) db.prepare(`DELETE FROM ${table}`).run();
            // Assignment history was added after the first follow-up backups. If an older
            // file contains leads but no assignment sheet, remove the current history too;
            // otherwise it would refer to the newly restored (different) lead IDs.
            if (data.leads && !data.lead_assignments) db.prepare('DELETE FROM lead_assignments').run();
            // An older file with invoices but no credit notes: the current notes and refunds would point at other invoices
            if (data.invoices && !data.credit_notes) for (const t of ['invoice_refunds', 'credit_notes']) db.prepare(`DELETE FROM ${t}`).run();
            // An older file without the inventory: the current moves would point at its products and work orders (the places stay)
            if (data.products && !data.stock_moves) for (const t of [...INVENTORY].reverse()) if (t !== 'warehouses') db.prepare(`DELETE FROM ${t}`).run();
            // Its work orders without their materials lists: the current lists would belong to other orders
            if (data.work_orders && !data.work_order_materials) db.prepare('DELETE FROM work_order_materials').run();
            // Its quotes without the free-line costs: the current costs would belong to other quotes
            if (data.quotes && !data.free_line_costs) db.prepare('DELETE FROM free_line_costs').run();
            // Its products without the materials rule: the items «with every gate» name products by id — another product now (Codex #293)
            if (data.products && !data.materials_settings) db.prepare("DELETE FROM materials_settings WHERE key = 'per_gate'").run();
            // A 3.75.0 file: its employees, without the money and assets that pointed at the current ones
            if (data.hr_employees && !data.hr_expenses) for (const t of [...HR_PHASE2].reverse()) db.prepare(`DELETE FROM ${t}`).run();
            if (data.hr_employees && !data.hr_violations) for (const t of [...HR_PHASE3].reverse()) db.prepare(`DELETE FROM ${t}`).run();
            if (data.hr_employees && !data.hr_payroll_runs) for (const t of [...HR_PHASE5].reverse()) db.prepare(`DELETE FROM ${t}`).run();
            // A 3.82.0 file: its runs, without the bank batches and instruction changes that pointed at the current ones
            if (data.hr_payroll_runs && !data.hr_payroll_export_batches) for (const t of [...HR_BANK_BATCHES].reverse()) db.prepare(`DELETE FROM ${t}`).run();
            if (data.hr_incentive_policies && !data.hr_incentive_conflicts) db.prepare('DELETE FROM hr_incentive_conflicts').run();
            if (data.hr_employees && !data.hr_kpi_results) for (const t of ['hr_kpi_results']) db.prepare(`DELETE FROM ${t}`).run();
            if (data.hr_employees && !data.hr_leave_requests) for (const t of [...HR_PHASE6].reverse()) db.prepare(`DELETE FROM ${t}`).run();
            for (const [table, label] of present) {
                const cols = exportedColumns(db, table).filter((c) => data[table].header.includes(c));
                if (!cols.length) throw err400(`ورقة «${label}» لا تحتوي أسماء الأعمدة في الصف الأول`);
                // No hashes in the file: a placeholder no password matches, replaced below by the live one
                const fill = table === 'staff_users' && noPasswords ? ['password_hash'] : [];
                const insert = db.prepare(`INSERT INTO ${table} (${[...cols, ...fill].join(', ')}) VALUES (${[...cols, ...fill].map(() => '?').join(', ')})`);
                for (const row of data[table].rows) {
                    insert.run(...cols.map((c) => row[c] ?? null), ...fill.map(() => require('./staff').hashPassword(crypto.randomBytes(24).toString('hex'))));
                }
                counts[table] = data[table].rows.length;
            }
            const keepPassword = db.prepare('UPDATE staff_users SET password_hash = ? WHERE username = ?');
            for (const u of livePasswords) keepPassword.run(u.password_hash, u.username);
            // Give assigned leads from an old backup one baseline event so the dashboard can
            // still show who currently owns them. Newer backups restore the complete history.
            if (data.leads && !data.lead_assignments) {
                const insert = db.prepare(`INSERT INTO lead_assignments (lead_id, from_employee, to_employee, assigned_by, created_at)
                                           VALUES (?, NULL, ?, ?, COALESCE(?, datetime('now')))`);
                const assigned = db.prepare('SELECT id, assigned_to, assigned_by, assigned_at, last_staff_at, created_at FROM leads WHERE assigned_to IS NOT NULL').all();
                for (const lead of assigned) {
                    insert.run(lead.id, lead.assigned_to, lead.assigned_by || null,
                        lead.assigned_at || lead.last_staff_at || lead.created_at);
                }
            }
            // Receipt photos: replaced by the file's when it carries them; otherwise the current
            // photos stay, only for entries that still exist. «has_receipt» follows what is kept.
            if (data.wallet_receipts) {
                db.prepare('DELETE FROM wallet_receipts').run();
                const put = db.prepare('INSERT INTO wallet_receipts (entry_id, mime, data) VALUES (?, ?, ?)');
                for (const r of data.wallet_receipts) put.run(r.entry_id, r.mime, r.data);
                counts.wallet_receipts = data.wallet_receipts.length;
            }
            db.prepare('DELETE FROM wallet_receipts WHERE entry_id NOT IN (SELECT id FROM wallet_entries)').run();
            // The greeting's picture and sound: replaced by the file's when it carries them, else the current ones stay
            if (data.greeting_media) {
                db.prepare('DELETE FROM greeting_media').run();
                const crypto = require('node:crypto');
                const put = db.prepare('INSERT INTO greeting_media (kind, mime, data, hash, updated_at) VALUES (?, ?, ?, ?, ?)');
                for (const m of data.greeting_media) put.run(m.kind, m.mime, m.data, crypto.createHash('sha256').update(m.data).digest('hex').slice(0, 12), new Date().toISOString());
                counts.greeting_media = data.greeting_media.length;
            }
            // HR: the files and alerts stay only on the very same document (same ID, employee, type, number, dates) —
            // a restored document that reuses an ID of another one never shows that one's files
            if (hrDocsBefore) {
                const same = db.prepare('SELECT * FROM hr_documents').all().filter((d) => hrDocsBefore.has(docKey(d))).map((d) => d.id);
                const keep = same.length ? `WHERE document_id NOT IN (${same.map(Number).join(', ')})` : '';
                db.prepare(`DELETE FROM hr_document_files ${keep}`).run();
                db.prepare(`DELETE FROM hr_document_alerts ${keep}`).run();
            }
            db.prepare('DELETE FROM hr_document_files WHERE document_id NOT IN (SELECT id FROM hr_documents)').run();
            db.prepare('DELETE FROM hr_document_alerts WHERE document_id NOT IN (SELECT id FROM hr_documents)').run();
            db.prepare('UPDATE wallet_entries SET has_receipt = EXISTS (SELECT 1 FROM wallet_receipts r WHERE r.entry_id = wallet_entries.id)').run();
            const keep2fa = db.prepare('UPDATE staff_users SET totp_secret = ?, totp_last_step = ? WHERE username = ?');
            for (const u of twoStep) keep2fa.run(u.totp_secret, u.totp_last_step, u.username);
            const keepWebhookSecret = db.prepare('UPDATE webhooks SET secret = ? WHERE id = ? AND name = ? AND url = ?');
            for (const hook of webhookSecrets) keepWebhookSecret.run(hook.secret, hook.id, hook.name, hook.url);
            // Motors items from a backup of version 3.0.0 (no sections yet) join the current sections
            require('./motors').linkItems(db);
            const broken = db.prepare('PRAGMA foreign_key_check').all();
            if (broken.length) throw err400(`بيانات غير مترابطة في الملف (مثلاً ${broken[0].table} يشير إلى سجل غير موجود في ${broken[0].parent})`);
            const badRole = data.staff_users && db.prepare("SELECT username FROM staff_users WHERE role NOT IN ('staff', 'manager', 'technician', 'marketer') OR password_hash NOT LIKE 'scrypt$%'").get();
            if (badRole) throw err400(`حساب «${badRole.username}» في الملف غير صالح (الدور أو تجزئة كلمة المرور)`);
            db.exec('COMMIT');
        } catch (err) {
            db.exec('ROLLBACK');
            if (!err.status) throw err400('تعذرت الاستعادة: ' + err.message);
            throw err;
        }
    } finally {
        db.exec('PRAGMA foreign_keys = ON');
    }
    return counts;
}

/* ------------------------- Saved backups on the server ------------------------- */

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'aluminum.db');

function backupDir() {
    if (process.env.BACKUP_DIR) return resolveDbPath(process.env.BACKUP_DIR);
    const file = resolveDbPath(process.env.DB_FILE || DEFAULT_DB);
    return file === ':memory:' ? null : path.join(path.dirname(file), 'backups');
}

const NAME_RE = /^(auto|before-restore|manual)-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.xlsx$/;
const KEEP = { auto: 14, 'before-restore': 10, manual: 10 };

function listBackups() {
    const dir = backupDir();
    if (!dir || !fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => NAME_RE.test(n)).map((name) => {
        const st = fs.statSync(path.join(dir, name));
        return { name, kind: name.split('-2')[0], size: st.size, created_at: st.mtime.toISOString() };
    }).sort((a, b) => b.name.localeCompare(a.name));
}

function backupPath(name) {
    const dir = backupDir();
    if (!dir || !NAME_RE.test(String(name))) return null;
    const file = path.join(dir, name);
    return fs.existsSync(file) ? file : null;
}

async function saveBackup(db, kind) {
    const dir = backupDir();
    if (!dir) return null;
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-');
    const name = `${kind}-${stamp}.xlsx`;
    fs.writeFileSync(path.join(dir, name), await exportWorkbook(db));
    // Keep only the newest files of this kind
    for (const old of listBackups().filter((b) => b.kind === kind).slice(KEEP[kind])) {
        fs.rmSync(path.join(dir, old.name), { force: true });
    }
    return name;
}

/* One automatic backup a day (checked at start and every hour) */
function scheduleDailyBackups(db) {
    const run = () => {
        const last = listBackups().find((b) => b.kind === 'auto');
        if (last && Date.now() - Date.parse(last.created_at) < 23 * 3600_000) return;
        saveBackup(db, 'auto')
            .then(() => require('./alerts').ok(db, 'backup_local'))
            .catch((err) => { console.error('[backup]', err.message); require('./alerts').fail(db, 'backup_local', err); });
    };
    run();
    setInterval(run, 3600_000).unref();
}

module.exports = { exportWorkbook, restoreWorkbook, listBackups, backupPath, saveBackup, scheduleDailyBackups, TABLES };
