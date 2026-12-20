// Résumé des titulaires déjà chargés par Team Manager eSport.
function teamRows(players) {
  return (Array.isArray(players) ? players : []).filter(p => p && !p.remplacant && !/rempla|bench|suppl/i.test(p.role || '')).slice(0, 5).map(p => {
    const s = p.stats || {}, champs = (Array.isArray(s.champs) ? s.champs : [])
      .filter(c => c && typeof c.id === 'string' && Number(c.games) > 0 && Number.isFinite(Number(c.wins)))
      .map(c => ({ id: c.id.slice(0, 60), games: Math.max(0, Math.round(Number(c.games))), wins: Math.max(0, Math.min(Math.round(Number(c.games)), Math.round(Number(c.wins)))) }))
      .sort((a, b) => b.games - a.games);
    const games = champs.reduce((n, c) => n + c.games, 0), wins = champs.reduce((n, c) => n + c.wins, 0);
    return { name: String(p.pseudo || '').slice(0, 80), role: String(p.role_id || p.role || '').slice(0, 20),
      rank: String(s.rank || '').slice(0, 60), record: String(s.record || '').slice(0, 60),
      games, wins, champs: champs.slice(0, 3), at: Number(s.at) || 0 };
  });
}
function teamVisible(phase, enabled, hidden, preview) {
  return !!enabled && (!!preview || (phase === 'ChampSelect' && !hidden));
}
module.exports = { teamRows, teamVisible };
