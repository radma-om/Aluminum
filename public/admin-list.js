/* =============================================================
   The list template (3.83.0): one behaviour for every list in the panel —
   search with a short pause that cancels the previous request, the visible
   filters as removable chips with «مسح الكل», sortable headers (the server
   sorts, ties by number), server pages of 20 / 50 / 100 with «1–20 من N»,
   and each user's sort / page size / filters remembered on this device
   (nothing sensitive goes into the page address).
   Uses api(), $id(), esc() and ME from the other admin scripts.
   ============================================================= */

function listView({ key, url, defaults = {}, render, filters = () => ({}), chips = () => [], onClear = () => {} }) {
    const storeKey = () => `list:${key}:${typeof ME !== 'undefined' && ME ? (ME.id ?? 'owner') : 'x'}`;
    const state = { page: 1, size: 20, sort: defaults.sort || '', dir: defaults.dir || 'desc' };
    let controller = null;
    let timer = null;
    const keep = () => { try { localStorage.setItem(storeKey(), JSON.stringify({ size: state.size, sort: state.sort, dir: state.dir, page: state.page, filters: filters() })); } catch { /* ignore */ } };

    async function load() {
        if (controller) controller.abort();
        controller = new AbortController();
        const p = new URLSearchParams({ page: state.page, size: state.size, sort: state.sort, dir: state.dir });
        for (const [k, v] of Object.entries(filters())) if (v !== '' && v !== false && v !== null && v !== undefined) p.set(k, v === true ? '1' : v);
        const box = $id(`${key}Status`);
        if (box) { box.textContent = 'جارٍ التحميل…'; box.className = 'status-text'; }
        try {
            const r = await api('GET', `${url}?${p}`, undefined, { signal: controller.signal });
            // A page past the end after a filter change: back to the last page that exists
            const last = Math.max(1, Math.ceil(r.total / r.size));
            if (state.page > last) { state.page = last; return load(); }
            render(r);
            pager(r);
            chipRow();
            headers();
            keep();
            if (box) box.textContent = '';
        } catch (e) {
            if (e.name === 'AbortError') return;
            if (box) { box.textContent = e.message; box.className = 'status-text err'; }
        }
    }

    function pager(r) {
        const el = $id(`${key}Pager`);
        if (!el) return;
        const from = r.total ? (r.page - 1) * r.size + 1 : 0;
        const to = Math.min(r.page * r.size, r.total);
        const pages = Math.max(1, Math.ceil(r.total / r.size));
        el.innerHTML = `<span class="list-count"><bdi dir="ltr">${from}–${to}</bdi> من <bdi>${r.total}</bdi></span>
            <button type="button" class="btn btn-outline btn-sm" ${r.page <= 1 ? 'disabled' : ''} data-go="${r.page - 1}" aria-label="السابق">‹</button>
            <span class="status-text">صفحة ${r.page} / ${pages}</span>
            <button type="button" class="btn btn-outline btn-sm" ${r.page >= pages ? 'disabled' : ''} data-go="${r.page + 1}" aria-label="التالي">›</button>
            <select aria-label="عدد السجلات في الصفحة">${[20, 50, 100].map((n) => `<option value="${n}" ${n === r.size ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
        el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { state.page = Number(b.dataset.go); load(); }));
        el.querySelector('select').addEventListener('change', (e) => { state.size = Number(e.target.value); state.page = 1; load(); });
        const head = $id(`${key}Count`);
        if (head) head.textContent = r.total;
    }

    function chipRow() {
        const el = $id(`${key}Chips`);
        if (!el) return;
        const list = chips();
        el.innerHTML = list.length ? list.map((c, i) => `<button type="button" class="chip on" data-i="${i}" aria-label="إزالة الفلتر">${esc(c.label)} ×</button>`).join('')
            + '<button type="button" class="chip" data-clear="1">مسح الكل</button>' : '';
        el.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => { list[Number(b.dataset.i)].remove(); state.page = 1; load(); }));
        const clear = el.querySelector('[data-clear]');
        if (clear) clear.addEventListener('click', () => { onClear(); state.page = 1; load(); });
    }

    // Headers with data-sort become buttons; the current one shows its direction
    function headers() {
        document.querySelectorAll(`[data-list="${key}"] th[data-sort]`).forEach((th) => {
            const on = th.dataset.sort === state.sort;
            th.setAttribute('aria-sort', on ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none');
            th.classList.add('sortable');
            th.tabIndex = 0;
            th.dataset.arrow = on ? (state.dir === 'asc' ? '▲' : '▼') : '';
            if (!th.dataset.bound) {
                th.dataset.bound = '1';
                const go = () => { state.dir = state.sort === th.dataset.sort && state.dir === 'desc' ? 'asc' : 'desc'; state.sort = th.dataset.sort; state.page = 1; load(); };
                th.addEventListener('click', go);
                th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
            }
        });
    }

    return {
        state,
        load,
        // This user's last sort, page size, page and filters (read once the account is known); → the filters
        restore() {
            let saved = {};
            try { saved = JSON.parse(localStorage.getItem(storeKey()) || '{}'); } catch { /* private mode */ }
            for (const k of ['page', 'size', 'sort', 'dir']) if (saved[k] !== undefined) state[k] = saved[k];
            return saved.filters || {};
        },
        // Typing: wait a moment, then page 1 (the previous request is cancelled)
        search() { clearTimeout(timer); timer = setTimeout(() => { state.page = 1; load(); }, 300); },
        refilter() { state.page = 1; load(); }
    };
}
