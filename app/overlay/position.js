// Positions en coordonnées d’écran Windows, en pixels logiques.
function positionKey(phase, scout) {
  return scout ? 'posScout' : phase === 'Loading' ? 'posLoad' : 'pos';
}
function clampPosition(p, bounds, width, height) {
  const clamp = (n, start, size, extent) => Math.round(Math.max(start, Math.min(n, start + Math.max(0, size - extent))));
  return { x: clamp(p.x, bounds.x, bounds.width, width), y: clamp(p.y, bounds.y, bounds.height, height) };
}
function scoutMode(phase, enabled, hidden, requested) {
  if (!enabled) return 'none';
  if (phase === 'InProgress') return hidden ? 'none' : 'inline';
  if (phase === 'Loading' && requested) return 'panel';
  return 'none';
}
module.exports = { positionKey, clampPosition, scoutMode };
