// Extrait les textes d'interface (français) des fichiers JS et HTML de Team Manager eSport.
// Sortie : { exact: {texte: n}, tpl: {modèle avec {0}: n} }
import fs from 'fs';
import path from 'path';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const R = process.argv[2];
const files = process.argv.slice(3);
const exact = new Map(), tpl = new Map(), where = new Map();

const ID = /^[a-z0-9_$.\-:/#?=&%@+*,;|\\[\]()'"<>!~^{}]+$/;           // identifiants, clés, classes CSS, chemins
const CSS = /^\s*-?[a-z-]+\s*:\s*[^;]*;?(\s*-?[a-z-]+\s*:\s*[^;]*;?)*\s*$/i;  // style en ligne
const letters = (s) => (s.match(/[A-Za-zÀ-ÿ]/g) || []).length;
function ui(s) {
  const t = s.trim();
  if (!t || letters(t) < 2) return false;
  if (/^(https?:|data:|blob:|file:|mailto:|\.\.?\/|\/|#[0-9a-f]{3,8}\b|rgba?\(|var\(--|hsl|url\(|M\d|<\/?[a-z]|\.[a-z])/i.test(t)) return false;
  if (/\.(png|jpe?g|webp|svg|gif|json|js|mjs|css|html|mp4|mp3|ogg|wav|ico|exe|zip|bin|txt|lnk)(\?|$)/i.test(t) && !/\s/.test(t)) return false;
  if (!/\s/.test(t) && /^[a-z]/.test(t) && ID.test(t)) return false;            // mot en minuscules sans espace : identifiant
  if (!/\s/.test(t) && /[a-z][A-Z]/.test(t) && !/[À-ÿ]/.test(t)) return false;   // camelCase
  if (/^[A-Z0-9_]+$/.test(t) && t.length > 1 && !/^[A-Z]{2,5}$/.test(t)) return false; // CONSTANTES
  if (CSS.test(t) && /:/.test(t)) return false;
  if (/^[\w-]+(\s+[\w-]+)*$/.test(t) && /^[a-z]/.test(t) && !/[À-ÿ]/.test(t) && t.split(/\s+/).every((w) => /^[a-z0-9-]+$/.test(w)) && /-/.test(t)) return false; // listes de classes
  if (/^(Alt|Ctrl|Shift|Meta)\+/.test(t)) return false;
  if (/^[\d\s.,:%+\-x×/]+$/.test(t)) return false;
  return true;
}
let LINE = 0;
const lines = new Map();
const add = (m, s, f) => { m.set(s, (m.get(s) || 0) + 1); if (!where.has(s)) where.set(s, f); if (!lines.has(s)) lines.set(s, []); lines.get(s).push(f + ':' + LINE); };

function skipCall(node) {
  const c = node && node.callee;
  if (!c) return false;
  const name = c.type === 'MemberExpression' ? (c.property && (c.property.name || c.property.value)) : c.name;
  const obj = c.type === 'MemberExpression' && c.object && c.object.name;
  if (obj === 'console') return true;
  return ['require', 'querySelector', 'querySelectorAll', 'getElementById', 'addEventListener', 'removeEventListener', 'setAttribute', 'getAttribute',
    'removeAttribute', 'hasAttribute', 'getItem', 'setItem', 'removeItem', 'load', 'save', 'invoke', 'handle', 'on', 'send', 'matchMedia', 'getPropertyValue',
    'setProperty', 'createElement', 'closest', 'matches', 'toggle', 'add', 'remove', 'contains', 'startsWith', 'endsWith', 'includes', 'indexOf', 'split',
    'replace', 'replaceAll', 'test', 'match', 'join', 'RegExp', 'fetch', 'http', 'ghGet', 'ghPut', 'readJson', 'writeJson', 'getPath', 'existsSync',
    'readFileSync', 'writeFileSync', 'mkdirSync', 'Date', 'padStart', 'execFile', 'spawn', 'exec', 'postMessage', 'importScripts', 'atob', 'btoa',
    'encodeURIComponent', 'createHash', 'createCipheriv', 'createDecipheriv', 'scryptSync', 'pbkdf2Sync', 'ipcRenderer', 'exposeInMainWorld', 'lcu', 'get', 'req'].includes(name);
}

function chainParts(node, out) {
  if (node.type === 'BinaryExpression' && node.operator === '+') { chainParts(node.left, out); chainParts(node.right, out); }
  else out.push(node);
  return out;
}
function tplOf(parts) {
  let s = '', k = 0, lit = 0;
  for (const p of parts) {
    if (p.type === 'Literal' && typeof p.value === 'string') { s += p.value; lit++; }
    else if (p.type === 'TemplateLiteral') { p.quasis.forEach((q, i) => { s += q.value.cooked; if (i < p.expressions.length) s += `{${k++}}`; }); lit++; }
    else s += `{${k++}}`;
  }
  return { s, k, lit };
}

for (const f of files) {
  const src = fs.readFileSync(path.join(R, f), 'utf8');
  if (f.endsWith('.html')) {
    for (const m of src.matchAll(/>([^<>{}]+)</g)) { const t = m[1].replace(/\s+/g, ' ').trim(); if (ui(t) && !/[=;(){}]/.test(t)) add(exact, t, f); }
    for (const m of src.matchAll(/\s(?:title|placeholder|aria-label|alt)="([^"]+)"/g)) if (ui(m[1])) add(exact, m[1].trim(), f);
    continue;
  }
  let ast;
  try { ast = acorn.parse(src.replace(/^#!.*/, ''), { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true, locations: true }); }
  catch (e) { try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); } catch (e2) { console.error('parse', f, e2.message); continue; } }
  const seen = new Set();
  walk.fullAncestor(ast, (node, ancestors) => {
    if (seen.has(node)) return;
    LINE = node.loc ? node.loc.start.line : 0;
    const parent = ancestors[ancestors.length - 2];
    if (parent && parent.type === 'Property' && parent.key === node && !parent.computed) return;
    if (parent && (parent.type === 'ImportDeclaration' || parent.type === 'MemberExpression' && parent.property === node)) return;
    if (ancestors.some((a) => a.type === 'CallExpression' && skipCall(a) && a.arguments.some((x) => x === node || (x.start <= node.start && x.end >= node.end && x.type !== 'ArrowFunctionExpression' && x.type !== 'FunctionExpression' && x.type !== 'ObjectExpression' && x.type !== 'ArrayExpression' && x.type !== 'ConditionalExpression' && x.type !== 'LogicalExpression' && x.type !== 'CallExpression')))) return;
    if (node.type === 'BinaryExpression' && node.operator === '+' && !(parent && parent.type === 'BinaryExpression' && parent.operator === '+')) {
      const parts = chainParts(node, []);
      if (parts.some((p) => (p.type === 'Literal' && typeof p.value === 'string') || p.type === 'TemplateLiteral')) {
        const { s, k } = tplOf(parts);
        const lit = s.replace(/\{\d+\}/g, ' ');
        if (ui(lit) && letters(lit) >= 3) { if (k) add(tpl, s, f); else add(exact, s, f); }
        const mark = (n) => { seen.add(n); if (n.type === 'BinaryExpression') { mark(n.left); mark(n.right); } };
        mark(node);
        for (const p of parts) if (p.type === 'Literal' || p.type === 'TemplateLiteral') seen.add(p);
        // les morceaux eux-mêmes servent aussi quand ils sont affichés séparément
        for (const p of parts) if (p.type === 'Literal' && typeof p.value === 'string' && ui(p.value)) add(exact, p.value, f);
      }
      return;
    }
    if (node.type === 'Literal' && typeof node.value === 'string') { if (ui(node.value)) add(exact, node.value, f); }
    else if (node.type === 'TemplateLiteral') {
      if (parent && parent.type === 'TaggedTemplateExpression') return;
      const { s, k } = tplOf([node]);
      const lit = s.replace(/\{\d+\}/g, ' ');
      if (ui(lit) && letters(lit) >= 3) { if (k) add(tpl, s, f); else add(exact, s, f); }
    }
  });
}
const obj = (m) => Object.fromEntries([...m.entries()].sort((a, b) => a[0].localeCompare(b[0])));
fs.writeFileSync('/tmp/i18ntool/strings.json', JSON.stringify({ exact: obj(exact), tpl: obj(tpl), where: Object.fromEntries(where), lines: Object.fromEntries(lines) }, null, 1));
console.log('exact', exact.size, 'tpl', tpl.size, 'words', [...exact.keys(), ...tpl.keys()].join(' ').split(/\s+/).length);
