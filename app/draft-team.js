// Statistiques des alliés visibles dans la sélection et au chargement.
const ROLES = { top: 'top', jungle: 'jungle', middle: 'mid', mid: 'mid', bottom: 'adc', bot: 'adc', utility: 'support', support: 'support' };
const validPuuid = p => typeof p === 'string' && p.trim() && !/^0+(?:-0+)*$/.test(p.trim()) ? p.trim() : '';
function rankedResult(r) {
  if (!r || r.status !== 200 || !r.json) return null;
  const data = r.json;
  if (!data.queueMap && !Array.isArray(data.queues)) return null;
  const q = (data.queueMap && data.queueMap.RANKED_SOLO_5x5) ||
    (Array.isArray(data.queues) && data.queues.find(x => x.queueType === 'RANKED_SOLO_5x5'));
  const tier = q && String(q.tier || '').toUpperCase();
  return { available: true, rank: tier && !['NONE', 'UNRANKED'].includes(tier) ?
    { tier, div: String(q.division || ''), lp: Number(q.leaguePoints) || 0,
      w: Math.max(0, Number(q.wins) || 0), l: Math.max(0, Number(q.losses) || 0) } : null };
}
function createDraftTeamReader(read, getChampMap, now = Date.now) {
  const cache = new Map(), pending = new Map(), ids = new Map();
  async function safeRead(path) { try { return await read(path); } catch (e) { return null; } }
  async function ranked(puuid, me) {
    const key = puuid || (me ? '__self__' : '');
    if (!key) return { available: false, rank: null };
    const old = cache.get(key);
    if (old && now() - old.at < 120000) return old.value;
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      let value = me ? rankedResult(await safeRead('/lol-ranked/v1/current-ranked-stats')) : null;
      if (!value && puuid) value = rankedResult(await safeRead('/lol-ranked/v1/ranked-stats/' + encodeURIComponent(puuid)));
      value = value || { available: false, rank: null };
      if (cache.size >= 100) cache.delete(cache.keys().next().value);
      cache.set(key, { at: value.available ? now() : now() - 115000, value });
      return value;
    })();
    pending.set(key, task);
    try { return await task; } finally { pending.delete(key); }
  }
  async function player(p, champs) {
    let puuid = validPuuid(p.puuid);
    let name = String(p.gameName || p.summonerName || p.riotId || '');
    if (p.gameName && p.tagLine) name += '#' + p.tagLine;
    if (!puuid && !p.me && /^\d+$/.test(String(p.summonerId || '')) && Number(p.summonerId) > 0) {
      const id = String(p.summonerId);
      let info = ids.get(id);
      if (!info) {
        const r = await safeRead('/lol-summoner/v1/summoners/' + encodeURIComponent(id));
        if (r && r.status === 200 && r.json && validPuuid(r.json.puuid)) {
          info = r.json;
          if (ids.size >= 100) ids.delete(ids.keys().next().value);
          ids.set(id, info);
        }
      }
      if (info) {
        puuid = validPuuid(info.puuid);
        if (!name) name = info.gameName ? info.gameName + (info.tagLine ? '#' + info.tagLine : '') : info.displayName || '';
      }
    }
    const key = Number(p.championId || p.championPickIntent) || 0;
    const c = champs && champs.byKey && champs.byKey[String(key)];
    const stat = await ranked(puuid, !!p.me);
    return { cellId: p.cellId, role: ROLES[String(p.assignedPosition || p.selectedPosition || '').toLowerCase()] || '',
      name: name.slice(0, 80), champ: c ? c.name : '', me: !!p.me, ...stat };
  }
  async function champions() { try { return await getChampMap(); } catch (e) { return null; } }
  async function draft(expectedId) {
    const r = await safeRead('/lol-champ-select/v1/session');
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.myTeam)) return null;
    const s = r.json, id = s.gameId || '';
    if (expectedId && id && String(expectedId) !== String(id)) return null;
    const champs = await champions();
    return Promise.all(s.myTeam.slice(0, 5).map(p => player({ ...p, me: p.cellId === s.localPlayerCellId }, champs)));
  }
  async function loading(expectedId) {
    const r = await safeRead('/lol-gameflow/v1/session');
    if (!r || r.status !== 200 || !r.json || !['GameStart', 'InProgress', 'Reconnect'].includes(r.json.phase)) return null;
    const gd = r.json.gameData || {}, id = gd.gameId || r.json.gameId || '';
    if (expectedId && id && String(expectedId) !== String(id)) return null;
    const me = await safeRead('/lol-summoner/v1/current-summoner');
    if (!me || me.status !== 200 || !me.json) return null;
    const mineP = validPuuid(me.json.puuid), mineId = String(me.json.summonerId || '');
    const isMe = p => !!((mineP && validPuuid(p.puuid) === mineP) ||
      (mineId && mineId !== '0' && String(p.summonerId || '') === mineId));
    const teams = [gd.teamOne, gd.teamTwo].filter(Array.isArray);
    const allies = teams.find(t => t.some(isMe));
    if (!allies || !allies.length) return null;
    const champs = await champions();
    return Promise.all(allies.slice(0, 5).map(p => player({ ...p, me: isMe(p) }, champs)));
  }
  return Object.assign(draft, { loading });
}
module.exports = { createDraftTeamReader, rankedResult };
