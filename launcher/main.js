// Team Manager eSport Launcher : installe, met à jour et lance les apps Team Manager eSport (Team Manager eSport, TMe Kiting, TMe Listen).
// Chaque app est mise à jour en une fois, directement vers sa dernière version, avant d'être lancée.
const { app, BrowserWindow, ipcMain, shell, net, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
let autoUpdater = null;
try { ({ autoUpdater } = require('electron-updater')); } catch (e) { /* développement */ }

const PAGES = 'https://toka120.github.io/fire-team-lol/';
const RAW = 'https://raw.githubusercontent.com/Toka120/fire-team-lol/main/';
const TEAM_SETUP = 'https://github.com/Toka120/fire-team-lol/releases/latest/download/FIRE-LoL-Setup.exe';
const TEAM_EXE = 'FIRE LoL.exe'; // nom du programme de Team Manager eSport (inchangé pour garder les données de chacun)
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
// Version Microsoft Store : Windows enferme le launcher dans une « bulle » où AppData est redirigé vers un dossier caché.
// Les applis y plantaient (refus de certification du 08/12/2026). Elles vont donc dans un vrai dossier de l'utilisateur,
// et sont installées et lancées hors de la bulle (par l'Explorateur), comme des programmes normaux.
const STORE_BOX = !!process.windowsStore;
const OUT_DIR = path.join(os.homedir(), 'FIRE Launcher');
const APPS_DIR = process.env.FIRE_LAUNCHER_APPS || (STORE_BOX ? path.join(OUT_DIR, 'apps') : path.join(LOCAL, 'FIRE Launcher', 'apps'));
// Valeurs de secours si le manifeste en ligne est injoignable au tout premier lancement.
const DEFAULT_APPS = {
  kiting: { name: 'TMe Kiting', exe: 'TMe Kiting.exe', url: 'https://github.com/Toka120/fire-team-lol/releases/download/apps/FIRE-Kiting.exe', sha256: '', version: '' },
  listen: { name: 'TMe Listen', exe: 'TMe Listen.exe', url: 'https://github.com/Toka120/fire-team-lol/releases/download/apps/FIRE-Listen.exe', sha256: '', version: '' },
};

// Version Microsoft Store : c'est le Store qui met le launcher à jour, et le démarrage avec Windows se règle dans Windows.
const STORE = !!process.windowsStore;
let win = null;
const send = (ch, m) => { if (win && !win.isDestroyed()) win.webContents.send(ch, m); };
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, v) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); } catch (e) { /* */ } };
const newer = (a, b) => {
  const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
};

// ---------- Réglages ----------
const prefsPath = () => path.join(app.getPath('userData'), 'reglages.json');
// Langue choisie dans Team Manager eSport (fichier lang.json de l'app) : le launcher s'affiche dans la même langue.
ipcMain.on('i18n:applang', (e) => {
  let v = '';
  try { v = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'FIRE LoL', 'lang.json'), 'utf8')).lang || ''; } catch (err) { v = ''; }
  e.returnValue = v;
});
const PREF0 = { onPlay: 'min', autostart: false, last: 'team' };
const prefs = () => ({ ...PREF0, ...(readJson(prefsPath(), {}) || {}) });
function setPrefs(p) {
  const cur = prefs();
  const n = { ...cur };
  if (['min', 'stay', 'close'].includes(p && p.onPlay)) n.onPlay = p.onPlay;
  if (p && typeof p.autostart === 'boolean') n.autostart = p.autostart;
  if (p && ['team', 'kiting', 'listen'].includes(p.last)) n.last = p.last;
  writeJson(prefsPath(), n);
  if (n.autostart !== cur.autostart && app.isPackaged && !STORE) { try { app.setLoginItemSettings({ openAtLogin: n.autostart, args: ['--minimized'] }); } catch (e) { /* */ } }
  return n;
}

// ---------- Données en ligne (site de l'équipe), avec copie locale si pas de connexion ----------
async function getJson(name) {
  const cache = path.join(app.getPath('userData'), 'cache', name.replace(/[\\/]/g, '_'));
  for (const base of [PAGES, RAW]) {
    try {
      const r = await net.fetch(base + name + '?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); writeJson(cache, j); return j; }
    } catch (e) { /* on essaie l'autre adresse */ }
  }
  return readJson(cache, null);
}
async function manifest() {
  let m = null;
  try {
    const r = await net.fetch(RAW + 'launcher/apps.json?t=' + Date.now(), { cache: 'no-store' });
    if (r.ok) m = await r.json();
  } catch (e) { /* repli sur le site et le cache */ }
  if (!m) m = await getJson('launcher/apps.json');
  const apps = {};
  for (const id of Object.keys(DEFAULT_APPS)) {
    apps[id] = { ...DEFAULT_APPS[id], ...((m && m.apps && m.apps[id]) || {}), exe: DEFAULT_APPS[id].exe };
  }
  return { ...(m || {}), apps };
}

// ---------- Dernière version de Team Manager eSport : celle de la release GitHub (la même que la mise à jour automatique) ----------
const TEAM_YML = 'https://github.com/Toka120/fire-team-lol/releases/latest/download/latest.yml';
let ymlCache = { at: 0, v: null };
async function teamLatest(force) {
  if (!force && ymlCache.v && Date.now() - ymlCache.at < 60000) return ymlCache.v;
  let v = null;
  try {
    const r = await net.fetch(TEAM_YML + '?t=' + Date.now(), { cache: 'no-store' });
    if (r.ok) { const m = /^version:\s*['"]?([\d.]+)/m.exec(await r.text()); if (m) v = m[1]; }
  } catch (e) { /* hors ligne */ }
  const cfg = await getJson('joueurs.json');
  const announced = cfg && cfg.derniere_version;
  if (announced && (!v || newer(announced, v))) v = announced;
  if (v) ymlCache = { at: Date.now(), v };
  return v || ymlCache.v;
}

// ---------- Ce qui est installé et ce qui tourne ----------
function regUninstall() {
  if (process.platform !== 'win32') return Promise.resolve('');
  return new Promise((res) => execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (e, out) => res(e ? '' : String(out))));
}
// Team Manager eSport (ex-Team Manager eSport) : installé par son propre installeur, retrouvé dans la liste des programmes de Windows.
async function teamInstall() {
  const out = await regUninstall();
  for (const block of out.split(/\r?\n(?=HKEY_)/)) {
    const g = (k) => { const m = block.match(new RegExp('^\\s+' + k + '\\s+REG_\\w+\\s+(.*)$', 'mi')); return m ? m[1].trim() : ''; };
    if (!/^(FIRE (LoL|Team)|Team Manager eSport)\b/i.test(g('DisplayName')) || /Launcher/i.test(g('DisplayName'))) continue;
    const icon = g('DisplayIcon').replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
    const dir = g('InstallLocation').replace(/^"|"$/g, '');
    const exe = /\.exe$/i.test(icon) ? icon : dir ? path.join(dir, TEAM_EXE) : '';
    if (exe && fs.existsSync(exe)) return { exe, version: await installedVersion(exe, g('DisplayVersion')) };
  }
  for (const d of ['FIRE LoL', 'fire-lol', 'FIRE Team']) {
    const exe = path.join(LOCAL, 'Programs', d, TEAM_EXE);
    if (fs.existsSync(exe)) return { exe, version: await installedVersion(exe, '') };
  }
  return null;
}
// Version réellement installée, par ordre de fiabilité : le package.json dans app.asar (lu octet par octet, sans
// dépendre de la lecture « asar » d'Electron), le repère que Team Manager eSport écrit à chaque démarrage, la version du
// fichier .exe, puis celle de la liste des programmes. Sans version sûre, le launcher ne propose pas de mise à jour.
const ofs = (() => { try { return require('original-fs'); } catch (e) { return fs; } })();
function asarVersion(asar) {
  let fd = null;
  try {
    fd = ofs.openSync(asar, 'r');
    const head = Buffer.alloc(16); ofs.readSync(fd, head, 0, 16, 0);
    const headerSize = head.readUInt32LE(4), jsonLen = head.readUInt32LE(12);
    if (!jsonLen || jsonLen > 64 * 1048576) return '';
    const jb = Buffer.alloc(jsonLen); ofs.readSync(fd, jb, 0, jsonLen, 16);
    const f = (JSON.parse(jb.toString('utf8')).files || {})['package.json'];
    if (!f || f.unpacked || !(f.size > 0) || f.size > 1048576) return '';
    const b = Buffer.alloc(f.size); ofs.readSync(fd, b, 0, f.size, 8 + headerSize + Number(f.offset));
    return String(JSON.parse(b.toString('utf8')).version || '');
  } catch (e) { return ''; } finally { if (fd != null) try { ofs.closeSync(fd); } catch (e) { /* */ } }
}
const TEAM_MARK = path.join(LOCAL, 'FIRE', 'team.json');
function fileVersion(exe) {
  if (process.platform !== 'win32') return Promise.resolve('');
  const q = String(exe).replace(/'/g, "''");
  return new Promise((res) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Item -LiteralPath '${q}').VersionInfo.ProductVersion`], { windowsHide: true, timeout: 8000 },
    (e, out) => { const m = /(\d+\.\d+\.\d+)/.exec(String(out || '')); res(e || !m ? '' : m[1]); }));
}
const verOk = (v) => /^\d+\.\d+\.\d+$/.test(String(v || ''));
async function installedVersion(exe, regVer) {
  const dir = path.dirname(exe);
  for (const f of [path.join(dir, 'resources', 'app.asar')]) { const v = asarVersion(f); if (verOk(v)) return v; }
  const v0 = exeVersion(exe); if (verOk(v0)) return v0;
  const m = readJson(TEAM_MARK, null);
  if (m && verOk(m.version) && m.exe && path.resolve(String(m.exe)).toLowerCase() === path.resolve(exe).toLowerCase()) return m.version;
  const v1 = await fileVersion(exe); if (verOk(v1)) return v1;
  return verOk(regVer) ? regVer : '';
}
// Electron lit directement dans app.asar : on y trouve le package.json, donc la version exacte installée.
function exeVersion(exe) {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(exe), 'resources', 'app.asar', 'package.json'), 'utf8')).version || ''; } catch (e) { return ''; }
}
function killExe(name) {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise((res) => execFile('taskkill', ['/f', '/t', '/im', name], { windowsHide: true }, () => setTimeout(res, 1200)));
}
function running() {
  if (process.platform !== 'win32') return Promise.resolve(new Set());
  return new Promise((res) => execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (e, out) => {
    res(new Set(e ? [] : String(out).split(/\r?\n/).map((l) => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map((s) => s.toLowerCase())));
  }));
}
const appDir = (id) => path.join(APPS_DIR, id);
const recPath = (id) => path.join(appDir(id), 'installe.json');
const { migrateAppNames } = require('./rename-apps');
function migrateNames() {
  if (process.platform !== 'win32') return;
  let desktop = '';
  try { desktop = app.getPath('desktop'); } catch (e) { /* bureau indisponible */ }
  migrateAppNames({ appsDir: APPS_DIR, desktop, shell });
}

// ---------- Mode admin (PC du créateur) ----------
// Team Manager eSport pose ce repère seulement là où la clé du créateur existe, avec sa clé Kiting + Listen dans les deux apps.
// Le repère ne donne aucun droit : il fait juste apparaître les outils admin du launcher sur ce PC.
const CREATOR = path.join(LOCAL, 'FIRE', 'createur.json');
const OUTBOX = path.join(LOCAL, 'FIRE', 'envois');
const keyFile = (id) => path.join(LOCAL, id === 'kiting' ? 'FIRE Kiting' : 'FIRE Listen', 'cle-admin.txt');
function adminState() {
  const m = readJson(CREATOR, null);
  if (!m || !m.on) return { on: false };
  const keys = {};
  for (const id of ['kiting', 'listen']) { try { keys[id] = /^FIREKEY1\./.test(fs.readFileSync(keyFile(id), 'utf8').trim()); } catch (e) { keys[id] = false; } }
  let pending = 0;
  try { pending = fs.readdirSync(OUTBOX).filter((f) => /\.json$/i.test(f)).length; } catch (e) { /* aucun envoi */ }
  return { on: true, at: m.at || 0, keys, pending };
}
// ---------- Personnalisation de l'équipe (actus, mise en avant, couleurs, visuels, bandeau, maintenance) ----------
// Publiée par le créateur via Team Manager eSport, signée avec sa clé : un fichier non signé ou modifié est ignoré.
const { launcherClean, launcherImages, canonJ } = require('./launcher-clean');
const DATA_RAW = 'https://raw.githubusercontent.com/Toka120/fire-lol-data/main/';
const CREATOR_KEYS = ['MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE5Z236SzaO0W7oSRQlg2TSoR9CQMLmHNg+tIdgtxLR8n02SI73y2nj7cFi7EAOvIXumzgj3z2t6RY5C1Uz5Bf3A=='];
function signedOk(f) {
  if (!f || !f.payload || !f.sig) return false;
  const data = Buffer.from(canonJ(f.payload)), sig = Buffer.from(String(f.sig), 'base64url');
  return CREATOR_KEYS.some((k) => { try { return crypto.verify('sha256', data, { key: crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }), dsaEncoding: 'ieee-p1363' }, sig); } catch (e) { return false; } });
}
let customCache = { at: 0, cfg: null, when: 0 };
async function customCfg() {
  if (Date.now() - customCache.at < 60000) return customCache;
  const cache = path.join(app.getPath('userData'), 'cache', 'launcher-config.json');
  let f = null;
  try { const r = await net.fetch(DATA_RAW + 'launcher/config.json?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) { f = await r.json(); if (signedOk(f)) writeJson(cache, f); else f = null; } else if (r.status === 404) f = { none: true }; } catch (e) { /* hors ligne */ }
  if (!f) f = readJson(cache, null);
  customCache = { at: Date.now(), cfg: f && !f.none && signedOk(f) ? launcherClean(f.payload.cfg) : null, when: f && f.payload ? Number(f.payload.at) || 0 : 0 };
  return customCache;
}
// Images : en cache sur ce PC, vérifiées par leur empreinte, données à l'interface en data: (seule source permise).
const IMG_RE = /^[0-9a-f]{64}\.(png|jpg|jpeg|webp|gif)$/;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const imgDir = () => path.join(app.getPath('userData'), 'images');
const draftDir = () => path.join(app.getPath('userData'), 'admin', 'images');
async function imageData(name) {
  name = String(name || '');
  if (!IMG_RE.test(name)) return null;
  const sha = name.split('.')[0], mime = MIME[name.split('.')[1]];
  const okBuf = (b) => b && crypto.createHash('sha256').update(b).digest('hex') === sha;
  let buf = null;
  for (const d of [imgDir(), draftDir()]) { try { const b = fs.readFileSync(path.join(d, name)); if (okBuf(b)) { buf = b; break; } } catch (e) { /* */ } }
  if (!buf) {
    try { const r = await net.fetch(DATA_RAW + 'launcher/img/' + name); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (okBuf(b) && b.length <= 3 * 1048576) { buf = b; fs.mkdirSync(imgDir(), { recursive: true }); fs.writeFileSync(path.join(imgDir(), name), b); } } } catch (e) { /* */ }
  }
  return buf ? `data:${mime};base64,${buf.toString('base64')}` : null;
}
// Brouillon du créateur (sur ce PC), avec aperçu local avant publication.
const draftPath = () => path.join(app.getPath('userData'), 'admin', 'brouillon.json');
let preview = false;
async function stateAll() {
  migrateNames();
  const [m, latest, run, team] = await Promise.all([manifest(), teamLatest(), running(), teamInstall()]);
  const apps = {
    team: { installed: !!team, version: (team && team.version) || '', latest, running: run.has(TEAM_EXE.toLowerCase()), available: true,
      update: !!(team && latest && team.version && newer(latest, team.version)), unknown: !!(team && !team.version) },
  };
  for (const id of ['kiting', 'listen']) {
    const a = m.apps[id];
    const exe = path.join(appDir(id), a.exe);
    const rec = readJson(recPath(id), null);
    const inst = fs.existsSync(exe) || fs.existsSync(path.join(appDir(id), `FIRE ${a.name.replace(/^TMe /, '')}.exe`));
    apps[id] = { installed: inst, version: (rec && rec.version) || '', latest: a.version || '', running: run.has(String(a.exe).toLowerCase()), available: !!a.url,
      update: !!(inst && (!fs.existsSync(exe) || (a.sha256 && (!rec || rec.sha256 !== a.sha256)))), size: a.size || 0 };
  }
  const admin = adminState();
  const cc = await customCfg();
  let custom = cc.cfg;
  if (admin.on && preview) { const d = readJson(draftPath(), null); if (d) custom = launcherClean(d); }
  return { apps, online: !!latest, launcher: app.getVersion(), news: (m && m.news) || null, admin: { ...admin, preview: admin.on && preview, publishedAt: cc.when }, custom: custom || null };
}

// ---------- Téléchargement (suit les redirections de GitHub), avec progression et contrôle d'empreinte ----------
async function download(url, dest, onPct, expectSha) {
  const r = await net.fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('téléchargement impossible (HTTP ' + r.status + ')');
  const total = Number(r.headers.get('content-length')) || 0;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + '.part';
  const out = fs.createWriteStream(tmp);
  const hash = crypto.createHash('sha256');
  let got = 0, last = 0;
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const b = Buffer.from(value);
      hash.update(b); got += b.length;
      if (!out.write(b)) await new Promise((ok) => out.once('drain', ok));
      if (Date.now() - last > 150) { last = Date.now(); onPct(total ? (got / total) * 100 : null, got, total); }
    }
  } catch (e) { out.destroy(); try { fs.rmSync(tmp, { force: true }); } catch (err) { /* */ } throw new Error('connexion coupée pendant le téléchargement'); }
  await new Promise((ok, ko) => out.end((err) => (err ? ko(err) : ok())));
  const sum = hash.digest('hex');
  if (expectSha && sum !== expectSha) { try { fs.rmSync(tmp, { force: true }); } catch (e) { /* */ } throw new Error('fichier reçu abîmé : réessaie'); }
  try { fs.rmSync(dest, { force: true }); } catch (e) { /* */ }
  fs.renameSync(tmp, dest);
  return sum;
}
function launch(exe, args) {
  const c = spawn(exe, args || [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe), windowsHide: false });
  c.on('error', () => {});
  c.unref();
}
// Store : ce qui est ouvert par l'Explorateur tourne hors de la bulle du Store. Avec des arguments, on passe par un
// raccourci (.lnk) posé à côté, puisque l'Explorateur ne transmet pas d'arguments.
function launchOut(exe, args) {
  if (!STORE_BOX || process.platform !== 'win32') return launch(exe, args);
  let target = exe;
  if (args && args.length) {
    const lnk = path.join(OUT_DIR, 'lancement', path.basename(exe, '.exe') + '.lnk');
    try { fs.mkdirSync(path.dirname(lnk), { recursive: true }); if (shell.writeShortcutLink(lnk, 'replace', { target: exe, args: args.join(' '), cwd: path.dirname(exe) })) target = lnk; } catch (e) { /* sans arguments */ }
  }
  const c = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [target], { detached: true, stdio: 'ignore', windowsHide: false });
  c.on('error', () => launch(exe, args));
  c.unref();
}
// Installé par une ancienne version Store, dans la bulle ? (le fichier n'existe alors que dans le dossier caché)
function inBox(exe) {
  if (!STORE_BOX) return false;
  const pkg = storePkgDir(), rel = path.relative(LOCAL, exe || '');
  return !!(pkg && rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(path.join(pkg, 'LocalCache', 'Local', rel)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (n) => (n / 1048576).toFixed(n > 104857600 ? 0 : 1).replace('.', ',') + ' Mo';
const pctTxt = (t, pct, got, total) => t + (pct != null ? ` ${Math.round(pct)} %` : '') + (total ? `  (${mb(got)} / ${mb(total)})` : '');

// Version Store : Windows range dans le paquet du launcher ce qu'il installe sous AppData (Team Manager eSport y compris).
// Le raccourci « Team Manager eSport » que l'installeur pose sur le bureau viserait alors un dossier invisible hors du launcher :
// on le remplace par un raccourci qui ouvre Team Manager eSport Launcher (bouton Jouer). Un Team Manager eSport installé avant reste intact.
function storePkgDir() {
  try { const base = path.join(LOCAL, 'Packages'); const d = fs.readdirSync(base).find((n) => /^Toks42o\.FIRELoL_/i.test(n)); return d ? path.join(base, d) : ''; } catch (e) { return ''; }
}
function storeFixShortcut() {
  if (!STORE || process.platform !== 'win32') return;
  const pkg = storePkgDir();
  if (!pkg) return;
  let desk; try { desk = app.getPath('desktop'); } catch (e) { return; }
  for (const n of ['FIRE Team.lnk', 'FIRE LoL.lnk']) {
    const lnk = path.join(desk, n);
    let cur; try { cur = shell.readShortcutLink(lnk); } catch (e) { continue; }
    if (/explorer\.exe$/i.test(cur.target || '')) continue; // déjà remplacé
    const rel = path.relative(LOCAL, cur.target || '');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const priv = path.join(pkg, 'LocalCache', 'Local', rel);
    if (!fs.existsSync(priv)) continue; // installation « normale » de Windows : le raccourci marche déjà
    try {
      shell.writeShortcutLink(lnk, 'replace', { target: path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: 'shell:AppsFolder\\' + path.basename(pkg) + '!FIRELoL', icon: priv, iconIndex: 0, description: 'Ouvrir Team Manager eSport Launcher' });
    } catch (e) { /* raccourci laissé tel quel */ }
  }
}
async function playTeam(P, opts) {
  P('Vérification de Team Manager eSport…');
  const latest = await teamLatest(true);
  let inst = await teamInstall();
  const isRun = (await running()).has(TEAM_EXE.toLowerCase());
  const need = !inst || opts.repair || !!(latest && inst.version && newer(latest, inst.version));
  if (need) {
    const tmp = path.join(STORE_BOX ? path.join(OUT_DIR, 'telechargements') : os.tmpdir(), 'FIRE-Team-Setup-' + Date.now() + '.exe');
    const t = inst ? `Mise à jour vers la version ${latest || 'la plus récente'}…` : 'Téléchargement de Team Manager eSport…';
    await download(TEAM_SETUP, tmp, (pct, got, total) => P(pctTxt(t, pct, got, total), pct));
    if (isRun) { P('Fermeture de Team Manager eSport pour la mise à jour…'); await killExe(TEAM_EXE); }
    P('Installation de Team Manager eSport…');
    let code;
    if (STORE_BOX && process.platform === 'win32') {
      // Hors de la bulle : l'installeur est lancé par l'Explorateur, on suit la liste des programmes jusqu'à la fin.
      const before = inst ? inst.version : '';
      launchOut(tmp, ['/S']);
      const name = path.basename(tmp).toLowerCase(), t0 = Date.now();
      let seen = false, gone = 0;
      for (;;) {
        await sleep(2000);
        const run = (await running()).has(name);
        if (run) { seen = true; gone = 0; } else gone++;
        const cur = await teamInstall();
        const done = cur && cur.version && (latest ? !newer(latest, cur.version) : cur.version !== before);
        if (done && !run) break;
        if ((seen && gone >= 3) || (!seen && Date.now() - t0 > 45000) || Date.now() - t0 > 300000) break;
      }
      code = 'Store';
    } else {
      code = await new Promise((res) => { const c = spawn(tmp, ['/S'], { windowsHide: true }); c.on('exit', res); c.on('error', () => res(-1)); });
    }
    setTimeout(() => { try { fs.rmSync(tmp, { force: true }); } catch (e) { /* */ } }, 5000);
    inst = await teamInstall();
    if (!inst) throw new Error(`l'installation n'a pas abouti (code ${code})`);
    if (latest && inst.version && newer(latest, inst.version)) throw new Error(`la mise à jour n'a pas pris (version ${inst.version} au lieu de ${latest}) : réessaie`);
  }
  if (!inst) throw new Error('Team Manager eSport est introuvable');
  if (need) storeFixShortcut();
  P('Lancement de Team Manager eSport…');
  if (inBox(inst.exe)) launch(inst.exe, ['--from-launcher']); else launchOut(inst.exe, ['--from-launcher']);
  return { ok: true, already: isRun && !need, updated: need };
}
async function playExe(id, P, opts) {
  migrateNames();
  const a = (await manifest()).apps[id];
  if (!a.url) throw new Error(`${a.name} n'est pas encore disponible`);
  const exe = path.join(appDir(id), a.exe);
  const rec = readJson(recPath(id), null);
  const run = await running();
  const legacyExe = `FIRE ${a.name.replace(/^TMe /, '')}.exe`;
  const isRun = run.has(String(a.exe).toLowerCase());
  const legacyRun = run.has(legacyExe.toLowerCase());
  const need = !fs.existsSync(exe) || opts.repair || (a.sha256 && (!rec || rec.sha256 !== a.sha256));
  if (isRun && !need && !legacyRun) return { ok: true, already: true };
  if (legacyRun) { P(`Fermeture de l’ancienne version de ${a.name}…`); await killExe(legacyExe); }
  if (need) {
    if (isRun) { P(`Fermeture de ${a.name} pour la mise à jour…`); await killExe(a.exe); }
    const t = fs.existsSync(exe) ? `Mise à jour de ${a.name}…` : `Téléchargement de ${a.name}…`;
    P(t, 0);
    const sum = await download(a.url, exe, (pct, got, total) => P(pctTxt(t, pct, got, total), pct), a.sha256);
    writeJson(recPath(id), { sha256: sum, version: a.version || '', at: Date.now() });
  }
  migrateNames();
  P(`Lancement de ${a.name}…`);
  launchOut(exe, []);
  return { ok: true };
}

const busy = new Set();
let selfReady = false;
ipcMain.handle('apps:state', () => stateAll());
ipcMain.handle('apps:play', async (e, id, opts) => {
  if (!['team', 'kiting', 'listen'].includes(id)) return { ok: false, error: 'app inconnue' };
  if (busy.has(id)) return { ok: false, error: 'déjà en cours' };
  busy.add(id);
  const P = (text, pct = null) => send('apps:progress', { id, text, pct });
  try {
    const r = id === 'team' ? await playTeam(P, opts || {}) : await playExe(id, P, opts || {});
    setPrefs({ last: id });
    if (r.ok && !(opts && opts.noLaunch)) {
      const p = prefs();
      if (p.onPlay === 'min' && win && !win.isDestroyed()) setTimeout(() => win.minimize(), 900);
      if (p.onPlay === 'close') setTimeout(() => { if (!busy.size) app.quit(); }, 1500);
    }
    return r;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    busy.delete(id);
    send('apps:progress', { id, done: true });
    if (selfReady && !busy.size) setTimeout(() => autoUpdater.quitAndInstall(true, true), 1500);
  }
});
ipcMain.handle('apps:folder', async (e, id) => {
  if (id === 'team') { const t = await teamInstall(); if (t) shell.showItemInFolder(t.exe); return !!t; }
  if (!['kiting', 'listen'].includes(id)) return false;
  fs.mkdirSync(appDir(id), { recursive: true });
  shell.openPath(appDir(id));
  return true;
});
ipcMain.handle('apps:uninstall', async (e, id) => {
  if (!['kiting', 'listen'].includes(id) || busy.has(id)) return { ok: false };
  const a = (await manifest()).apps[id];
  if ((await running()).has(String(a.exe).toLowerCase())) return { ok: false, error: `Ferme d'abord ${a.name}.` };
  try { fs.rmSync(appDir(id), { recursive: true, force: true }); return { ok: true }; } catch (err) { return { ok: false, error: String(err.message || err) }; }
});
// Notes de version de Team Manager eSport (format « v / items », et l'ancien « version / notes »).
// Ouvre Team Manager eSport (mis à jour d'abord si besoin) directement sur Admin › Clés des apps.
ipcMain.handle('admin:keys', async () => {
  if (!adminState().on) return { ok: false, error: 'mode admin absent sur ce PC' };
  const inst = await teamInstall();
  if (!inst) return { ok: false, error: 'Team Manager eSport n’est pas installé' };
  const latest = await teamLatest(true);
  if (latest && inst.version && newer(latest, inst.version)) return { ok: false, update: true, error: 'Team Manager eSport a une mise à jour : lance-le une fois depuis le launcher' };
  launch(inst.exe, ['--from-launcher', '--open=admin-keys']);
  return { ok: true };
});
ipcMain.handle('img:get', (e, name) => imageData(name));
ipcMain.handle('admin:draft', async () => {
  if (!adminState().on) return null;
  const d = readJson(draftPath(), null);
  return d ? launcherClean(d) : (await customCfg()).cfg || launcherClean({});
});
ipcMain.handle('admin:save', (e, cfg) => { if (!adminState().on) return null; const c = launcherClean(cfg); writeJson(draftPath(), c); return c; });
ipcMain.handle('admin:discard', () => { try { fs.rmSync(draftPath(), { force: true }); } catch (e) { /* */ } preview = false; customCache.at = 0; return true; });
ipcMain.handle('admin:preview', (e, on) => { preview = !!on && adminState().on; return preview; });
// Image choisie par le créateur : gardée sous son empreinte (3 Mo au plus, PNG, JPEG, WebP ou GIF).
ipcMain.handle('admin:image', (e, dataUrl) => {
  if (!adminState().on) return { ok: false, error: 'mode admin absent' };
  const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { ok: false, error: 'format non pris en charge (PNG, JPEG, WebP ou GIF)' };
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1048576) return { ok: false, error: 'image trop lourde : 3 Mo au maximum' };
  const name = crypto.createHash('sha256').update(buf).digest('hex') + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]);
  fs.mkdirSync(draftDir(), { recursive: true }); fs.writeFileSync(path.join(draftDir(), name), buf);
  return { ok: true, name };
});
// Publication : déposée dans le dossier d'envois, Team Manager eSport la signe et la met en ligne (toutes les 15 s).
ipcMain.handle('admin:publish', () => {
  if (!adminState().on) return { ok: false, error: 'mode admin absent' };
  const c = launcherClean(readJson(draftPath(), null) || {});
  try {
    fs.mkdirSync(path.join(OUTBOX, 'launcher-assets'), { recursive: true });
    for (const name of launcherImages(c)) { const src = path.join(draftDir(), name); if (fs.existsSync(src)) fs.copyFileSync(src, path.join(OUTBOX, 'launcher-assets', name)); }
    const name = 'launcher-' + Date.now().toString(36);
    fs.writeFileSync(path.join(OUTBOX, name + '.json'), JSON.stringify({ v: 1, cfg: c }));
    return { ok: true, name };
  } catch (err) { return { ok: false, error: String(err.message || err) }; }
});
ipcMain.handle('admin:pubstate', (e, name) => {
  name = String(name || '').replace(/[^\w-]/g, '');
  const res = readJson(path.join(OUTBOX, name + '.resultat.json'), null);
  if (res) { if (res.ok) { customCache.at = 0; try { fs.rmSync(draftPath(), { force: true }); } catch (e2) { /* */ } preview = false; } return { done: true, ...res }; }
  return { done: false, waiting: fs.existsSync(path.join(OUTBOX, name + '.json')) };
});
ipcMain.handle('admin:outbox', () => { if (!adminState().on) return false; fs.mkdirSync(OUTBOX, { recursive: true }); shell.openPath(OUTBOX); return true; });
ipcMain.handle('data:patchnotes', async () => {
  const p = await getJson('patchnotes.json');
  return ((p && p.versions) || []).filter((x) => x && (x.v || x.version)).slice(0, 12).map((x) => ({
    version: String(x.v || x.version), date: x.date || '', titre: x.titre || '',
    notes: Array.isArray(x.items) ? x.items.map((it) => (Array.isArray(it) ? String(it[1] || '') : String(it || ''))).filter(Boolean) : (Array.isArray(x.notes) ? x.notes.map(String) : []),
  }));
});
ipcMain.handle('prefs:get', () => ({ ...prefs(), version: app.getVersion(), store: STORE }));
ipcMain.handle('prefs:set', (e, p) => setPrefs(p || {}));
ipcMain.handle('open:url', (e, u) => { if (/^https:\/\//.test(String(u))) shell.openExternal(String(u)); });
ipcMain.handle('win:min', () => win && win.minimize());
ipcMain.handle('win:max', () => { if (win) { if (win.isMaximized()) win.unmaximize(); else win.maximize(); } });
ipcMain.handle('win:close', () => app.quit());
ipcMain.handle('self:install', () => { if (selfReady && !busy.size) autoUpdater.quitAndInstall(true, true); });

// ---------- Mise à jour du launcher lui-même (canal « launcher » de la release « launcher ») ----------
function selfUpdate() {
  if (!autoUpdater || !app.isPackaged || STORE) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (i) => send('self', { state: 'progress', version: i.version, pct: 0 }));
  autoUpdater.on('download-progress', (p) => send('self', { state: 'progress', pct: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (i) => {
    selfReady = true;
    send('self', { state: 'ready', version: i.version });
    // Pas pendant une installation d'app : on attend qu'elle finisse.
    if (!busy.size) setTimeout(() => { if (!busy.size) autoUpdater.quitAndInstall(true, true); }, 2500);
  });
  autoUpdater.on('error', () => send('self', { state: 'error' }));
  autoUpdater.checkForUpdates().catch(() => {});
  setInterval(() => { if (!selfReady) autoUpdater.checkForUpdates().catch(() => {}); }, 60 * 60 * 1000);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 780, minWidth: 1020, minHeight: 640, frame: false, show: false,
    backgroundColor: '#0b0d10', title: 'Team Manager eSport Launcher', icon: path.join(__dirname, 'assets', 'fire.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => { if (process.argv.includes('--minimized')) win.minimize(); else win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('maximize', () => send('win', { max: true }));
  win.on('unmaximize', () => send('win', { max: false }));
  win.loadFile(path.join(__dirname, 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  if (process.platform === 'win32') app.setAppUserModelId('lol.fire.launcher');
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  Menu.setApplicationMenu(null);
  app.whenReady().then(() => { migrateNames(); setInterval(migrateNames, 60000); createWindow(); selfUpdate(); setTimeout(storeFixShortcut, 4000); });
  app.on('window-all-closed', () => app.quit());
}
