const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('affiche les statistiques dans le panneau indépendant', () => {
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
  receive({ teamView: true, teamPlayers: [{ name: 'Alice', role: 'top', rank: 'Gold', record: '', games: 10, wins: 6, champs: [{ id: 'Ahri', games: 10, wins: 6 }] }] });
  const text = x => typeof x === 'string' ? x : x && x.children ? x.children.map(text).join(' ') : '';
  const rendered = text(root);
  assert.match(rendered, /Statistiques de mon équipe/);
  assert.match(rendered, /Alice/);
  assert.match(rendered, /60 %/);
  receive({ phase: 'InProgress', showBuild: true, dd: { v: '1', items: {} }, build: { ok: true, items: [{ id: 1001 }], skills: [] } });
  assert.doesNotMatch(text(root), /Alice|Statistiques de mon équipe/);
});
