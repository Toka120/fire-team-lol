// Seuls les cinq emplacements alliés de la draft courante sont affichés.
function teamRows(players) {
  return (Array.isArray(players) ? players : []).filter(Boolean).slice(0, 5).map((p, i) => {
    const r = p.rank;
    const rank = r && typeof r.tier === 'string' ? { tier: r.tier.slice(0, 20), div: String(r.div || '').slice(0, 5),
      lp: Number(r.lp) || 0, w: Math.max(0, Number(r.w) || 0), l: Math.max(0, Number(r.l) || 0) } : null;
    return { name: String(p.name || '').slice(0, 80), role: String(p.role || '').slice(0, 20),
      champ: String(p.champ || '').slice(0, 60), me: !!p.me, available: !!p.available, rank };
  });
}
function teamVisible(phase, enabled, hidden, preview) {
  return !!enabled && (!!preview || (['ChampSelect', 'Loading'].includes(phase) && !hidden));
}
function teamPreviewRows() {
  return ['top', 'jungle', 'mid', 'adc', 'support'].map((role, i) => ({
    role, name: '', champ: '', me: i === 2, available: true,
    rank: { tier: ['GOLD', 'PLATINUM', 'EMERALD', 'GOLD', 'SILVER'][i], div: 'II', lp: 30, w: 60 + i, l: 45 + i }
  }));
}
module.exports = { teamRows, teamVisible, teamPreviewRows };
