const path = require('path');
const { clampPosition } = require('./position');
const { teamPreviewRows } = require('./team-summary');

function createTeamOverlay({ BrowserWindow, screen, getPosition, savePosition, language }) {
  let win = null, visible = false, click = false, preview = false, phase = '', rows = [], drag = null, height = 300, last = '';
  const width = 420;
  function place() {
    if (!win || win.isDestroyed() || drag) return;
    const saved = getPosition(), b = screen.getPrimaryDisplay().bounds;
    const p = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : { x: b.x + 16, y: b.y + (b.height - height) / 2 };
    const display = screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) }).bounds;
    win.setBounds({ ...clampPosition(p, display, width, height), width, height });
  }
  function send() {
    if (!win || win.isDestroyed() || win.webContents.isLoading()) return;
    const data = { teamView: true, teamPlayers: preview ? teamPreviewRows() : rows, teamPreview: preview, teamPhase: phase, click, keys: {} };
    const sig = JSON.stringify(data);
    if (sig !== last) { last = sig; win.webContents.send('ov:data', data); }
  }
  function ensure() {
    if (win && !win.isDestroyed()) return;
    win = new BrowserWindow({ width, height, transparent: true, frame: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, skipTaskbar: true, focusable: click, alwaysOnTop: true,
      hasShadow: false, show: false, backgroundColor: '#00000000', title: 'Statistiques de mon équipe',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(!click, { forward: true });
    const current = win;
    current.webContents.on('did-finish-load', () => { last = ''; place(); send(); if (visible && !current.isDestroyed()) current.showInactive(); });
    current.on('closed', () => { if (drag) { clearInterval(drag.timer); drag = null; } if (win === current) win = null; });
    current.loadFile(path.join(__dirname, 'overlay.html'), { query: { lang: language() } });
    place();
  }
  function end() {
    if (!drag) return;
    clearInterval(drag.timer); drag = null;
    if (win && !win.isDestroyed()) { const b = win.getBounds(); savePosition({ x: b.x, y: b.y }); place(); }
  }
  function start() {
    if (!click || !win || win.isDestroyed() || drag) return;
    const cursor = screen.getCursorScreenPoint(), bounds = win.getBounds();
    drag = { timer: setInterval(() => {
      if (!win || win.isDestroyed() || !click || !visible) { end(); return; }
      const p = screen.getCursorScreenPoint(), b = screen.getDisplayNearestPoint(p).bounds;
      const n = clampPosition({ x: bounds.x + p.x - cursor.x, y: bounds.y + p.y - cursor.y }, b, width, height);
      win.setPosition(n.x, n.y);
    }, 16) };
  }
  function update(state) {
    visible = !!state.visible;
    preview = !!state.preview;
    phase = state.phase || '';
    setClick(!!state.click);
    if (!visible) { end(); if (win && !win.isDestroyed()) win.hide(); return; }
    ensure(); send();
    if (!win.isVisible() && !win.webContents.isLoading()) { place(); win.showInactive(); }
  }
  function setClick(value) {
    if (click === value) return;
    click = value; if (!click) end();
    if (win && !win.isDestroyed()) { win.setIgnoreMouseEvents(!click, { forward: true }); win.setFocusable(click); send(); }
  }
  function handle(sender, action, value) {
    if (!win || win.isDestroyed() || sender !== win.webContents) return false;
    if (action === 'start') start();
    if (action === 'end') end();
    if (action === 'size') {
      const n = Math.round(Number(value) || 0);
      if (n > 40 && n <= 2000 && Math.abs(n - height) > 2) { height = n; place(); }
    }
    return true;
  }
  return { update, setClick, handle, setRows(value) { rows = teamRows(value); send(); } };
}
const { teamRows } = require('./team-summary');
module.exports = { createTeamOverlay };
