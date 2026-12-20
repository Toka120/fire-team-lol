// Statistiques des seuls alliés de la sélection en cours.
const ROLES = { top: 'top', jungle: 'jungle', middle: 'mid', mid: 'mid', bottom: 'adc', bot: 'adc', utility: 'support', support: 'support' };
function createDraftTeamReader(read, getChampMap, now = Date.now) {
  const cache = new Map(), pending = new Map(), ids = new Map();
  async function ranked(puuid) {
    const old = cache.get(puuid);
    if (old && now() - old.at < 120000) return old.value;
    if (pending.has(puuid)) return pending.get(puuid);
    const task = (async () => {
      let value = { available: false, rank: null };
      try {
        const r = await read('/lol-ranked/v1/ranked-stats/' + encodeURIComponent(puuid));
        const queues = r && r.status === 200 && r.json && r.json.queueMap;
        if (queues) {
          const q = queues.RANKED_SOLO_5x5;
          const tier = q && String(q.tier || '').toUpperCase();
          value = { available: true, rank: tier && !['NONE', 'UNRANKED'].includes(tier) ?
            { tier, div: String(q.division || ''), lp: Number(q.leaguePoints) || 0,
              w: Math.max(0, Number(q.wins) || 0), l: Math.max(0, Number(q.losses) || 0) } : null };
        }
      } catch (e) { /* données momentanément indisponibles */ }
      if (cache.size >= 100) cache.delete(cache.keys().next().value);
      cache.set(puuid, { at: value.available ? now() : now() - 105000, value });
      return value;
    })();
    pending.set(puuid, task);
    try { return await task; } finally { pending.delete(puuid); }
  }
  async function player(p, champs) {
    let puuid = typeof p.puuid === 'string' ? p.puuid.trim() : '';
    if (/^0+(?:-0+)*$/.test(puuid)) puuid = '';
    let name = String(p.gameName || p.summonerName || p.riotId || '');
    if (p.gameName && p.tagLine) name += '#' + p.tagLine;
    if (!puuid && /^\d+$/.test(String(p.summonerId || '')) && Number(p.summonerId) > 0) {
      const id = String(p.summonerId);
      try {
        let info = ids.get(id);
        if (!info) {
          const r = await read('/lol-summoner/v1/summoners/' + encodeURIComponent(id));
          if (r && r.status === 200 && r.json && r.json.puuid) {
            info = r.json;
            if (ids.size >= 100) ids.delete(ids.keys().next().value);
            ids.set(id, info);
          }
        }
        if (info) {
          puuid = info.puuid;
          if (!name) name = info.gameName ? info.gameName + (info.tagLine ? '#' + info.tagLine : '') : info.displayName || '';
        }
      } catch (e) { /* identifiant indisponible */ }
    }
    const key = Number(p.championId || p.championPickIntent) || 0;
    const c = champs && champs.byKey && champs.byKey[String(key)];
    const stat = puuid ? await ranked(puuid) : { available: false, rank: null };
    return { cellId: p.cellId, role: ROLES[String(p.assignedPosition || '').toLowerCase()] || '',
      name: name.slice(0, 80), champ: c ? c.name : '', me: !!p.me, ...stat };
  }
  return async function readDraftTeam(expectedId) {
    const r = await read('/lol-champ-select/v1/session');
    if (!r || r.status !== 200 || !r.json || !Array.isArray(r.json.myTeam)) return null;
    const s = r.json, id = s.gameId || s.id || '';
    if (expectedId && id && String(expectedId) !== String(id)) return null;
    let champs = null;
    try { champs = await getChampMap(); } catch (e) { /* noms des champions facultatifs */ }
    return Promise.all(s.myTeam.slice(0, 5).map(p => player({ ...p, me: p.cellId === s.localPlayerCellId }, champs)));
  };
}
module.exports = { createDraftTeamReader };
