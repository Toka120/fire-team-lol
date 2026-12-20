const test = require('node:test');
const assert = require('node:assert/strict');
const { positionKey, clampPosition } = require('../app/overlay/position');
test('positions indépendantes pour les trois affichages', () => {
  assert.equal(positionKey('ChampSelect', false), 'pos');
  assert.equal(positionKey('InProgress', false), 'pos');
  assert.equal(positionKey('Loading', false), 'posLoad');
  assert.equal(positionKey('Loading', true), 'posScout');
});
test('garde la fenêtre dans l’écran choisi, même à gauche du principal', () => {
  const b = { x: -1920, y: -100, width: 1920, height: 1080 };
  assert.deepEqual(clampPosition({ x: -1200, y: 200 }, b, 360, 300), { x: -1200, y: 200 });
  assert.deepEqual(clampPosition({ x: 100, y: 2000 }, b, 360, 300), { x: -360, y: 680 });
  assert.deepEqual(clampPosition({ x: -3000, y: -500 }, b, 360, 300), { x: -1920, y: -100 });
});
test('place une fenêtre trop grande au bord de l’écran', () => {
  assert.deepEqual(clampPosition({ x: 12, y: 12 }, { x: 0, y: 0, width: 800, height: 600 }, 880, 700), { x: 0, y: 0 });
});
