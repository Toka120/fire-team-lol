// Langue des textes du processus principal (notifications Windows, menu de l'icône près de l'horloge, boîtes de dialogue).
// Même dictionnaire que l'affichage (renderer/i18n/<langue>.js). La langue est choisie dans l'app (Paramètres › Langue),
// qui la transmet ici ; elle est gardée dans userData/lang.json pour le prochain démarrage.
const fs = require('fs');
const path = require('path');

let lang = 'fr', dict = null, tpl = null, file = null;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function loadDict() {
  dict = null; tpl = null;
  if (lang === 'fr') return;
  try { dict = require(path.join(__dirname, 'renderer', 'i18n', lang + '.js')); } catch (e) { dict = null; return; }
  tpl = Object.entries(dict.tpl || {}).map(([fr, tr]) => {
    const parts = fr.split(/\{(\d+)\}/);
    let src = '^';
    parts.forEach((p, i) => { src += i % 2 === 0 ? esc(p) : '([\\s\\S]*?)'; });
    return { re: new RegExp(src + '$'), nums: parts.filter((_, i) => i % 2 === 1).map(Number), tr, len: parts.filter((_, i) => i % 2 === 0).join('').trim().length };
  }).filter((e) => e.len >= 2).sort((a, b) => b.len - a.len);
}

function t(s, depth) {
  if (lang === 'fr' || !dict || typeof s !== 'string') return s;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  const core = m[2];
  if (!core) return s;
  let r = dict.exact[core];
  if (r == null && (depth || 0) < 2) {
    for (const e of tpl) {
      const x = e.re.exec(core);
      if (x) { r = e.tr.replace(/\{(\d+)\}/g, (_, n) => { const i = e.nums.indexOf(Number(n)); return i < 0 ? '' : t(x[i + 1], (depth || 0) + 1); }); break; }
    }
  }
  return r == null ? s : m[1] + r + m[3];
}

function init(userData, locale) {
  file = path.join(userData, 'lang.json');
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')).lang; } catch (e) { /* premier lancement */ }
  lang = saved === 'fr' || saved === 'en' ? saved : (/^en\b/i.test(String(locale || '')) ? 'en' : 'fr');
  loadDict();
}

function set(code) {
  if (code !== 'fr' && code !== 'en') return false;
  if (code === lang) return false;
  lang = code; loadDict();
  try { if (file) fs.writeFileSync(file, JSON.stringify({ lang })); } catch (e) { /* disque plein : la langue revient au prochain message de l'app */ }
  return true;
}

module.exports = { init, set, t, get lang() { return lang; } };
