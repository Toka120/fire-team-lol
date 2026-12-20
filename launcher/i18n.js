// Copie de app/renderer/i18n.js (même fichier pour les deux apps).
// Langues de Team Manager eSport.
// Le français est la langue d'origine du code. Chaque autre langue est un fichier i18n/<code>.js qui appelle
// I18N.add('<code>', { exact: { 'texte français': 'traduction' }, tpl: { 'modèle avec {0}': 'traduction avec {0}' } }).
// La traduction se fait à l'affichage (fonction h() de l'app et observateur du document) : le code continue
// de manipuler les textes français, rien ne change dans la logique.
// Pour ajouter une langue : générer son fichier avec tools/i18n (voir tools/i18n/LISEZ-MOI.md) et l'ajouter à LANGS.
(function () {
  const KEY = 'fire.lang';
  const LANGS = [['fr', 'Français', 'fr-FR'], ['en', 'English', 'en-GB']];
  const known = (c) => LANGS.some((l) => l[0] === c);
  let lang = null;
  // Une fenêtre ouverte par l'app (l'overlay en jeu) reçoit la langue dans son adresse : ?lang=en.
  try { const q = new URLSearchParams(location.search).get('lang'); if (q) lang = q; } catch (e) { /* */ }
  if (!lang) { try { lang = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* stockage indisponible */ } }
  // Le launcher suit la langue choisie dans Team Manager eSport (transmise par son preload), sauf choix propre.
  if (!known(lang) && known(window.TME_LANG)) lang = window.TME_LANG;
  if (!known(lang)) {
    // Premier lancement : la langue de Windows (ou du navigateur). Anglais si elle est anglaise, sinon français.
    const nl = String((navigator.languages && navigator.languages[0]) || navigator.language || 'fr');
    lang = /^en\b/i.test(nl) ? 'en' : 'fr';
  }
  const DICTS = {};
  let idx = null, idxLang = null;
  const cache = new Map();
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Index des modèles (textes avec des parties variables) : rangés par leurs 3 premiers caractères,
  // les plus précis d'abord. Les modèles qui commencent par une variable vont dans « wild ».
  function buildIndex() {
    const d = DICTS[lang]; idx = { buckets: new Map(), wild: [] }; idxLang = lang; cache.clear();
    if (!d || !d.tpl) return;
    for (const [fr, tr] of Object.entries(d.tpl)) {
      const parts = fr.split(/\{(\d+)\}/);
      const chunks = parts.filter((_, i) => i % 2 === 0);
      const nums = parts.filter((_, i) => i % 2 === 1).map(Number);
      const litLen = chunks.join('').trim().length;
      if (litLen < 2) continue;
      let src = '^';
      parts.forEach((p, i) => { src += i % 2 === 0 ? esc(p) : '([\\s\\S]*?)'; });
      const re = new RegExp(src + '$');
      const longest = chunks.reduce((a, b) => (b.length > a.length ? b : a), '');
      const e = { re, nums, tr, litLen, longest };
      const head = chunks[0];
      if (head.length >= 3) { const k = head.slice(0, 3); if (!idx.buckets.has(k)) idx.buckets.set(k, []); idx.buckets.get(k).push(e); }
      else idx.wild.push(e);
    }
    for (const l of idx.buckets.values()) l.sort((a, b) => b.litLen - a.litLen);
    idx.wild.sort((a, b) => b.litLen - a.litLen);
  }
  // Texte composé d'un symbole (émoji, ✓, ·, compteur) autour d'un texte connu : « 😄 Au top », « Détente (4) », « · Épique ».
  const LET = /[A-Za-zÀ-ÿ]/;
  function trimmed(core) {
    let p = core.search(LET); if (p < 0) return null;
    let q = core.length - 1; while (q > p && !LET.test(core[q])) q--;
    for (let j = 0; j <= p; j++) {
      if (j && !/\s/.test(core[j - 1])) continue;
      for (const end of [core.length, q + 1]) {
        const mid = core.slice(j, end); if (mid === core) continue;
        const r = exact(mid);
        if (r != null) return core.slice(0, j) + r + core.slice(end);
      }
    }
    return null;
  }
  function exact(core) { const d = DICTS[lang]; const r = d && d.exact ? d.exact[core] : undefined; return r == null ? null : r; }
  function fill(e, m, depth) {
    return e.tr.replace(/\{(\d+)\}/g, (_, n) => {
      const pos = e.nums.indexOf(Number(n));
      const v = pos < 0 ? '' : m[pos + 1];
      return depth < 2 ? tr(v, depth + 1) : v;
    });
  }
  function pattern(core, depth) {
    if (!idx || idxLang !== lang) buildIndex();
    const cands = (idx.buckets.get(core.slice(0, 3)) || []);
    for (const e of cands) { const m = e.re.exec(core); if (m) return fill(e, m, depth); }
    for (const e of idx.wild) { if (e.longest && !core.includes(e.longest)) continue; const m = e.re.exec(core); if (m) return fill(e, m, depth); }
    return null;
  }
  function tr(s, depth) {
    if (lang === 'fr' || typeof s !== 'string' || !DICTS[lang]) return s;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
    const core = m[2];
    if (!core || !/[A-Za-zÀ-ÿ]/.test(core)) return s;
    let r = exact(core);
    if (r == null) r = trimmed(core);
    if (r == null) {
      if (cache.has(core)) r = cache.get(core);
      else { r = core.length < 2000 ? pattern(core, depth || 0) : null; if (cache.size > 20000) cache.clear(); cache.set(core, r); }
    }
    return r == null ? s : m[1] + r + m[3];
  }
  const t = (s) => tr(s, 0);

  // Ce qui n'est pas construit par h() (textes du HTML de départ, textContent, innerHTML) : un observateur
  // traduit les nouveaux textes. On ne touche jamais à ce que l'utilisateur écrit.
  const SKIP = 'input, textarea, script, style, code, pre, [contenteditable], [contenteditable] *, .no-i18n, .no-i18n *';
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-tip'];
  function fixText(n) {
    const p = n.parentElement;
    if (!p || p.closest(SKIP)) return;
    const v = n.nodeValue, w = t(v);
    if (w !== v) n.nodeValue = w;
  }
  function fixEl(el) {
    if (el.closest && el.closest(SKIP) && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) return;
    for (const a of ATTRS) { const v = el.getAttribute && el.getAttribute(a); if (v) { const w = t(v); if (w !== v) el.setAttribute(a, w); } }
    if ((el.tagName === 'INPUT') && /^(button|submit|reset)$/i.test(el.type) && el.value) { const w = t(el.value); if (w !== el.value) el.value = w; }
  }
  function walkTree(root) {
    if (root.nodeType === 3) { fixText(root); return; }
    if (root.nodeType !== 1) return;
    fixEl(root);
    const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n; while ((n = it.nextNode())) { if (n.nodeType === 3) fixText(n); else fixEl(n); }
  }
  let obs = null;
  function watch() {
    if (lang === 'fr' || obs || !document.documentElement || !DICTS[lang]) return;
    walkTree(document.documentElement);
    if (document.title) document.title = t(document.title);
    obs = new MutationObserver((list) => {
      for (const r of list) {
        if (r.type === 'characterData') fixText(r.target);
        else if (r.type === 'attributes') fixEl(r.target);
        else for (const n of r.addedNodes) walkTree(n);
      }
    });
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // Boîtes natives (alert, confirm, prompt) : le message aussi.
  for (const k of ['alert', 'confirm', 'prompt']) {
    const orig = window[k];
    if (typeof orig === 'function') window[k] = function (msg, ...rest) { return orig.call(window, t(msg), ...rest); };
  }

  window.I18N = {
    get lang() { return lang; },
    get loc() { return (LANGS.find((l) => l[0] === lang) || LANGS[0])[2]; },
    langs: LANGS.map(([code, name]) => ({ code, name })),
    t,
    add(code, dict) { DICTS[code] = { exact: dict.exact || {}, tpl: dict.tpl || {} }; if (code === lang) { idx = null; cache.clear(); if (document.readyState !== 'loading') watch(); } },
    has(code) { return code === 'fr' || !!DICTS[code]; },
    set(code) { if (!known(code)) return; try { localStorage.setItem(KEY, JSON.stringify(code)); } catch (e) { /* */ } lang = code; },
    watch,
  };
  document.documentElement.lang = lang;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch, { once: true }); else setTimeout(watch, 0);
})();
