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
