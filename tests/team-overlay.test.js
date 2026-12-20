const test = require('node:test');
const assert = require('node:assert/strict');
const { teamRows, teamPreviewRows } = require('../app/overlay/team-summary');
test('conserve les emplacements et leurs rangs sans ajouter le roster configuré', () => {
  const rows = teamRows([{ name: 'Alice', role: 'top', available: true, rank: { tier: 'GOLD', w: 6, l: 4 } }, { role: 'mid' }]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rank.w, 6);
  assert.equal(rows[1].rank, null);
  assert.equal(rows[1].available, false);
});
test('les exemples sont réservés à l’aperçu', () => {
  assert.deepEqual(teamRows(null), []);
  assert.equal(teamPreviewRows().length, 5);
});
