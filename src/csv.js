/* =============================================================
   CSV in and out (RFC 4180): quoted fields, doubled quotes, line breaks
   inside quotes, a UTF-8 BOM, and the separator found from the header
   (comma, semicolon or Tab). Every value stays text: codes keep their
   leading zeros and nothing is evaluated (no spreadsheet formulas).
   Export: a value starting with = + - @ is written with a leading
   apostrophe so a spreadsheet never runs it.
   ============================================================= */

const err = (status, message) => Object.assign(new Error(message), { status });

/* The separator that splits the header line the most (outside quotes) */
function detectDelimiter(text) {
    const line = String(text).split(/\r?\n/, 1)[0] || '';
    const count = (d) => { let n = 0, q = false; for (const ch of line) { if (ch === '"') q = !q; else if (!q && ch === d) n += 1; } return n; };
    const scores = [',', ';', '\t'].map((d) => [d, count(d)]).sort((a, b) => b[1] - a[1]);
    return { delimiter: scores[0][1] ? scores[0][0] : ',', ambiguous: scores[0][1] > 0 && scores[0][1] === scores[1][1] };
}

/* → { header: [...], rows: [[...]], delimiter, ambiguous }. Empty lines are dropped; maxRows guards memory. */
function parse(input, { delimiter = null, maxRows = 50000 } = {}) {
    const text = String(input || '').replace(/^\ufeff/, '');
    const found = detectDelimiter(text);
    const d = delimiter || found.delimiter;
    const rows = [];
    let row = [], field = '', q = false, i = 0;
    const endField = () => { row.push(field); field = ''; };
    const endRow = () => {
        endField();
        if (row.some((v) => v.trim() !== '')) {
            rows.push(row);
            if (rows.length > maxRows + 1) throw err(400, `الملف أكبر من ${maxRows} سطر — قسّمه`);
        }
        row = [];
    };
    while (i < text.length) {
        const ch = text[i];
        if (q) {
            if (ch === '"') {
                if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
                q = false; i += 1; continue;
            }
            field += ch; i += 1; continue;
        }
        if (ch === '"' && field === '') { q = true; i += 1; continue; }
        if (ch === d) { endField(); i += 1; continue; }
        if (ch === '\r') { i += 1; continue; }
        if (ch === '\n') { endRow(); i += 1; continue; }
        field += ch; i += 1;
    }
    if (field !== '' || row.length) endRow();
    const [header = [], ...data] = rows;
    return { header: header.map((h) => h.trim()), rows: data, delimiter: d, ambiguous: !delimiter && found.ambiguous };
}

const cell = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    const danger = /^[=+\-@\t\r]/.test(s);
    return /[",\r\n]/.test(s) || danger ? `"${(danger ? "'" : '') + s.replace(/"/g, '""')}"` : s;
};

/* columns: [[key, title], ...] → text with a BOM (Excel opens Arabic correctly) */
const toCsv = (columns, rows) => '\ufeff' + [columns.map((c) => cell(c[1])).join(','), ...rows.map((r) => columns.map((c) => cell(r[c[0]])).join(','))].join('\r\n') + '\r\n';

module.exports = { parse, detectDelimiter, toCsv, cell };
