// Team Manager eSport - draft en direct : lecture du client League of Legends ouvert sur ce PC (API locale du client)
// et de la partie en cours (API « Live Client Data » de Riot, port 2999). Rien ne sort du PC.
// Les runes recommandées viennent du client lui-même (celles que Riot propose pour le champion et le poste).
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let creds = null;          // { port, auth }
let lastLook = 0;
let champs = null;         // clé numérique -> { id, name }
let perks = null;          // id -> { name, icon }

const POS = { top: 'top', jungle: 'jungle', middle: 'middle', mid: 'middle', bottom: 'bottom', bot: 'bottom', utility: 'utility', support: 'utility' };

// ---------- Trouver le client ----------
function lockfileCreds() {
  const dirs = [];
  try {
    const j = JSON.parse(fs.readFileSync('C:\\ProgramData\\Riot Games\\RiotClientInstalls.json', 'utf8'));
    for (const k of Object.keys(j.associated_client || {})) if (/league of legends/i.test(k)) dirs.push(k);
  } catch (e) { /* pas d'installation connue */ }
  for (const d of ['C', 'D', 'E', 'F']) dirs.push(`${d}:\\Riot Games\\League of Legends`);
  for (const d of dirs) {
    try {
      const [, , port, pw] = fs.readFileSync(path.join(d, 'lockfile'), 'utf8').split(':');
      if (port && pw) return { port: Number(port), auth: 'Basic ' + Buffer.from('riot:' + pw).toString('base64') };
    } catch (e) { /* client fermé ou autre dossier */ }
  }
  return null;
}
function processCreds() {
  return new Promise((ok) => {
    if (process.platform !== 'win32') return ok(null);
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\" | Select-Object -ExpandProperty CommandLine"],
    { windowsHide: true, timeout: 8000 }, (err, out) => {
      const s = String(out || '');
      const port = (s.match(/--app-port=(\d+)/) || [])[1];
      const pw = (s.match(/--remoting-auth-token=([\w-]+)/) || [])[1];
      ok(port && pw ? { port: Number(port), auth: 'Basic ' + Buffer.from('riot:' + pw).toString('base64') } : null);
    });
  });
}
let lastPs = 0;
async function findClient() {
  if (creds) return creds;
  if (Date.now() - lastLook < 4000) return null; // on ne cherche pas le client plus d'une fois toutes les 4 s
  lastLook = Date.now();
  creds = lockfileCreds();
  // Plan B (client installé ailleurs) : on lit la ligne de commande du client, au plus une fois par minute.
  if (!creds && Date.now() - lastPs > 60000) { lastPs = Date.now(); creds = await processCreds(); }
  return creds;
}

// Les deux API locales de Riot utilisent un certificat à elles : on l'accepte, mais uniquement pour 127.0.0.1.
function local(port, p, { method = 'GET', body, auth, timeout = 4000 } = {}) {
  return new Promise((ok, ko) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = https.request({ host: '127.0.0.1', port, path: p, method, rejectUnauthorized: false, timeout,
      headers: Object.assign({ Accept: 'application/json' }, auth ? { Authorization: auth } : {}, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    (res) => {
      let t = ''; res.setEncoding('utf8');
      res.on('data', (c) => { t += c; });
      res.on('end', () => { let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = t; } ok({ status: res.statusCode, json: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', ko);
    if (data) req.write(data);
    req.end();
  });
}
async function lcu(p, opts = {}) {
  const c = await findClient();
  if (!c) return null;
  try { return await local(c.port, p, Object.assign({ auth: c.auth }, opts)); } catch (e) { creds = null; return null; }
}

// ---------- Données de jeu (noms des champions, des runes) ----------
async function getJSON(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'FIRE-LoL' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function champMap() {
  if (champs) return champs;
  const v = (await getJSON('https://ddragon.leagueoflegends.com/api/versions.json'))[0];
  const j = await getJSON(`https://ddragon.leagueoflegends.com/cdn/${v}/data/fr_FR/champion.json`);
  const m = { version: v, byKey: {}, byId: {} };
  for (const x of Object.values(j.data || {})) { m.byKey[x.key] = { id: x.id, name: x.name }; m.byId[x.id.toLowerCase()] = { id: x.id, name: x.name }; }
  champs = m;
  return m;
}
const CD = 'https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/';
const cdIcon = (p) => p ? CD + 'default/' + String(p).replace(/^\/lol-game-data\/assets\//i, '').toLowerCase() : '';
async function perkMap() {
  if (perks) return perks;
  const [list, styles] = await Promise.all([getJSON(CD + 'fr_fr/v1/perks.json'), getJSON(CD + 'fr_fr/v1/perkstyles.json')]);
  const m = {};
  for (const p of list || []) m[p.id] = { name: p.name, icon: cdIcon(p.iconPath) };
  for (const s of (styles && styles.styles) || []) m[s.id] = { name: s.name, icon: cdIcon(s.iconPath) };
  perks = m;
  return m;
}

// ---------- Draft (sélection des champions) et partie en cours ----------
async function liveGame() {
  try {
    const r = await local(2999, '/liveclientdata/allgamedata', { timeout: 2500 });
    if (!r || r.status !== 200 || !r.json || !r.json.allPlayers) return null;
    const g = r.json;
    const me = g.activePlayer && (g.activePlayer.riotId || g.activePlayer.summonerName);
    const mine = g.allPlayers.find((p) => (p.riotId || p.summonerName) === me) || null;
    const team = mine ? mine.team : 'ORDER';
    const champOf = (p) => String(p.rawChampionName || '').replace(/^game_character_displayname_/, '');
    const map = (p) => ({ champ: champOf(p), name: p.championName, pos: POS[String(p.position || '').toLowerCase()] || '', me: p === mine });
    return { time: Math.round((g.gameData && g.gameData.gameTime) || 0), allies: g.allPlayers.filter((p) => p.team === team).map(map), enemies: g.allPlayers.filter((p) => p.team !== team).map(map) };
  } catch (e) { return null; }
}

async function draft() {
  const out = { client: false, phase: 'None', allies: [], enemies: [], me: null, game: null };
  const ph = await lcu('/lol-gameflow/v1/gameflow-phase');
  out.client = !!ph;
  out.phase = ph && typeof ph.json === 'string' ? ph.json : 'None';
  // Le client de jeu peut répondre avant la fin du chargement. La phase du client
  // reste prioritaire pour conserver le panneau jusqu'au début de la partie.
  if (!ph || out.phase === 'InProgress') {
    const game = await liveGame();
    if (game) {
      out.phase = 'InProgress'; out.game = { time: game.time };
      out.allies = game.allies; out.enemies = game.enemies;
      out.me = game.allies.find(x => x.me) || null; out.client = true;
      return out;
    }
  }
  if (out.phase !== 'ChampSelect') return out;
  const s = await lcu('/lol-champ-select/v1/session');
  if (!s || s.status !== 200 || !s.json) return out;
  let m = { byKey: {} };
  try { m = await champMap(); } catch (e) { /* noms facultatifs */ }
  const cid = (p) => p.championId || p.championPickIntent || 0;
  const map = (p, mine) => {
    const k = cid(p); const c = m.byKey[String(k)];
    return { champ: c ? c.id : '', name: c ? c.name : '', pos: POS[String(p.assignedPosition || '').toLowerCase()] || '', key: k, locked: !!p.championId, me: mine, hover: !p.championId && !!p.championPickIntent, spells: mine ? [p.spell1Id || 0, p.spell2Id || 0] : undefined };
  };
  const me = s.json.localPlayerCellId;
  out.draftId = s.json.gameId || '';
  out.allies = (s.json.myTeam || []).map((p) => map(p, p.cellId === me));
  out.enemies = (s.json.theirTeam || []).map((p) => map(p, false));
  out.me = out.allies.find((x) => x.me) || null;
  const t = s.json.timer || {};
  out.timer = { phase: t.phase || '', left: Math.max(0, Math.round((t.adjustedTimeLeftInPhase || 0) / 1000)) };
  return out;
}

// ---------- Runes recommandées par Riot et import dans le client ----------
async function recommended(key, pos) {
  const variants = pos ? [pos.toUpperCase(), pos, 'NONE'] : ['NONE'];
  for (const v of variants) {
    const r = await lcu(`/lol-perks/v1/recommended-pages/champion/${Number(key)}/position/${encodeURIComponent(v)}/map/11`);
    if (r && r.status === 200 && Array.isArray(r.json) && r.json.length) return r.json;
  }
  return [];
}
function pageOf(rec) {
  const ids = (rec.perks || []).map((p) => (typeof p === 'object' ? p.id : p)).filter(Boolean);
  return { primaryStyleId: rec.primaryPerkStyleId, subStyleId: rec.secondaryPerkStyleId, selectedPerkIds: ids };
}
async function runes(key, pos) {
  if (!(await findClient())) return { ok: false, error: 'client League of Legends fermé' };
  const recs = await recommended(key, pos);
  let names = {};
  try { names = await perkMap(); } catch (e) { /* noms facultatifs */ }
  const pages = recs.slice(0, 3).map((r) => {
    const p = pageOf(r);
    const nm = (id) => Object.assign({ id }, names[id] || { name: String(id), icon: '' });
    return { primary: nm(p.primaryStyleId), sub: nm(p.subStyleId), perks: p.selectedPerkIds.map(nm), raw: p, spells: r.summonerSpellIds || [] };
  });
  return { ok: true, pages };
}
// Écrit la page dans le client : on réutilise la page « TME · … » (ou l’ancienne « FIRE · … ») si elle existe, sinon on en crée une.
// Si toutes les places sont prises, on ne touche à rien sans l'accord du joueur (replaceId).
async function importPage(raw, label, replaceId) {
  if (!(await findClient())) return { ok: false, error: 'client League of Legends fermé' };
  if (!raw || !raw.primaryStyleId || !Array.isArray(raw.selectedPerkIds) || raw.selectedPerkIds.length < 6) return { ok: false, error: 'page de runes incomplète' };
  const body = { name: ('TME · ' + String(label || '')).slice(0, 25), primaryStyleId: raw.primaryStyleId, subStyleId: raw.subStyleId, selectedPerkIds: raw.selectedPerkIds, current: true };
  const list = await lcu('/lol-perks/v1/pages');
  const all = (list && Array.isArray(list.json)) ? list.json : [];
  const mineP = all.find((p) => p.isEditable && /^(FIRE|TME) · /.test(p.name || '')) || (replaceId ? all.find((p) => p.id === replaceId && p.isEditable) : null);
  if (mineP) {
    const r = await lcu(`/lol-perks/v1/pages/${mineP.id}`, { method: 'PUT', body: Object.assign({}, body, { id: mineP.id }) });
    if (r && r.status >= 200 && r.status < 300) return { ok: true, name: body.name };
    // Certains clients refusent la modification : on supprime notre page et on la recrée.
    await lcu(`/lol-perks/v1/pages/${mineP.id}`, { method: 'DELETE' });
  }
  const c = await lcu('/lol-perks/v1/pages', { method: 'POST', body });
  if (c && c.status >= 200 && c.status < 300) return { ok: true, name: body.name };
  const cur = all.find((p) => p.current && p.isEditable) || all.find((p) => p.isEditable);
  return { ok: false, full: true, error: 'plus de place pour une nouvelle page de runes', replace: cur ? { id: cur.id, name: cur.name } : null };
}

// Page de runes active dans le client (elle reste lisible pendant la partie) : pour l'overlay en jeu.
async function currentPage() {
  const r = await lcu('/lol-perks/v1/currentpage');
  if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.selectedPerkIds)) return null;
  let names = {};
  try { names = await perkMap(); } catch (e) { /* noms facultatifs */ }
  const nm = (id) => Object.assign({ id }, names[id] || { name: String(id), icon: '' });
  return { name: r.json.name || '', primary: nm(r.json.primaryStyleId), sub: nm(r.json.subStyleId), perks: r.json.selectedPerkIds.slice(0, 6).map(nm) };
}

// Joueurs de la partie (overlay) : seulement une fois la partie lancée (chargement puis jeu), quand Riot montre déjà les noms.
// Jamais pendant la sélection des champions : Riot y cache les joueurs exprès.
// Pour chacun : nom, rang en classée solo/duo, et ses dernières parties (historique lisible par le client) sur son champion actuel.
async function scout() {
  const s = await lcu('/lol-gameflow/v1/session');
  if (!s || s.status !== 200 || !s.json || !['InProgress', 'GameStart', 'Reconnect'].includes(s.json.phase)) return null;
  const gd = s.json.gameData || {};
  const t1 = gd.teamOne || [], t2 = gd.teamTwo || [];
  if (!t1.length && !t2.length) return null;
  const meR = await lcu('/lol-summoner/v1/current-summoner');
  const myP = meR && meR.json && meR.json.puuid;
  const mine = t2.some((p) => p.puuid === myP) ? t2 : t1;
  const other = mine === t1 ? t2 : t1;
  let m = { byKey: {} };
  try { m = await champMap(); } catch (e) { /* noms facultatifs */ }
  const one = async (p) => {
    const c = m.byKey[String(p.championId)];
    const out = { me: !!myP && p.puuid === myP, champ: c ? c.id : '', champName: c ? c.name : '', pos: POS[String(p.selectedPosition || '').toLowerCase()] || '', name: p.riotId || p.summonerName || '', statsAvailable: false };
    if (!p.puuid) return out;
    const [sm, rk, mh] = await Promise.all([
      lcu(`/lol-summoner/v2/summoners/puuid/${p.puuid}`),
      lcu(`/lol-ranked/v1/ranked-stats/${p.puuid}`),
      lcu(`/lol-match-history/v1/products/lol/${p.puuid}/matches?begIndex=0&endIndex=49`)]);
    const sj = sm && sm.json;
    if (sj) out.name = sj.gameName ? sj.gameName + (sj.tagLine ? '#' + sj.tagLine : '') : (sj.displayName || '');
    const q = rk && rk.json && rk.json.queueMap && rk.json.queueMap.RANKED_SOLO_5x5;
    if (q && q.tier && !['NONE', 'UNRANKED', ''].includes(q.tier)) out.rank = { tier: q.tier, div: q.division || '', lp: q.leaguePoints || 0, w: q.wins || 0, l: q.losses || 0 };
    out.statsAvailable = !!(mh && mh.status === 200 && mh.json && mh.json.games && Array.isArray(mh.json.games.games));
    const games = (mh && mh.json && mh.json.games && mh.json.games.games) || [];
    const onC = games.filter((g) => g.participants && g.participants[0] && g.participants[0].championId === p.championId);
    out.recent = games.length;
    out.champGames = onC.length;
    out.champWins = onC.filter((g) => g.participants[0].stats && g.participants[0].stats.win).length;
    if (onC.length) {
      const t = onC.reduce((a, g) => { const st = g.participants[0].stats || {}; a.k += st.kills || 0; a.d += st.deaths || 0; a.a += st.assists || 0; return a; }, { k: 0, d: 0, a: 0 });
      out.kda = Math.round(((t.k + t.a) / Math.max(1, t.d)) * 10) / 10;
    }
    return out;
  };
  // Limite le nombre de lectures simultanées tout en accélérant l’affichage.
  const players = [...mine, ...other], results = new Array(players.length);
  let index = 0;
  const worker = async () => {
    while (index < players.length) {
      const i = index++;
      results[i] = await one(players[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, players.length) }, worker));
  const allies = results.slice(0, mine.length), enemies = results.slice(mine.length);
  return { gameId: gd.gameId || 0, allies, enemies, partial: results.some((p) => !p.statsAvailable) };
}

const { createDraftTeamReader } = require('./draft-team');
const draftTeamStats = createDraftTeamReader(lcu, champMap);
module.exports = { draft, runes, importPage, champMap, currentPage, scout, draftTeamStats };
