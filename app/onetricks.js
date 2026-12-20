'use strict';

// Reads the public champion ranking and the first player's build page.
// The site may change its markup. Return unavailable when it cannot be read.
const ROOT = 'https://www.onetricks.gg';
const TTL = 6 * 60 * 60 * 1000;
const cache = new Map();
const itemMaps = new Map();
let retryAfter = 0;
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return String(s || '').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, e) => {
    if (e[0] !== '#') return entities[e.toLowerCase()] || all;
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}
function attrs(tag) {
  const out = {};
  const re = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4]);
  return out;
}
function slug(champ) {
  return champ === 'MonkeyKing' ? 'Wukong' : /^[A-Za-z0-9]+$/.test(champ || '') ? champ : '';
}
function firstPlayer(html, champ) {
  const wanted = slug(champ);
  if (!wanted) return null;
  for (const row of String(html).matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
    const first = row[0].match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
    if (!first || decode(first[1].replace(/<[^>]*>/g, '')).trim() !== '1') continue;
    for (const link of row[0].matchAll(/<a\b[^>]*>/gi)) {
      const href = attrs(link[0]).href;
      if (!href) continue;
      const u = new URL(href, ROOT);
      if (u.origin === ROOT && /^\/players\/[A-Za-z0-9_-]+$/.test(u.pathname) && u.hash.slice(1).toLowerCase() === wanted.toLowerCase()) return u.href;
    }
  }
  return null;
}
function normal(s) {
  return decode(s).replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
}
// Small tag tree for the build diagram. Ignore alternative branches and buttons.
function tree(html) {
  const root = { children: [] }, stack = [root];
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
  for (const token of html.matchAll(/<[^>]+>/g)) {
    const tag = token[0], m = tag.match(/^<(\/?)([a-z][\w-]*)\b/i);
    if (!m) continue;
    const name = m[2].toLowerCase();
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === name) { stack.length = i; break; }
      }
    } else {
      const node = { name, a: attrs(tag), children: [] };
      stack[stack.length - 1].children.push(node);
      if (!voidTags.has(name) && !/\/\s*>$/.test(tag)) stack.push(node);
    }
  }
  return root;
}
function descendants(node, predicate) {
  const result = [];
  function visit(n) {
    if (predicate(n)) result.push(n);
    for (const child of n.children) visit(child);
  }
  visit(node);
  return result;
}
function parsePath(html, names) {
  // Restrict extraction to Build Path, excluding starting items and unrelated cards.
  const h = [...String(html).matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)];
  const i = h.findIndex(x => normal(x[1].replace(/<[^>]*>/g, '')) === 'build path');
  if (i < 0 || !h[i + 1]) return [];
  const section = html.slice(h[i].index + h[i][0].length, h[i + 1].index);
  const root = tree(section);
  const diagram = descendants(root, n => (n.a?.class || '').split(/\s+/).includes('build-divider-gap'))[0];
  if (!diagram) return [];
  const groups = diagram.children.filter(n => n.name === 'div');
  // The first row contains the main opening path followed by alternative buttons.
  // Later rows contain the continuation followed by branches.
  const mainRows = groups.map(g => g.children.find(n => n.name === 'div')).filter(Boolean);
  const ids = [];
  for (const row of mainRows) {
    for (const n of descendants(row, x => /\/sprite\/item\d+\.webp/i.test(x.a?.style || ''))) {
      const title = (n.a['data-tooltip-html'] || '').match(/<b>(.*?)<\/b>/i);
      const id = title && names.get(normal(title[1]));
      if (id && !ids.includes(id)) ids.push(id);
      if (ids.length === 6) return ids;
    }
  }
  return ids;
}
async function getText(url) {
  if (Date.now() < retryAfter) throw new Error('OneTricks temporairement indisponible');
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'Accept-Language': 'en', 'User-Agent': 'Mozilla/5.0 (FIRE LoL)' } });
  if (r.status === 429) {
    const seconds = Number(r.headers.get('retry-after'));
    retryAfter = Date.now() + Math.max(15 * 60, Number.isFinite(seconds) ? seconds : 0) * 1000;
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}
async function itemNames(version) {
  if (!itemMaps.has(version)) {
    const p = getText('https://ddragon.leagueoflegends.com/cdn/' + encodeURIComponent(version) + '/data/en_US/item.json')
      .then(s => {
        const m = new Map();
        for (const [id, item] of Object.entries(JSON.parse(s).data || {})) {
          if (item.name && (!item.maps || item.maps['11']) && item.gold?.purchasable !== false) m.set(normal(item.name), id);
        }
        return m;
      }).catch(e => { itemMaps.delete(version); throw e; });
    itemMaps.set(version, p);
  }
  return itemMaps.get(version);
}
async function getBuild(champ, version) {
  const key = slug(champ);
  if (!key || !/^\d+\.\d+\.\d+$/.test(version || '')) return { ok: false };
  const k = key + ':' + version;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  try {
    const ranking = ROOT + '/champions/ranking/' + key;
    const player = firstPlayer(await getText(ranking), key);
    if (!player) return { ok: false };
    const [page, names] = await Promise.all([getText(player), itemNames(version)]);
    // The profile can contain several champions. Only accept the selected tab.
    const tabs = [...page.matchAll(/<(li|button)\b[^>]*role=["']tab["'][^>]*>[\s\S]*?<\/\1>/gi)];
    const selected = tabs.some(t => /aria-selected=["']true["']/i.test(t[0]) && normal(t[0].replace(/<[^>]*>/g, ' ')).includes(key.toLowerCase()));
    if (!selected) return { ok: false };
    const items = parsePath(page, names);
    if (items.length < 6) return { ok: false };
    const value = { ok: true, source: 'OneTricks', sourceUrl: player, ranking, build: { skills: [] }, items: items.map(id => ({ id, pick: null, wr: null })) };
    cache.set(k, { at: Date.now(), value });
    return value;
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}
module.exports = { getBuild, firstPlayer, parsePath, normal };
