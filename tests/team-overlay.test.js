const test = require('node:test');
const assert = require('node:assert/strict');
const { teamRows, teamVisible } = require('../app/overlay/team-summary');

test('affiche les titulaires et calcule les taux pondérés', () => {
  const rows = teamRows([{ pseudo: 'A', role_id: 'top', stats: { rank: 'Gold', champs: [
    { id: 'A', games: 10, wins: 7 }, { id: 'B', games: 2, wins: 1 }, { id: 'C', games: 3, wins: 1 }, { id: 'D', games: 1, wins: 1 }
  ] } }, { pseudo: 'B', remplacant: true }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].games, 16);
  assert.equal(rows[0].wins, 10);
  assert.deepEqual(rows[0].champs.map(c => c.id), ['A', 'C', 'B']);
});
test('les données absentes ne produisent pas de taux inventé', () => {
  assert.deepEqual(teamRows(null), []);
  assert.equal(teamRows([{ pseudo: 'A' }])[0].games, 0);
});
test('le panneau apparaît en sélection seulement, sauf aperçu explicite', () => {
  assert.equal(teamVisible('ChampSelect', true, false, false), true);
  assert.equal(teamVisible('ChampSelect', true, true, false), false);
  for (const phase of ['Loading', 'InProgress', null]) assert.equal(teamVisible(phase, true, false, false), false);
  assert.equal(teamVisible(null, true, false, true), true);
  assert.equal(teamVisible('ChampSelect', false, false, false), false);
});
