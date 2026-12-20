const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateAppNames } = require('../launcher/rename-apps');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, 'tme-names-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appsDir = path.join(root, 'apps'), desktop = path.join(root, 'desktop');
  fs.mkdirSync(desktop, { recursive: true });
  const shell = {
    readShortcutLink: p => JSON.parse(fs.readFileSync(p, 'utf8')),
    writeShortcutLink: (p, mode, value) => { fs.writeFileSync(p, JSON.stringify(value)); return true; }
  };
  return { appsDir, desktop, shell };
}
test('renomme les applications installées et leurs raccourcis', t => {
  const f = fixture(t), dir = path.join(f.appsDir, 'kiting');
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, 'FIRE Kiting.exe');
  fs.writeFileSync(old, 'app');
  f.shell.writeShortcutLink(path.join(f.desktop, 'FIRE Kiting.lnk'), 'create', { target: old, args: '--test' });
  fs.writeFileSync(path.join(dir, 'installe.json'), '{"version":"1"}');
  migrateAppNames(f);
  assert.equal(fs.readFileSync(path.join(dir, 'TMe Kiting.exe'), 'utf8'), 'app');
  assert.equal(f.shell.readShortcutLink(path.join(f.desktop, 'TMe Kiting.lnk')).args, '--test');
  assert.equal(fs.readFileSync(path.join(dir, 'installe.json'), 'utf8'), '{"version":"1"}');
  migrateAppNames(f);
  assert.equal(fs.existsSync(path.join(f.desktop, 'FIRE Kiting.lnk')), false);
});
test('conserve les doublons et renomme une application autonome', t => {
  const f = fixture(t), dir = path.join(f.appsDir, 'listen');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'FIRE Listen.exe'), 'ancien');
  fs.writeFileSync(path.join(dir, 'TMe Listen.exe'), 'nouveau');
  fs.writeFileSync(path.join(f.desktop, 'FIRE Kiting.exe'), 'autonome');
  migrateAppNames(f);
  assert.equal(fs.readFileSync(path.join(dir, 'TMe Listen.exe'), 'utf8'), 'nouveau');
  assert.equal(fs.readFileSync(path.join(dir, 'anciens-noms', 'FIRE Listen.exe'), 'utf8'), 'ancien');
  assert.equal(fs.readFileSync(path.join(f.desktop, 'TMe Kiting.exe'), 'utf8'), 'autonome');
});
test('remplace une copie du bureau par un raccourci vers l’installation', t => {
  const f = fixture(t), dir = path.join(f.appsDir, 'listen');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TMe Listen.exe'), 'app');
  fs.writeFileSync(path.join(f.desktop, 'FIRE Listen.exe'), 'copie');
  migrateAppNames(f);
  assert.equal(f.shell.readShortcutLink(path.join(f.desktop, 'TMe Listen.lnk')).target, path.join(dir, 'TMe Listen.exe'));
  assert.equal(fs.readFileSync(path.join(dir, 'anciens-noms', 'FIRE Listen.exe'), 'utf8'), 'copie');
});
