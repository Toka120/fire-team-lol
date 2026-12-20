const test = require('node:test');
const assert = require('node:assert/strict');
const { createDraftTeamReader } = require('../app/draft-team');
const { teamRows, teamVisible } = require('../app/overlay/team-summary');

test('lit uniquement les alliés de la sélection en cours et conserve les joueurs anonymes', async () => {
  const calls = [];
  const read = async path => {
    calls.push(path);
    if (path === '/lol-champ-select/v1/session') return { status: 200, json: {
      gameId: 42, localPlayerCellId: 1,
      myTeam: [{ cellId: 0, puuid: 'ally', assignedPosition: 'top', championId: 1 },
        { cellId: 1, assignedPosition: 'middle' }],
      theirTeam: [{ cellId: 5, puuid: 'enemy' }]
    } };
    if (path === '/lol-ranked/v1/ranked-stats/ally') return { status: 200, json: {
      queueMap: { RANKED_SOLO_5x5: { tier: 'GOLD', division: 'II', leaguePoints: 20, wins: 60, losses: 40 } }
    } };
    throw Error('lecture inattendue');
  };
  const get = createDraftTeamReader(read, async () => ({ byKey: { 1: { name: 'Ahri' } } }));
  const rows = teamRows(await get(42));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rank.tier, 'GOLD');
  assert.equal(rows[0].rank.w, 60);
  assert.equal(rows[0].champ, 'Ahri');
  assert.equal(rows[1].me, true);
  assert.equal(rows[1].available, false);
  assert.equal(calls.some(p => p.includes('enemy')), false);
  await get(42);
  assert.equal(calls.filter(p => p.includes('/lol-ranked/')).length, 1);
  assert.equal(await get(43), null);
});
test('résultat indisponible et joueur sans classement sont distingués', async () => {
  const read = async p => p.includes('champ-select') ? { status: 200, json: { myTeam: [
    { cellId: 0, puuid: 'none' }, { cellId: 1, puuid: 'fail' }
  ] } } : p.endsWith('/none') ? { status: 200, json: { queueMap: {} } } : { status: 404 };
  const rows = await createDraftTeamReader(read, async () => null)();
  assert.equal(rows[0].available, true);
  assert.equal(rows[0].rank, null);
  assert.equal(rows[1].available, false);
});
test('affichage automatique limité à la sélection', () => {
  assert.equal(teamVisible('ChampSelect', true, false, false), true);
  for (const phase of ['Loading', 'InProgress', null]) assert.equal(teamVisible(phase, true, false, false), false);
  assert.equal(teamVisible(null, true, false, true), true);
});
