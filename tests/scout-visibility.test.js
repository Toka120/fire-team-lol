const test = require('node:test');
const assert = require('node:assert/strict');
const { scoutMode } = require('../app/overlay/position');
test('affiche les statistiques en partie si elles sont activées', () => {
  assert.equal(scoutMode('InProgress', true, false, false), 'inline');
  assert.equal(scoutMode('InProgress', false, false, true), 'none');
  assert.equal(scoutMode('InProgress', true, true, true), 'none');
});
test('ne montre pas les joueurs pendant la sélection', () => {
  assert.equal(scoutMode('ChampSelect', true, false, true), 'none');
  assert.equal(scoutMode('Loading', true, false, false), 'none');
  assert.equal(scoutMode('Loading', true, false, true), 'panel');
});
