const test = require('node:test');
const assert = require('node:assert/strict');
const { teamVisible } = require('../app/overlay/team-summary');
test('affiche l’équipe pendant la sélection seulement', () => {
  assert.equal(teamVisible('ChampSelect', true, false, false), true);
  assert.equal(teamVisible('ChampSelect', true, true, false), false);
  for (const phase of ['Loading', 'InProgress', null]) assert.equal(teamVisible(phase, true, false, false), false);
});
test('l’aperçu reste disponible sur demande', () => {
  assert.equal(teamVisible(null, true, false, true), true);
  assert.equal(teamVisible('ChampSelect', false, false, false), false);
});
