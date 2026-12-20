const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(result) {
  class Element {
    constructor() { this.nodeType = 1; this.children = []; this.events = {}; this.style = { setProperty() {} }; this.classList = { add() {}, remove() {} }; }
    setAttribute(k, v) { this[k] = v; }
    addEventListener(k, fn) { this.events[k] = fn; }
    append(x) { this.children.push(x); }
    replaceChildren(...x) { this.children = x; }
    getBoundingClientRect() { return { height: 300 }; }
  }
  const root = new Element(), calls = [];
  let receive;
  const window = { ov: { onData(cb) { receive = cb; }, size() {}, async importPage(...a) { calls.push(a); return result; } } };
  const document = { getElementById() { return root; }, createElement() { return new Element(); }, addEventListener() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/overlay/overlay.js'), 'utf8'), { window, document, requestAnimationFrame() {} });
  receive({ phase: 'ChampSelect', click: false, runeClickable: true, me: { champ: 'Ahri', key: 103 }, allies: [], enemies: [],
    runes: { ok: true, pages: [{ primary: { name: 'Sorcellerie' }, sub: { name: 'Précision' }, perks: [{ name: 'Comète' }] }] } });
  const find = (x, label) => {
    if (!x || typeof x === 'string') return null;
    if (x.events && x.events.click && x.children.includes(label)) return x;
    for (const c of x.children || []) { const found = find(c, label); if (found) return found; }
    return null;
  };
  return { root, calls, find, receive };
}
test('importe les runes depuis la draft sans activer le mode clic', async () => {
  const { root, calls, find } = setup({ ok: true, name: 'TME · Ahri' });
  const button = find(root, 'Importer les runes');
  assert.ok(button);
  await button.events.click();
  assert.equal(calls[0][0], 0);
});
test('demande confirmation avant de remplacer une page existante', async () => {
  const { root, calls, find } = setup({ ok: false, full: true, error: 'plus de place', replace: { id: 12, name: 'Ma page' } });
  await find(root, 'Importer les runes').events.click();
  assert.equal(calls.length, 1);
  const replace = find(root, 'Remplacer la page « Ma page »');
  assert.ok(replace);
  await replace.events.click();
  assert.equal(calls[1][1], 12);
});
