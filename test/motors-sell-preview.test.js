/* «المكائن والإكسسوارات»: «سعر البيع» follows the profit % and the fixed sale price as they are typed, before
   saving (3.90.1). Before, it was only the server's number from the last load, so changing either looked like it
   did nothing. The browser's formula must stay the server's (src/motors.js sellPrice). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sellPrice } = require('../src/motors');

const src = fs.readFileSync(path.join(__dirname, '../public/admin.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../public/admin.html'), 'utf8');

function browserSellPrice() {
    const from = src.indexOf('const mtNum = ');
    const to = src.indexOf('\nfunction refreshMtSell');
    assert.ok(from > 0 && to > from, 'the helpers are in admin.js');
    const ctx = {};
    vm.runInNewContext(src.slice(from, to) + '; this.mtSellPrice = mtSellPrice;', ctx);
    return ctx.mtSellPrice;
}

test('the browser computes the same sale price as the server', () => {
    const mtSellPrice = browserSellPrice();
    const settings = { motors_profit_percent: 30 };
    const cases = [
        { cost: 100, profit_percent: null, price: null },
        { cost: 100, profit_percent: 50, price: null },
        { cost: 100, profit_percent: 0, price: null },
        { cost: 33.333, profit_percent: 12.5, price: null },
        { cost: 100, profit_percent: 50, price: 175 },
        { cost: null, profit_percent: 50, price: 80 },
        { cost: null, profit_percent: null, price: null }
    ];
    for (const c of cases) {
        const browser = mtSellPrice({ cost: c.cost ?? '', profit: c.profit_percent ?? '', price: c.price ?? '', defaultProfit: '30' });
        assert.equal(browser, sellPrice(c, settings), JSON.stringify(c));
    }
});

test('changing the profit % or the fixed price changes the sale price', () => {
    const mtSellPrice = browserSellPrice();
    assert.equal(mtSellPrice({ cost: '100', profit: '', price: '', defaultProfit: '30' }), 130, 'the default %');
    assert.equal(mtSellPrice({ cost: '100', profit: '', price: '', defaultProfit: '40' }), 140, 'a new default %');
    assert.equal(mtSellPrice({ cost: '100', profit: '45', price: '', defaultProfit: '30' }), 145, 'the item\'s own %');
    assert.equal(mtSellPrice({ cost: '100', profit: '45', price: '199', defaultProfit: '30' }), 199, 'the fixed price wins');
    assert.equal(mtSellPrice({ cost: '', profit: '45', price: '', defaultProfit: '30' }), null, 'no cost, no price');
});

test('the page recomputes the sale price on every edit of a row and of the default %', () => {
    assert.match(html, /id="mtProfit"[^>]*oninput="refreshAllMtSell\(\)"/);
    assert.match(html, /<tbody id="mtRows" oninput="[^"]*refreshMtSell\(/);
    assert.match(src, /function refreshMtSell\(tr\)/);
});

/* A row as the page builds it, for refreshMtSell (no DOM in the tests) */
function fakeRow({ cost, profit, price, loaded }) {
    const el = (value) => ({ value: String(value) });
    const parts = { 'i-profit': el(profit), 'i-price': el(price), 'i-sell': { textContent: '' } };
    if (cost !== undefined) parts['i-cost'] = el(cost);
    return { dataset: { loaded: JSON.stringify(loaded) }, querySelector: (sel) => parts[sel.slice(1)] || null, sell: parts['i-sell'] };
}

function browserRefresh(defaultProfit) {
    const from = src.indexOf('const mtNum = ');
    const to = src.indexOf('\nfunction refreshAllMtSell');
    const ctx = { $id: () => ({ value: String(defaultProfit) }) };
    vm.runInNewContext(src.slice(from, to) + '; this.refreshMtSell = refreshMtSell;', ctx);
    return ctx.refreshMtSell;
}

test('staff who do not see the cost: no guessed price from a rounded sale price (Codex review on #307)', () => {
    const refresh = browserRefresh(30);
    // cost 100 hidden, profit 30% → 130, fixed price 200 → 200
    let tr = fakeRow({ profit: '30', price: '', loaded: ['30', '', 130, '30'] });
    refresh(tr);
    assert.equal(tr.sell.textContent, '130.000', 'as loaded: the server\'s price');
    tr = fakeRow({ profit: '50', price: '', loaded: ['30', '', 130, '30'] });
    refresh(tr);
    assert.equal(tr.sell.textContent, 'عند الحفظ', 'a new profit: the server computes it on save');
    tr = fakeRow({ profit: '30', price: '', loaded: ['30', 200, 200, '30'] });
    refresh(tr);
    assert.equal(tr.sell.textContent, 'عند الحفظ', 'the fixed price cleared: not «—» (the cost is still stored)');
    tr = fakeRow({ profit: '30', price: '250', loaded: ['30', 200, 200, '30'] });
    refresh(tr);
    assert.equal(tr.sell.textContent, '250.000', 'a fixed price is known without the cost');
    tr = fakeRow({ profit: '', price: '', loaded: ['', '', 130, '30'] });
    browserRefresh(40)(tr);
    assert.equal(tr.sell.textContent, 'عند الحفظ', 'the default % changed for an item that uses it');
});

test('staff who see the cost: computed as typed', () => {
    const tr = fakeRow({ cost: '100', profit: '50', price: '', loaded: ['30', '', 130, '30'] });
    browserRefresh(30)(tr);
    assert.equal(tr.sell.textContent, '150.000');
});
