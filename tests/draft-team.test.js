const test = require('node:test');
const assert = require('node:assert/strict');
const { createDraftTeamReader, rankedResult } = require('../app/draft-team');
const { teamRows, teamVisible } = require('../app/overlay/team-summary');
const rank = { tier: 'GOLD', division: 'II', leaguePoints: 20, wins: 60, losses: 40 };
const ranked = () => ({ status: 200, json: { queueMap: { RANKED_SOLO_5x5: rank } } });

test('sélection : rang propre disponible même sans identifiant de sélection', async () => {
  const calls = [];
  const read = async path => {
    calls.push(path);
    if (path === '/lol-champ-select/v1/session') return { status: 200, json: {
      gameId: 42, localPlayerCellId: 1,
      myTeam: [{ cellId: 0, puuid: 'ally', assignedPosition: 'top', championId: 1 },
        { cellId: 1, assignedPosition: 'middle' }, { cellId: 2 }],
      theirTeam: [{ cellId: 5, puuid: 'enemy' }]
    } };
    if (path === '/lol-ranked/v1/current-ranked-stats' || path === '/lol-ranked/v1/ranked-stats/ally') return ranked();
    return null;
  };
  const get = createDraftTeamReader(read, async () => ({ byKey: { 1: { name: 'Ahri' } } }));
  const rows = teamRows(await get(42));
  assert.equal(rows[0].rank.tier, 'GOLD');
  assert.equal(rows[1].me, true);
  assert.equal(rows[1].rank.w, 60);
  assert.equal(rows[2].available, false);
  assert.equal(calls.some(p => p.includes('enemy')), false);
  await get(42);
  assert.equal(calls.filter(p => p === '/lol-ranked/v1/ranked-stats/ally').length, 1);
  assert.equal(await get(43), null);
});
test('chargement : utilise uniquement l’équipe identifiée du joueur', async () => {
  const calls = [];
  const read = async path => {
    calls.push(path);
    if (path === '/lol-gameflow/v1/session') return { status: 200, json: { phase: 'GameStart', gameData: {
      gameId: 42, teamOne: [{ puuid: 'enemy' }],
      teamTwo: [{ puuid: 'self', selectedPosition: 'MIDDLE' }, { puuid: 'ally', selectedPosition: 'TOP' }]
    } } };
    if (path === '/lol-summoner/v1/current-summoner') return { status: 200, json: { puuid: 'self' } };
    if (path.includes('/lol-ranked/')) return ranked();
    return null;
  };
  const get = createDraftTeamReader(read, async () => null);
  const rows = await get.loading(42);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].me, true);
  assert.equal(rows[0].role, 'mid');
  assert.equal(rows[1].rank.w, 60);
  assert.equal(calls.some(p => p.includes('enemy')), false);
  assert.equal(await get.loading(43), null);
});
test('ne choisit aucune équipe si le joueur local est introuvable', async () => {
  const read = async path => path.includes('gameflow') ? { status: 200, json: { phase: 'GameStart',
    gameData: { teamOne: [{ puuid: 'a' }], teamTwo: [{ puuid: 'b' }] } } } :
    { status: 200, json: { puuid: 'other' } };
  assert.equal(await createDraftTeamReader(read, async () => null).loading(), null);
});
test('normalise les classements et les réponses indisponibles', () => {
  assert.equal(rankedResult({ status: 404 }), null);
  assert.equal(rankedResult({ status: 200, json: { queueMap: {} } }).rank, null);
  assert.equal(rankedResult({ status: 200, json: { queues: [{ queueType: 'RANKED_SOLO_5x5', ...rank }] } }).rank.w, 60);
});
test('affichage automatique limité à la sélection et au chargement', () => {
  assert.equal(teamVisible('ChampSelect', true, false, false), true);
  assert.equal(teamVisible('Loading', true, false, false), true);
  assert.equal(teamVisible('InProgress', true, false, false), false);
  assert.equal(teamVisible(null, true, false, true), true);
});
