const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('affiche le build et les win rates ensemble en partie', () => {
  class Element {
    constructor() { this.nodeType = 1; this.children = []; this.style = { setProperty() {} }; this.classList = { add() {}, remove() {} }; }
    setAttribute() {}
    addEventListener() {}
    append(x) { this.children.push(x); }
    replaceChildren(...x) { this.children = x; }
    getBoundingClientRect() { return { height: 300 }; }
  }
  const root = new Element();
  let receive;
  const window = { ov: { onData(cb) { receive = cb; }, size() {} } };
  const document = { getElementById() { return root; }, createElement() { return new Element(); }, addEventListener() {} };
  const source = fs.readFileSync(path.join(__dirname, '../app/overlay/overlay.js'), 'utf8');
  vm.runInNewContext(source, { window, document, requestAnimationFrame() {} });
  receive({ phase: 'InProgress', showBuild: true, scoutInline: true, dd: { v: '1', items: {} },
    build: { ok: true, items: [{ id: 1001 }], skills: [] },
    scout: { allies: [{ name: 'Alice', champ: 'Ahri', champGames: 10, champWins: 6, rank: { tier: 'GOLD', w: 60, l: 40 } }], enemies: [] } });
  const text = x => typeof x === 'string' ? x : x && x.children ? x.children.map(text).join(' ') : '';
  const rendered = text(root);
  assert.match(rendered, /Build conseillé/);
  assert.match(rendered, /Alice/);
  assert.match(rendered, /60 %/);
});
