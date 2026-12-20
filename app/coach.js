// Team Manager eSport - « Parole du coach » (processus principal).
// - Codes : le code d'équipe et le code coach sont vérifiés avec scrypt (empreinte lente, publiée dans joueurs.json).
// - Fiches : générées avec l'API Claude (recherche web), chiffrées en AES-256-GCM avec une clé tirée du code
//   d'équipe, puis publiées dans le dépôt GitHub (dossier coach/). Seuls ceux qui ont le code peuvent les lire.
// - Les clés du coach (API Claude, jeton GitHub) restent sur son ordinateur, chiffrées par Windows (safeStorage).
//   Elles ne sont jamais envoyées à l'interface.

const { app, net, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const REPO = 'Toka120/fire-team-lol';
const GH_API = 'https://api.github.com/repos/' + REPO + '/contents/';
const RAW = 'https://raw.githubusercontent.com/' + REPO + '/main/';
const MODEL = 'claude-sonnet-5-5';
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

const dir = () => app.getPath('userData');
const file = (n) => path.join(dir(), n);
const norm = (code) => String(code || '').replace(/[^a-z0-9]/gi, '').toUpperCase();

// ---------- Petits outils ----------

function scrypt(text, salt) {
  return new Promise((res, rej) => crypto.scrypt(text, Buffer.from(salt, 'hex'), 32, SCRYPT, (e, k) => (e ? rej(e) : res(k))));
}
async function matches(code, spec) {
  if (!spec || !spec.salt || !spec.hash) return false;
  const k = await scrypt(norm(code), spec.salt);
  const want = Buffer.from(spec.hash, 'hex');
  return want.length === k.length && crypto.timingSafeEqual(k, want);
}

// Chiffré par Windows quand c'est possible ; sinon (ou si le chiffrement échoue) en clair dans le dossier de l'application.
// Copie en mémoire des secrets déjà lus : le déchiffrement Windows (DPAPI) bloque le processus principal à chaque
// lecture, et Team Manager eSport en fait des dizaines au démarrage. Seul Team Manager eSport écrit ces fichiers, la copie reste donc juste.
const SECRETS = new Map();
function writeSecret(name, obj) {
  const txt = JSON.stringify(obj);
  SECRETS.delete(name);
  let buf = null;
  try { if (safeStorage.isEncryptionAvailable()) buf = safeStorage.encryptString(txt); } catch (e) { buf = null; }
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(file(name), buf || Buffer.from(txt, 'utf8'));
  SECRETS.set(name, txt);
}
function readSecret(name) {
  if (SECRETS.has(name)) { const t = SECRETS.get(name); try { return t == null ? null : JSON.parse(t); } catch (e) { return null; } }
  let buf, txt = null;
  try { buf = fs.readFileSync(file(name)); } catch (e) { SECRETS.set(name, null); return null; }
  if (buf[0] === 0x7b) txt = buf.toString('utf8');
  else { try { txt = safeStorage.decryptString(buf); } catch (e) { return null; } } // pas gardé : on réessaiera
  let out = null;
  try { out = txt == null ? null : JSON.parse(txt); } catch (e) { out = null; }
  SECRETS.set(name, out == null ? null : txt);
  return out;
}
function removeFile(name) { SECRETS.delete(name); try { fs.unlinkSync(file(name)); } catch (e) { /* déjà absent */ } }

async function http(url, opts = {}, ms = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await net.fetch(url, { ...opts, signal: ctl.signal, cache: 'no-store' });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('pas de réponse (délai dépassé)');
    throw new Error('connexion impossible : ' + ((e && e.message) || e));
  } finally { clearTimeout(t); }
}

// ---------- Code d'équipe et clé des fiches ----------

let getConfig = () => ({});
let getRaw = () => getConfig();
let onTeam = () => {};
// configGetter : la config de l'équipe active (Alpha, ou une autre équipe comme Bravo) ; rawGetter : joueurs.json tel quel.
function init(configGetter, rawGetter, teamChanged) { getConfig = configGetter; if (rawGetter) getRaw = rawGetter; if (teamChanged) onTeam = teamChanged; }

// ---------- Plusieurs équipes : Alpha (dossiers d'origine) et les autres (equipes/<id>/…) ----------
// L'équipe active de ce PC est choisie par le code d'équipe entré. Ses données sont rangées dans equipes/<id>/,
// chiffrées avec sa propre clé : une équipe ne voit jamais celles d'une autre.
let teamCache = null;
function activeTeam() { if (teamCache === null) { const s = readSecret('team.bin'); teamCache = (s && s.id) || ''; } const id = teamCache; return id && getRaw().equipes && getRaw().equipes[id] ? id : ''; }
function setTeam(id) { if (id) writeSecret('team.bin', { id }); else removeFile('team.bin'); teamCache = id || ''; teamTok = null; removeFile('acces.bin'); try { onTeam(); } catch (e) { /* */ } }
const GLOBAL_P = /^(apps|public|launcher|equipes)\//;
const nsPath = (p) => { const t = getConfig().team_id; return t && !GLOBAL_P.test(String(p)) ? 'equipes/' + t + '/' + p : p; };

function teamKey() {
  const s = readSecret('equipe.bin');
  return s && s.key && s.salt === (getConfig().fiches_salt || '') && viaOk(s, 'equipe') ? Buffer.from(s.key, 'hex') : null;
}

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

function unwrapTeamKey(coachCode, w) {
  return scrypt(norm(coachCode), w.salt).then((k) => {
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(w.iv, 'base64'));
    d.setAAD(Buffer.from('fire-cle-equipe'));
    d.setAuthTag(Buffer.from(w.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(w.data, 'base64')), d.final()]);
  });
}

// Accepte le code d'équipe ou le code coach. Le code coach ouvre aussi le mode coach.
async function unlock(code) {
  const n0 = norm(code);
  if (!n0) return { ok: false };
  staffKeyTry(n0).catch(() => {});
  const raw = getRaw() || {};
  // Code coach « toutes les équipes » (joueurs.json → coach_multi) : coach d'Alpha et de Bravo, il passe de l'une à l'autre.
  await codesGet().catch(() => {});
  for (const e of codesNow().codes) {
    let ok = false; try { ok = await matches(n0, e.scrypt); } catch (er) { ok = false; }
    if (ok) return isRevoked(e.id) ? { ok: false, error: 'ce code a été retiré par le créateur' } : extraUnlock(n0, e);
  }
  const M = raw.coach_multi;
  if (M && M.scrypt && M.cles) {
    let ok = false; try { ok = await matches(n0, M.scrypt); } catch (e) { ok = false; }
    if (ok) return isRevoked('b:multi') ? { ok: false, error: 'ce code a été retiré par le créateur' } : multiUnlock(n0, M, 'b:multi');
  }
  // Un coach d'Alpha (ou le créateur) qui entre le code coach d'une autre équipe la garde en plus d'Alpha :
  // il passe de l'une à l'autre dans Stats et Planning, sans quitter Alpha.
  if (!activeTeam() && (coachState().coach || adminOn())) {
    for (const [id, t] of Object.entries(raw.equipes || {})) {
      try {
        if (!(t.coach_scrypt && t.fiches_cle_coach && await matches(n0, t.coach_scrypt))) continue;
        if (isRevoked('b:' + id + ':coach')) return { ok: false, error: 'ce code a été retiré par le créateur' };
        const k = await unwrapTeamKey(n0, t.fiches_cle_coach);
        writeSecret('coachteams.bin', { ...(readSecret('coachteams.bin') || {}), [id]: k.toString('hex') });
        return { ok: true, extraTeam: id, name: t.equipe || id };
      } catch (e) { /* équipe suivante */ }
    }
  }
  // Le code d'une autre équipe (Bravo…) bascule ce PC sur elle ; un code d'Alpha le ramène sur Alpha.
  let target = null;
  for (const [id, t] of Object.entries(raw.equipes || {})) { try { if (await matches(n0, t.code_scrypt) || (t.coach_scrypt && await matches(n0, t.coach_scrypt))) { target = id; break; } } catch (e) { /* */ } }
  if (target === null && activeTeam()) {
    for (const spec of [raw.code_scrypt, raw.coach_scrypt, raw.remplacant_scrypt]) { try { if (spec && await matches(n0, spec)) { target = ''; break; } } catch (e) { /* */ } }
  }
  if (target !== null && target !== activeTeam()) { removeFile('equipe.bin'); removeFile('coach.bin'); removeFile('chef.bin'); removeFile('remp.bin'); setTeam(target); }
  const cfg = getConfig();
  const n = n0;
  let team = false, isCoach = false, err = null;
  try { team = await matches(n, cfg.code_scrypt); } catch (e) { err = e; }
  if (!team && err && cfg.code_sha256) team = sha256(n) === cfg.code_sha256; // secours si scrypt est indisponible
  if (!team && cfg.coach_scrypt) { try { isCoach = await matches(n, cfg.coach_scrypt); } catch (e) { err = err || e; } }
  // Code remplaçant : accès limité, sans la clé de l'équipe (fiches, pools, planning et discussion restent illisibles).
  if (!team && !isCoach && cfg.remplacant_scrypt) {
    let sub = false;
    try { sub = await matches(n, cfg.remplacant_scrypt); } catch (e) { err = err || e; }
    if (sub && isRevoked(builtinKey('remplacant'))) return { ok: false, error: 'ce code a été retiré par le créateur' };
    if (sub) {
      try {
        const k = await scrypt(n, cfg.remplacant_salt);
        writeSecret('remp.bin', { key: k.toString('hex'), hash: cfg.remplacant_scrypt.hash, via: builtinKey('remplacant') });
        removeFile('equipe.bin'); removeFile('coach.bin'); removeFile('chef.bin');
      } catch (e) { return { ok: false, error: "impossible d'enregistrer le code sur cet ordinateur : " + ((e && e.message) || e) }; }
      return { ok: true, remplacant: true };
    }
  }
  if (!team && !isCoach) return { ok: false, error: err ? String((err && err.message) || err) : null };
  if (isRevoked(builtinKey(isCoach ? 'coach' : 'equipe'))) return { ok: false, error: 'ce code a été retiré par le créateur' };
  removeFile('remp.bin');
  let key = null;
  try {
    if (team && cfg.fiches_salt) key = await scrypt(n, cfg.fiches_salt);
    else if (isCoach && cfg.fiches_cle_coach) key = await unwrapTeamKey(n, cfg.fiches_cle_coach);
  } catch (e) { key = null; }
  try {
    const via = builtinKey(isCoach ? 'coach' : 'equipe');
    writeSecret('equipe.bin', { key: key ? key.toString('hex') : '', salt: cfg.fiches_salt || '', hash: (cfg.code_scrypt && cfg.code_scrypt.hash) || '', via });
    if (isCoach) writeSecret('coach.bin', { ...(readSecret('coach.bin') || {}), hash: cfg.coach_scrypt.hash, via });
  } catch (e) {
    return { ok: false, error: "impossible d'enregistrer le code sur cet ordinateur : " + ((e && e.message) || e) };
  }
  return { ok: true, coach: isCoach };
}

function rempOn() {
  const cfg = getConfig();
  const r = readSecret('remp.bin');
  return !!(r && cfg.remplacant_scrypt && r.hash === cfg.remplacant_scrypt.hash && r.key && viaOk(r, 'remplacant'));
}
// Clé des remplaçants : les titulaires la retrouvent avec la clé de l'équipe, les remplaçants avec leur code.
function rempKey() {
  const cfg = getConfig();
  const tk = teamKey();
  if (tk && cfg.remplacant_cle) {
    try {
      const w = cfg.remplacant_cle;
      const d = crypto.createDecipheriv('aes-256-gcm', tk, Buffer.from(w.iv, 'base64'));
      d.setAAD(Buffer.from('fire-cle-remplacants'));
      d.setAuthTag(Buffer.from(w.tag, 'base64'));
      return Buffer.concat([d.update(Buffer.from(w.data, 'base64')), d.final()]);
    } catch (e) { return null; }
  }
  if (rempOn()) return Buffer.from(readSecret('remp.bin').key, 'hex');
  return null;
}
// Paquet pour les remplaçants (planning sans les coachs, salons autorisés), envoyé de PC à PC, chiffré avec leur clé.
function rempSeal(obj) {
  const key = rempKey(); if (!key || teamKey() == null) return null; // seuls les titulaires écrivent
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from('fire-remp'));
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function rempOpen(box) {
  const key = rempKey(); if (!key || !box) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(String(box.iv), 'base64'));
    d.setAAD(Buffer.from('fire-remp')); d.setAuthTag(Buffer.from(String(box.tag), 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(String(box.data), 'base64')), d.final()]).toString('utf8'));
  } catch (e) { return null; }
}
function isUnlocked() {
  const cfg = getConfig();
  if (!cfg.code_scrypt) return true;
  if (rempOn()) return true;
  const s = readSecret('equipe.bin');
  return !!(s && s.hash === cfg.code_scrypt.hash && (!cfg.fiches_salt || s.salt === cfg.fiches_salt) && viaOk(s, 'equipe'));
}

function seal(obj, id) {
  const key = teamKey();
  if (!key) throw new Error("code d'équipe manquant sur cet ordinateur");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(id));
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { v: 1, id, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function sealWith(key, obj, id) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(id));
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { v: 1, id, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function openWith(key, box) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAAD(Buffer.from(box.id)); d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
}
function open(box) {
  const key = teamKey();
  if (!key) throw new Error("code d'équipe manquant");
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAAD(Buffer.from(box.id));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
}

// ---------- Mode coach ----------

function chefOn() {
  const c = readSecret('chef.bin') || {};
  const cfg = getConfig();
  return !!(c.hash && cfg.chef_scrypt && c.hash === cfg.chef_scrypt.hash && viaOk(c, 'chef'));
}
// ---------- Créateur (admin) : tous les droits, seulement sur SON ordinateur ----------
// Une clé privée créée sur ce PC et gardée chiffrée par Windows (on ne peut pas la copier sur un autre PC).
// Sa clé publique est listée dans joueurs.json → « admins » : ce PC-là, et lui seul, a tous les droits.
function adminKey() {
  const k = readSecret('admin.bin');
  return k && k.priv && k.pub ? k : null;
}
let adminCache = null;
function adminOn() {
  if (adminCache && adminCache.at > Date.now() - 60000) return adminCache.on;
  let on = false;
  try {
    const k = adminKey();
    const list = (getConfig().admins || []).map((a) => String(a.pub || '')).filter(Boolean);
    if (k && list.includes(k.pub)) {
      // La clé privée de ce PC correspond bien à la clé publique déclarée.
      const msg = Buffer.from('FIRE-admin:' + Date.now());
      const sig = crypto.sign('sha256', msg, crypto.createPrivateKey(k.priv));
      on = crypto.verify('sha256', msg, crypto.createPublicKey({ key: Buffer.from(k.pub, 'base64'), format: 'der', type: 'spki' }), sig);
    }
  } catch (e) { on = false; }
  adminCache = { on, at: Date.now() };
  return on;
}
function adminSetup() {
  let k = adminKey();
  if (!k) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    k = { priv: privateKey.export({ type: 'pkcs8', format: 'pem' }), pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
    writeSecret('admin.bin', k);
    adminCache = null;
  }
  return { pub: k.pub, empreinte: crypto.createHash('sha256').update(k.pub).digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g).join('-'), admin: adminOn() };
}
function coachState() {
  const c = readSecret('coach.bin') || {};
  const cfg = getConfig();
  const on = !!(c.hash && cfg.coach_scrypt && c.hash === cfg.coach_scrypt.hash && viaOk(c, 'coach'));
  const admin = adminOn();
  // Le créateur a les droits du coach et du chef d'équipe (les clés Claude/GitHub restent celles du coach).
  const remplacant = !teamKey() && rempOn();
  if (remplacant) return { coach: false, claude: false, github: false, chef: false, admin: false, remplacant: true };
  // Code admin donné par le créateur : mêmes droits d'équipe que lui (pas les clés ni les équipes). Code dev : voit tout, ne publie rien.
  const dv = devCert();
  const deleg = !admin && !!(dv && dv.niveau === 'admin');
  const adm = admin || deleg;
  return { coach: on || adm, claude: on && !!c.anthropic, mistral: (on || adm) && !!c.mistral, gemini: (on || adm) && !!c.gemini, ia: on || adm ? iaFiche(c) : '', iaShare: (on || adm) && !!c.iaShare, github: on && !!c.github, chef: chefOn() || adm, admin: adm, createur: admin, dev: admin ? '' : (dv ? dv.niveau : ''), devWho: dv ? dv.who : '', remplacant: false };
}

// ---------- Chef d'équipe : peut modifier le planning (code chef, donné par le coach) ----------
async function chefUnlock(code) {
  const cfg = getConfig();
  let ok = false;
  try { ok = await matches(code, cfg.chef_scrypt); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  if (!ok) return { ok: false };
  if (isRevoked(builtinKey('chef'))) return { ok: false, error: 'ce code a été retiré par le créateur' };
  await staffKeyTry(code).catch(() => 0);
  writeSecret('chef.bin', { hash: cfg.chef_scrypt.hash, via: builtinKey('chef') });
  return { ok: true, ...coachState() };
}
function chefLeave() { removeFile('chef.bin'); return coachState(); }

async function coachUnlock(code) {
  const cfg = getConfig();
  let ok = false;
  try { ok = await matches(code, cfg.coach_scrypt); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  if (!ok) return { ok: false };
  if (isRevoked(builtinKey('coach'))) return { ok: false, error: 'ce code a été retiré par le créateur' };
  await staffKeyTry(code).catch(() => 0);
  const c = readSecret('coach.bin') || {};
  writeSecret('coach.bin', { ...c, hash: cfg.coach_scrypt.hash, via: builtinKey('coach') });
  // Si la clé des fiches manque (ordinateur ouvert avec un ancien code), le code coach la retrouve.
  if (!teamKey() && cfg.fiches_cle_coach) {
    try {
      const key = await unwrapTeamKey(code, cfg.fiches_cle_coach);
      writeSecret('equipe.bin', { key: key.toString('hex'), salt: cfg.fiches_salt || '', hash: (cfg.code_scrypt && cfg.code_scrypt.hash) || '', via: builtinKey('coach') });
    } catch (e) { /* facultatif */ }
  }
  return { ok: true, ...coachState() };
}

function coachLeave() { removeFile('coach.bin'); removeFile('multi.bin'); return coachState(); }
// ---------- Coach de toutes les équipes (un seul code, joueurs.json → coach_multi) ----------
// Le code ouvre la clé de chaque équipe (chiffrée avec ce code). Team Manager eSport garde ces clés sur ce PC et passe d'une équipe
// à l'autre en mode coach complet : stats, pools, planning, discussion, coaching… Retirer coach_multi du fichier coupe le passage.
function multiOn() {
  const m = readSecret('multi.bin'); const M = (getRaw() || {}).coach_multi;
  if (!m || !m.teams || !viaOk(m, 'b:multi')) return null;
  const via = m.via || 'b:multi';
  const known = via === 'b:multi' ? !!(M && M.scrypt && m.hash === M.scrypt.hash) : codesNow().codes.some((e) => e.id === via && e.scrypt.hash === m.hash);
  return known ? m : null;
}
async function multiUnlock(n, M, via) {
  const teams = {};
  for (const [id, w] of Object.entries(M.cles || {})) {
    const tid = id === 'alpha' ? '' : id;
    if (tid && !((getRaw() || {}).equipes || {})[tid]) continue;
    try { teams[tid] = (await unwrapTeamKey(n, w)).toString('hex'); } catch (e) { /* équipe suivante */ }
  }
  if (!Object.keys(teams).length) return { ok: false, error: 'code coach illisible' };
  try { writeSecret('multi.bin', { hash: M.scrypt.hash, teams, via: via || 'b:multi' }); } catch (e) { return { ok: false, error: "impossible d'enregistrer le code sur cet ordinateur" }; }
  const cur = activeTeam();
  const r = multiApply(cur in teams ? cur : '' in teams ? '' : Object.keys(teams)[0]);
  return r.ok ? { ok: true, coach: true, multi: true } : r;
}
function multiApply(id) {
  const m = multiOn();
  if (!m || !(id in m.teams)) return { ok: false, error: 'équipe non disponible avec ce code' };
  const raw = getRaw() || {};
  const t = id ? (raw.equipes || {})[id] : raw;
  if (!t || !t.coach_scrypt) return { ok: false, error: 'équipe inconnue' };
  if (id !== activeTeam()) { removeFile('chef.bin'); removeFile('remp.bin'); setTeam(id); }
  writeSecret('equipe.bin', { key: m.teams[id], salt: t.fiches_salt || '', hash: (t.code_scrypt && t.code_scrypt.hash) || '', via: m.via || 'b:multi' });
  writeSecret('coach.bin', { ...(readSecret('coach.bin') || {}), hash: t.coach_scrypt.hash, via: m.via || 'b:multi' });
  return { ok: true, team: id };
}
function multiState() {
  const m = multiOn();
  if (!m) return { ok: true, multi: false, teams: [] };
  const raw = getRaw() || {};
  const teams = Object.keys(m.teams).map((id) => ({ id, name: id ? ((raw.equipes || {})[id] || {}).equipe || id : raw.equipe || 'Alpha' }));
  return { ok: true, multi: true, teams, current: activeTeam() };
}
function multiSwitch(id) { return multiApply(String(id || '')); }

// ---------- Discord : ce qui se passe dans Team Manager eSport, publié sur le serveur de l'équipe (webhook) ----------
// Le lien du webhook reste chiffré sur le PC du créateur (discord.bin), jamais dans les dépôts.
// Publié : patch notes de Team Manager eSport (quand la version est annoncée), nouvelle version du launcher, annonces publiques,
// événements de récompenses, idées acceptées ou faites. Personne n'est mentionné (@everyone désactivé).
const DISCORD_RE = /^https:\/\/(?:ptb\.|canary\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,120}$/;
const DISCORD_OPTS = { patch: true, launcher: true, annonces: true, events: true, idees: true };
const DISCORD_AV = 'https://raw.githubusercontent.com/Toka120/fire-team-lol/main/app/assets/fire.png';
const LAUNCHER_YML = 'https://github.com/Toka120/fire-team-lol/releases/download/launcher/launcher.yml';
const dcGet = () => { const d = readSecret('discord.bin'); return d && d.url ? { ...d, opts: { ...DISCORD_OPTS, ...(d.opts || {}) } } : null; };
const vNum = (v) => String(v || '').split('.').map((x) => parseInt(x, 10) || 0);
const vNewer = (a, b) => { const x = vNum(a), y = vNum(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const dcClip = (t, n) => { t = String(t || '').replace(/@(everyone|here)/g, '@​$1'); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
async function launcherVersion() {
  try { const r = await http(LAUNCHER_YML, {}, 20000); if (!r.ok) return ''; const m = /^version:\s*([\d.]+)/m.exec(await r.text()); return m ? m[1] : ''; } catch (e) { return ''; }
}
async function discordSend(body, url) {
  const d = url ? { url } : dcGet();
  if (!d) return { ok: false, error: 'Discord n’est pas branché' };
  try {
    const r = await http(d.url + '?wait=true', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Team Manager eSport', avatar_url: DISCORD_AV, allowed_mentions: { parse: [] }, ...body }) }, 20000);
    if (r.status === 404 || r.status === 401) return { ok: false, error: 'lien du webhook refusé par Discord (supprimé ?)' };
    if (!r.ok) return { ok: false, error: 'Discord a répondu ' + r.status };
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
const dcEmbed = (o) => ({ embeds: [{ color: 0xff6a2b, timestamp: new Date().toISOString(), ...o }] });
function dcPatchEmbed(x) {
  const ico = { new: '✨', fix: '🛠️', add: '✨', perf: '⚡', change: '🔄' };
  const lines = (x.items || []).map(([k, t]) => `${ico[k] || '•'} ${t}`);
  return dcEmbed({ title: dcClip(`🔥 Team Manager eSport ${x.v}${x.titre ? ' · ' + x.titre : ''}`, 250), description: dcClip(lines.join('\n'), 3900),
    footer: { text: 'Mise à jour automatique au prochain lancement de Team Manager eSport' } });
}
function discordState() {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  const d = dcGet();
  if (!d) return { ok: true, on: false, opts: { ...DISCORD_OPTS } };
  const m = /webhooks\/(\d+)\//.exec(d.url);
  return { ok: true, on: true, hook: 'webhook n° ' + (m ? m[1].slice(-6) : '?'), opts: d.opts, lastPatch: d.lastPatch || '', lastLauncher: d.lastLauncher || '' };
}
async function discordSet(url, opts) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  const cur = dcGet();
  if (url === '') { removeFile('discord.bin'); return discordState(); }
  if (url) {
    url = String(url).trim().replace(/\?.*$/, '');
    if (!DISCORD_RE.test(url)) return { ok: false, error: 'ce n’est pas un lien de webhook Discord (https://discord.com/api/webhooks/…)' };
    const t = await discordSend({ content: '✅ **Team Manager eSport** est branché sur ce salon : les nouveautés de l’app arriveront ici.' }, url);
    if (!t.ok) return t;
    // Point de départ : rien de l'historique n'est republié, seulement ce qui sortira après.
    writeSecret('discord.bin', { url, opts: { ...DISCORD_OPTS, ...((cur && cur.opts) || {}), ...(opts || {}) }, lastPatch: String((getRaw() || {}).derniere_version || ''), lastLauncher: await launcherVersion(), evs: (cur && cur.evs) || [] });
    return discordState();
  }
  if (!cur) return { ok: false, error: 'colle d’abord le lien du webhook' };
  const o = {}; for (const k of Object.keys(DISCORD_OPTS)) if (opts && k in opts) o[k] = !!opts[k];
  writeSecret('discord.bin', { ...cur, opts: { ...cur.opts, ...o } });
  return discordState();
}
let dcBusy = false;
// Toutes les 10 min sur le PC du créateur : nouvelle version annoncée de Team Manager eSport, nouvelle version du launcher.
async function discordTick(loadPatch, force) {
  const d = dcGet();
  if (!d || dcBusy || !adminOn()) return { ok: false };
  dcBusy = true;
  try {
    const want = String((getRaw() || {}).derniere_version || '');
    if ((d.opts.patch || force === 'patch') && want && (force === 'patch' || vNewer(want, d.lastPatch || '0'))) {
      const pn = await loadPatch().catch(() => null);
      const list = (pn && Array.isArray(pn.versions) ? pn.versions : []).filter((x) => x && x.v && !vNewer(x.v, want) && (force === 'patch' ? x.v === want : vNewer(x.v, d.lastPatch || '0')))
        .sort((a, b) => (vNewer(a.v, b.v) ? 1 : -1)).slice(-5);
      for (const x of list) { const r = await discordSend(dcPatchEmbed(x)); if (!r.ok) return r; }
      if (list.length || force === 'patch') writeSecret('discord.bin', { ...dcGet(), lastPatch: want });
    }
    if (d.opts.launcher) {
      const lv = await launcherVersion();
      const last = (dcGet() || {}).lastLauncher || '';
      if (lv && last && vNewer(lv, last)) {
        const r = await discordSend(dcEmbed({ title: `🚀 Team Manager eSport Launcher ${lv}`, description: 'Une nouvelle version du launcher est disponible : elle s’installe toute seule à son prochain lancement.' }));
        if (r.ok) writeSecret('discord.bin', { ...dcGet(), lastLauncher: lv });
      } else if (lv && !last) writeSecret('discord.bin', { ...dcGet(), lastLauncher: lv });
    }
    return { ok: true };
  } finally { dcBusy = false; }
}
// Évènements de l'app (sur le PC qui les publie) : annonce publique, événement de récompenses, idée acceptée ou faite.
async function discordEvent(kind, x) {
  const d = dcGet();
  if (!d || !d.opts[kind]) return;
  try {
    if (kind === 'annonces') await discordSend(dcEmbed({ title: '📢 Annonce', description: dcClip(x.texte, 3900), footer: { text: x.who ? 'Par ' + x.who : 'Team Manager eSport' } }));
    if (kind === 'events') {
      const seen = new Set(d.evs || []);
      const fresh = (x.events || []).filter((e) => e && e.id && !seen.has(e.id) && e.end > Date.now());
      for (const e of fresh.slice(0, 3)) {
        const fin = new Date(e.end).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
        await discordSend(dcEmbed({ title: dcClip(`${e.ico || '🎉'} Événement : ${e.t}`, 250), description: dcClip(`${e.d ? e.d + '\n' : ''}🔥 **${e.gain} Braises** à gagner · jusqu’au ${fin}`, 3900) }));
      }
      writeSecret('discord.bin', { ...dcGet(), evs: [...seen, ...fresh.map((e) => e.id)].slice(-100) });
    }
    if (kind === 'idees') await discordSend(dcEmbed({ title: dcClip(`${x.statut === 'faite' ? '🚀 Idée réalisée' : '✅ Idée acceptée'} : ${x.title}`, 250), description: dcClip(x.reponse || 'Proposée dans la boîte à idées de Team Manager eSport.', 3900) }));
  } catch (e) { /* Discord indisponible : l'app continue */ }
}

// ---------- Codes gérés par le créateur (Admin › Codes) ----------
// public/codes.json (dépôt de données), signé par le créateur : les codes créés depuis Team Manager eSport (empreinte scrypt + clé de
// l'équipe chiffrée avec le code) et la liste des codes retirés, y compris ceux d'origine de joueurs.json (« b:<équipe>:<rôle> »).
// Un code retiré n'ouvre plus rien, et les PC qui l'avaient utilisé perdent ce qu'il donnait (sauf le PC du créateur).
const CODES_FILE = 'public/codes.json';
const CODE_ROLES = ['equipe', 'coach', 'chef', 'multi'];
const codesPath = () => path.join(dir(), 'fiches', 'codes-publics.json');
let codesMem = null, codesAt = 0;
function codesClean(p) {
  p = p && typeof p === 'object' ? p : {};
  const codes = (Array.isArray(p.codes) ? p.codes : []).filter((e) => e && /^cd_[0-9a-f]{10}$/.test(e.id) && CODE_ROLES.includes(e.role) && e.scrypt && /^[0-9a-f]{32}$/.test(String(e.scrypt.salt)) && /^[0-9a-f]{64}$/.test(String(e.scrypt.hash)) && e.cles && typeof e.cles === 'object')
    .map((e) => ({ id: e.id, team: String(e.team || 'alpha').slice(0, 40), role: e.role, scrypt: { salt: e.scrypt.salt, hash: e.scrypt.hash }, cles: e.cles, at: Number(e.at) || 0 }));
  return { codes, revoked: [...new Set((Array.isArray(p.revoked) ? p.revoked : []).map(String).filter((x) => /^(cd_[0-9a-f]{10}|b:[\w-]*:\w+|b:multi)$/.test(x)))] };
}
function codesNow() {
  if (!codesMem) { try { codesMem = codesClean(JSON.parse(fs.readFileSync(codesPath(), 'utf8'))); } catch (e) { codesMem = { codes: [], revoked: [] }; } }
  return codesMem;
}
function codesKeep(p) { codesMem = codesClean(p); codesAt = Date.now(); try { fs.mkdirSync(path.dirname(codesPath()), { recursive: true }); fs.writeFileSync(codesPath(), JSON.stringify(codesMem)); } catch (e) { /* cache facultatif */ } adminCache = null; devMemo = { at: 0, v: null }; }
async function codesGet(fresh) {
  if (!fresh && codesMem && Date.now() - codesAt < 300000) return codesMem;
  const dr = (getRaw() || {}).data_repo || getConfig().data_repo || null;
  try {
    const f = dr ? await readPublic(CODES_FILE, dr, null) : null;
    if (f && f.payload && f.sig && byAdmin(f.sig, canonJ(f.payload))) codesKeep(f.payload);
    else if (!f) codesKeep({});
    else codesAt = Date.now();
  } catch (e) { codesAt = Date.now(); /* hors ligne : dernière liste connue */ }
  return codesNow();
}
const isRevoked = (k) => codesNow().revoked.includes(k);
const builtinKey = (role) => 'b:' + activeTeam() + ':' + role;
// Le code qui a ouvert ce droit sur ce PC est-il retiré ? (anciens PC sans repère : le code d'origine du rôle)
function viaOk(s, role) {
  const v = (s && s.via) || (String(role).startsWith('b:') ? role : builtinKey(role));
  if (!isRevoked(v)) return true;
  try { return adminOn(); } catch (e) { return false; }
}
async function extraUnlock(n, e) {
  if (e.role === 'multi') return multiUnlock(n, { scrypt: e.scrypt, cles: e.cles }, e.id);
  const T = e.team === 'alpha' ? '' : e.team;
  const raw = getRaw() || {};
  const t = T ? (raw.equipes || {})[T] : raw;
  if (!t) return { ok: false, error: 'équipe inconnue' };
  let key; try { key = await unwrapTeamKey(n, e.cles[e.team]); } catch (er) { return { ok: false, error: 'code illisible' }; }
  if (T !== activeTeam()) { removeFile('equipe.bin'); removeFile('coach.bin'); removeFile('chef.bin'); removeFile('remp.bin'); setTeam(T); } else removeFile('remp.bin');
  writeSecret('equipe.bin', { key: key.toString('hex'), salt: t.fiches_salt || '', hash: (t.code_scrypt && t.code_scrypt.hash) || '', via: e.id });
  if (e.role === 'coach' && t.coach_scrypt) writeSecret('coach.bin', { ...(readSecret('coach.bin') || {}), hash: t.coach_scrypt.hash, via: e.id });
  if (e.role === 'chef' && t.chef_scrypt) writeSecret('chef.bin', { hash: t.chef_scrypt.hash, via: e.id });
  return { ok: true, coach: e.role === 'coach', chef: e.role === 'chef', team: T };
}
function wrapKeyWith(code, key) {
  const salt = crypto.randomBytes(16).toString('hex');
  return scrypt(norm(code), salt).then((k) => {
    const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', k, iv); c.setAAD(Buffer.from('fire-cle-equipe'));
    const data = Buffer.concat([c.update(key), c.final()]);
    return { salt, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  });
}
function teamKeyOf(id) {
  if (id === 'alpha') { const s = readSecret('equipe.bin'); return !activeTeam() && s && s.key && s.salt === ((getRaw() || {}).fiches_salt || '') ? Buffer.from(s.key, 'hex') : null; }
  const h = teamKeys()[id]; return h ? Buffer.from(h, 'hex') : null;
}
async function codesWrite(fn, label) {
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) throw new Error("Team Manager eSport n'est pas connecté à l'équipe");
  const k = adminKey();
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, CODES_FILE, dr);
    const base = cur && cur.json && cur.json.payload && byAdmin(cur.json.sig, canonJ(cur.json.payload)) ? codesClean(cur.json.payload) : { codes: [], revoked: [] };
    const payload = { v: 1, at: Date.now(), ...fn(base) };
    const file = { payload, sig: b64u(crypto.sign('sha256', Buffer.from(canonJ(payload)), p1363(crypto.createPrivateKey(k.priv)))) };
    const r = await ghPut(tok, CODES_FILE, file, cur && cur.sha, label, dr);
    if (r.ok) { codesKeep(payload); return; }
  }
  throw new Error('la liste des codes a changé pendant l’envoi, réessaie');
}
const ROLE_PFX = { equipe: '', coach: 'COACH', chef: 'CHEF', multi: 'COACHX' };
async function codeMake(team, role, label) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  if (getConfig().team_id) return { ok: false, error: 'fais-le depuis ton appli en équipe Alpha' };
  if (!CODE_ROLES.includes(role)) return { ok: false, error: 'type de code inconnu' };
  const raw = getRaw() || {};
  team = role === 'multi' ? '*' : String(team || 'alpha');
  if (team !== '*' && team !== 'alpha' && !(raw.equipes || {})[team]) return { ok: false, error: 'équipe inconnue' };
  const t = team === 'alpha' ? raw : team === '*' ? null : raw.equipes[team];
  if (role === 'chef' && !(t && t.chef_scrypt)) return { ok: false, error: 'cette équipe n’a pas de rôle chef' };
  if (role === 'coach' && !(t && t.coach_scrypt)) return { ok: false, error: 'cette équipe n’a pas de mode coach' };
  const AL = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = () => Array.from(crypto.randomBytes(4), (b) => AL[b % AL.length]).join('');
  const letter = team === 'alpha' || team === '*' ? '' : team[0].toUpperCase();
  const pfx = role === 'equipe' ? (team === 'alpha' ? 'FIRE' : String((t && t.equipe) || team).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'EQUIPE') : ROLE_PFX[role] + letter;
  const code = pfx + '-' + part() + '-' + part();
  const ids = team === '*' ? ['alpha', ...Object.keys(raw.equipes || {})] : [team];
  const cles = {};
  for (const id of ids) {
    const k = teamKeyOf(id);
    if (!k) return { ok: false, error: (id === 'alpha' ? 'Alpha' : ((raw.equipes || {})[id] || {}).equipe || id) + ' : clé de l’équipe absente sur ce PC (active-la dans Admin › Équipes FIRE)' };
    cles[id] = await wrapKeyWith(code, k);
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const entry = { id: 'cd_' + crypto.randomBytes(5).toString('hex'), team, role, scrypt: { salt, hash: (await scrypt(norm(code), salt)).toString('hex') }, cles, at: Date.now() };
  try { await codesWrite((p) => ({ codes: p.codes.concat([entry]), revoked: p.revoked }), 'Codes : nouveau code'); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  writeSecret('codesmine.bin', { ...(readSecret('codesmine.bin') || {}), [entry.id]: { code, label: str(label, 40) } });
  return { ok: true, id: entry.id, code };
}
async function codeRevoke(key, on) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  key = String(key || '');
  if (!/^(cd_[0-9a-f]{10}|b:[\w-]*:\w+|b:multi)$/.test(key)) return { ok: false, error: 'code inconnu' };
  try { await codesWrite((p) => ({ codes: p.codes, revoked: on ? [...new Set(p.revoked.concat([key]))] : p.revoked.filter((x) => x !== key) }), on ? 'Codes : code retiré' : 'Codes : code rétabli'); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  return codesList();
}
async function codesList() {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  await codesGet(true);
  const raw = getRaw() || {}, C = codesNow(), mine = readSecret('codesmine.bin') || {};
  const teamName = (id) => (id === 'alpha' ? raw.equipe || 'Alpha' : id === '*' ? 'Alpha + autres équipes' : ((raw.equipes || {})[id] || {}).equipe || id);
  const out = [];
  const bi = (id, t) => { const tid = id === 'alpha' ? '' : id;
    for (const [role, f] of [['equipe', 'code_scrypt'], ['coach', 'coach_scrypt'], ['chef', 'chef_scrypt'], ['remplacant', 'remplacant_scrypt']]) if (t && t[f]) out.push({ key: 'b:' + tid + ':' + role, team: id, teamName: teamName(id), role, builtin: true, revoked: C.revoked.includes('b:' + tid + ':' + role) }); };
  bi('alpha', raw);
  for (const [id, t] of Object.entries(raw.equipes || {})) bi(id, t);
  if (raw.coach_multi) out.push({ key: 'b:multi', team: '*', teamName: teamName('*'), role: 'multi', builtin: true, revoked: C.revoked.includes('b:multi') });
  for (const e of C.codes) out.push({ key: e.id, team: e.team, teamName: teamName(e.team), role: e.role, at: e.at, code: (mine[e.id] || {}).code || '', label: (mine[e.id] || {}).label || '', revoked: C.revoked.includes(e.id) });
  return { ok: true, codes: out, teams: [{ id: 'alpha', name: teamName('alpha') }, ...Object.keys(raw.equipes || {}).map((id) => ({ id, name: teamName(id) }))] };
}

function ghHeaders(token) {
  return { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'FIRE-LoL' };
}

async function coachSave(keys) {
  if (!coachState().coach) return { ok: false, error: 'mode coach non activé' };
  const c = readSecret('coach.bin') || {};
  const out = { ok: true, messages: [] };
  if (keys.anthropic) {
    const k = String(keys.anthropic).trim();
    const r = await http('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01' } });
    if (r.ok) { c.anthropic = k; out.messages.push('Clé Claude enregistrée ✓'); } else { out.ok = false; out.messages.push(`Clé Claude refusée (erreur ${r.status}). Vérifie-la sur console.anthropic.com.`); }
  }
  const shareBefore = c.iaShare ? JSON.stringify(chibiOf(c)) : '';
  if (keys.gemini) {
    const k = String(keys.gemini).trim();
    const m = await geminiPick(k).catch((e) => ({ err: String((e && e.message) || e) }));
    if (m && m.model) { c.gemini = k; c.geminiModel = m.model; c.geminiModels = m.models; out.messages.push(`Clé Gemini enregistrée ✓ (${m.model})`); } else { out.ok = false; out.messages.push(`Clé Gemini refusée${m && m.err ? ' : ' + m.err : ''}. Vérifie-la sur aistudio.google.com → Get API key.`); }
  }
  if (keys.mistral) {
    const k = String(keys.mistral).trim();
    const r = await http('https://api.mistral.ai/v1/models', { headers: { Authorization: 'Bearer ' + k } }).catch(() => ({ ok: false, status: 0 }));
    if (r.ok) { c.mistral = k; out.messages.push('Clé Mistral enregistrée ✓'); } else { out.ok = false; out.messages.push(`Clé Mistral refusée (erreur ${r.status}). Vérifie-la sur console.mistral.ai → API Keys.`); }
  }
  if (['claude', 'mistral', 'gemini'].includes(keys.ia)) c.ia = keys.ia;
  if (keys.gemini && c.gemini === String(keys.gemini).trim() && keys.ia !== 'claude') c.ia = 'gemini'; // nouvelle clé gratuite : elle passe en premier
  const wantShare = typeof keys.iaShare === 'boolean' ? keys.iaShare : !!c.iaShare;
  const shareNow = wantShare ? JSON.stringify(chibiOf(c)) : '';
  if (wantShare !== !!c.iaShare || (wantShare && shareNow !== shareBefore)) {
    const ch = chibiOf(c);
    if (wantShare && !ch) { out.ok = false; out.messages.push('Ajoute d’abord une clé Gemini (gratuite) ou Mistral pour faire parler le chibi.'); }
    else {
      try {
        const v = wantShare ? { p: ch.p, k: ch.k, m: ch.m || '', ms: ch.ms || [], at: Date.now() } : { k: '', at: Date.now() };
        await teamWrite(IA_FILE, () => v, wantShare ? 'IA du chibi activée' : 'IA du chibi coupée');
        c.iaShare = wantShare; iaShared = { ...v, at: Date.now() };
        out.messages.push(wantShare ? `Le chibi parle à toute l’équipe (${IA_P[ch.p].name}) ✓` : 'L’IA du chibi est coupée pour l’équipe.');
      } catch (e) { out.ok = false; out.messages.push('Partage de l’IA impossible : ' + ((e && e.message) || e)); }
    }
  }
  if (keys.github) {
    const t = String(keys.github).trim();
    const r = await http('https://api.github.com/repos/' + REPO, { headers: ghHeaders(t) });
    let push = false;
    if (r.ok) { const j = await r.json(); push = !!(j.permissions && j.permissions.push); }
    // Les jetons « fine-grained » ne renvoient pas toujours « permissions » : on teste alors la lecture du dossier.
    if (r.ok && !push) push = true;
    if (r.ok && push) { c.github = t; out.messages.push('Jeton GitHub enregistré ✓'); } else { out.ok = false; out.messages.push(`Jeton GitHub refusé (erreur ${r.status}). Il doit donner accès en écriture (Contents) au dépôt ${REPO}.`); }
  }
  if (keys.equipe) {
    const dr = getConfig().data_repo;
    const t = String(keys.equipe).trim();
    if (!dr) { out.ok = false; out.messages.push("Aucun dépôt de données n'est configuré (data_repo)."); }
    else if (!c.github) { out.ok = false; out.messages.push("Enregistre d'abord ton jeton GitHub (il sert à publier le jeton d'équipe)."); }
    else {
      const r = await http('https://api.github.com/repos/' + dr, { headers: ghHeaders(t) });
      if (!r.ok) { out.ok = false; out.messages.push(`Jeton d'équipe refusé (erreur ${r.status}) : il doit donner accès en écriture (Contents) au dépôt ${dr}.`); }
      else {
        try {
          const cur = await ghGet(c.github, 'coach/acces.json');
          const w = await ghPut(c.github, 'coach/acces.json', seal({ token: t }, 'acces'), cur && cur.sha, "Accès d'écriture des joueurs aux tierlists");
          if (!w.ok) throw new Error('conflit, réessaie');
          teamTok = t;
          writeSecret('acces.bin', { token: t });
          out.messages.push("Jeton d'équipe publié ✓ Les joueurs peuvent maintenant modifier leur tierlist.");
          const sy = await tokenSync(true).catch(() => null);
          if (sy && sy.ok && sy.teams.length) out.messages.push(`Jeton aussi envoyé à : ${sy.teams.join(', ')} ✓`);
        } catch (e) { out.ok = false; out.messages.push("Publication du jeton d'équipe impossible : " + ((e && e.message) || e)); }
      }
    }
  }
  writeSecret('coach.bin', c);
  return { ...out, ...coachState() };
}

// ---------- Génération d'une fiche avec Claude ----------

const SYSTEM = `Tu es l'assistant du coach de FIRE, une équipe amateur de League of Legends (classé Solo/Duo, serveur EUW).
Le coach te donne un sujet ou une consigne. Fais d'abord une recherche web (guides récents, vidéos YouTube de coachs reconnus, patch en cours si c'est utile), puis rédige une fiche claire en français pour les joueurs : simple, concrète, compréhensible par tous, tutoiement, ton direct et encourageant. Reformule avec tes propres mots, sans longues citations. Vocabulaire : garde les mots de LoL que tous les joueurs utilisent (back, wave, lane, push, freeze, bounce, crash, drake, soul, Herald, scuttle, ward, pink, dive, gank, roam, fight, item, ult, cooldown), jamais leur traduction (rentrer, vague, voie, pousser, dragon, balise, plongée…).

Réponds UNIQUEMENT par un objet JSON valide, sans texte avant ni après et sans bloc de code, au format :
{
  "titre": "titre court",
  "accroche": "1 ou 2 phrases qui disent ce que le joueur va apprendre",
  "sections": [
    { "titre": "titre de la section", "texte": "40 à 150 mots. Paragraphes séparés par une ligne vide, listes avec des lignes qui commencent par « - », mots importants en **gras**.", "schema": { "svg": "<svg ...>...</svg>", "legende": "ce que montre le schéma" } }
  ],
  "a_retenir": ["3 à 5 points très courts"],
  "exercice": "un exercice concret à faire dans sa prochaine game",
  "videos": [{ "titre": "titre de la vidéo", "url": "https://...", "auteur": "chaîne" }],
  "sources": [{ "titre": "titre", "url": "https://..." }]
}

Règles :
- 2 à 6 sections. "schema" est facultatif (mets null sans schéma) : 1 à 4 schémas en tout, seulement quand ça aide à voir (positions, waves de sbires, trajets, zones, timings).
- Schémas : SVG autonome avec xmlns='http://www.w3.org/2000/svg' et viewBox='0 0 800 450', attributs entre apostrophes simples, fond rectangle '#14110f', police 'Segoe UI', textes d'au moins 16 px. Couleurs : alliés '#4aa3ff', ennemis '#ff5e3a', texte '#f5ede6', éléments secondaires '#a8988c', zone de danger en rouge transparent, bon placement en vert '#4cc38a'. Sbires = petits cercles, tours = carrés, champions = cercles plus grands avec une initiale, flèches avec un marker. Annotations courtes. Le schéma doit être juste sur le fond (ex. un freeze se fait près de sa propre tour).
- Interdit dans les SVG : <script>, <image>, <foreignObject>, <a>, attributs on*, liens ou ressources externes.
- "videos" (0 à 3) et "sources" (1 à 5) : uniquement des URL vues dans ta recherche, jamais inventées.`;

function pickJson(text) {
  const t = text.replace(/```(?:json)?/g, '');
  const first = t.indexOf('{');
  let last = t.lastIndexOf('}');
  while (first >= 0 && last > first) {
    try { return JSON.parse(t.slice(first, last + 1)); } catch (e) { last = t.lastIndexOf('}', last - 1); }
  }
  throw new Error("la réponse de Claude n'était pas une fiche lisible, réessaie");
}

const isUrl = (u) => typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) && u.length < 600;
const str = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');

function cleanSvg(svg) {
  let s = str(svg, 80000);
  if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s)) return null;
  // Défense en plus : le SVG est affiché dans une balise <img>, qui n'exécute aucun script et ne charge rien.
  s = s.replace(/<(script|foreignObject|image|a|iframe)[\s\S]*?<\/\1\s*>/gi, '').replace(/<(script|foreignObject|image|a|iframe)\b[^>]*\/?>/gi, '');
  s = s.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, '');
  if (!/xmlns=/.test(s)) s = s.replace(/^<svg/i, "<svg xmlns='http://www.w3.org/2000/svg'");
  return s;
}

function cleanFiche(f, meta) {
  const sections = (Array.isArray(f.sections) ? f.sections : []).slice(0, 8).map((x) => {
    const svg = x && x.schema && cleanSvg(x.schema.svg);
    return { titre: str(x && x.titre, 140), texte: str(x && x.texte, 4000), schema: svg ? { svg, legende: str(x.schema.legende, 300) } : null };
  }).filter((x) => x.titre || x.texte);
  if (!sections.length) throw new Error('la fiche reçue était vide, réessaie');
  const links = (arr, n) => (Array.isArray(arr) ? arr : []).filter((x) => x && isUrl(x.url)).slice(0, n)
    .map((x) => ({ titre: str(x.titre, 200) || x.url, url: x.url, auteur: str(x.auteur, 80) }));
  return {
    type: 'fiche', titre: str(f.titre, 140) || meta.sujet.slice(0, 80), accroche: str(f.accroche, 600), sections,
    a_retenir: (Array.isArray(f.a_retenir) ? f.a_retenir : []).map((x) => str(x, 240)).filter(Boolean).slice(0, 6),
    exercice: str(f.exercice, 800), videos: links(f.videos, 3), sources: links(f.sources, 6),
    sujet: str(meta.sujet, 2000), cible: str(meta.cible, 40) || 'Toute l\'équipe'
  };
}

async function claude(key, body) {
  const r = await http('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }, 300000);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j.error && j.error.message) || '';
    if (r.status === 401) throw new Error('clé Claude refusée : vérifie-la dans les réglages coach');
    if (r.status === 402 || /credit|billing/i.test(msg)) throw new Error("plus de crédit sur le compte de l'API Claude (console.anthropic.com → Billing)");
    if (r.status === 429) throw new Error('trop de demandes en même temps, réessaie dans une minute');
    if (r.status === 529 || r.status >= 500) throw new Error("l'API Claude est surchargée, réessaie dans quelques minutes");
    throw new Error(`erreur de l'API Claude (${r.status}) ${msg}`.trim());
  }
  return j;
}

// ---------- IA gratuites : Gemini (Google AI Studio) et Mistral, pour les fiches et le chibi qui parle ----------
// Les deux parlent le format « chat completions » : un seul appel pour les deux.
const IA_P = {
  gemini: { name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', fiche: (c) => c.geminiModel || 'gemini-flash-latest', chat: (c) => c.geminiModel || 'gemini-flash-latest', json: false, site: 'aistudio.google.com' },
  mistral: { name: 'Mistral', url: 'https://api.mistral.ai/v1/chat/completions', fiche: () => 'mistral-large-latest', chat: () => 'mistral-small-latest', json: true, site: 'console.mistral.ai' },
};
const IA_FILE = 'ia.json';
let iaShared = null, iaLast = 0;
// L'IA des fiches : celle choisie si sa clé est là, sinon la première disponible (gratuites d'abord).
function iaFiche(c) { if (c.ia && (c.ia === 'claude' ? c.anthropic : c[c.ia])) return c.ia; return c.gemini ? 'gemini' : c.mistral ? 'mistral' : c.anthropic ? 'claude' : ''; }
// L'IA du chibi : Gemini ou Mistral (jamais Claude, payant).
function chibiOf(c) { const p = c.ia === 'mistral' && c.mistral ? 'mistral' : c.ia === 'gemini' && c.gemini ? 'gemini' : c.gemini ? 'gemini' : c.mistral ? 'mistral' : ''; return p ? { p, k: c[p], m: p === 'gemini' ? (c.geminiModel || '') : '', ms: p === 'gemini' ? (c.geminiModels || []) : [] } : null; }
// Gemini : on choisit tout seul le meilleur modèle « Flash » de l'offre gratuite parmi ceux que la clé peut utiliser.
async function geminiPick(key) {
  const r = await http('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } }, 20000);
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(`erreur ${r.status}${j && j.error && j.error.message ? ' : ' + String(j.error.message).slice(0, 100) : ''}`); }
  const j = await r.json().catch(() => ({}));
  const ids = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name || '').replace(/^models\//, ''));
  const ver = (id) => { const m = id.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
  const stable = ids.filter((id) => /^gemini-[\d.]+-flash$/.test(id)).sort((a, b) => ver(b) - ver(a));
  const model = stable[0] || (ids.includes('gemini-flash-latest') ? 'gemini-flash-latest' : ids.filter((id) => /flash/.test(id) && !/lite|image|tts|live|audio|embed|exp|thinking/.test(id)).sort((a, b) => ver(b) - ver(a))[0]);
  if (!model) throw new Error('aucun modèle Gemini Flash disponible avec cette clé');
  // Modèles de secours (chaque modèle a son propre quota gratuit) : les autres Flash, l'alias « latest », puis les Flash-Lite.
  const lite = ids.filter((id) => /^gemini-[\d.]+-flash-lite$/.test(id)).sort((a, b) => ver(b) - ver(a));
  const models = [...new Set([model, ...stable, ...(ids.includes('gemini-flash-latest') ? ['gemini-flash-latest'] : []), ...lite, ...(ids.includes('gemini-flash-lite-latest') ? ['gemini-flash-lite-latest'] : [])])].slice(0, 5);
  return { model, models };
}
const iaSleep = (ms) => new Promise((r) => setTimeout(r, ms));
let gemFallback = { key: '', list: null };
// Les modèles Gemini à essayer, dans l'ordre. Pour une clé enregistrée avant la 2.0.61, on retrouve la liste une fois.
async function gemModels(key, first, list) {
  let L = Array.isArray(list) && list.length ? list.slice() : null;
  if (!L) {
    if (gemFallback.key !== key) { gemFallback = { key, list: null }; try { gemFallback.list = (await geminiPick(key)).models; } catch (e) { gemFallback.list = []; } }
    L = gemFallback.list || [];
  }
  return [...new Set([first, ...L, 'gemini-flash-latest'].filter(Boolean))].slice(0, 5);
}
async function iaCall(p, key, body, ms, models) {
  const P = IA_P[p];
  if (!P.json) delete body.response_format;
  // Gemini « réfléchit » avant de répondre : pour le chibi on lui demande de réfléchir peu (réponse bien plus rapide).
  let effort = p === 'gemini' && body.effort ? body.effort : null;
  delete body.effort;
  const t0 = Date.now(), budget = (ms || 120000) * 1.6;
  const list = p === 'gemini' ? await gemModels(key, body.model, models) : [body.model];
  let last = null;
  for (const model of list) {
    for (let essai = 0; essai < 2; essai++) {
      if (Date.now() - t0 > budget) break;
      const wait = 1100 - (Date.now() - iaLast); // offres gratuites : on espace les demandes
      if (wait > 0) await iaSleep(wait);
      iaLast = Date.now();
      let r;
      try {
        r = await http(P.url, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ ...body, model, ...(effort ? { reasoning_effort: effort } : {}) }) }, ms || 120000);
      } catch (e) { last = { status: 0, msg: String((e && e.message) || e) }; break; } // trop long ou coupé : modèle suivant
      let j = await r.json().catch(() => ({}));
      if (Array.isArray(j)) j = j[0] || {};
      if (r.ok) {
        const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        const txt = Array.isArray(t) ? t.map((x) => x.text || '').join('') : String(t || '');
        if (txt.trim()) return txt;
        last = { status: 200, msg: 'réponse vide' }; break; // réponse vide : modèle suivant
      }
      const msg = String((j && (j.message || (j.error && j.error.message))) || '').replace(/\s+/g, ' ').slice(0, 140);
      last = { status: r.status, msg };
      if (r.status === 401 || (r.status === 400 && /api key/i.test(msg)) || r.status === 403) throw new Error(`clé ${P.name} refusée : vérifie-la dans les réglages coach (${P.site})`);
      if (r.status === 402) throw new Error(`${P.name} demande maintenant un abonnement ou le paiement à l'usage pour son API : choisis Gemini (gratuit) dans les réglages coach`);
      if (r.status === 400 && effort && /reason|thinking/i.test(msg)) { effort = null; essai--; continue; } // ce modèle ne connaît pas le réglage : sans
      if (r.status === 404 || r.status === 429) break; // modèle absent ou quota de ce modèle atteint : on passe au suivant
      if (r.status >= 500) { if (essai === 0) { await iaSleep(1500); continue; } break; } // surchargé : on réessaie une fois, puis modèle suivant
      throw new Error(`erreur de ${P.name} (${r.status}) ${msg}`.trim());
    }
  }
  const st = last ? last.status : 0, detail = last && last.msg ? ` (${st} : ${last.msg})` : st ? ` (${st})` : '';
  if (st === 429) throw new Error(`limite gratuite de ${P.name} atteinte pour le moment : réessaie dans une minute (ou demain si c'est la limite du jour)${detail}`);
  if (st >= 500) throw new Error(`${P.name} est surchargé en ce moment, même après plusieurs essais : réessaie dans quelques minutes${detail}`);
  if (st === 0) throw new Error(`${P.name} ne répond pas (trop lent ou connexion coupée), même avec ses autres modèles : réessaie dans un moment${detail}`);
  throw new Error(`${P.name} n'a pas pu répondre${detail}`);
}
// L'IA utilisée par le chibi : celle du coach sur son PC, sinon celle qu'il a partagée avec l'équipe (chiffrée avec le code d'équipe).
async function iaKey() {
  const c = readSecret('coach.bin') || {};
  if (coachState().coach) { const ch = chibiOf(c); if (ch) return ch; }
  if (!(iaShared && Date.now() - iaShared.at < 10 * 60000)) {
    try { const d = await teamRead(IA_FILE); iaShared = { p: d && IA_P[d.p] ? d.p : 'mistral', k: (d && typeof d.k === 'string' && d.k) || '', m: (d && d.m) || '', ms: Array.isArray(d && d.ms) ? d.ms.map(String).slice(0, 5) : [], at: Date.now() }; } catch (e) { iaShared = { k: '', at: Date.now() - 9 * 60000 }; }
  }
  return iaShared.k ? { p: iaShared.p || 'mistral', k: iaShared.k, m: iaShared.m || '', ms: iaShared.ms || [] } : null;
}
async function aiState() { const k = await iaKey().catch(() => null); return { ok: true, on: !!k, ia: k ? IA_P[k.p].name : '' }; }
const CHIBI_SYS = `Tu es le compagnon chibi de Team Manager eSport, une app pour une équipe amateur de League of Legends (serveur EUW).
Tu parles en français, avec un ton chaleureux, motivant et un peu taquin, comme un coéquipier. Réponses courtes : 2 à 6 phrases, ou une petite liste.
Tu aides sur League of Legends (macro, micro, wave, vision, objectifs, draft, mental, champions, routines d'entraînement) et sur l'utilisation de l'app.
Si une rubrique de l'app répond au besoin, termine par une ligne [[ouvrir:ID]] avec l'ID exact de la rubrique (une seule), pris dans la liste fournie.
Ne prétends jamais connaître les stats exactes du joueur ou des infos que tu n'as pas : dis-le simplement. Pas de propos blessants, pas de triche, pas de scripts ni de logiciels interdits par Riot.
N'invente pas de patchs ou de chiffres précis récents : reste sur des principes solides. Formatage autorisé : **gras** et listes « - ».`;
// Réponse en direct (le texte arrive mot à mot) : le chibi commence à répondre en moins d'une seconde.
async function iaStream(p, key, list, body, onDelta) {
  const P = IA_P[p];
  let last = null;
  for (const model of list) {
    let effort = p === 'gemini' ? 'none' : null;
    for (let essai = 0; essai < 3; essai++) {
      let r;
      try {
        r = await http(P.url, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify({ ...body, model, stream: true, ...(effort ? { reasoning_effort: effort } : {}) }) }, 12000);
      } catch (e) { last = { status: 0, msg: String((e && e.message) || e) }; break; }
      if (!r.ok) {
        let j = await r.json().catch(() => ({})); if (Array.isArray(j)) j = j[0] || {};
        const msg = String((j && (j.message || (j.error && j.error.message))) || '').replace(/\s+/g, ' ').slice(0, 140);
        last = { status: r.status, msg };
        if (r.status === 401 || r.status === 403 || (r.status === 400 && /api key/i.test(msg))) throw new Error(`clé ${P.name} refusée : vérifie-la dans les réglages coach (${P.site})`);
        if (r.status === 400 && effort && /reason|thinking|effort/i.test(msg)) { effort = effort === 'none' ? 'low' : null; continue; } // réglage inconnu de ce modèle
        if (r.status >= 500 && essai === 0) { await iaSleep(600); continue; }
        break; // 404, 429, 400, 5xx : modèle suivant
      }
      let txt = '', buf = '';
      const rd = r.body.getReader(), dec = new TextDecoder();
      try {
        for (;;) {
          let to; const nxt = await Promise.race([rd.read(), new Promise((res) => { to = setTimeout(() => res({ stale: true }), 15000); })]); clearTimeout(to);
          if (nxt.stale) { try { rd.cancel(); } catch (e) { /* */ } break; }
          if (nxt.done) break;
          buf += dec.decode(nxt.value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            const d = line.slice(5).trim(); if (!d || d === '[DONE]') continue;
            try {
              let j = JSON.parse(d); if (Array.isArray(j)) j = j[0] || {};
              const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
              const t = Array.isArray(c) ? c.map((x) => (x && x.text) || '').join('') : String(c || '');
              if (t) { txt += t; try { onDelta(txt); } catch (e) { /* */ } }
            } catch (e) { /* morceau illisible */ }
          }
        }
      } catch (e) { last = { status: 0, msg: String((e && e.message) || e) }; }
      if (txt.trim()) return txt;
      if (!last || last.status !== 0) last = { status: 200, msg: 'réponse vide' };
      break;
    }
  }
  const err = new Error('stream'); err.last = last; throw err;
}
async function aiChat(req, onDelta) {
  const key = await iaKey().catch(() => null);
  if (!key) return { ok: false, error: 'off' };
  const ctx = req && typeof req.ctx === 'object' ? req.ctx : {};
  const hist = (Array.isArray(req && req.messages) ? req.messages : []).slice(-12)
    .map((m) => ({ role: m && m.role === 'assistant' ? 'assistant' : 'user', content: str(m && m.content, 2000) })).filter((m) => m.content);
  if (!hist.length || hist[hist.length - 1].role !== 'user') return { ok: false, error: 'message vide' };
  const info = [ctx.moi ? 'Joueur : ' + str(ctx.moi, 60) : '', ctx.poste ? 'Poste : ' + str(ctx.poste, 30) : '', ctx.pool ? 'Champions : ' + str(ctx.pool, 160) : '',
    ctx.equipe ? 'Équipe : ' + str(ctx.equipe, 40) : '', ctx.page ? 'Page ouverte : ' + str(ctx.page, 40) : '', ctx.seance ? 'Objectif de la séance du jour : ' + str(ctx.seance, 200) : '',
    ctx.pages ? 'Rubriques de l’app (ID = nom) : ' + str(ctx.pages, 1500) : ''].filter(Boolean).join('\n');
  // Langue de l'app du joueur : le chibi répond dans cette langue (français par défaut).
  const langue = ctx.lang === 'en' ? '\n\nIMPORTANT : le joueur utilise l’app en anglais. Réponds en anglais.' : '';
  const messages = [{ role: 'system', content: CHIBI_SYS + langue + (info ? '\n\nContexte :\n' + info : '') }, ...hist.slice(-8)];
  // Le plus rapide d'abord : Gemini Flash-Lite sans « réflexion », puis les autres modèles de la clé.
  const ms = Array.isArray(key.ms) ? key.ms : [];
  const list = key.p === 'gemini'
    ? [...new Set([...ms.filter((m) => /flash-lite/.test(m)), 'gemini-flash-lite-latest', key.m || 'gemini-flash-latest', ...ms, 'gemini-flash-latest'])].slice(0, 5)
    : [IA_P[key.p].chat({})];
  if (typeof onDelta === 'function') {
    try { return { ok: true, text: str(await iaStream(key.p, key.k, list, { max_tokens: 900, temperature: 0.6, messages }, onDelta), 4000) }; }
    catch (e) { if (!e || !e.last) return { ok: false, error: String((e && e.message) || e) }; } // sinon : réponse d'un bloc, avec les messages d'erreur détaillés
  }
  try {
    const text = await iaCall(key.p, key.k, { model: list[0], max_tokens: 900, temperature: 0.6, effort: key.p === 'gemini' ? 'low' : null, messages }, 30000, list);
    return { ok: true, text: str(text, 4000) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// L'IA aide le coach : un plan de séance, des exercices, ou un long texte résumé en 3 points.
const AI_ASK = {
  plan: (x) => `Prépare une séance d'entraînement d'environ 2 h pour une équipe amateur de League of Legends (5 joueurs + remplaçants), sur ce thème : « ${x.sujet} ».${x.poste ? ' Focus sur le poste : ' + x.poste + '.' : ''}
Réponds UNIQUEMENT avec un objet JSON : {"objectif": "une phrase claire et mesurable", "deroule": "le déroulé heure par heure, une ligne par étape", "texte": "le message du coach à l'équipe : pourquoi ce thème, ce qu'on attend de chacun (5 à 10 lignes, listes « - » permises)", "exos": ["4 à 6 exercices concrets, courts, vérifiables (fait / pas fait)"]}`,
  exos: (x) => `Propose 5 exercices concrets et courts pour une équipe amateur de League of Legends sur ce thème : « ${x.sujet} ».${x.poste ? ' Poste visé : ' + x.poste + '.' : ''} Chaque exercice doit pouvoir être coché « fait / pas fait » à la fin de la séance, en une phrase (140 caractères au plus).
Réponds UNIQUEMENT avec un objet JSON : {"exos": ["...", "..."]}`,
  resume: (x) => `Résume ce message de coach en 3 points clés, courts et concrets, pour des joueurs de League of Legends. Garde le ton du coach.
--- MESSAGE ---
${x.texte}
--- FIN ---
Réponds UNIQUEMENT avec un objet JSON : {"points": ["...", "...", "..."]}`,
};
async function aiAsk(req) {
  if (!isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const kind = req && AI_ASK[req.kind] ? req.kind : null;
  if (!kind) return { ok: false, error: 'demande inconnue' };
  const x = { sujet: str(req.sujet, 300), poste: str(req.poste, 30), texte: str(req.texte, 6000) };
  if (kind === 'resume' ? x.texte.length < 40 : !x.sujet) return { ok: false, error: kind === 'resume' ? 'le texte est trop court pour être résumé' : 'écris d’abord un thème' };
  const key = await iaKey().catch(() => null);
  if (!key) return { ok: false, error: 'off' };
  try {
    const text = await iaCall(key.p, key.k, { model: key.p === 'gemini' ? (key.m || 'gemini-flash-latest') : IA_P[key.p].chat({}), max_tokens: 3000, temperature: 0.5, effort: key.p === 'gemini' ? 'low' : null, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: 'Tu es l’assistant d’un coach de League of Legends (équipe amateur, EUW). Tu écris en français, simplement et concrètement. Pas de chiffres de patch inventés.' }, { role: 'user', content: AI_ASK[kind](x) }] }, 45000, key.ms);
    const j = pickJson(text) || {};
    const list = (a, n, m) => (Array.isArray(a) ? a : []).map((t) => str(t, m)).filter(Boolean).slice(0, n);
    if (kind === 'plan') return { ok: true, plan: { objectif: str(j.objectif, 200), deroule: str(j.deroule, 800), texte: str(j.texte, 6000), exos: list(j.exos, 8, 160) } };
    if (kind === 'exos') return { ok: true, exos: list(j.exos, 8, 160) };
    return { ok: true, points: list(j.points, 5, 300) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function generateFree(p, c, req, sujet, cible, ask) {
  const messages = [{ role: 'system', content: SYSTEM + `\n\nIMPORTANT : tu n'as PAS accès à internet. N'invente aucun lien : laisse « videos » et « sources » vides sauf pour des pages que tu connais avec certitude (par exemple la page wiki officielle d'un champion). Réponds uniquement par l'objet JSON demandé.` },
    { role: 'user', content: ask }];
  if (req.precedent && req.modif) {
    const prev = { ...req.precedent }; delete prev.sujet; delete prev.cible; delete prev.type;
    messages.push({ role: 'assistant', content: JSON.stringify(prev) });
    messages.push({ role: 'user', content: `Modifie cette fiche selon la demande du coach : ${str(req.modif, 1500)}\nRenvoie la fiche complète, au même format JSON.` });
  }
  const text = await iaCall(p, c[p], { model: IA_P[p].fiche(c), max_tokens: 12000, temperature: 0.4, response_format: { type: 'json_object' }, messages }, 300000, p === 'gemini' ? c.geminiModels : null);
  return { ok: true, fiche: cleanFiche(pickJson(text), { sujet, cible }), recherches: 0, ia: p };
}
async function generate(req) {
  let c = readSecret('coach.bin') || {};
  if (!ficheWriter()) return { ok: false, error: 'réservé au coach et au capitaine' };
  let prov = iaFiche(c);
  // Le capitaine (ou un coach sans clé) utilise l'IA que le coach a partagée avec l'équipe.
  if (!prov) { const k = await iaKey().catch(() => null); if (k) { c = { [k.p]: k.k, ia: k.p, geminiModel: k.m, geminiModels: k.ms }; prov = k.p; } }
  if (!prov) return { ok: false, error: "ajoute d'abord une clé d'IA (Gemini gratuite, Mistral ou Claude) dans les réglages coach" };
  const sujet = str(req.sujet, 2000);
  if (!sujet) return { ok: false, error: 'écris un sujet' };
  const cible = str(req.cible, 40) || "Toute l'équipe";
  const roster = (getConfig().joueurs || []).filter((p) => p.pseudo).map((p) => `${p.role} : ${p.pseudo}${p.pool ? ' (pool imposé : ' + p.pool + ')' : ''}`).join('\n');
  const ask = `Sujet ou consigne du coach :\n${sujet}\n\nFiche destinée à : ${cible}\n\nJoueurs de l'équipe et champions imposés (pour choisir des exemples qui leur parlent) :\n${roster || '—'}`;
  const messages = [{ role: 'user', content: ask }];
  if (req.precedent && req.modif) {
    const prev = { ...req.precedent };
    delete prev.sujet; delete prev.cible; delete prev.type;
    messages.push({ role: 'assistant', content: JSON.stringify(prev) });
    messages.push({ role: 'user', content: `Modifie cette fiche selon la demande du coach : ${str(req.modif, 1500)}\nRenvoie la fiche complète, au même format JSON.` });
  }
  if (prov !== 'claude') { try { return await generateFree(prov, c, req, sujet, cible, ask); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } }
  try {
    let text = '';
    let searches = 0;
    for (let turn = 0; turn < 5; turn++) {
      const j = await claude(c.anthropic, {
        model: MODEL, max_tokens: 16000, system: SYSTEM, messages,
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: req.modif ? 3 : 6 }]
      });
      for (const b of j.content || []) {
        if (b.type === 'text') text += b.text;
        if (b.type === 'server_tool_use') searches++;
      }
      if (j.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: j.content }); continue; }
      if (j.stop_reason === 'max_tokens') throw new Error('la fiche était trop longue, demande un sujet plus précis');
      break;
    }
    const fiche = cleanFiche(pickJson(text), { sujet, cible });
    return { ok: true, fiche, recherches: searches };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ---------- Publication et lecture des fiches (dépôt GitHub, dossier coach/) ----------

const apiOf = (repo) => 'https://api.github.com/repos/' + (repo || REPO) + '/contents/';
async function ghGet(token, p, repo) {
  p = nsPath(p);
  const r = await http(apiOf(repo) + p + '?ref=main', { headers: ghHeaders(token) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub a refusé la lecture (${r.status})`);
  const j = await r.json();
  return { sha: j.sha, json: j.content ? JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')) : null };
}
async function ghPut(token, p, obj, sha, message, repo) {
  p = nsPath(p);
  const body = { message, content: Buffer.from(JSON.stringify(obj, null, 1), 'utf8').toString('base64'), branch: 'main' };
  if (sha) body.sha = sha;
  const r = await http(apiOf(repo) + p, { method: 'PUT', headers: { ...ghHeaders(token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'jeton GitHub refusé : vérifie-le dans les réglages coach' : `GitHub a refusé l'envoi (${r.status})`);
  return { ok: true };
}
async function ghDelete(token, p, sha, message, repo) {
  const r = await http(repo ? apiOf(repo) + nsPath(p) : GH_API + p, { method: 'DELETE', headers: { ...ghHeaders(token), 'content-type': 'application/json' }, body: JSON.stringify({ message, sha, branch: 'main' }) });
  if (!r.ok && r.status !== 404) throw new Error(`GitHub a refusé la suppression (${r.status})`);
}

const fichesRepo = () => (getConfig().team_id ? getConfig().data_repo || undefined : undefined);
// Écrire des fiches : le coach, et dans les autres équipes que Team Manager eSport le capitaine aussi (« ça reste un coach »).
const ficheWriter = () => { const st = coachState(); return !!(st.coach || (getConfig().team_id && st.chef)); };
async function ficheTok(c) { if (getConfig().team_id) return (await teamToken().catch(() => null)) || null; return (c && c.github) || null; }
async function updateIndex(token, change) {
  for (let i = 0; i < 3; i++) {
    const cur = await ghGet(token, 'coach/index.json', fichesRepo());
    const idx = (cur && cur.json) || { v: 1, fiches: [] };
    change(idx);
    const r = await ghPut(token, 'coach/index.json', idx, cur && cur.sha, 'Parole du coach : liste des fiches', fichesRepo());
    if (r.ok) return;
  }
  throw new Error('la liste des fiches a changé pendant l\'envoi, réessaie');
}

async function publish(fiche) {
  const c = readSecret('coach.bin') || {};
  if (!ficheWriter()) return { ok: false, error: 'réservé au coach et au capitaine' };
  const tok = await ficheTok(c);
  if (!tok) return { ok: false, error: getConfig().team_id ? "le jeton d'équipe manque : préviens le créateur" : "ajoute d'abord le jeton GitHub dans les réglages coach" };
  try {
    const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const at = Date.now();
    const box = seal({ ...fiche, at }, id);
    const r = await ghPut(tok, `coach/${id}.json`, box, null, 'Parole du coach : nouvelle fiche', fichesRepo());
    if (!r.ok) throw new Error("GitHub a refusé l'envoi");
    await updateIndex(tok, (idx) => { idx.fiches = (idx.fiches || []).filter((x) => x.id !== id).concat([{ id, at }]); });
    saveCache(id, box);
    return { ok: true, id };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function unpublish(id) {
  const c = readSecret('coach.bin') || {};
  const tok = ficheWriter() ? await ficheTok(c) : null;
  if (!tok) return { ok: false, error: 'réservé au coach et au capitaine (jeton GitHub manquant)' };
  if (!/^[a-z0-9-]{4,40}$/.test(String(id))) return { ok: false, error: 'fiche inconnue' };
  try {
    await updateIndex(tok, (idx) => { idx.fiches = (idx.fiches || []).filter((x) => x.id !== id); });
    const cur = await ghGet(tok, `coach/${id}.json`, fichesRepo());
    if (cur) await ghDelete(tok, `coach/${id}.json`, cur.sha, 'Parole du coach : fiche retirée', fichesRepo());
    removeFile(path.join('fiches', id + '.json'));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function cachePath(id) { const t = getConfig().team_id; return path.join(dir(), 'fiches', (t ? t + '-' : '') + id + '.json'); }
function saveCache(id, box) {
  try { fs.mkdirSync(path.join(dir(), 'fiches'), { recursive: true }); fs.writeFileSync(cachePath(id), JSON.stringify(box)); } catch (e) { /* cache facultatif */ }
}
function loadCache(id) { try { return JSON.parse(fs.readFileSync(cachePath(id), 'utf8')); } catch (e) { return null; } }

async function readPublic(p, repo, token, ref) {
  // API GitHub (toujours à jour), puis copie « raw » si la limite de l'API est atteinte.
  ref = ref || 'main';
  p = nsPath(p);
  try {
    const headers = { Accept: 'application/vnd.github.raw+json', 'User-Agent': 'FIRE-LoL' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await http(apiOf(repo) + p + '?ref=' + ref, { headers });
    if (r.status === 404 && !token) return null;
    if (r.ok) return JSON.parse(await r.text());
    if (r.status === 404) return null;
  } catch (e) { /* on tente la copie raw */ }
  const r = await http('https://raw.githubusercontent.com/' + (repo || REPO) + '/' + ref + '/' + p + '?t=' + Date.now());
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('fiches du coach injoignables (' + r.status + ')');
  return JSON.parse(await r.text());
}

async function list() {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe pour lire les fiches" };
  let idx;
  let offline = false;
  try { idx = await readPublic('coach/index.json', fichesRepo(), getConfig().team_id ? await teamToken().catch(() => null) : undefined); } catch (e) { offline = true; }
  if (offline) {
    // Hors ligne : on affiche les fiches déjà téléchargées.
    let ids = [];
    try { ids = fs.readdirSync(path.join(dir(), 'fiches')).filter((n) => n.endsWith('.json') && n !== 'pools.json').map((n) => n.slice(0, -5)); } catch (e) { /* aucune */ }
    idx = { fiches: ids.map((id) => ({ id })) };
  }
  const out = [];
  for (const it of (idx && idx.fiches) || []) {
    if (!/^[a-z0-9-]{4,40}$/.test(String(it.id))) continue;
    let box = loadCache(it.id);
    if (!box && !offline) {
      try { box = await readPublic(`coach/${it.id}.json`, fichesRepo(), getConfig().team_id ? await teamToken().catch(() => null) : undefined); if (box) saveCache(it.id, box); } catch (e) { /* suivante */ }
    }
    if (!box) continue;
    try { out.push({ id: it.id, ...open(box) }); } catch (e) { /* fiche chiffrée avec un autre code : ignorée */ }
  }
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  return { ok: true, fiches: out, offline };
}

// ---------- Tierlists des champion pools (une par semaine), chiffrées comme les fiches ----------
// Ligne O : OBLIGATOIRE (comptée pour l'objectif). Ligne M : MAÎTRISÉS. Un champion peut être dans les deux.
// Les tierlists vont dans un dépôt de données à part (joueurs.json → data_repo), où les joueurs peuvent écrire
// avec le jeton d'équipe (chiffré avec le code d'équipe). Ce jeton ne donne aucun accès au code de l'application.

const POOLS = 'coach/pools.json';
const cleanIds = (a) => { const seen = new Set(); return (Array.isArray(a) ? a : []).map((x) => String(x).replace(/[^A-Za-z0-9]/g, '').slice(0, 30)).filter((x) => x && !seen.has(x) && seen.add(x)).slice(0, 15); };

function cleanTiers(t, par) {
  t = t || {};
  const legacy = ['S', 'A', 'B', 'C'].flatMap((k) => (Array.isArray(t[k]) ? t[k] : []));
  return { O: cleanIds(Array.isArray(t.O) ? t.O : legacy), M: cleanIds(t.M), T: cleanIds(t.T), par: par || (t.par === 'joueur' ? 'joueur' : 'coach'), maj: Number(t.maj) || Date.now() };
}

function cleanWeek(w) {
  const debut = /^\d{4}-\d{2}-\d{2}$/.test(String(w && w.debut)) ? w.debut : null;
  if (!debut) throw new Error('date de début invalide');
  const joueurs = {};
  for (const [slug, t] of Object.entries((w && w.joueurs) || {})) {
    if (typeof slug !== 'string' || slug.length > 80) continue;
    joueurs[slug] = cleanTiers(t);
  }
  return {
    id: typeof w.id === 'string' && /^[a-z0-9-]{4,40}$/.test(w.id) ? w.id : Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'),
    debut, objectif: Math.max(0, Math.min(200, parseInt(w.objectif, 10) || 0)), note: str(w.note, 600), joueurs, at: Date.now()
  };
}

// Jeton d'écriture de l'équipe : publié chiffré par le coach dans coach/acces.json.
let teamTok = null;
async function teamToken() {
  try {
    const box = await readPublic('coach/acces.json', getConfig().team_id ? getConfig().data_repo : undefined);
    if (box) { const d = open(box); teamTok = d.token || null; if (teamTok) writeSecret('acces.bin', { token: teamTok }); }
    else { teamTok = null; removeFile('acces.bin'); }
  } catch (e) {
    if (!teamTok) { const c = readSecret('acces.bin'); teamTok = (c && c.token) || null; } // hors ligne
  }
  return teamTok;
}

async function pools() {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe pour lire les pools" };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  let box = null, offline = false;
  try {
    if (dr) box = await readPublic('pools.json', dr, tok);
    if (!box) box = await readPublic(POOLS);
    if (box) saveCache('pools', box);
  } catch (e) { offline = true; box = loadCache('pools'); }
  const base = { peutEcrire: !!(dr && tok), depot: dr, offline };
  if (!box) return { ok: true, semaines: [], ...base };
  try {
    const d = open(box);
    return { ok: true, semaines: (d.semaines || []).sort((a, b) => a.debut.localeCompare(b.debut)), bonus: cleanBonus(d.bonus), ...base };
  } catch (e) { return { ok: false, error: 'pools illisibles avec ce code', ...base }; }
}

// Games obligatoires ajoutées (ou retirées) par le coach à un joueur, pour une semaine : { 'lundi YYYY-MM-DD': { slug: n } }.
function cleanBonus(b) {
  const out = {};
  for (const [wk, m] of Object.entries(b || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(wk) || !m || typeof m !== 'object') continue;
    const o = {};
    for (const [slug, n] of Object.entries(m)) { const v = parseInt(n, 10); if (typeof slug === 'string' && slug.length <= 80 && v) o[slug] = Math.max(-200, Math.min(200, v)); }
    if (Object.keys(o).length) out[wk] = o;
  }
  return out;
}

// action : { type: 'save', semaine } ou { type: 'delete', id } (coach), { type: 'joueur', slug, debut, objectif, tiers } (joueur ou coach),
// { type: 'bonus', semaine: 'lundi', slug, delta, base } (coach : games obligatoires en plus ou en moins pour la semaine)
async function savePools(action) {
  const cfg = getConfig();
  const dr = cfg.data_repo || null;
  const isCoach = coachState().coach;
  const c = readSecret('coach.bin') || {};
  const tok = dr ? await teamToken() : null;
  let repo, token, file;
  if (dr && tok) { repo = dr; token = tok; file = 'pools.json'; }
  else if (isCoach && c.github) { repo = REPO; token = c.github; file = POOLS; }
  else return { ok: false, error: dr ? "le coach n'a pas encore activé l'écriture des tierlists pour les joueurs" : 'réservé au coach' };
  if (action.type !== 'joueur' && !isCoach) return { ok: false, error: 'réservé au coach' };
  try {
    for (let i = 0; i < 4; i++) {
      const cur = await ghGet(token, file, repo);
      let semaines = [], bonus = {};
      if (cur && cur.json) { const d0 = open(cur.json); semaines = d0.semaines || []; bonus = cleanBonus(d0.bonus); }
      else if (repo !== REPO) { try { const old = await readPublic(POOLS); if (old) semaines = open(old).semaines || []; } catch (e) { /* rien à reprendre */ } }
      if (action.type === 'bonus') {
        const wk = String(action.semaine || ''), slug = String(action.slug || '').slice(0, 80), delta = parseInt(action.delta, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(wk) || !slug || ![-10, -1, 1, 10].includes(delta)) throw new Error('demande invalide');
        const base = Math.max(0, parseInt(action.base, 10) || 0);
        const m = bonus[wk] || {};
        const v = Math.max(-base, Math.min(200, (m[slug] || 0) + delta));
        if (v) m[slug] = v; else delete m[slug];
        bonus[wk] = m;
        // On ne garde que les 8 dernières semaines.
        Object.keys(bonus).sort().slice(0, -8).forEach((k) => delete bonus[k]);
      } else if (action.type === 'delete') semaines = semaines.filter((w) => w.id !== action.id);
      else if (action.type === 'joueur') {
        const slug = String(action.slug || '').slice(0, 80);
        if (!slug) throw new Error('joueur inconnu');
        let w = semaines.find((x) => x.debut === action.debut);
        // Nouvelle semaine créée par un joueur : elle reprend les tierlists et l'objectif de la semaine d'avant (sinon les autres perdraient la leur).
        if (!w) { const prev = semaines.filter((x) => x.debut < action.debut).sort((a, b) => a.debut.localeCompare(b.debut)).pop();
          w = cleanWeek({ id: action.id, debut: action.debut, objectif: (prev && prev.objectif) || action.objectif || (cfg.objectif && cfg.objectif.games) || 20, note: prev ? prev.note : '', joueurs: prev ? prev.joueurs : {} }); semaines.push(w); }
        w.joueurs = w.joueurs || {};
        w.joueurs[slug] = cleanTiers(action.tiers, isCoach && action.par !== 'joueur' ? 'coach' : 'joueur');
        w.joueurs[slug].maj = Date.now();
      } else {
        const w = cleanWeek(action.semaine || {});
        semaines = semaines.filter((x) => x.id !== w.id && x.debut !== w.debut).concat([w]);
      }
      semaines.sort((a, b) => a.debut.localeCompare(b.debut));
      bonus = cleanBonus(bonus);
      const box = seal({ semaines, bonus }, 'pools');
      const r = await ghPut(token, file, box, cur && cur.sha, action.type === 'bonus' ? 'Pools : games obligatoires ajoutées par le coach' : 'Pools : tierlists de la semaine', repo);
      if (r.ok) { saveCache('pools', box); return { ok: true, semaines, bonus }; }
    }
    throw new Error('les pools ont changé pendant l\'envoi, réessaie');
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ---------- Planning : le coach coche les jours et heures de jeu, chaque joueur répond présent / absent / incertain ----------
// Même stockage que les pools : planning.json dans le dépôt de données (jeton d'équipe), sinon coach/planning.json (jeton du coach).
const PLANNING = 'coach/planning.json';
// Les dispos des coachs et les demandes sont dans un fichier à part : les anciennes versions de Team Manager eSport
// réécrivent planning.json sans connaître ces données (c'est ce qui les avait effacées le 12/11).
const PLANNING_C = 'coach/planning-coachs.json';
const PLANNING_C_DATA = 'planning-coachs.json';
// Avant la 1.10.64, les dispos étaient dans planning.json : on les reprend tant que le fichier des coachs n'existe pas.
function mergePlanning(d, dc) {
  const src = dc || d || {};
  return prunePlanning({ jours: (d && d.jours) || {}, reponses: (d && d.reponses) || {}, coachs: src.coachs || {}, resas: src.resas || {} });
}
const isYmd = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const STATUTS = ['present', 'absent', 'incertain', 'retard'];

// Horaires précis (15h30, 18h45…) : plages en minutes depuis minuit (« a » peut dépasser 24h). Les heures pleines
// touchées restent dans « heures » pour les anciennes versions de Team Manager eSport.
function cleanPlages(p) {
  const out = [];
  for (const x of Array.isArray(p) ? p : []) {
    const de = Math.round(Number(x && x.de)), a = Math.round(Number(x && x.a));
    if (de >= 0 && de < 1440 && a > de && a - de <= 1440) out.push({ de, a });
  }
  return out.sort((x, y) => x.de - y.de).slice(0, 6);
}
function cleanJour(j, plages = true) {
  const pl = plages ? cleanPlages(j && j.plages) : [];
  let heures;
  if (pl.length) { const s = new Set(); for (const { de, a } of pl) for (let hr = Math.floor(de / 60); hr * 60 < a && hr <= 23; hr++) s.add(hr); heures = [...s].sort((a, b) => a - b); }
  else heures = [...new Set((Array.isArray(j && j.heures) ? j.heures : []).map((x) => parseInt(x, 10)).filter((x) => x >= 0 && x <= 23))].sort((a, b) => a - b);
  const type = ['flex', '5c5', 'scrim', 'review', 'autre'].includes(j && j.type) ? j.type : 'flex';
  return { heures, ...(pl.length ? { plages: pl } : {}), type, note: str(j && j.note, 200), maj: Date.now() };
}

// Second panel : chaque coach coche ses dispos (heure par heure), un joueur demande un créneau, le coach valide ou refuse.
// coachs : { 'AAAA-MM-JJ': { slugCoach: { heures, note, maj } } }
// resas  : { 'AAAA-MM-JJ': { slugCoach: { 'heure': { slugJoueur: { statut: attente|ok|refus, note, at } } } } }
const RESA = ['attente', 'ok', 'refus'];
const coachSlugs = () => (Array.isArray(getConfig().coachs) ? getConfig().coachs : []).map((c) => c && c.slug).filter(Boolean);
function prunePlanning(d) {
  const lim = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const jours = {}, reponses = {}, coachs = {}, resas = {};
  for (const [k, v] of Object.entries(d.jours || {})) if (isYmd(k) && k >= lim && v && v.heures && v.heures.length) jours[k] = v;
  for (const [k, v] of Object.entries(d.reponses || {})) if (isYmd(k) && k >= lim && v) reponses[k] = v;
  for (const [k, byCoach] of Object.entries(d.coachs || {})) {
    if (!isYmd(k) || k < lim || !byCoach) continue;
    for (const [c, v] of Object.entries(byCoach)) if (v && v.heures && v.heures.length) (coachs[k] = coachs[k] || {})[c] = v;
  }
  // Une demande ne survit que si le coach propose toujours cette heure.
  for (const [k, byCoach] of Object.entries(d.resas || {})) {
    for (const [c, byHour] of Object.entries(byCoach || {})) {
      const offer = coachs[k] && coachs[k][c];
      for (const [hr, who] of Object.entries(byHour || {})) {
        if (!offer || !offer.heures.includes(Number(hr)) || !who || !Object.keys(who).length) continue;
        ((resas[k] = resas[k] || {})[c] = resas[k][c] || {})[hr] = who;
      }
    }
  }
  return { jours, reponses, coachs, resas };
}

async function planning() {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe pour lire le planning" };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  let box = null, boxC = null, offline = false;
  try {
    if (dr) box = await readPublic('planning.json', dr, tok);
    if (!box) box = await readPublic(PLANNING);
    if (dr) boxC = await readPublic(PLANNING_C_DATA, dr, tok);
    if (!boxC) boxC = await readPublic(PLANNING_C);
    if (box) saveCache('planning', box);
    if (boxC) saveCache('planning-coachs', boxC);
  } catch (e) { offline = true; box = loadCache('planning'); boxC = loadCache('planning-coachs'); }
  const base = { peutEcrire: !!(dr && tok), depot: dr, offline };
  try { return { ok: true, ...mergePlanning(box ? open(box) : {}, boxC ? open(boxC) : null), ...base }; }
  catch (e) { return { ok: false, error: 'planning illisible avec ce code', ...base }; }
}

// action : { type: 'semaine', debut, jours: { 'AAAA-MM-JJ': { heures, type, note } } } (coach : remplace les 7 jours à partir de debut)
//          { type: 'reponse', date, slug, statut, note } (joueur ou coach)
//          { type: 'dispos', coach, debut, jours: { 'AAAA-MM-JJ': { heures, note } } } (coach : ses dispos sur 7 jours)
//          { type: 'demande', date, coach, heure, slug, on, note } (joueur : demande ou retire sa demande d'un créneau)
//          { type: 'decision', date, coach, heure, slug, statut } (coach : ok / refus / attente)
//          { type: 'retrait', date, coach, heure, slug } (coach : supprime la demande d'un joueur qui a oublié de la retirer)
async function savePlanning(action) {
  const dr = getConfig().data_repo || null;
  const isCoach = coachState().coach;
  const c = readSecret('coach.bin') || {};
  const tok = dr ? await teamToken() : null;
  const coachPart = ['dispos', 'demande', 'decision', 'retrait'].includes(action.type);
  let repo, token, file, other;
  if (dr && tok) { repo = dr; token = tok; file = coachPart ? PLANNING_C_DATA : 'planning.json'; other = coachPart ? 'planning.json' : PLANNING_C_DATA; }
  else if (isCoach && c.github) { repo = REPO; token = c.github; file = coachPart ? PLANNING_C : PLANNING; other = coachPart ? PLANNING : PLANNING_C; }
  else return { ok: false, error: dr ? "le coach n'a pas encore activé les réponses des joueurs (jeton d'équipe)" : 'réservé au coach' };
  if (action.type === 'semaine' && !isCoach && !chefOn()) return { ok: false, error: "réservé au coach et au chef d'équipe" };
  if (['dispos', 'decision', 'retrait'].includes(action.type) && !isCoach) return { ok: false, error: 'réservé aux coachs (code coach)' };
  if (['dispos', 'demande', 'decision', 'retrait'].includes(action.type) && !coachSlugs().includes(action.coach)) return { ok: false, error: 'coach inconnu' };
  try {
    for (let i = 0; i < 4; i++) {
      const cur = await ghGet(token, file, repo);
      const oth = await ghGet(token, other, repo).catch(() => null);
      const othD = oth && oth.json ? open(oth.json) : {};
      let d = { jours: {}, reponses: {} };
      if (cur && cur.json) d = open(cur.json);
      else if (coachPart) d = { coachs: othD.coachs || {}, resas: othD.resas || {} }; // 1re écriture : reprise depuis planning.json
      else if (repo !== REPO) { try { const old = await readPublic(PLANNING); if (old) d = open(old); } catch (e) { /* rien à reprendre */ } }
      if (!coachPart) { d.jours = d.jours || {}; d.reponses = d.reponses || {}; Object.assign(d, { coachs: othD.coachs || {}, resas: othD.resas || {} }); }
      else { d.jours = othD.jours || {}; d.reponses = othD.reponses || {}; }
      d.jours = d.jours || {}; d.reponses = d.reponses || {}; d.coachs = d.coachs || {}; d.resas = d.resas || {};
      if (action.type === 'semaine') {
        if (!isYmd(action.debut)) throw new Error('semaine invalide');
        const t0 = new Date(action.debut + 'T12:00:00Z').getTime();
        for (let k = 0; k < 7; k++) {
          const day = new Date(t0 + k * 864e5).toISOString().slice(0, 10);
          const j = action.jours && action.jours[day];
          const cj = j ? cleanJour(j) : null;
          if (cj && cj.heures.length) d.jours[day] = cj; else delete d.jours[day];
        }
      } else if (action.type === 'reponse') {
        const slug = String(action.slug || '').slice(0, 80);
        if (!slug || !isYmd(action.date)) throw new Error('réponse invalide');
        if (!d.jours[action.date]) throw new Error("ce jour n'est plus au planning");
        d.reponses[action.date] = d.reponses[action.date] || {};
        if (STATUTS.includes(action.statut)) d.reponses[action.date][slug] = { statut: action.statut, note: str(action.note, 120), at: Date.now() };
        else delete d.reponses[action.date][slug];
      } else if (action.type === 'dispos') {
        if (!isYmd(action.debut)) throw new Error('semaine invalide');
        const t0 = new Date(action.debut + 'T12:00:00Z').getTime();
        for (let k = 0; k < 7; k++) {
          const day = new Date(t0 + k * 864e5).toISOString().slice(0, 10);
          const j = action.jours && action.jours[day];
          const cj = j ? cleanJour(j, false) : null;
          d.coachs[day] = d.coachs[day] || {};
          if (cj && cj.heures.length) d.coachs[day][action.coach] = { heures: cj.heures, note: cj.note, maj: cj.maj };
          else delete d.coachs[day][action.coach];
        }
      } else if (action.type === 'retrait') {
        // Le coach retire la demande d'un joueur (oubliée, plus d'actualité), même si le créneau n'est plus proposé.
        const slug = String(action.slug || '').slice(0, 80);
        const hr = parseInt(action.heure, 10);
        const slot = (((d.resas[action.date] || {})[action.coach]) || {})[hr];
        if (!slot || !slot[slug]) throw new Error("cette demande n'existe plus");
        delete slot[slug];
      } else if (action.type === 'demande' || action.type === 'decision') {
        const slug = String(action.slug || '').slice(0, 80);
        const hr = parseInt(action.heure, 10);
        if (!slug || !isYmd(action.date) || !(hr >= 0 && hr <= 23)) throw new Error('demande invalide');
        const offer = d.coachs[action.date] && d.coachs[action.date][action.coach];
        if (!offer || !offer.heures.includes(hr)) throw new Error("ce créneau n'est plus proposé par le coach");
        const slot = (((d.resas[action.date] = d.resas[action.date] || {})[action.coach] = d.resas[action.date][action.coach] || {})[hr] = d.resas[action.date][action.coach][hr] || {});
        if (action.type === 'demande') {
          if (!action.on) delete slot[slug];
          else {
            if (!slot[slug] || slot[slug].statut === 'refus') slot[slug] = { statut: 'attente', note: str(action.note, 120), at: Date.now() };
          }
        } else {
          if (!slot[slug] || !RESA.includes(action.statut)) throw new Error("cette demande n'existe plus");
          // Plusieurs joueurs peuvent être acceptés sur le même créneau (coaching à plusieurs) : chaque demande est traitée à part.
          slot[slug] = { statut: action.statut, note: slot[slug].note || '', at: Date.now() };
        }
      } else throw new Error('action inconnue');
      d = prunePlanning(d);
      const box = coachPart ? seal({ coachs: d.coachs, resas: d.resas }, 'planning-coachs') : seal({ jours: d.jours, reponses: d.reponses }, 'planning');
      const msg = { reponse: 'Planning : réponse', semaine: 'Planning : semaine', dispos: 'Planning coachs : dispos', demande: 'Planning coachs : demande', decision: 'Planning coachs : décision', retrait: 'Planning coachs : demande retirée par le coach' }[action.type];
      const r = await ghPut(token, file, box, cur && cur.sha, msg, repo);
      if (r.ok) { saveCache(coachPart ? 'planning-coachs' : 'planning', box); return { ok: true, ...d }; }
    }
    throw new Error("le planning a changé pendant l'envoi, réessaie");
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ---------- Discussion écrite de l'équipe : historique chiffré (300 derniers messages) dans le dépôt de données ----------
const CHAT = 'chat.json';
// to : message privé pour un seul membre (absent = toute l'équipe). Le fichier reste chiffré avec le code d'équipe.
const cleanMsg = (m) => {
  const o = { id: String((m && m.id) || '').replace(/[^\w-]/g, '').slice(0, 40), from: String((m && m.from) || '').slice(0, 80), text: str(m && m.text, 500), at: Math.min(Number(m && m.at) || Date.now(), Date.now() + 60000) };
  if (m && m.to) o.to = String(m.to).slice(0, 80);
  // Salon de la discussion d'équipe (absent = #général).
  if (m && !m.to && /^[a-z0-9-]{2,20}$/.test(String(m.ch || ''))) o.ch = m.ch;
  return o;
};
async function chat() {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe" };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: true, msgs: [], peutEcrire: false };
  const tok = await teamToken();
  let box = null, offline = false;
  try { box = await readPublic(CHAT, dr, tok); if (box) saveCache('chat', box); } catch (e) { offline = true; box = loadCache('chat'); }
  try { return { ok: true, msgs: box ? (open(box).msgs || []) : [], offline, peutEcrire: !!tok }; }
  catch (e) { return { ok: false, error: 'discussion illisible avec ce code' }; }
}
// ---------- Salons de l'équipe (texte et vocal), créés par le coach ou le chef d'équipe ----------
// salons.json dans le dépôt de données, chiffré avec le code d'équipe comme la discussion.
const SALONS = 'salons.json';
const salonId = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
function cleanSalons(d) {
  const one = (x, voice) => {
    const id = salonId(x && (x.id || x.name));
    if (!id || id.length < 2 || ['team', 'equipe', 'general'].includes(id)) return null;
    if (!voice && id === 'idees') return null; // la boîte à idées est toujours là
    const o = { id, name: str(x.name, 30) || id, ico: str(x.ico, 8) || (voice ? '🔊' : '💬'), desc: str(x.desc, 90) };
    if (voice) o.max = Math.max(0, Math.min(25, Math.round(Number(x.max) || 0)));
    // Type de salon : texte, forum, annonces (seul le staff écrit), boîte à idées ; vocal ou conférence.
    const types = voice ? ['vocal', 'conference'] : ['texte', 'forum', 'annonce', 'idees'];
    o.type = types.includes(x.type) ? x.type : types[0];
    // Salon privé : visible seulement par certains rôles ou membres (le staff voit tout).
    if (x.prive) {
      const a = x.acces || {};
      o.prive = true;
      o.acces = { roles: (Array.isArray(a.roles) ? a.roles : []).filter((r) => ['titulaires', 'remplacants', 'coachs'].includes(r)), membres: (Array.isArray(a.membres) ? a.membres : []).map((m) => String(m).slice(0, 80)).slice(0, 40) };
    }
    return o;
  };
  const uniq = (l) => { const seen = new Set(); return l.filter((x) => x && !seen.has(x.id) && seen.add(x.id)); };
  return {
    texte: uniq((Array.isArray(d && d.texte) ? d.texte : []).map((x) => one(x, false))).slice(0, 30),
    voix: uniq((Array.isArray(d && d.voix) ? d.voix : []).map((x) => one(x, true))).slice(0, 20),
  };
}
async function salons() {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe" };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: true, salons: null };
  const tok = await teamToken();
  let box = null, offline = false;
  try { box = await readPublic(SALONS, dr, tok); if (box) saveCache('salons', box); } catch (e) { offline = true; box = loadCache('salons'); }
  try { return { ok: true, salons: box ? cleanSalons(open(box)) : null, offline, gerer: coachState().coach || chefOn() }; }
  catch (e) { return { ok: false, error: 'salons illisibles avec ce code' }; }
}
async function salonsSave(d) {
  if (!coachState().coach && !chefOn()) return { ok: false, error: "réservé au coach et au chef d'équipe" };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  const clean = cleanSalons(d);
  try {
    for (let i = 0; i < 4; i++) {
      const cur = await ghGet(tok, SALONS, dr);
      const box = seal({ ...clean, maj: Date.now() }, 'salons');
      const r = await ghPut(tok, SALONS, box, cur && cur.sha, 'Salons', dr);
      if (r.ok) { saveCache('salons', box); return { ok: true, salons: clean }; }
    }
    throw new Error("les salons ont changé pendant l'enregistrement, réessaie");
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Forums et boîte à idées : un fichier par salon (posts, réponses, votes, statut des idées) ----------
const forumPath = (id) => 'forums/' + salonId(id) + '.json';
const IDEE_ST = ['nouvelle', 'etude', 'acceptee', 'faite', 'refusee'];
const fid = (x) => String(x || '').replace(/[^\w-]/g, '').slice(0, 40);
// Images jointes aux idées et aux commentaires : un fichier chiffré par image (le fil reste léger), 4 au plus par message.
const forumImgPath = (id) => 'forums/img/' + fid(id) + '.json';
const FORUM_IMG_MAX = 900000;
function forumImgsClean(l) {
  let tot = 0;
  return (Array.isArray(l) ? l : []).filter((x) => typeof x === 'string' && /^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(x) && x.length <= FORUM_IMG_MAX && (tot += x.length) <= 2800000).slice(0, 4);
}
async function forumImgsPut(base, l, by) {
  const ids = [];
  for (let i = 0; i < l.length; i++) { const iid = fid(base + '-i' + i); await teamWrite(forumImgPath(iid), () => ({ img: l[i], by, at: Date.now() }), 'Image du forum'); ids.push(iid); }
  return ids;
}
async function forumImg(id) {
  id = fid(id);
  if (!id) return { ok: false, error: 'image inconnue' };
  try { const d = await teamRead(forumImgPath(id)); return d && d.img ? { ok: true, img: d.img } : { ok: false, error: 'image introuvable' }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function forumImgsDel(ids) {
  const dr = getConfig().data_repo || null, tok = dr ? await teamToken().catch(() => null) : null;
  if (!dr || !tok) return;
  for (const iid of ids || []) { try { const cur = await ghGet(tok, forumImgPath(iid), dr); if (cur && cur.sha) await ghDelete(tok, forumImgPath(iid), cur.sha, 'Image du forum supprimée', dr); } catch (e) { /* tant pis : le fichier reste chiffré */ } }
}
async function forumGet(id) {
  id = salonId(id);
  if (!id) return { ok: false, error: 'salon inconnu', posts: [] };
  try { const d = await teamRead(forumPath(id)); return { ok: true, posts: d && Array.isArray(d.posts) ? d.posts : [] }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), posts: [] }; }
}
async function forumOp(id, op) {
  id = salonId(id); op = op || {};
  const by = str(op.by, 80), pid = fid(op.post);
  if (!id) return { ok: false, error: 'salon inconnu' };
  if (!by) return { ok: false, error: 'choisis d’abord qui tu es' };
  const staff = isStaffHere();
  let gone = [];
  try {
    // Les images d'abord : le message ne paraît qu'une fois ses images enregistrées.
    const pics = forumImgsClean(op.images);
    if (Array.isArray(op.images) && op.images.length && !pics.length) throw new Error('image trop lourde ou dans un format non pris en charge');
    const imgs = pics.length && (op.type === 'post' || op.type === 'reply') ? await forumImgsPut(op.type === 'post' ? pid : pid + '-' + fid(op.reply), pics, by) : [];
    const d = await teamWrite(forumPath(id), (cur) => {
      const posts = cur && Array.isArray(cur.posts) ? cur.posts : [];
      const p = posts.find((x) => x.id === pid);
      if (op.type === 'post') {
        const title = str(op.title, 100), text = str(op.text, 2000);
        if (!title) throw new Error('donne un titre');
        if (!pid) throw new Error('post sans identifiant');
        if (!p) posts.unshift({ id: pid, title, text, by, at: Date.now(), last: Date.now(), statut: 'nouvelle', votes: [by], replies: [], ...(imgs.length ? { imgs } : {}) });
      } else if (!p) throw new Error('ce post n’existe plus');
      else if (op.type === 'reply') {
        const text = str(op.text, 2000), rid = fid(op.reply);
        if ((!text && !imgs.length) || !rid) throw new Error('réponse vide');
        p.replies = Array.isArray(p.replies) ? p.replies : [];
        if (!p.replies.some((r) => r.id === rid)) p.replies.push({ id: rid, by, text, at: Date.now(), ...(imgs.length ? { imgs } : {}) });
        p.replies = p.replies.slice(-300); p.last = Date.now();
      } else if (op.type === 'vote') {
        // ▲ pour (dir 1), ▼ contre (dir -1), 0 retire le vote. Les anciennes versions envoient seulement on: vrai/faux.
        const dir = op.dir === -1 || op.dir === 1 || op.dir === 0 ? op.dir : (op.on ? 1 : 0);
        p.votes = (Array.isArray(p.votes) ? p.votes : []).filter((x) => x !== by);
        p.down = (Array.isArray(p.down) ? p.down : []).filter((x) => x !== by);
        if (dir === 1) p.votes.push(by); else if (dir === -1) p.down.push(by);
      } else if (op.type === 'statut') {
        if (!staff) throw new Error('réservé au staff');
        if (IDEE_ST.includes(op.statut)) p.statut = op.statut;
        if (typeof op.reponse === 'string') p.reponse = str(op.reponse, 500);
        p.statutPar = by; p.last = Date.now();
      } else if (op.type === 'pin') {
        if (!staff) throw new Error('réservé au staff');
        p.pin = !!op.on;
      } else if (op.type === 'del') {
        if (op.reply) {
          const r = (p.replies || []).find((x) => x.id === fid(op.reply));
          if (!r) throw new Error('message introuvable');
          if (r.by !== by && !staff) throw new Error('tu ne peux supprimer que tes messages');
          p.replies = p.replies.filter((x) => x !== r);
          gone = (r.imgs || []).slice();
        } else {
          if (p.by !== by && !staff) throw new Error('tu ne peux supprimer que tes posts');
          posts.splice(posts.indexOf(p), 1);
          gone = (p.imgs || []).concat(...(p.replies || []).map((x) => x.imgs || []));
        }
      } else throw new Error('action inconnue');
      return { posts: posts.slice(0, 300), maj: Date.now() };
    }, 'Forum ' + id);
    if (gone.length) forumImgsDel(gone).catch(() => {});
    return { ok: true, posts: d.posts };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Clips partagés : la vidéo chiffrée en pièce jointe de la release « clips » du dépôt de données,
// la liste (titre, auteur, likes, commentaires, public ou privé) dans clips/partages.json, chiffrée comme le reste.
const CLIPS_FEED = 'clips/partages.json';
const clipThumbPath = (id) => 'clips/vignettes/' + fid(id) + '.json';
const CLIP_SHARE_MAX = 100 * 1024 * 1024;
function sealBuf(buf) {
  const key = teamKey(); if (!key) throw new Error("code d'équipe manquant");
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from('fire-clip'));
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from('FC1'), iv, c.getAuthTag(), enc]);
}
function openBuf(buf) {
  const key = teamKey(); if (!key) throw new Error("code d'équipe manquant");
  if (buf.slice(0, 3).toString('latin1') !== 'FC1') throw new Error('clip illisible');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.slice(3, 15)); d.setAAD(Buffer.from('fire-clip')); d.setAuthTag(buf.slice(15, 31));
  return Buffer.concat([d.update(buf.slice(31)), d.final()]);
}
async function clipRelease(tok, dr) {
  const base = 'https://api.github.com/repos/' + dr;
  let r = await http(base + '/releases/tags/clips', { headers: ghHeaders(tok) });
  if (r.ok) return r.json();
  if (r.status !== 404) throw new Error('GitHub a refusé la lecture des clips (' + r.status + ')');
  r = await http(base + '/releases', { method: 'POST', headers: { ...ghHeaders(tok), 'content-type': 'application/json' },
    body: JSON.stringify({ tag_name: 'clips', name: 'Clips de l’équipe (chiffrés)', body: 'Clips partagés dans Team Manager eSport, chiffrés avec le code d’équipe.', prerelease: true }) });
  if (!r.ok) throw new Error(r.status === 403 || r.status === 404 ? "le jeton d'équipe ne permet pas encore de publier des clips (il lui faut le droit « Contents : écriture »)" : 'GitHub a refusé la création de l’espace clips (' + r.status + ')');
  return r.json();
}
async function clipShare(o) {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe" };
  const dr = getConfig().data_repo || null, tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  const buf = Buffer.from(o.buf || []);
  if (!buf.length || buf.slice(4, 8).toString('latin1') !== 'ftyp') return { ok: false, error: 'clip invalide' };
  if (buf.length > CLIP_SHARE_MAX) return { ok: false, error: 'clip trop lourd pour être partagé (100 Mo au plus)' };
  const by = str(o.by, 80);
  if (!by) return { ok: false, error: 'choisis d’abord qui tu es' };
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  try {
    const rel = await clipRelease(tok, dr);
    const up = await http(`https://uploads.github.com/repos/${dr}/releases/${rel.id}/assets?name=${id}.bin`,
      { method: 'POST', headers: { ...ghHeaders(tok), 'content-type': 'application/octet-stream' }, body: sealBuf(buf) }, 600000);
    if (!up.ok) throw new Error('GitHub a refusé l’envoi du clip (' + up.status + ')');
    const asset = await up.json();
    const thumb = typeof o.thumb === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(o.thumb) && o.thumb.length < 90000 ? o.thumb : null;
    if (thumb) await teamWrite(clipThumbPath(id), () => ({ thumb }), 'Vignette de clip').catch(() => {});
    const vis = o.vis === 'prive' ? 'prive' : 'public';
    const entry = { id, by, at: Date.now(), title: str(o.title, 80) || 'Clip', champ: String(o.champ || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 30), mode: str(o.mode, 40), dur: Math.max(0, Math.min(600, Number(o.dur) || 0)),
      size: buf.length, asset: asset.id, file: asset.name, vis, to: vis === 'prive' ? (Array.isArray(o.to) ? o.to : []).map((x) => String(x).slice(0, 80)).slice(0, 30) : [], likes: [], comments: [] };
    const d = await teamWrite(CLIPS_FEED, (cur) => ({ clips: [entry].concat(cur && Array.isArray(cur.clips) ? cur.clips : []).slice(0, 300) }), 'Clip partagé');
    return { ok: true, clip: entry, clips: d.clips };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function clipFeed() {
  try { const d = await teamRead(CLIPS_FEED); return { ok: true, clips: d && Array.isArray(d.clips) ? d.clips : [] }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), clips: [] }; }
}
async function clipThumb(id) { try { const d = await teamRead(clipThumbPath(id)); return (d && d.thumb) || null; } catch (e) { return null; } }
async function clipOp(op) {
  op = op || {};
  const by = str(op.by, 80), id = fid(op.id);
  if (!by || !id) return { ok: false, error: 'choisis d’abord qui tu es' };
  const staff = isStaffHere();
  let gone = null;
  try {
    const d = await teamWrite(CLIPS_FEED, (cur) => {
      const list = cur && Array.isArray(cur.clips) ? cur.clips : [];
      const c = list.find((x) => x.id === id);
      if (!c) throw new Error('ce clip n’existe plus');
      if (op.type === 'like') { c.likes = (c.likes || []).filter((x) => x !== by); if (op.on) c.likes.push(by); }
      else if (op.type === 'comment') { const text = str(op.text, 500); if (!text) throw new Error('commentaire vide'); c.comments = (c.comments || []).concat({ id: fid(op.cid) || crypto.randomBytes(4).toString('hex'), by, at: Date.now(), text }).slice(-200); }
      else if (op.type === 'uncomment') { const k = (c.comments || []).find((x) => x.id === fid(op.cid)); if (!k) throw new Error('commentaire introuvable'); if (k.by !== by && !staff) throw new Error('tu ne peux supprimer que tes commentaires'); c.comments = c.comments.filter((x) => x !== k); }
      else if (op.type === 'edit') { if (c.by !== by && !staff) throw new Error('seul l’auteur peut modifier ce clip'); if (op.title) c.title = str(op.title, 80); if (op.vis) { c.vis = op.vis === 'prive' ? 'prive' : 'public'; c.to = c.vis === 'prive' ? (Array.isArray(op.to) ? op.to : c.to || []).map((x) => String(x).slice(0, 80)).slice(0, 30) : []; } }
      else if (op.type === 'del') { if (c.by !== by && !staff) throw new Error('seul l’auteur ou le staff peut retirer ce clip'); gone = c; list.splice(list.indexOf(c), 1); }
      else throw new Error('action inconnue');
      return { clips: list };
    }, 'Clips partagés');
    if (gone && gone.asset) {
      const dr = getConfig().data_repo, tok = await teamToken();
      await http(`https://api.github.com/repos/${dr}/releases/assets/${Number(gone.asset)}`, { method: 'DELETE', headers: ghHeaders(tok) }).catch(() => {});
    }
    return { ok: true, clips: d.clips };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Télécharge et déchiffre un clip partagé (gardé 14 jours dans le dossier de Team Manager eSport pour le revoir sans attendre).
async function clipFetch(id, file, asset) {
  id = fid(id); file = String(file || '').replace(/[^\w.-]/g, '').slice(0, 60);
  if (!id || !file) return { ok: false, error: 'clip inconnu' };
  const cdir = path.join(dir(), 'clips-equipe');
  const out = path.join(cdir, id + '.mp4');
  try {
    fs.mkdirSync(cdir, { recursive: true });
    for (const f of fs.readdirSync(cdir)) { const p = path.join(cdir, f); try { if (Date.now() - fs.statSync(p).mtimeMs > 14 * 86400000) fs.unlinkSync(p); } catch (e) { /* */ } }
    if (fs.existsSync(out)) return { ok: true, path: out };
    const dr = getConfig().data_repo;
    let r = await http(`https://github.com/${dr}/releases/download/clips/${file}`, {}, 300000);
    if (!r.ok && asset) { const tok = await teamToken(); r = await http(`https://api.github.com/repos/${dr}/releases/assets/${Number(asset)}`, { headers: { ...ghHeaders(tok), Accept: 'application/octet-stream' } }, 300000); }
    if (!r.ok) throw new Error('clip introuvable sur GitHub (' + r.status + ')');
    const mp4 = openBuf(Buffer.from(await r.arrayBuffer()));
    fs.writeFileSync(out, mp4);
    return { ok: true, path: out };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Carnet de bord (staff) : rôles, activité de chacun, notes du staff, modération ----------
// Fichiers chiffrés avec le code d'équipe dans le dépôt de données. L'activité : un fichier par membre,
// écrit seulement par son appli (pas de conflit), lu par le carnet de bord du staff.
const ROLES = 'roles.json', STAFF = 'staff.json';
const actPath = (slug) => 'activite/' + crypto.createHash('sha256').update(String(slug)).digest('hex').slice(0, 24) + '.json';
async function teamRead(p) {
  const dr = getConfig().data_repo || null;
  if (!dr || !teamKey()) return null;
  const tok = await teamToken();
  let box = null;
  try { box = await readPublic(p, dr, tok); if (box) saveCache('t-' + p.replace(/\W/g, '_'), box); } catch (e) { box = loadCache('t-' + p.replace(/\W/g, '_')); }
  return box ? open(box) : null;
}
async function teamWrite(p, fn, label) {
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) throw new Error("le coach n'a pas encore activé le jeton d'équipe");
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, p, dr);
    let d = null;
    try { d = cur && cur.json ? open(cur.json) : null; } catch (e) { d = null; }
    const next = fn(d);
    const r = await ghPut(tok, p, seal(next, p), cur && cur.sha, label, dr);
    if (r.ok) return next;
  }
  throw new Error("le fichier a changé pendant l'enregistrement, réessaie");
}
// ---------- Annonces du créateur : un message qui bloque toutes les applis jusqu'à « Accepter et continuer » ----------
// Le fichier est dans le dépôt de données, chiffré deux fois : avec la clé de l'équipe (titulaires, coachs) et
// avec celle des remplaçants. Il est signé par la clé du créateur (gardée sur SON PC) : personne d'autre ne peut
// en publier une, même avec le code d'équipe. Chacun dit qu'il l'a lue dans son petit fichier (pas de conflit).
const ANN = 'annonces/annonce.json';
const annLuPath = (slug) => 'annonces/lu/' + crypto.createHash('sha256').update(String(slug)).digest('hex').slice(0, 24) + '.json';
// Annonce privée : « to » liste les destinataires ; il est signé avec le reste (absent = toute l'équipe, comme avant).
const annTo = (to) => [...new Set((Array.isArray(to) ? to : []).map((x) => String(x || '').slice(0, 80)).filter(Boolean))].slice(0, 30);
const annCanon = (a) => 'FIRE-annonce:' + JSON.stringify([String(a.id), Number(a.at), String(a.by || ''), String(a.texte || ''), Number(a.min) || 5].concat(annTo(a.to).length ? [annTo(a.to)] : []));
function annVerify(a) {
  if (!a || !a.sig) return false;
  for (const k of adminPubs()) {
    try {
      if (k && k.pub && crypto.verify('sha256', Buffer.from(annCanon(a)), crypto.createPublicKey({ key: Buffer.from(String(k.pub), 'base64'), format: 'der', type: 'spki' }), Buffer.from(String(a.sig), 'base64'))) return true;
    } catch (e) { /* clé suivante */ }
  }
  return false;
}
const annClean = (a) => { const o = { id: String(a.id), at: Number(a.at), by: String(a.by || ''), texte: String(a.texte || ''), min: Number(a.min) || 5 }; const to = annTo(a.to); if (to.length) o.to = to; if (a.sig) o.sig = String(a.sig); return o; };
const annPub = (a) => { const o = annClean(a); delete o.sig; return o; };
// Lit l'annonce (fichier reçu de PC à PC, sinon le dépôt) ; null si elle n'est pas signée par le créateur.
// « moi » : les annonces privées ne sont rendues qu'à leurs destinataires (le créateur et le staff les voient toutes).
async function annonceGet(f, moi) {
  await planRevoked().catch(() => {}); // admins délégués à jour avant de vérifier les signatures
  try {
    if (!f) {
      const dr = getConfig().data_repo || null;
      if (!dr) return { ok: true, annonce: null };
      const tok = teamKey() ? await teamToken().catch(() => null) : null;
      try { f = await readPublic(ANN, dr, tok); if (f) saveCache('annonce', f); } catch (e) { f = loadCache('annonce'); }
    }
    if (!f || typeof f !== 'object') return { ok: true, annonce: null };
    let cur = null, hist = [], priv = [];
    if (teamKey() && f.team) {
      try { const d = open(f.team); cur = d && d.cur; hist = (d && Array.isArray(d.hist) ? d.hist : []).map(annPub); priv = d && Array.isArray(d.priv) ? d.priv : []; } catch (e) { cur = null; }
    } else if (f.remp) { cur = rempOpen(f.remp); priv = (Array.isArray(f.rempPriv) ? f.rempPriv : []).map(rempOpen).filter(Boolean); }
    const all = adminLike() || isStaffHere();
    const me = String(moi || '');
    priv = priv.filter((a) => a && annTo(a.to).length && annVerify(a) && (all || (me && annTo(a.to).includes(me)))).map(annPub);
    const ok = cur && !annTo(cur.to).length && annVerify(cur);
    return { ok: true, annonce: ok ? annPub(cur) : null, priv, hist: all ? hist : [], file: f };
  } catch (e) { return { ok: false, error: String((e && e.message) || e), annonce: null }; }
}
// to : destinataires d'une annonce privée (vide = toute l'équipe). retirer : true (l'annonce d'équipe) ou l'id à retirer.
// subs : destinataires remplaçants (ils ne lisent que la partie « remp » du fichier).
async function annoncePost(texte, who, retirer, to, subs, also) {
  to = annTo(to); subs = annTo(subs).filter((x) => to.includes(x));
  if (!adminLike()) return { ok: false, error: 'réservé au créateur et aux admins' };
  await planRevoked();
  const k = signKey();
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  let a = null;
  if (!retirer) {
    texte = str(texte, 2000);
    if (!texte) return { ok: false, error: 'le message est vide' };
    a = { id: Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), at: Date.now(), by: String(who || '').slice(0, 80), texte, min: 5 };
    if (to.length) a.to = to;
    a.sig = crypto.sign('sha256', Buffer.from(annCanon(a)), crypto.createPrivateKey(k.priv)).toString('base64');
  }
  try {
    for (let i = 0; i < 4; i++) {
      const cur = await ghGet(tok, ANN, dr);
      let old = null;
      try { old = cur && cur.json && cur.json.team ? open(cur.json.team) : null; } catch (e) { old = null; }
      const hist = (old && Array.isArray(old.hist) ? old.hist : []);
      if (a) hist.unshift(annClean(a));
      // Les annonces privées des 14 derniers jours restent à côté de celle d'équipe, sans la remplacer.
      let pub = old && old.cur && !annTo(old.cur.to).length ? old.cur : null;
      let priv = (old && Array.isArray(old.priv) ? old.priv : []).filter((x) => x && Date.now() - Number(x.at) < 14 * 86400000);
      let rp = Array.isArray(cur && cur.json && cur.json.rempPriv) ? cur.json.rempPriv : [];
      if (a && to.length) { priv.unshift(annClean(a)); if (subs.length) rp = [rempSeal(a)].concat(rp); }
      else if (a) pub = a;
      else if (retirer === true || (pub && retirer === pub.id)) pub = null;
      else { const n = priv.length; priv = priv.filter((x) => x.id !== retirer); if (priv.length === n) return { ok: false, error: 'annonce introuvable' }; rp = rp.filter((b) => { const x = rempOpen(b); return x && x.id !== retirer; }); }
      priv = priv.slice(0, 30); rp = rp.filter(Boolean).slice(0, 15);
      const pubRemp = pub ? (pub === a ? rempSeal(a) : ((cur && cur.json && cur.json.remp) || rempSeal(pub))) : null;
      const file = { v: 1, id: a ? a.id : null, at: Date.now(), team: seal({ cur: pub, hist: hist.slice(0, 30), priv }, ANN), remp: pubRemp, rempPriv: rp };
      const r = await ghPut(tok, ANN, file, cur && cur.sha, a ? (to.length ? 'Annonce privée' : 'Annonce') : 'Annonce retirée', dr);
      if (r.ok) {
        saveCache('annonce', file);
        // Annonce d'équipe aussi envoyée aux autres équipes cochées (Bravo…), chiffrée avec leur clé.
        const others = (Array.isArray(also) ? also : []).map(String);
        if (a && !to.length && others.length) await otherTeamsWrite(tok, dr, ANN, (key, curJ) => {
          let o = null; try { o = curJ && curJ.team ? openWith(key, curJ.team) : null; } catch (e) { o = null; }
          const hh = (o && Array.isArray(o.hist) ? o.hist : []); hh.unshift(annClean(a));
          return { v: 1, id: a.id, at: Date.now(), team: sealWith(key, { cur: a, hist: hh.slice(0, 30), priv: (o && o.priv) || [] }, ANN), remp: null, rempPriv: [] };
        }, 'Annonce', others);
        return { ok: true, annonce: pub ? annPub(pub) : null, priv: priv.map(annPub), sent: a ? annPub(a) : null, hist: hist.slice(0, 30).map(annPub), file };
      }
    }
    throw new Error("l'annonce a changé pendant l'envoi, réessaie");
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Personnalisation de Team Manager eSport par le créateur (menu Admin) ----------
// Rubriques masquées ou renommées, textes, messages de l'accueil, couleurs, nom de l'app, CSS : un seul fichier
// dans le dépôt de données, chiffré pour l'équipe et signé par la clé du créateur. Sans signature valide, ignoré.
const APPCFG = 'admin/app.json';
const sid = (x) => String(x || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);
function appCfgClean(c) {
  c = c && typeof c === 'object' ? c : {};
  const map = (o, n) => { const out = {}; for (const k of Object.keys(o && typeof o === 'object' ? o : {}).map(sid).filter(Boolean).sort().slice(0, 80)) { const v = str(o[k], n); if (v) out[k] = v; } return out; };
  const accent = /^#[0-9a-f]{6}$/i.test(String(c.accent || '')) ? String(c.accent).toLowerCase() : '';
  return {
    hide: [...new Set((Array.isArray(c.hide) ? c.hide : []).map(sid).filter(Boolean))].sort().slice(0, 60),
    rename: map(c.rename, 40),
    hero: map(c.hero, 400),
    fun: (Array.isArray(c.fun) ? c.fun : []).map((x) => str(x, 160)).filter(Boolean).slice(0, 80),
    accent,
    theme: sid(c.theme),
    brand: str(c.brand, 30),
    css: String(c.css || '').slice(0, 20000),
    font: sid(c.font),
    // Interrupteurs : anti capture (pour tous, ou autorisé pour certains membres), compagnons, fonds animés.
    capture: c.capture === 'off' ? 'off' : '',
    coachCapture: c.coachCapture === 'off' ? 'off' : '',
    captureOk: [...new Set((Array.isArray(c.captureOk) ? c.captureOk : []).map((x) => str(x, 80)).filter(Boolean))].slice(0, 60),
    shopBasic: [...new Set((Array.isArray(c.shopBasic) ? c.shopBasic : []).map((x) => String(x || '').slice(0, 80)).filter((x) => /^(fx|font|grad|deco|plate|card):/.test(x)))].slice(0, 120),
    petsOff: !!c.petsOff,
    // Articles ajoutés dans la Boutique : compagnon (image) ou cadre d'avatar (image autour de l'avatar).
    shop: (Array.isArray(c.shop) ? c.shop : []).slice(0, 120).map((x) => {
      const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : '');
      const kind = ['pet', 'deco', 'pfx', 'plate', 'card', 'banner', 'bubble', 'appbg', 'grad'].includes(x && x.kind) ? x.kind : 'pet';
      return { id: 's_' + sid(String(x && x.id || '').replace(/^s_/, '')).slice(0, 20), kind, name: str(x && x.name, 40) || 'Article', sha: /^[0-9a-f]{64}$/.test(String(x && x.sha)) ? x.sha : '', c1: hex(x && x.c1), c2: hex(x && x.c2) };
    }).filter((x) => x.id.length > 2 && (x.kind === 'grad' ? x.c1 && x.c2 : x.sha) && (x.kind !== 'card' || x.c1)),
    bans: (Array.isArray(c.bans) ? c.bans : []).slice(0, 100).map((b) => ({ slug: str(b && b.slug, 80), why: str(b && b.why, 200), at: Number(b && b.at) || 0 })).filter((b) => b.slug),
    fxOff: !!c.fxOff,
    // Catégories du menu : [[titre, [rubriques]]]
    groups: (Array.isArray(c.groups) ? c.groups : []).slice(0, 20).map((g) => [str(Array.isArray(g) ? g[0] : '', 40), (Array.isArray(g) && Array.isArray(g[1]) ? g[1] : []).map(sid).filter(Boolean).slice(0, 60)]),
    // Pages créées par le créateur : des blocs de contenu (titre, texte, liste, lien, image, vidéo, citation).
    pages: (Array.isArray(c.pages) ? c.pages : []).slice(0, 40).map((p) => ({
      id: 'p_' + sid(String(p && p.id || '').replace(/^p_/, '')).slice(0, 20),
      title: str(p && p.title, 60) || 'Page',
      ico: str(p && p.ico, 8),
      sub: str(p && p.sub, 300),
      blocks: (p && Array.isArray(p.blocks) ? p.blocks : []).slice(0, 80).map((b) => ({ t: ['h', 'p', 'list', 'link', 'img', 'yt', 'quote', 'sep'].includes(b && b.t) ? b.t : 'p', v: str(b && b.v, 4000), u: str(b && b.u, 2000) })),
    })).filter((p) => p.id.length > 2),
  };
}
const appCfgCanon = (a) => 'FIRE-appcfg:' + JSON.stringify([Number(a.at), String(a.by || ''), appCfgClean(a.cfg)]);
function appCfgVerify(a) {
  if (!a || !a.sig) return false;
  for (const k of adminPubs()) {
    try { if (k && k.pub && crypto.verify('sha256', Buffer.from(appCfgCanon(a)), crypto.createPublicKey({ key: Buffer.from(String(k.pub), 'base64'), format: 'der', type: 'spki' }), Buffer.from(String(a.sig), 'base64'))) return true; } catch (e) { /* clé suivante */ }
  }
  return false;
}
async function appCfgGet() {
  await planRevoked().catch(() => {}); // admins délégués à jour avant de vérifier les signatures
  try {
    const dr = getConfig().data_repo || null;
    if (!dr) return { ok: true, cfg: null };
    const tok = teamKey() ? await teamToken().catch(() => null) : null;
    let f = null;
    try { f = await readPublic(APPCFG, dr, tok); if (f) saveCache('appcfg', f); } catch (e) { f = loadCache('appcfg'); }
    if (!f || typeof f !== 'object') return { ok: true, cfg: null };
    let cur = null;
    if (teamKey() && f.team) { try { cur = open(f.team); } catch (e) { cur = null; } } else if (f.remp) cur = rempOpen(f.remp);
    if (!cur || !appCfgVerify(cur)) return { ok: true, cfg: null };
    const cfg = appCfgClean(cur.cfg);
    // Le créateur est intouchable : aucune personnalisation (même publiée par un admin délégué) ne peut le bannir.
    const roots = (getConfig().admins || []).map((a) => String(a.slug || '')).filter(Boolean);
    cfg.bans = (cfg.bans || []).filter((b) => !roots.includes(b.slug));
    cfg.captureOk = [...new Set([...(cfg.captureOk || []), ...roots])];
    // Signée par le créateur lui-même ? (sinon, son PC n'applique pas le CSS avancé d'un admin délégué)
    let root = false;
    for (const k of getConfig().admins || []) { try { if (k && k.pub && crypto.verify('sha256', Buffer.from(appCfgCanon(cur)), crypto.createPublicKey({ key: Buffer.from(String(k.pub), 'base64'), format: 'der', type: 'spki' }), Buffer.from(String(cur.sig), 'base64'))) root = true; } catch (e) { /* */ } }
    return { ok: true, cfg, at: Number(cur.at), by: String(cur.by || ''), root };
  } catch (e) { return { ok: false, error: String((e && e.message) || e), cfg: null }; }
}
// Images des articles ajoutés par le créateur dans la Boutique : un fichier chiffré par image. L'empreinte est
// dans la personnalisation signée : une image modifiée par quelqu'un d'autre est refusée.
const assetPath = (id) => 'admin/assets/' + sid(id) + '.json';
async function appAssetPut(id, data) {
  if (!adminLike()) return { ok: false, error: 'réservé au créateur et aux admins' };
  id = sid(id); data = String(data || '');
  if (!id || !/^data:image\/(png|gif|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(data)) return { ok: false, error: 'image PNG, GIF, WebP ou JPEG attendue' };
  if (data.length > 2200000) return { ok: false, error: 'image trop lourde (1,5 Mo au maximum)' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  try {
    const p = assetPath(id);
    for (let i = 0; i < 3; i++) {
      const cur = await ghGet(tok, p, dr).catch(() => null);
      const r = await ghPut(tok, p, { v: 1, team: seal({ d: data }, p) }, cur && cur.sha, 'Image de la Boutique', dr);
      if (r.ok) { saveCache('asset_' + id, { d: data }); return { ok: true, id, sha: sha256(data) }; }
    }
    throw new Error("l'image n'a pas pu être envoyée, réessaie");
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function appAssetGet(id, sum) {
  id = sid(id); if (!id) return { ok: false };
  const c = loadCache('asset_' + id);
  if (c && c.d && (!sum || sha256(c.d) === sum)) return { ok: true, data: c.d };
  try {
    const dr = getConfig().data_repo || null;
    const tok = teamKey() ? await teamToken().catch(() => null) : null;
    if (!dr || !teamKey()) return { ok: false };
    const f = await readPublic(assetPath(id), dr, tok);
    const d = f && f.team ? open(f.team) : null;
    if (!d || !d.d || (sum && sha256(d.d) !== sum)) return { ok: false, error: 'image refusée' };
    saveCache('asset_' + id, { d: d.d });
    return { ok: true, data: d.d };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function appCfgPost(cfg, who, opt) {
  if (!adminLike()) return { ok: false, error: 'réservé au créateur et aux admins' };
  const k = signKey();
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  const a = { at: Date.now(), by: String(who || '').slice(0, 80), cfg: appCfgClean(cfg) };
  a.sig = crypto.sign('sha256', Buffer.from(appCfgCanon(a)), crypto.createPrivateKey(k.priv)).toString('base64');
  const avant = await appCfgCurrent(tok, dr);
  if (avant) await cfgSnapshot(avant);
  try {
    for (let i = 0; i < 4; i++) {
      const cur = await ghGet(tok, APPCFG, dr);
      const file = { v: 1, at: a.at, team: seal(a, APPCFG), remp: rempSeal(a) };
      const r = await ghPut(tok, APPCFG, file, cur && cur.sha, 'Personnalisation de Team Manager eSport', dr);
      if (r.ok) {
        saveCache('appcfg', file); await otherTeamsWrite(tok, dr, APPCFG, (key) => ({ v: 1, at: a.at, team: sealWith(key, a, APPCFG), remp: null }), 'Personnalisation de Team Manager eSport');
        await cfgSnapshot(a);
        const parts = cfgDiff(avant ? appCfgClean(avant.cfg) : appCfgClean({}), a.cfg);
        const what = (opt && opt.label) ? opt.label : !Object.keys(a.cfg || {}).some((k) => JSON.stringify(a.cfg[k]) !== JSON.stringify(appCfgClean({})[k])) ? 'Tout remis par défaut' : parts.length ? 'Personnalisation : ' + parts.slice(0, 6).join(', ') : 'Personnalisation republiée (sans changement)';
        await journalAdd('appcfg', what, who, avant ? { avant: Number(avant.at), apres: a.at } : { apres: a.at });
        return { ok: true, cfg: a.cfg, at: a.at };
      }
    }
    throw new Error('la personnalisation a changé pendant l’envoi, réessaie');
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// « J'ai lu » : chacun écrit son fichier ; un titulaire l'écrit aussi pour un remplaçant (reçu de PC à PC).
async function annonceLu(id, slug, at) {
  id = String(id || '').replace(/[^\w-]/g, '').slice(0, 30); slug = String(slug || '').slice(0, 80);
  const when = Math.min(Date.now(), Number(at) || Date.now());
  if (!id || !slug) return { ok: false, error: 'annonce ou pseudo manquant' };
  if (!teamKey()) return { ok: false, error: 'remplaçant : passe par un titulaire' };
  try {
    await teamWrite(annLuPath(slug), (d) => {
      const lus = (d && d.lus && typeof d.lus === 'object') ? d.lus : {};
      if (!lus[id]) lus[id] = when;
      const keep = Object.entries(lus).sort((x, y) => y[1] - x[1]).slice(0, 60);
      return { slug, lus: Object.fromEntries(keep) };
    }, 'Annonce lue');
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function annonceLus(slugs) {
  if (!adminLike() && !isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const list = (Array.isArray(slugs) ? slugs : []).map(String).slice(0, 60);
  const out = {};
  await Promise.all(list.map(async (sl) => { try { const d = await teamRead(annLuPath(sl)); if (d && d.lus) out[sl] = d.lus; } catch (e) { /* illisible */ } }));
  return { ok: true, lus: out };
}
// ---------- Récompenses : les chiffres de la semaine de chacun, pour le classement de l'équipe (pour le plaisir) ----------
const rwPath = (slug) => 'recompenses/' + crypto.createHash('sha256').update(String(slug)).digest('hex').slice(0, 24) + '.json';
async function rwPush(slug, c) {
  slug = String(slug || '').slice(0, 80);
  if (!slug || !teamKey()) return { ok: false };
  const n = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const card = { slug, wk: String((c && c.wk) || '').replace(/[^\d-]/g, '').slice(0, 10), b: n(c && c.b, 100000), d: n(c && c.d, 500), streak: n(c && c.streak, 10000), lvl: n(c && c.lvl, 1000), at: Date.now() };
  try { await teamWrite(rwPath(slug), () => card, 'Récompenses'); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function rwBoard(slugs) {
  if (!teamKey()) return { ok: false };
  const list = [];
  await Promise.all((Array.isArray(slugs) ? slugs : []).map(String).slice(0, 40).map(async (sl) => { try { const d = await teamRead(rwPath(sl)); if (d && d.slug === sl) list.push(d); } catch (e) { /* illisible */ } }));
  return { ok: true, list };
}
// ---------- Coachs d'une équipe (Bravo…) : chacun s'ajoute lui-même avec le code coach de l'équipe ----------
const TEAM_COACHS = 'coachs.json';
const coachClean = (l) => (Array.isArray(l) ? l : []).map((c) => ({ slug: String((c && c.slug) || '').replace(/[^\w-]/g, '').slice(0, 60), pseudo: String((c && c.pseudo) || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30) })).filter((c) => c.slug && c.pseudo).slice(0, 12);
async function coachsList() {
  try { const d = await teamRead(TEAM_COACHS); return { ok: true, coachs: coachClean(d && d.coachs), retires: (Array.isArray(d && d.retires) ? d.retires : []).map(String).slice(0, 40) }; } catch (e) { return { ok: false, coachs: [] }; }
}
async function coachsAdd(pseudo) {
  if (!coachState().coach) return { ok: false, error: 'entre d’abord le code coach de ton équipe' };
  pseudo = String(pseudo || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30);
  if (pseudo.length < 2) return { ok: false, error: 'indique ton nom de coach' };
  const slug = 'coach-' + pseudo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  try {
    const d = await teamWrite(TEAM_COACHS, (cur) => { const l = coachClean(cur && cur.coachs); if (!l.some((x) => x.slug === slug)) l.push({ slug, pseudo }); return { ...(cur || {}), coachs: l, retires: (Array.isArray(cur && cur.retires) ? cur.retires : []).filter((x) => x !== slug) }; }, 'Coachs de l’équipe');
    return { ok: true, slug, coachs: coachClean(d.coachs) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
const isStaffHere = () => { const st = coachState(); return st.coach || st.chef || st.admin; };
async function roles() {
  try { const d = await teamRead(ROLES); return { ok: true, modos: (d && Array.isArray(d.modos) ? d.modos : []).map(String).slice(0, 20) }; }
  catch (e) { return { ok: false, error: 'rôles illisibles avec ce code', modos: [] }; }
}
async function rolesSave(modos, who) {
  const st = coachState();
  if (!st.coach && !st.admin) return { ok: false, error: 'réservé au coach et au créateur' };
  try {
    const d = await teamWrite(ROLES, () => ({ modos: (Array.isArray(modos) ? modos : []).map((x) => String(x).slice(0, 80)).slice(0, 20), maj: Date.now() }), 'Rôles');
    activityPush(who, [{ t: Date.now(), k: 'roles', d: 'Modérateurs : ' + (d.modos.length ? d.modos.length : 'aucun') }]).catch(() => {});
    return { ok: true, modos: d.modos };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
const cleanEvt = (e) => ({ t: Math.min(Number(e && e.t) || Date.now(), Date.now() + 60000), k: str(e && e.k, 20), d: str(e && e.d, 160) });
// Mon activité (envoyée par mon appli toutes les quelques minutes) : 600 dernières actions, plus la dernière présence.
async function activityPush(slug, evts) {
  slug = String(slug || '').slice(0, 80);
  if (!slug) return { ok: false };
  const list = (Array.isArray(evts) ? evts : []).map(cleanEvt).filter((x) => x.k);
  try {
    await teamWrite(actPath(slug), (d) => {
      const old = d && Array.isArray(d.evts) ? d.evts : [];
      const keys = new Set(old.map((x) => x.t + x.k + x.d));
      const all = old.concat(list.filter((x) => !keys.has(x.t + x.k + x.d))).sort((a, b) => a.t - b.t).slice(-600);
      return { slug, evts: all, vu: Date.now(), v: app.getVersion() };
    }, 'Activité');
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function activityAll(slugs) {
  if (!isStaffHere() && !(slugs && slugs.modo)) return { ok: false, error: 'réservé au staff' };
  const list = (Array.isArray(slugs) ? slugs : (slugs && slugs.list) || []).map(String).slice(0, 40);
  const out = {};
  await Promise.all(list.map(async (sl) => { try { const d = await teamRead(actPath(sl)); if (d) out[sl] = { evts: d.evts || [], vu: d.vu || 0, v: d.v || '' }; } catch (e) { /* illisible */ } }));
  return { ok: true, act: out };
}
async function staffNotes() {
  try { const d = await teamRead(STAFF); return { ok: true, notes: (d && Array.isArray(d.notes) ? d.notes : []) }; }
  catch (e) { return { ok: false, error: 'notes illisibles avec ce code', notes: [] }; }
}
async function staffNoteSave(note, who) {
  const n = { id: String((note && note.id) || Date.now().toString(36) + crypto.randomBytes(3).toString('hex')).replace(/[^\w-]/g, '').slice(0, 30),
    by: String(who || '').slice(0, 80), at: Date.now(), titre: str(note && note.titre, 80), texte: str(note && note.texte, 3000), tag: str(note && note.tag, 30), del: !!(note && note.del) };
  try {
    const d = await teamWrite(STAFF, (cur) => {
      let notes = cur && Array.isArray(cur.notes) ? cur.notes : [];
      notes = notes.filter((x) => x.id !== n.id);
      if (!n.del) notes.push(n);
      return { notes: notes.sort((a, b) => b.at - a.at).slice(0, 300) };
    }, 'Notes du staff');
    activityPush(who, [{ t: Date.now(), k: 'staff', d: (n.del ? 'Note supprimée : ' : 'Note du staff : ') + (n.titre || 'sans titre') }]).catch(() => {});
    return { ok: true, notes: d.notes };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Modération : supprimer un message de la discussion (salons ou messages privés).
async function chatDelete(id, who) {
  id = String(id || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!id) return { ok: false, error: 'message inconnu' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  try {
    let gone = null;
    for (let i = 0; i < 5; i++) {
      const cur = await ghGet(tok, CHAT, dr);
      const d = cur && cur.json ? open(cur.json) : { msgs: [] };
      gone = (d.msgs || []).find((x) => x.id === id) || null;
      d.msgs = (d.msgs || []).filter((x) => x.id !== id);
      const box = seal(d, 'chat');
      const r = await ghPut(tok, CHAT, box, cur && cur.sha, 'Discussion (modération)', dr);
      if (r.ok) { saveCache('chat', box); break; }
    }
    activityPush(who, [{ t: Date.now(), k: 'modo', d: 'Message supprimé' + (gone ? ` de ${gone.from} : « ${String(gone.text).slice(0, 60)} »` : '') }]).catch(() => {});
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Nouveaux membres : demande d'entrée (lien dpm.lol), validée par le créateur, un coach ou le chef d'équipe ----------
const MEMBRES = 'membres.json';
const ROLE_RE = /^(Top|Jungle|Mid|ADC|Support)( \(Remplaçant\))?$/;
function cleanMembre(m) {
  const slug = String((m && m.slug) || '').replace(/[^\w%.~-]/g, '').slice(0, 80);
  if (!slug || slug.length < 3) return null;
  return { slug, pseudo: str(m.pseudo, 40) || slug, role: ROLE_RE.test(String(m.role || '')) ? m.role : 'Mid (Remplaçant)', note: str(m.note, 140),
    statut: ['attente', 'ok', 'refus'].includes(m.statut) ? m.statut : 'attente', at: Number(m.at) || Date.now(), par: str(m.par, 80) };
}
async function membres() {
  try { const d = await teamRead(MEMBRES); return { ok: true, membres: (d && Array.isArray(d.membres) ? d.membres : []).map(cleanMembre).filter(Boolean), gerer: isStaffHere() }; }
  catch (e) { return { ok: false, error: 'liste des membres illisible avec ce code', membres: [] }; }
}
async function membreDemande(m) {
  const n = cleanMembre({ ...m, statut: 'attente', at: Date.now(), par: '' });
  if (!n) return { ok: false, error: 'lien dpm.lol invalide' };
  try {
    const d = await teamWrite(MEMBRES, (cur) => {
      // Lien corrigé : l'ancienne demande (encore en attente) est remplacée.
      const old = String((m && m.old) || '');
      const l = (cur && Array.isArray(cur.membres) ? cur.membres : []).filter((x) => (x.slug !== n.slug || x.statut === 'ok') && !(old && x.slug === old && x.statut === 'attente'));
      if (!l.some((x) => x.slug === n.slug)) l.push(n);
      return { membres: l.slice(-100) };
    }, 'Demande d\'entrée');
    activityPush(n.slug, [{ t: Date.now(), k: 'app', d: `Demande à rejoindre l'équipe (${n.role})` }]).catch(() => {});
    return { ok: true, membres: d.membres };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function membreDecision(slug, ok, role, who, fix) {
  if (!isStaffHere()) return { ok: false, error: "réservé au créateur, aux coachs et au chef d'équipe" };
  try {
    const d = await teamWrite(MEMBRES, (cur) => {
      const l = cur && Array.isArray(cur.membres) ? cur.membres : [];
      const x = l.find((y) => y.slug === slug);
      // Correction du lien dpm.lol par le staff (sans changer le statut).
      if (x && fix && fix.slug) { const c = cleanMembre({ ...x, slug: fix.slug, pseudo: fix.pseudo || x.pseudo }); if (c && !l.some((y) => y !== x && y.slug === c.slug)) { x.slug = c.slug; x.pseudo = c.pseudo; } return { membres: l }; }
      if (x) { x.statut = ok ? 'ok' : 'refus'; if (ROLE_RE.test(String(role || ''))) x.role = role; x.par = String(who || '').slice(0, 80); x.decide = Date.now(); }
      return { membres: l.filter((y) => y.statut !== 'refus' || Date.now() - (y.decide || 0) < 30 * 86400000) };
    }, fix ? 'Lien dpm.lol corrigé' : ok ? 'Membre accepté' : 'Membre refusé');
    if (fix) return { ok: true, membres: d.membres };
    activityPush(who, [{ t: Date.now(), k: 'roles', d: (ok ? 'Membre accepté : ' : 'Demande refusée : ') + decodeURIComponent(String(slug)) }]).catch(() => {});
    return { ok: true, membres: d.membres };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Envies : ce que chaque joueur aime jouer ou non (❤️ adore, 👍 aime, 😐 bof, 👎 n'aime pas), pour toute l'équipe ----------
const ENVIES = 'envies.json';
const ENV_K = ['A', 'B', 'C', 'D'];
const envClean = (t) => { const out = {}, seen = new Set(); for (const k of ENV_K) out[k] = (Array.isArray(t && t[k]) ? t[k] : []).map((x) => String(x || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 30)).filter((x) => x && !seen.has(x) && seen.add(x)).slice(0, 40); return out; };
async function envies() {
  try { const d = await teamRead(ENVIES); return { ok: true, joueurs: (d && d.joueurs && typeof d.joueurs === 'object') ? d.joueurs : {} }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), joueurs: {} }; }
}
async function enviesSet(slug, tiers, who) {
  slug = String(slug || '').replace(/[^\w%.~-]/g, '').slice(0, 80); who = String(who || '').replace(/[^\w%.~-]/g, '').slice(0, 80);
  if (!slug) return { ok: false, error: 'joueur inconnu' };
  if (slug !== who && !isStaffHere()) return { ok: false, error: 'chacun remplit ses envies ; le staff peut aussi les modifier' };
  try {
    const d = await teamWrite(ENVIES, (cur) => {
      const j = (cur && cur.joueurs && typeof cur.joueurs === 'object') ? cur.joueurs : {};
      j[slug] = { ...envClean(tiers), at: Date.now(), par: who };
      return { joueurs: j };
    }, 'Envies de ' + decodeURIComponent(slug).split('-')[0]);
    return { ok: true, joueurs: d.joueurs };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function chatSend(m) {
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le coach n'a pas encore activé le jeton d'équipe" };
  const msg = cleanMsg(m);
  if (!msg.id || !msg.from || !msg.text) return { ok: false, error: 'message vide' };
  try {
    for (let i = 0; i < 5; i++) {
      const cur = await ghGet(tok, CHAT, dr);
      const d = cur && cur.json ? open(cur.json) : { msgs: [] };
      d.msgs = Array.isArray(d.msgs) ? d.msgs : [];
      if (!d.msgs.some((x) => x.id === msg.id)) d.msgs.push(msg);
      d.msgs.sort((a, b) => a.at - b.at);
      // 300 messages d'équipe et 600 messages privés au plus : les privés ne chassent pas ceux de l'équipe.
      // 300 messages par salon et 600 messages privés au plus : un salon très actif ne chasse pas les autres.
      const byCh = {};
      d.msgs.filter((x) => !x.to).forEach((x) => { (byCh[x.ch || ''] = byCh[x.ch || ''] || []).push(x); });
      const team = Object.values(byCh).flatMap((l) => l.slice(-300)), dm = d.msgs.filter((x) => x.to).slice(-600);
      d.msgs = team.concat(dm).sort((a, b) => a.at - b.at);
      const box = seal(d, 'chat');
      const r = await ghPut(tok, CHAT, box, cur && cur.sha, 'Discussion', dr);
      if (r.ok) { saveCache('chat', box); return { ok: true, msgs: d.msgs }; }
    }
    throw new Error("la discussion a changé pendant l'envoi, réessaie");
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

// Liste des champions (Data Dragon de Riot), gardée en cache pour le mode hors ligne.
async function champions() {
  try {
    const v = (await (await http('https://ddragon.leagueoflegends.com/api/versions.json', {}, 15000)).json())[0];
    const j = await (await http(`https://ddragon.leagueoflegends.com/cdn/${v}/data/fr_FR/champion.json`, {}, 20000)).json();
    const list = Object.values(j.data || {}).map((x) => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    const out = { ok: true, version: v, list };
    try { fs.writeFileSync(path.join(dir(), 'champions.json'), JSON.stringify(out)); } catch (e) { /* cache facultatif */ }
    return out;
  } catch (e) {
    try { return JSON.parse(fs.readFileSync(path.join(dir(), 'champions.json'), 'utf8')); } catch (e2) { return { ok: false, list: [], version: null }; }
  }
}

function message(m) {
  const texte = str(m.texte, 6000);
  if (!texte) return { ok: false, error: 'écris ta note' };
  return { ok: true, fiche: { type: 'message', titre: str(m.titre, 140) || 'Note du coach', accroche: '', sections: [{ titre: '', texte, schema: null }], a_retenir: [], exercice: '', videos: [], sources: [], sujet: '', cible: str(m.cible, 40) || "Toute l'équipe" } };
}


// ---------- Rapports de bug (texte + captures), chiffrés avec la clé d'équipe ----------
// Rangés dans le dépôt de données de l'équipe (bugs/<id>.json) avec le jeton d'équipe,
// ou à défaut dans le dépôt de l'application (coach/bugs/) avec le jeton GitHub du coach.
function bugTarget() {
  const dr = getConfig().data_repo || null;
  const c = readSecret('coach.bin') || {};
  return { dr, coach: coachState().coach, coachTok: c.github || null };
}
async function bugRepo() {
  const t = bugTarget();
  const tok = t.dr ? await teamToken() : null;
  if (t.dr && tok) return { repo: t.dr, token: tok, dir: 'bugs/' };
  if (t.coach && t.coachTok) return { repo: REPO, token: t.coachTok, dir: 'coach/bugs/' };
  return null;
}
async function sendBug(b) {
  if (!teamKey()) return { ok: false, error: "entre à nouveau le code d'équipe" };
  const texte = str(b.texte, 4000);
  if (!texte || texte.length < 5) return { ok: false, error: 'décris le problème en quelques mots' };
  const images = (Array.isArray(b.images) ? b.images : []).slice(0, 3)
    .filter((x) => typeof x === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(x) && x.length < 3.5e6);
  const where = await bugRepo();
  if (!where) return { ok: false, error: "le coach doit d'abord activer le jeton d'équipe (Paramètres › Réglages coach)" };
  const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex');
  const rapport = { id, at: Date.now(), qui: str(b.qui, 60) || 'anonyme', slug: str(b.slug, 80), version: str(b.version, 20), section: str(b.section, 40), texte, images };
  // Réponse du joueur à une réponse du staff : on garde ce à quoi il répond.
  if (b.re) { rapport.re = str(b.re, 30); rapport.reTexte = str(b.reTexte, 400); rapport.reBy = str(b.reBy, 80); }
  const tc = techClean(b.tech); if (tc) rapport.tech = tc;
  try {
    const r = await ghPut(where.token, where.dir + id + '.json', seal(rapport, id), null, 'Rapport de bug ' + id, where.repo);
    if (!r.ok) return { ok: false, error: "GitHub n'a pas accepté l'envoi, réessaie" };
    return { ok: true, id };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}
// Infos techniques jointes au rapport (version de Windows, mémoire, fin du journal de Team Manager eSport, dernières erreurs).
function techClean(t) {
  if (!t || typeof t !== 'object') return null;
  const o = {};
  for (const k of ['windows', 'arch', 'ram', 'electron', 'fire', 'uptime', 'ecran', 'langue', 'crash']) if (t[k] != null) o[k] = str(t[k], 160);
  if (t.log) o.log = String(t.log).slice(-12000);
  if (Array.isArray(t.errs)) o.errs = t.errs.slice(-20).map((e) => str(e, 400)).filter(Boolean);
  return Object.keys(o).length ? o : null;
}
async function listBugs() {
  if (!coachState().coach) return { ok: false, error: 'réservé au coach' };
  const where = await bugRepo();
  if (!where) return { ok: true, bugs: [], info: "jeton d'équipe pas encore activé" };
  try {
    const r = await http(apiOf(where.repo) + nsPath(where.dir).replace(/\/$/, '') + '?ref=main', { headers: ghHeaders(where.token) });
    if (r.status === 404) return { ok: true, bugs: [] };
    if (!r.ok) throw new Error('GitHub a refusé la lecture (' + r.status + ')');
    const files = (await r.json()).filter((f) => /\.json$/.test(f.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 40);
    const bugs = [];
    for (const f of files) {
      try { const box = await readPublic(where.dir + f.name, where.repo, where.token); if (box) bugs.push(open(box)); } catch (e) { /* illisible : ignoré */ }
    }
    return { ok: true, bugs };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}
async function closeBug(id) {
  if (!coachState().coach) return { ok: false, error: 'réservé au coach' };
  if (!/^[0-9]{14}-[a-f0-9]{6}$/.test(String(id || ''))) return { ok: false, error: 'rapport inconnu' };
  const where = await bugRepo();
  if (!where) return { ok: false, error: "jeton d'équipe pas encore activé" };
  try {
    const r = await http(apiOf(where.repo) + nsPath(where.dir + id + '.json') + '?ref=main', { headers: ghHeaders(where.token) });
    if (!r.ok) return { ok: true };
    const j = await r.json();
    const d = await http(apiOf(where.repo) + nsPath(where.dir + id + '.json'), { method: 'DELETE', headers: { ...ghHeaders(where.token), 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Bug réglé ' + id, sha: j.sha, branch: 'main' }) });
    if (!d.ok) throw new Error('GitHub a refusé la suppression (' + d.status + ')');
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

// ---------- Centre des rapports de bug (Admin) : toutes les équipes lisibles depuis ce PC ----------
// Chaque équipe a son dossier bugs/ (Alpha à la racine, les autres dans equipes/<id>/), chiffré avec SA clé.
// bugs/etat.json garde le suivi : « en cours » (qui s'en occupe) et les rapports réglés des 60 derniers jours.
const BUG_ETAT = 'bugs/etat.json';
function bugTeamsHere() {
  const raw = getRaw() || {}, cur = getConfig().team_id || '', out = [];
  const k = teamKey();
  if (k) out.push({ id: cur || 'alpha', name: cur ? (((raw.equipes || {})[cur] || {}).equipe || cur) : (raw.equipe || 'Alpha'), key: k, pre: cur ? 'equipes/' + cur + '/' : '' });
  for (const [id, hex] of Object.entries(otherKeys())) {
    if (id === cur || id === 'alpha' || !(raw.equipes || {})[id]) continue;
    out.push({ id, name: raw.equipes[id].equipe || id, key: Buffer.from(hex, 'hex'), pre: 'equipes/' + id + '/' });
  }
  return out;
}
// Toutes les équipes que ce PC peut lire, quelle que soit la vue ouverte : l'équipe affichée, les autres (vue Alpha),
// celles du code coach multi-équipes (FIRE compris quand on est dans la vue MEJAÏ CLICK) et celles activées par le créateur.
function teamsReach() {
  const raw = getRaw() || {}, out = bugTeamsHere(), has = new Set(out.map((t) => t.id));
  const add = (id, hex) => {
    const tid = id || 'alpha';
    if (!hex || has.has(tid) || (tid !== 'alpha' && !(raw.equipes || {})[tid])) return;
    try { out.push({ id: tid, name: tid === 'alpha' ? (raw.equipe || 'Alpha') : (raw.equipes[tid].equipe || tid), key: Buffer.isBuffer(hex) ? hex : Buffer.from(String(hex), 'hex'), pre: tid === 'alpha' ? '' : 'equipes/' + tid + '/' }); has.add(tid); } catch (e) { /* clé illisible */ }
  };
  const m = multiOn(); if (m) for (const [id, hex] of Object.entries(m.teams || {})) add(id, hex);
  if (adminOn()) { try { for (const [id, hex] of Object.entries(teamKeys())) add(id, hex); } catch (e) { /* */ } }
  return out;
}
// Demandes d'entrée en attente dans toutes ces équipes (le carnet de bord les montre toutes, dans n'importe quelle vue).
async function demandesAll() {
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: true, cur: getConfig().team_id || 'alpha', teams: [] };
  const tok = await teamToken().catch(() => null);
  const teams = await Promise.all(teamsReach().map(async (t) => {
    try {
      const b = await readPublic(t.pre + MEMBRES, dr, tok); const d = b ? openWith(t.key, b) : null;
      return { id: t.id, name: t.name, attente: (d && Array.isArray(d.membres) ? d.membres : []).map(cleanMembre).filter(Boolean).filter((m) => m.statut === 'attente') };
    } catch (e) { return { id: t.id, name: t.name, attente: [], erreur: 'lecture impossible' }; }
  }));
  return { ok: true, cur: getConfig().team_id || 'alpha', teams };
}
const bugHubOk = () => !!(coachState().coach || adminOn() || multiOn());
async function bugEtatRead(t, tok, dr) {
  try { const b = await readPublic(t.pre + BUG_ETAT, dr, tok); const d = b ? openWith(t.key, b) : null; return { s: (d && d.s) || {}, regles: (d && Array.isArray(d.regles)) ? d.regles : [] }; }
  catch (e) { return { s: {}, regles: [] }; }
}
async function bugEtatWrite(t, tok, dr, fn) {
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, t.pre + BUG_ETAT, dr);
    let d = null; try { d = cur && cur.json ? openWith(t.key, cur.json) : null; } catch (e) { d = null; }
    const base = { s: (d && d.s) || {}, regles: (d && Array.isArray(d.regles)) ? d.regles : [] };
    const next = fn(base);
    next.regles = next.regles.filter((x) => Date.now() - (Number(x.fin) || 0) < 60 * 86400000).slice(0, 60);
    const r = await ghPut(tok, t.pre + BUG_ETAT, sealWith(t.key, next, BUG_ETAT), cur && cur.sha, 'Suivi des rapports de bug', dr);
    if (r.ok) return next;
  }
  throw new Error('le suivi a changé pendant l’envoi, réessaie');
}
async function bugHubCtx(team) {
  if (!bugHubOk()) return { error: 'réservé au coach et au créateur' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken().catch(() => null) : null;
  if (!dr || !tok) return { error: "Team Manager eSport n'est pas connecté au dépôt de l'équipe" };
  const teams = bugTeamsHere();
  if (team === undefined) return { dr, tok, teams };
  const t = teams.find((x) => x.id === team);
  return t ? { dr, tok, t } : { error: 'équipe inconnue sur ce PC' };
}
async function bugsHub() {
  const c = await bugHubCtx();
  if (c.error) return { ok: false, error: c.error, teams: [] };
  const out = [];
  for (const t of c.teams) {
    const one = { id: t.id, name: t.name, bugs: [], regles: [], error: '' };
    try {
      const r = await http(apiOf(c.dr) + t.pre + 'bugs?ref=main', { headers: ghHeaders(c.tok) });
      if (r.ok) {
        const files = (await r.json()).filter((f) => /^\d{14}-[a-f0-9]{6}\.json$/.test(f.name)).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 40);
        const etat = await bugEtatRead(t, c.tok, c.dr);
        for (const f of files) {
          try { const box = await readPublic(t.pre + 'bugs/' + f.name, c.dr, c.tok); if (box) { const b = openWith(t.key, box); const e = etat.s[b.id] || {}; one.bugs.push({ ...b, statut: e.statut === 'encours' ? 'encours' : 'nouveau', suivi: e.by || '', suiviAt: e.at || 0 }); } }
          catch (e) { /* illisible : ignoré */ }
        }
        one.regles = etat.regles;
      } else if (r.status !== 404) one.error = 'lecture refusée (' + r.status + ')';
    } catch (e) { one.error = String((e && e.message) || e); }
    out.push(one);
  }
  return { ok: true, teams: out };
}
async function bugStatut(team, id, statut, by) {
  if (!/^[0-9]{14}-[a-f0-9]{6}$/.test(String(id || ''))) return { ok: false, error: 'rapport inconnu' };
  const c = await bugHubCtx(String(team || ''));
  if (c.error) return { ok: false, error: c.error };
  try {
    await bugEtatWrite(c.t, c.tok, c.dr, (d) => { if (statut === 'encours') d.s[id] = { statut: 'encours', by: str(by, 80), at: Date.now() }; else delete d.s[id]; return d; });
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Répondre (la personne reçoit une notification) et/ou classer « réglé » un rapport de n'importe quelle équipe lisible.
async function bugAnswer(o) {
  o = o || {};
  const id = String(o.id || '');
  if (!/^[0-9]{14}-[a-f0-9]{6}$/.test(id)) return { ok: false, error: 'rapport inconnu' };
  const c = await bugHubCtx(String(o.team || ''));
  if (c.error) return { ok: false, error: c.error };
  const { t, tok, dr } = c;
  const slug = str(o.slug, 80), texte = str(o.texte, 2000), regle = o.statut !== 'info', by = str(o.by, 80);
  try {
    if (slug && texte) {
      const rp = bugRepPath(slug);
      const rep = { id: Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), bug: id, at: Date.now(), by, texte, statut: regle ? 'regle' : 'info', extrait: str(o.extrait, 300), version: str(o.version, 20) };
      let done = false;
      for (let i = 0; i < 4 && !done; i++) {
        const cur = await ghGet(tok, t.pre + rp, dr);
        let d = null; try { d = cur && cur.json ? openWith(t.key, cur.json) : null; } catch (e) { d = null; }
        const r = await ghPut(tok, t.pre + rp, sealWith(t.key, { slug, list: [rep].concat(d && Array.isArray(d.list) ? d.list : []).slice(0, 30) }, rp), cur && cur.sha, 'Réponse à un rapport de bug', dr);
        done = !!r.ok;
      }
      if (!done) throw new Error('la réponse n’a pas pu être envoyée, réessaie');
    } else if (!regle) return { ok: false, error: 'écris une réponse' };
    if (regle) {
      const fp = t.pre + 'bugs/' + id + '.json';
      const r = await http(apiOf(dr) + fp + '?ref=main', { headers: ghHeaders(tok) });
      if (r.ok) {
        const j = await r.json();
        const d = await http(apiOf(dr) + fp, { method: 'DELETE', headers: { ...ghHeaders(tok), 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Bug réglé ' + id, sha: j.sha, branch: 'main' }) });
        if (!d.ok) throw new Error('GitHub a refusé de retirer le rapport (' + d.status + ')');
      }
      await bugEtatWrite(t, tok, dr, (e) => { delete e.s[id]; e.regles = [{ id, qui: str(o.qui, 80), texte: str(o.extrait, 200), at: Number(o.at) || 0, fin: Date.now(), by, reponse: slug && texte ? str(texte, 200) : '' }].concat(e.regles.filter((x) => x.id !== id)); return e; });
    }
    journalAdd('bug', (regle ? 'Rapport de bug réglé' : 'Réponse à un rapport de bug') + ' (' + t.name + (o.qui ? ', ' + str(o.qui, 40) : '') + ')', by).catch(() => {});
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

// ---------- Journal des actions admin ----------
// Qui a publié quoi, et quand. Chaque publication de la personnalisation garde aussi une copie signée de l'état
// d'AVANT dans admin/historique/ : le créateur ou un admin peut y revenir en un clic.
const JOURNAL = 'admin/journal.json';
const histPath = (at) => 'admin/historique/' + String(Number(at) || 0) + '.json';
function actorName(fallback) {
  try {
    if (adminOn()) return 'Créateur';
    const c = devCert(); if (c && c.who) return String(c.who).slice(0, 60) + (c.niveau === 'admin' ? ' (admin)' : ' (dev)');
  } catch (e) { /* */ }
  return String(fallback || 'admin').slice(0, 60);
}
async function journalAdd(kind, what, who, extra) {
  try {
    const e = { id: Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), at: Date.now(), kind: str(kind, 20), what: str(what, 240), by: actorName(who), ...(extra || {}) };
    await teamWrite(JOURNAL, (d) => ({ list: [e].concat(d && Array.isArray(d.list) ? d.list : []).slice(0, 300) }), 'Journal admin');
    return { ok: true, e };
  } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
}
async function journalGet() {
  if (!adminLike() && !(devCert() || {}).niveau) return { ok: false, error: 'réservé aux admins', list: [] };
  try { const d = await teamRead(JOURNAL); return { ok: true, list: d && Array.isArray(d.list) ? d.list : [] }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), list: [] }; }
}
// Ce qui change entre deux personnalisations, en mots simples.
const CFG_PARTS = { brand: 'nom de l’app', font: 'police', accent: 'couleur', theme: 'thème', css: 'CSS avancé', hide: 'rubriques cachées', rename: 'noms des rubriques', groups: 'menu', hero: 'textes des rubriques', fun: 'phrases d’accueil', pages: 'pages perso', bans: 'bannissements', shop: 'boutique', captureOk: 'captures d’écran', fxOff: 'fonds animés', petsOff: 'compagnons', captureBlock: 'anti-capture', works: 'rubriques en travaux' };
function cfgDiff(a, b) {
  a = a || {}; b = b || {};
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
  return keys.map((k) => CFG_PARTS[k] || k);
}
async function cfgSnapshot(a) {
  try {
    const dr = getConfig().data_repo || null; const tok = dr ? await teamToken() : null; if (!dr || !tok || !a) return;
    const p = histPath(a.at); const cur = await ghGet(tok, p, dr).catch(() => null); if (cur) return;
    await ghPut(tok, p, { v: 1, team: seal(a, p) }, null, 'Historique de la personnalisation', dr);
  } catch (e) { /* l'historique est un plus : il ne bloque jamais la publication */ }
}
async function appCfgCurrent(tok, dr) {
  try { const f = await readPublic(APPCFG, dr, tok); const a = f && f.team ? open(f.team) : null; return a && appCfgVerify(a) ? a : null; } catch (e) { return null; }
}
async function journalRestore(id, who) {
  if (!adminLike()) return { ok: false, error: 'réservé au créateur et aux admins' };
  const j = await journalGet(); const e = (j.list || []).find((x) => x.id === id);
  if (!e || !e.avant) return { ok: false, error: 'pas de copie de l’état d’avant pour ce changement' };
  try {
    const dr = getConfig().data_repo || null; const tok = dr ? await teamToken() : null;
    if (!dr || !tok) return { ok: false, error: "Team Manager eSport n'est pas connecté à l'équipe" };
    const f = await readPublic(histPath(e.avant), dr, tok);
    const a = f && f.team ? open(f.team) : null;
    if (!a || !appCfgVerify(a)) return { ok: false, error: 'copie introuvable ou abîmée' };
    const r = await appCfgPost(a.cfg, who, { label: 'Retour à l’état du ' + new Date(Number(a.at)).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) });
    return r;
  } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
}
// Activité (version de Team Manager eSport, dernière présence) des membres d'une autre équipe, pour « Qui est à jour ».
async function activityOf(id, slugs) {
  if (!adminOn() && !multiOn() && !coachState().coach) return { ok: false, error: 'réservé au staff' };
  const hex = otherKeys()[id]; const dr = getConfig().data_repo || null;
  if (!hex || !dr) return { ok: false, error: 'équipe non activée sur ce PC' };
  const tok = await teamToken().catch(() => null); const key = Buffer.from(hex, 'hex'); const out = {};
  await Promise.all((Array.isArray(slugs) ? slugs : []).map(String).slice(0, 40).map(async (sl) => {
    try { const b = await readPublic('equipes/' + id + '/' + actPath(sl), dr, tok); const d = b ? openWith(key, b) : null; if (d) out[sl] = { vu: d.vu || 0, v: d.v || '' }; } catch (e) { /* illisible */ }
  }));
  return { ok: true, act: out };
}

// Réponses aux rapports de bug : le coach répond, la personne reçoit une notification dans son appli.
// Un petit fichier par membre (chiffré avec le code d'équipe), écrit par le coach, lu par la personne.
const bugRepPath = (slug) => 'bugs/reponses/' + crypto.createHash('sha256').update(String(slug)).digest('hex').slice(0, 24) + '.json';
async function bugReply(o) {
  if (!coachState().coach) return { ok: false, error: 'réservé au coach' };
  o = o || {};
  const slug = str(o.slug, 80), texte = str(o.texte, 2000);
  if (!slug) return { ok: false, error: 'on ne sait pas qui a envoyé ce rapport' };
  if (!texte) return { ok: false, error: 'écris une réponse' };
  const statut = o.statut === 'info' ? 'info' : 'regle';
  const rep = { id: Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), bug: str(o.bug, 30), at: Date.now(), by: str(o.by, 80), texte, statut, extrait: str(o.extrait, 300), version: str(o.version, 20) };
  try {
    await teamWrite(bugRepPath(slug), (d) => ({ slug, list: [rep].concat(d && Array.isArray(d.list) ? d.list : []).slice(0, 30) }), 'Réponse à un rapport de bug');
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  if (statut === 'regle' && rep.bug) { const c = await closeBug(rep.bug); if (!c.ok) return { ok: true, rep, warn: 'réponse envoyée, mais le rapport n’a pas pu être retiré : ' + c.error }; }
  return { ok: true, rep };
}
async function bugReplies(slug) {
  slug = String(slug || '').slice(0, 80);
  if (!slug) return { ok: true, list: [] };
  try { const d = await teamRead(bugRepPath(slug)); return { ok: true, list: d && Array.isArray(d.list) ? d.list : [] }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), list: [] }; }
}

// ---------- Revue de parties partagée avec l'équipe (dépôt de données, chiffré avec le code d'équipe) ----------
const REVUES = 'revues/index.json';
const revId = (x) => (/^\d{10,16}$/.test(String(x)) ? String(x) : null);
function cleanNote(n) {
  if (!n || typeof n !== 'object') return null;
  const strokes = Array.isArray(n.draw) ? n.draw.slice(0, 30).map((st) => (Array.isArray(st.p) ? { c: String(st.c || '#ff6b3d').replace(/[^#0-9a-fA-F]/g, '').slice(0, 7), p: st.p.slice(0, 400).map((q) => [Math.max(0, Math.min(1, Number(q[0]) || 0)), Math.max(0, Math.min(1, Number(q[1]) || 0))].map((v) => Math.round(v * 1000) / 1000)) } : null)).filter(Boolean) : [];
  return { id: String(n.id || '').replace(/[^\w-]/g, '').slice(0, 24) || crypto.randomBytes(4).toString('hex'), t: Math.max(0, Math.min(7200, Number(n.t) || 0)), by: String(n.by || '').slice(0, 80), text: String(n.text || '').slice(0, 600), at: Number(n.at) || Date.now(), draw: strokes, ...(Number(n.fight) >= 0 && n.fight != null ? { fight: Math.round(Number(n.fight)) } : {}) };
}
async function revues() {
  try { const d = await teamRead(REVUES); return { ok: true, list: (d && Array.isArray(d.list) ? d.list : []).slice(0, 200) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), list: [] }; }
}
async function revueGet(id) {
  id = revId(id); if (!id) return null;
  try { return await teamRead('revues/' + id + '.json'); } catch (e) { return null; }
}
async function revueShare(game, who, shots) {
  const id = revId(game && game.id); if (!id) return { ok: false, error: 'partie invalide' };
  const txt = JSON.stringify(game); if (txt.length > 900000) return { ok: false, error: 'partie trop longue à partager' };
  try {
    const g = JSON.parse(txt); delete g.vod; g.notes = (g.notes || []).map(cleanNote).filter(Boolean).slice(-300); g.par = String(who || '').slice(0, 80);
    // Images de la vidéo aux moments clés (pour l'analyse IA du coach) : fichier à part, la vidéo reste sur le PC du joueur.
    const sh = cleanShots(shots);
    if (sh.length) { await teamWrite('revues/' + id + '-img.json', () => ({ shots: sh }), 'Images de revue'); g.shots = sh.length; }
    await teamWrite('revues/' + id + '.json', (cur) => ({ ...g, ia: (cur && cur.ia) || g.ia || null, notes: mergeNotes((cur && cur.notes) || [], g.notes) }), 'Revue partagée');
    const meP = (g.players || []).find((p) => p.n === g.me) || {};
    const item = { id, par: g.par, at: Date.now(), start: g.start, mode: g.mode, queue: g.queue, me: g.me, champ: meP.c || '', duration: g.duration, result: g.result, shots: g.shots || 0 };
    await teamWrite(REVUES, (cur) => { const old = ((cur && cur.list) || []).find((x) => x.id === id); return { list: [{ ...item, ...(old && old.ia ? { ia: old.ia } : {}) }].concat(((cur && cur.list) || []).filter((x) => x.id !== id)).slice(0, 200) }; }, 'Liste des revues');
    activityPush(who, [{ t: Date.now(), k: 'app', d: 'Revue de partie partagée' }]).catch(() => {});
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
function cleanShots(a) {
  if (!Array.isArray(a)) return [];
  let total = 0;
  const out = [];
  for (const x of a.slice(0, 10)) {
    const img = typeof (x && x.img) === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(x.img) ? x.img : '';
    if (!img || img.length > 120000 || total + img.length > 650000) continue;
    total += img.length;
    out.push({ t: Math.max(0, Math.min(7200, Math.round(Number(x.t) || 0))), why: String(x.why || '').slice(0, 120), img });
  }
  return out;
}
async function revueShots(id) {
  id = revId(id); if (!id) return [];
  try { const d = await teamRead('revues/' + id + '-img.json'); return cleanShots(d && d.shots); } catch (e) { return []; }
}
// Analyse IA d'une partie (coach uniquement : c'est sa clé Claude). Le contexte texte vient de la Revue,
// les images de la vidéo de la game. Le résultat est rangé avec la revue, visible par toute l'équipe.
const IA_SYS = `Tu es l'analyste vidéo d'une équipe amateur de League of Legends (niveau visé : progresser vite). On te donne le déroulé d'une partie (joueurs, kills, objectifs, combats, positions, tableau aux moments clés) et des images de la vidéo de la partie à ces moments.
Analyse comme un coach pro qui fait une revue VOD avec le joueur indiqué (« moi ») : décisions, placement, timing des objectifs, vision, combats, macro. Sois concret, cite les instants (en secondes de jeu), explique le POURQUOI et ce qu'il fallait faire à la place. Ne juge que ce que les données et les images montrent ; si une image est floue ou ne montre pas la scène, dis-le plutôt que d'inventer. Pas de classement entre joueurs, ton bienveillant mais franc. Écris en français. Vocabulaire : garde les mots de LoL que tous les joueurs utilisent (back, wave, lane, push, freeze, bounce, crash, drake, soul, Herald, scuttle, ward, pink, dive, gank, roam, fight, item, ult, cooldown), jamais leur traduction (rentrer, vague, voie, pousser, dragon, balise, plongée…).
Réponds UNIQUEMENT avec un objet JSON :
{"resume":"3 à 5 phrases sur la partie et ce qui l'a décidée",
 "points_forts":["…", "…"],
 "moments":[{"t":secondes,"type":"erreur|bien|decision","titre":"court","analyse":"ce qui se passe et pourquoi","conseil":"ce qu'il fallait faire"}],
 "combats":[{"t":secondes,"verdict":"gagné|perdu|égal","pourquoi":"…"}],
 "a_travailler":[{"titre":"…","exercice":"exercice concret à faire en game ou en training"}]}
Entre 5 et 10 moments, 2 à 4 axes à travailler.`;
function cleanIa(j) {
  const s = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  const t = (x) => Math.max(0, Math.min(7200, Math.round(Number(x) || 0)));
  return {
    resume: s(j.resume, 1500),
    points_forts: (Array.isArray(j.points_forts) ? j.points_forts : []).map((x) => s(x, 300)).filter(Boolean).slice(0, 6),
    moments: (Array.isArray(j.moments) ? j.moments : []).map((m) => ({ t: t(m && m.t), type: ['erreur', 'bien', 'decision'].includes(m && m.type) ? m.type : 'decision', titre: s(m && m.titre, 120), analyse: s(m && m.analyse, 900), conseil: s(m && m.conseil, 600) })).filter((m) => m.titre || m.analyse).sort((a, b) => a.t - b.t).slice(0, 14),
    combats: (Array.isArray(j.combats) ? j.combats : []).map((c) => ({ t: t(c && c.t), verdict: s(c && c.verdict, 12), pourquoi: s(c && c.pourquoi, 600) })).filter((c) => c.pourquoi).slice(0, 14),
    a_travailler: (Array.isArray(j.a_travailler) ? j.a_travailler : []).map((x) => ({ titre: s(x && x.titre, 120), exercice: s(x && x.exercice, 600) })).filter((x) => x.titre).slice(0, 5),
  };
}
async function revueIa(req, who) {
  const c = readSecret('coach.bin') || {};
  if (!coachState().coach) return { ok: false, error: 'réservé au coach' };
  if (!c.anthropic) return { ok: false, error: "ajoute d'abord la clé de l'API Claude dans les réglages coach" };
  const ctx = str(req && req.ctx, 60000);
  if (!ctx) return { ok: false, error: 'partie vide' };
  let shots = cleanShots(req.shots);
  if (!shots.length && req.src === 'team') shots = await revueShots(req.id);
  const content = [{ type: 'text', text: ctx }];
  for (const x of shots) {
    content.push({ type: 'text', text: `Image de la vidéo à ${Math.floor(x.t / 60)}:${String(x.t % 60).padStart(2, '0')} (${x.t} s)${x.why ? ' — ' + x.why : ''} :` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: x.img.split(',')[1] } });
  }
  if (!shots.length) content.push({ type: 'text', text: '(Pas d\'images de la vidéo pour cette partie : analyse à partir des données seulement.)' });
  try {
    const j = await claude(c.anthropic, { model: MODEL, max_tokens: 8000, system: IA_SYS, messages: [{ role: 'user', content }] });
    const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const ia = { ...cleanIa(pickJson(text)), at: Date.now(), par: String(who || '').slice(0, 80), images: shots.length };
    if (req.src === 'team' && revId(req.id)) {
      const id = revId(req.id);
      await teamWrite('revues/' + id + '.json', (cur) => { if (!cur) throw new Error('revue introuvable'); return { ...cur, ia }; }, 'Analyse IA de revue');
      // Marquée « analysée » dans la liste : les PC des coachs savent ce qui reste à faire.
      await teamWrite(REVUES, (cur) => ({ list: ((cur && cur.list) || []).map((x) => (x.id === id ? { ...x, ia: ia.at } : x)) }), 'Liste des revues').catch(() => {});
    }
    return { ok: true, ia };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Scrims : séances d'entraînement contre d'autres équipes (chiffré avec le code d'équipe) ----------
const SCRIMS = 'scrims.json';
function cleanScrim(x) {
  if (!x || typeof x !== 'object') return null;
  const t = (v, n) => String(v || '').trim().slice(0, n);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(x.date)) ? String(x.date) : new Date().toISOString().slice(0, 10);
  const games = (Array.isArray(x.games) ? x.games : []).slice(0, 12).map((g) => ({
    rid: /^\d{10,16}$/.test(String(g && g.rid)) ? String(g.rid) : null,
    res: g && (g.res === 'win' || g.res === 'lose') ? g.res : '',
    side: g && (g.side === 'bleu' || g.side === 'rouge') ? g.side : '',
    notes: t(g && g.notes, 600),
  }));
  return { id: String(x.id || '').replace(/[^\w-]/g, '').slice(0, 24) || crypto.randomBytes(5).toString('hex'), date, adv: t(x.adv, 60) || 'Adversaire', format: t(x.format, 20), games, notes: t(x.notes, 2000), by: t(x.by, 80), at: Number(x.at) || Date.now() };
}
async function scrims() {
  try { const d = await teamRead(SCRIMS); return { ok: true, list: (d && Array.isArray(d.list) ? d.list : []).map(cleanScrim).filter(Boolean) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), list: [] }; }
}
async function scrimSave(op, who) {
  if (coachState().remplacant) return { ok: false, error: 'réservé à l’équipe principale' };
  try {
    const d = await teamWrite(SCRIMS, (cur) => {
      let list = (cur && Array.isArray(cur.list) ? cur.list : []).map(cleanScrim).filter(Boolean);
      if (op && op.del) list = list.filter((x) => x.id !== String(op.del));
      else { const sc = cleanScrim({ ...(op && op.scrim), by: (op && op.scrim && op.scrim.by) || who, at: Date.now() }); if (!sc) throw new Error('scrim invalide'); list = [sc].concat(list.filter((x) => x.id !== sc.id)); }
      list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.at - a.at);
      return { list: list.slice(0, 400) };
    }, op && op.del ? 'Scrim supprimé' : 'Scrim enregistré');
    return { ok: true, list: d.list };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Stats de l'équipe partagées (pour la version téléphone, qui ne peut pas lire dpm.lol) ----------
// Les PC de l'équipe publient un instantané compressé et chiffré sur la branche « stats » du dépôt de données.
// Un seul commit sans historique (remplacé à chaque fois) : le dépôt ne grossit pas.
const zlib = require('zlib');
function sealGz(obj, id) {
  const key = teamKey();
  if (!key) throw new Error("code d'équipe manquant");
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(id));
  const data = Buffer.concat([c.update(zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'))), c.final()]);
  return { v: 2, gz: 1, id, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}
function openGz(box) {
  const key = teamKey();
  if (!key) throw new Error("code d'équipe manquant");
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAAD(Buffer.from(box.id));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  const raw = Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]);
  return JSON.parse((box.gz ? zlib.gunzipSync(raw) : raw).toString('utf8'));
}
const gitApi = (repo) => 'https://api.github.com/repos/' + repo + '/git/';
// Une branche d'instantané par équipe (« stats » pour l'équipe FIRE, « stats-bravo »…) : avant, MEJAÏ CLICK écrasait celui de FIRE.
const statsBranch = () => { const t = getConfig().team_id; return t ? 'stats-' + t : 'stats'; };
async function statsAge() {
  const dr = getConfig().data_repo; const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return null;
  const r = await http(gitApi(dr) + 'ref/heads/' + statsBranch(), { headers: ghHeaders(tok) }, 15000);
  if (r.status === 404) return Infinity;
  if (!r.ok) return null;
  const c = await http(gitApi(dr) + 'commits/' + (await r.json()).object.sha, { headers: ghHeaders(tok) }, 15000);
  if (!c.ok) return null;
  return Date.now() - new Date((await c.json()).committer.date).getTime();
}
async function statsPush(payload, who, minAgeMs) {
  if (!teamKey() || coachState().remplacant) return { ok: false, error: 'réservé à l’équipe principale' };
  const dr = getConfig().data_repo; const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: 'jeton d’équipe absent' };
  try {
    const age = await statsAge();
    // Instantané récent : on ne le remplace pas, sauf s'il est illisible avec la clé de l'équipe (écrit par une autre équipe).
    if (age != null && age < (Number(minAgeMs) || 45 * 60000)) { const cur = await statsGet().catch(() => null); if (cur && cur.ok) return { ok: true, skipped: true }; }
    const box = sealGz({ ...payload, at: Date.now(), by: String(who || '').slice(0, 80) }, 'stats');
    const H = { ...ghHeaders(tok), 'content-type': 'application/json' };
    const post = async (what, body) => { const r = await http(gitApi(dr) + what, { method: 'POST', headers: H, body: JSON.stringify(body) }, 60000); if (!r.ok) throw new Error('GitHub a refusé (' + what + ' ' + r.status + ')'); return r.json(); };
    const blob = await post('blobs', { content: Buffer.from(JSON.stringify(box), 'utf8').toString('base64'), encoding: 'base64' });
    const br = statsBranch();
    const tree = await post('trees', { tree: [{ path: nsPath('stats.json'), mode: '100644', type: 'blob', sha: blob.sha }] });
    const commit = await post('commits', { message: 'Stats de l’équipe (instantané)', tree: tree.sha, parents: [] });
    const up = await http(gitApi(dr) + 'refs/heads/' + br, { method: 'PATCH', headers: H, body: JSON.stringify({ sha: commit.sha, force: true }) }, 20000);
    if (!up.ok) await post('refs', { ref: 'refs/heads/' + br, sha: commit.sha });
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function statsGet() {
  const dr = getConfig().data_repo; const tok = dr ? await teamToken() : null;
  if (!dr || !teamKey()) return { ok: false, error: "code d'équipe manquant" };
  try {
    const box = await readPublic('stats.json', dr, tok, statsBranch());
    if (!box) return { ok: false, error: 'aucune stat partagée pour l’instant : un PC de l’équipe doit ouvrir Team Manager eSport' };
    return { ok: true, ...openGz(box) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Puzzle du jour : nouvelles situations créées par l'IA (PC d'un coach), partagées avec l'équipe ----------
// Les joueurs qui ont (presque) tout fait envoient une demande ; le PC d'un coach crée un lot de situations inédites,
// de plus en plus difficiles jusqu'au niveau 5 (Pro), puis continue au niveau 5.
const PUZ_BANK = 'puzzles/banque.json', PUZ_REQ = 'puzzles/demandes.json';
const PUZ_TH = ['macro', 'obj', 'jungle', 'lane', 'vision', 'fight', 'wave', 'mental'];
const PUZ_ROLES = ['all', 'top', 'jungle', 'mid', 'adc', 'support'];
const PUZ_STYLES = ['agressif', 'prudent', 'macro', 'equipe', 'tempo', 'scaling'];
const PUZ_SPOTS = ['baseB', 'baseR', 'topB1', 'topR1', 'topMid', 'topB2', 'topR2', 'midB1', 'midR1', 'mid', 'midB2', 'midR2', 'botB1', 'botR1', 'botMid', 'botB2', 'botR2', 'drag', 'baron',
  'bBlue', 'bRed', 'bRapt', 'bKrug', 'bGromp', 'bWolf', 'rBlue', 'rRed', 'rRapt', 'rKrug', 'rGromp', 'rWolf', 'rivTop', 'rivBot', 'tribB', 'tribR', 'pixTop', 'pixBot', 'scuttleTop', 'scuttleBot', 'bushBotRiv', 'bushTopRiv'];
function cleanPuzzle(x, champs) {
  if (!x || typeof x !== 'object') return null;
  const s = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const pos = (v) => (typeof v === 'string' && PUZ_SPOTS.includes(v) ? v : Array.isArray(v) && v.length === 2 ? [Math.max(0, Math.min(1000, Math.round(Number(v[0]) || 0))), Math.max(0, Math.min(1000, Math.round(Number(v[1]) || 0)))] : null);
  const ch = (c) => { const id = String(c || '').replace(/[^A-Za-z]/g, ''); return !champs || champs.has(id) ? id : null; };
  const a = (Array.isArray(x.a) ? x.a : []).slice(0, 5).map((r) => ({ txt: s(r && r.txt, 220), v: ['P', 'O', 'X'].includes(r && r.v) ? r.v : '', s: PUZ_STYLES.includes(r && r.s) ? r.s : 'macro', e: s(r && r.e, 700) })).filter((r) => r.txt && r.v && r.e);
  if (a.length < 3 || !a.some((r) => r.v === 'P') || !a.some((r) => r.v === 'X')) return null;
  let map = null;
  if (x.map && typeof x.map === 'object') {
    const side = (l) => (Array.isArray(l) ? l : []).slice(0, 5).map((e) => (Array.isArray(e) ? [ch(e[0]), pos(e[1]), e[2] ? 1 : 0] : null)).filter((e) => e && e[0] && e[1]).map((e) => (e[2] ? e : e.slice(0, 2)));
    map = { b: side(x.map.b), r: side(x.map.r), w: (Array.isArray(x.map.w) ? x.map.w : []).slice(0, 8).map((e) => (Array.isArray(e) ? [pos(e[0]), e[1] === 'r' ? 'r' : 'b'] : null)).filter((e) => e && e[0]) };
    if (!map.b.length && !map.r.length) map = null;
  }
  const out = { id: 'g' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), gen: 1, th: PUZ_TH.includes(x.th) ? x.th : 'macro', role: PUZ_ROLES.includes(x.role) ? x.role : 'all',
    d: Math.max(1, Math.min(5, Math.round(Number(x.d) || 3))), t: s(x.t, 8), titre: s(x.titre, 80), sit: s(x.sit, 900), map, q: s(x.q, 160) || 'Que fais-tu ?', a };
  return out.titre && out.sit ? out : null;
}
async function puzzleBank() {
  try { const d = await teamRead(PUZ_BANK); return { ok: true, list: (d && Array.isArray(d.list) ? d.list : []).slice(-2000) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e), list: [] }; }
}
async function puzzleRequest(slug, level, have) {
  if (coachState().remplacant) return { ok: false };
  try {
    await teamWrite(PUZ_REQ, (cur) => {
      const list = ((cur && cur.list) || []).filter((r) => Date.now() - (r.at || 0) < 7 * 864e5);
      if (list.some((r) => !r.done && r.slug === slug && r.level >= level)) return { list };
      return { list: list.concat({ slug: String(slug || '').slice(0, 80), level: Math.max(1, Math.min(5, Number(level) || 3)), have: Number(have) || 0, at: Date.now(), done: 0 }).slice(-100) };
    }, 'Demande de puzzles');
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
const PUZ_SYS = `Tu crées des puzzles de décision League of Legends (Faille de l'invocateur) pour une équipe amateur qui veut progresser vite. Chaque puzzle : une situation de partie réaliste et précise, une question, 4 réponses.
Règles :
- Situations INÉDITES : jamais une reformulation des titres déjà existants qu'on te donne.
- Plusieurs réponses peuvent être « ce qu'un pro ferait » (verdict P) selon le style et la lecture de la partie (agressif, prudent, macro, jeu d'équipe, tempo, scaling) ; au moins UNE réponse mauvaise (verdict X) obligatoire ; « O » = jouable mais pas optimal.
- Chaque réponse a une explication « lecture pro » (e) : pourquoi, et quand ce choix est bon ou mauvais. Concret, 2 à 4 phrases, en français, tutoiement.
- Vocabulaire : garde les mots de LoL que tous les joueurs utilisent (back, wave, lane, push, freeze, bounce, crash, drake, soul, Herald, scuttle, ward, pink, dive, gank, roam, fight, item, ult, cooldown), jamais leur traduction (rentrer, vague, voie, pousser, dragon, balise, plongée…).
- Pas de chiffres de patch précis (dégâts, temps de réapparition exacts) : raisonne en principes (prio, tempo, vision, état des vagues, timers, nombre).
- Ne cite aucun joueur professionnel réel.
- Niveau de difficulté d (1 à 5) : 1 facile, 2 moyen, 3 difficile, 4 expert (nuances fines, plusieurs infos à croiser), 5 pro (lecture de niveau compétitif : tempo croisé, états de vagues sur plusieurs lanes, lignes de vision, timers d'objectifs et de sorts, gestion du nombre). Respecte le niveau demandé.
- Varie les rôles (top, jungle, mid, adc, support, all) et les thèmes (macro, obj, jungle, lane, vision, fight, wave, mental).
- Carte (facultative mais conseillée) : positions par nom de lieu (liste fournie) ou [x, y] de 0 à 1000 (x vers la droite, y vers le bas ; base bleue en bas à gauche). Champions par identifiant Data Dragon (ex. LeeSin, MonkeyKing, KSante). 3e valeur 1 = dernière position connue (pas vue). Balises w : [lieu, "b" ou "r"].
Réponds UNIQUEMENT avec un objet JSON : {"puzzles":[{"th":"macro","role":"jungle","d":4,"t":"14:20","titre":"court","sit":"situation détaillée (qui, où, PV, sorts, vagues, objectifs, timers)","q":"Que fais-tu ?","map":{"b":[["LeeSin","bRapt"]],"r":[["Viego","rRed",1]],"w":[["pixBot","b"]]},"a":[{"txt":"réponse","v":"P","s":"tempo","e":"lecture pro"}, ...]}]}`;
async function puzzleGenerate(who) {
  const c = readSecret('coach.bin') || {};
  if (!coachState().coach || !c.anthropic) return { ok: false, error: 'réservé au PC d’un coach avec la clé Claude' };
  try {
    const req = await teamRead(PUZ_REQ);
    const pending = ((req && req.list) || []).filter((r) => !r.done && Date.now() - (r.at || 0) < 7 * 864e5);
    if (!pending.length) return { ok: true, none: true };
    const level = Math.max(...pending.map((r) => r.level || 3));
    const bank = (await teamRead(PUZ_BANK)) || { list: [] };
    const titles = (Array.isArray(bank.list) ? bank.list : []).map((p) => p.titre).concat((Array.isArray(req.titres) ? req.titres : [])).slice(-400);
    const champs = await champions().catch(() => null);
    const set = champs && champs.list && champs.list.length ? new Set(champs.list.map((x) => x.id)) : null;
    const ask = `Crée 8 nouveaux puzzles de niveau ${level} sur 5 (au moins 6 de niveau exactement ${level}).\nLieux possibles sur la carte : ${PUZ_SPOTS.join(', ')}.\nTitres déjà utilisés (à ne pas refaire, même reformulés) :\n${titles.map((t) => '- ' + t).join('\n') || '—'}`;
    const j = await claude(c.anthropic, { model: MODEL, max_tokens: 16000, system: PUZ_SYS, messages: [{ role: 'user', content: ask }] });
    const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const got = ((pickJson(text) || {}).puzzles || []).map((x) => cleanPuzzle(x, set)).filter(Boolean)
      .filter((p) => !titles.some((t) => String(t).toLowerCase() === p.titre.toLowerCase()));
    if (!got.length) return { ok: false, error: 'aucun puzzle valide dans la réponse de Claude' };
    await teamWrite(PUZ_BANK, (cur) => ({ list: ((cur && cur.list) || []).concat(got.map((p) => ({ ...p, par: String(who || '').slice(0, 80), at: Date.now() }))).slice(-2000) }), 'Nouveaux puzzles');
    await teamWrite(PUZ_REQ, (cur) => ({ ...(cur || {}), list: ((cur && cur.list) || []).map((r) => (!r.done && r.level <= level ? { ...r, done: Date.now() } : r)) }), 'Demandes de puzzles traitées');
    return { ok: true, added: got.length, level };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
function mergeNotes(a, b) { const m = new Map(); for (const n of a.concat(b)) if (n && n.id) m.set(n.id, n); return [...m.values()].sort((x, y) => x.t - y.t).slice(-300); }
async function revueNote(id, note, del) {
  id = revId(id); if (!id) return { ok: false, error: 'partie invalide' };
  const n = cleanNote(note); if (!n) return { ok: false, error: 'note vide' };
  try {
    const d = await teamWrite('revues/' + id + '.json', (cur) => {
      if (!cur) throw new Error('revue introuvable');
      const notes = del ? (cur.notes || []).filter((x) => x.id !== n.id) : mergeNotes(cur.notes || [], [n]);
      return { ...cur, notes };
    }, del ? 'Note retirée' : 'Note de revue');
    return { ok: true, notes: d.notes };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}


// ---------- TMe Kiting / TMe Listen : clés admin données par le créateur, et publications de l'équipe ----------
// Une clé = certificat (qui, quelles apps, clé publique) signé par la clé de créateur + la clé privée de la personne.
// Les créations faites dans le menu admin de Kiting/Listen sont signées avec cette clé, déposées dans
// %LOCALAPPDATA%\Team Manager eSport\envois, puis Team Manager eSport (ouvert et connecté à l'équipe) les vérifie et les envoie dans apps/<app>.json.
const APPS = ['kiting', 'listen'];
const APPS_KEYS = 'apps/keys.json';
const b64u = (b) => Buffer.from(b).toString('base64url');
function canonJ(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return '[' + v.map(canonJ).join(',') + ']';
  return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonJ(v[k])).join(',') + '}';
}
const p1363 = (key) => ({ key, dsaEncoding: 'ieee-p1363' });
// byAdmin : seulement la clé du créateur (clés, certificats, maintenance). byAdminC : aussi les admins délégués (contenus publiés).
function byAdmin(sigB64u, data, list) {
  for (const a of (list || getConfig().admins || [])) {
    try { if (crypto.verify('sha256', Buffer.from(data), p1363(crypto.createPublicKey({ key: Buffer.from(String(a.pub), 'base64'), format: 'der', type: 'spki' })), Buffer.from(String(sigB64u), 'base64url'))) return true; } catch (e) { /* clé suivante */ }
  }
  return false;
}
const byAdminC = (sig, data) => byAdmin(sig, data, adminPubs());
// ---------- Codes dev / admin donnés par le créateur ----------
// FIREDEV1.<certificat>.<signature du créateur>[.<clé privée>] : « dev » voit tout Team Manager eSport et les menus Admin sans rien publier ;
// « admin » publie aussi (annonces, cadeaux, personnalisation, page publique) avec sa propre clé, listée par le créateur
// dans apps/keys.json (« delegues »). Retirer le code l'enlève de cette liste : ses droits tombent partout.
const DEV_LV = ['dev', 'admin'];
function devParse(str) {
  const m = /^FIREDEV1\.([\w-]+)\.([\w-]+)(?:\.([\w-]+))?$/.exec(String(str || '').replace(/\s+/g, ''));
  if (!m || !byAdmin(m[2], m[1])) return null;
  try {
    const c = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    if (!(c && c.v === 1 && DEV_LV.includes(c.niveau) && /^dv_[0-9a-f]{10}$/.test(c.id))) return null;
    if (c.niveau === 'admin') {
      if (!c.pub || !m[3]) return null;
      // La clé privée collée doit bien être celle du certificat.
      const pub = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.from(m[3], 'base64url'), format: 'der', type: 'pkcs8' })).export({ type: 'spki', format: 'der' }).toString('base64');
      return pub === c.pub ? { ...c, priv: m[3] } : null;
    }
    return c;
  } catch (e) { return null; }
}
const revokedNow = () => (planRevCache && planRevCache.set) || new Set(loadCache('plan-revoked') || []);
let devMemo = { at: 0, v: null };
function devCert() {
  if (Date.now() - devMemo.at < 30000) return devMemo.v;
  const s = readSecret('dev.bin');
  const c = s && s.key ? devParse(s.key) : null;
  devMemo = { at: Date.now(), v: c && !revokedNow().has(c.id) ? c : null };
  return devMemo.v;
}
let delegCache = null;
const delegPubs = () => { if (!delegCache) delegCache = loadCache('plan-deleg') || []; return delegCache; };
const adminPubs = () => [...(getConfig().admins || []), ...delegPubs()].filter((a) => a && a.pub);
const adminLike = () => adminOn() || !!(devCert() && devCert().niveau === 'admin');
// Clé qui signe ce que publie ce PC : celle du créateur, sinon celle de son code admin.
function signKey() {
  if (adminOn()) return adminKey();
  const c = devCert();
  return c && c.niveau === 'admin' ? { pub: c.pub, priv: { key: Buffer.from(c.priv, 'base64url'), format: 'der', type: 'pkcs8' } } : null;
}
async function devKeyMake(who, niveau) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  who = String(who || '').trim().slice(0, 40);
  if (!who) return { ok: false, error: 'indique pour qui est le code' };
  if (!DEV_LV.includes(niveau)) return { ok: false, error: 'niveau inconnu' };
  const k = adminKey();
  const cert = { v: 1, id: 'dv_' + crypto.randomBytes(5).toString('hex'), who, niveau, at: Date.now() };
  let priv = '';
  if (niveau === 'admin') { const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }); cert.pub = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'); priv = b64u(kp.privateKey.export({ type: 'pkcs8', format: 'der' })); }
  const c = b64u(JSON.stringify(cert));
  const key = 'FIREDEV1.' + c + '.' + b64u(crypto.sign('sha256', Buffer.from(c), p1363(crypto.createPrivateKey(k.priv)))) + (priv ? '.' + priv : '');
  const d = appKeysLocal();
  d.issued.push({ id: cert.id, who, apps: [], dev: niveau, pub: cert.pub || '', at: cert.at, key });
  writeSecret('appkeys.bin', d);
  let warn = null;
  try { await appKeysPublish(d); } catch (e) { warn = String((e && e.message) || e); }
  return { ok: true, id: cert.id, key, warn };
}
async function devSet(key) {
  const c = devParse(key);
  if (!c) return { ok: false, error: 'ce n’est pas un code dev valide (il commence par FIREDEV1.)' };
  if ((await planRevoked(true)).has(c.id)) return { ok: false, error: 'ce code a été retiré par le créateur' };
  writeSecret('dev.bin', { key: String(key).replace(/\s+/g, '') });
  devMemo = { at: 0, v: null }; adminCache = null;
  return { ok: true, niveau: c.niveau, who: c.who };
}
function devClear() { removeFile('dev.bin'); devMemo = { at: 0, v: null }; return { ok: true }; }
function appCert(by) {
  const [c, s] = String(by || '').split('.');
  if (!c || !s || !byAdmin(s, c)) return null;
  try { const cert = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')); return cert && cert.v === 1 && Array.isArray(cert.apps) && cert.pub ? cert : null; } catch (e) { return null; }
}
function appKeysLocal() { const d = readSecret('appkeys.bin') || {}; return { issued: Array.isArray(d.issued) ? d.issued : [], revoked: Array.isArray(d.revoked) ? d.revoked : [] }; }
async function appKeysPublish(d) {
  const k = adminKey();
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) throw new Error("le coach n'a pas encore activé le jeton d'équipe");
  const payload = { v: 1, at: Date.now(), revoked: d.revoked.slice(), issued: d.issued.map((x) => ({ id: x.id, who: x.who, apps: x.apps, at: x.at, ...(x.dev ? { dev: x.dev } : {}) })),
    delegues: d.issued.filter((x) => x.dev === 'admin' && x.pub && !d.revoked.includes(x.id)).map((x) => ({ id: x.id, nom: x.who, pub: x.pub })) };
  const file = { payload, sig: b64u(crypto.sign('sha256', Buffer.from(canonJ(payload)), p1363(crypto.createPrivateKey(k.priv)))) };
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, APPS_KEYS, dr);
    const r = await ghPut(tok, APPS_KEYS, file, cur && cur.sha, 'Clés admin de TMe Kiting / TMe Listen', dr);
    if (r.ok) return;
  }
  throw new Error('la liste des clés a changé pendant l’envoi, réessaie');
}
function appKeysList() {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  const d = appKeysLocal();
  return { ok: true, keys: d.issued.map((x) => ({ ...x, revoked: d.revoked.includes(x.id) })).reverse() };
}
async function appKeyMake(who, apps) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  who = String(who || '').trim().slice(0, 40);
  apps = APPS.filter((a) => (Array.isArray(apps) ? apps : []).includes(a));
  if (!who || !apps.length) return { ok: false, error: 'choisis une personne et au moins une app' };
  const k = adminKey();
  const h = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const cert = { v: 1, id: 'k_' + crypto.randomBytes(5).toString('hex'), who, apps, pub: h.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), at: Date.now() };
  const c = b64u(JSON.stringify(cert));
  const s = b64u(crypto.sign('sha256', Buffer.from(c), p1363(crypto.createPrivateKey(k.priv))));
  const key = 'FIREKEY1.' + c + '.' + s + '.' + b64u(h.privateKey.export({ type: 'pkcs8', format: 'der' }));
  const d = appKeysLocal();
  d.issued.push({ id: cert.id, who, apps, at: cert.at, key });
  writeSecret('appkeys.bin', d);
  let warn = null;
  try { await appKeysPublish(d); } catch (e) { warn = String((e && e.message) || e); }
  return { ok: true, id: cert.id, key, warn };
}
async function appKeyRevoke(id, on = true) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  const d = appKeysLocal();
  if (!d.issued.some((x) => x.id === id)) return { ok: false, error: 'clé inconnue' };
  d.revoked = d.revoked.filter((x) => x !== id);
  if (on) d.revoked.push(id);
  writeSecret('appkeys.bin', d);
  try { await appKeysPublish(d); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

// Dossier d'envoi partagé avec TMe Kiting / TMe Listen (lu seulement sur PC, jamais sur téléphone).
const outboxDir = () => path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.env.HOME || '.', 'AppData', 'Local'), 'FIRE', 'envois');
// ---------- Autres équipes, vues du PC du créateur ----------
// Le créateur active une équipe avec son code : Team Manager eSport calcule sa clé, y range le jeton d'équipe (chiffré avec
// cette clé) et garde la clé sur ce PC pour lui envoyer la personnalisation et les annonces.
const teamKeys = () => readSecret('equipes.bin') || {};
async function otherTeamsWrite(tok, dr, rel, make, label, only) {
  if (getConfig().team_id || !adminOn()) return;
  for (const [id, hex] of Object.entries(teamKeys())) {
    if (only && !only.includes(id)) continue;
    if (!(getRaw().equipes || {})[id]) continue;
    const p = 'equipes/' + id + '/' + rel;
    try { for (let i = 0; i < 4; i++) { const cur = await ghGet(tok, p, dr); const r = await ghPut(tok, p, make(Buffer.from(hex, 'hex'), cur && cur.json), cur && cur.sha, label + ' (' + id + ')', dr); if (r.ok) break; } } catch (e) { /* équipe suivante */ }
  }
}
async function teamsInfo() {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  const dr = getConfig().data_repo || null;
  const keys = teamKeys();
  const out = [];
  for (const [id, t] of Object.entries(getRaw().equipes || {})) {
    let active = false, membres = null;
    try { active = !!(dr && await readPublic('equipes/' + id + '/coach/acces.json', dr, null)); } catch (e) { /* hors ligne */ }
    // Membres de l'équipe (demandes et joueurs acceptés), lus avec la clé de l'équipe gardée sur ce PC.
    if (dr && keys[id]) {
      try { const b = await readPublic('equipes/' + id + '/' + MEMBRES, dr, await teamToken()); const d = b ? openWith(Buffer.from(keys[id], 'hex'), b) : null; membres = (d && Array.isArray(d.membres) ? d.membres : []).map(cleanMembre).filter(Boolean); } catch (e) { membres = null; }
    }
    const base = Array.isArray(t.joueurs) ? t.joueurs : [];
    const ok = new Set([...base.map((j) => j && j.slug).filter(Boolean), ...(membres || []).filter((m) => m.statut === 'ok').map((m) => m.slug)]);
    out.push({ id, name: t.equipe || id, players: ok.size, active, key: !!keys[id], membres, chef: t.chef || '' });
  }
  return { ok: true, teams: out, current: getConfig().team_id || '' };
}
// Le créateur (Team Manager eSport en équipe Alpha) lit le planning d'une autre équipe activée, en lecture seule.
// Clés des autres équipes sur ce PC : celles que le créateur a activées, et celles des codes coach entrés en plus d'Alpha.
function otherKeys() {
  if (getConfig().team_id) return {};
  const m = multiOn();
  const mk = m ? Object.fromEntries(Object.entries(m.teams).filter(([k]) => k)) : {};
  return { ...(coachState().coach ? readSecret('coachteams.bin') || {} : {}), ...mk, ...(adminOn() ? teamKeys() : {}) };
}
// Autres équipes visibles depuis ce PC (créateur ou coach de plusieurs équipes), avec leurs membres.
async function teamsMine() {
  const keys = otherKeys(), dr = getConfig().data_repo || null, out = [];
  if (!dr) return { ok: true, teams: [] };
  const tok = await teamToken().catch(() => null);
  for (const [id, hex] of Object.entries(keys)) {
    const t = (getRaw().equipes || {})[id];
    if (!t) continue;
    let membres = null;
    try { const b = await readPublic('equipes/' + id + '/' + MEMBRES, dr, tok); const d = b ? openWith(Buffer.from(hex, 'hex'), b) : null; membres = (d && Array.isArray(d.membres) ? d.membres : []).map(cleanMembre).filter(Boolean); } catch (e) { membres = null; }
    out.push({ id, name: t.equipe || id, membres, key: true });
  }
  return { ok: true, teams: out };
}
async function planningOf(id) {
  if (getConfig().team_id) return { ok: false, error: 'fais-le depuis ton appli en équipe Alpha' };
  const t = (getRaw().equipes || {})[id];
  if (!t) return { ok: false, error: 'équipe inconnue' };
  const hex = otherKeys()[id];
  if (!hex) return { ok: false, error: adminOn() ? "active d'abord cette équipe dans Admin › Équipes FIRE (avec son code d'équipe)" : 'entre le code coach de cette équipe avec le bouton 🔑 CODE' };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, error: "Team Manager eSport n'est pas connecté au dépôt de l'équipe" };
  const key = Buffer.from(hex, 'hex');
  const tok = await teamToken();
  const rd = async (rel) => { const b = await readPublic('equipes/' + id + '/' + rel, dr, tok); return b ? openWith(key, b) : null; };
  let p, pc;
  try { [p, pc] = await Promise.all([rd('planning.json'), rd(PLANNING_C_DATA)]); }
  catch (e) { return { ok: false, error: 'planning de ' + (t.equipe || id) + ' illisible : ' + String((e && e.message) || e) }; }
  const mb = await rd(MEMBRES).catch(() => null);
  const co = await rd(TEAM_COACHS).catch(() => null);
  const membresOk = (mb && Array.isArray(mb.membres) ? mb.membres : []).map(cleanMembre).filter((m) => m && m.statut === 'ok');
  return { ok: true, id, name: t.equipe || id, ...mergePlanning(p || {}, pc), joueurs: Array.isArray(t.joueurs) ? t.joueurs : [], membres: membresOk,
    coachsListe: [...(Array.isArray(t.coachs) ? t.coachs : []), ...coachClean(co && co.coachs)] };
}
// Pools (tierlists de la semaine) d'une autre équipe, en lecture seule.
async function poolsOf(id) {
  if (getConfig().team_id) return { ok: false, error: 'fais-le depuis ton appli en équipe Alpha' };
  const t = (getRaw().equipes || {})[id];
  const hex = otherKeys()[id];
  if (!t || !hex) return { ok: false, error: 'équipe non activée sur ce PC' };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, error: "Team Manager eSport n'est pas connecté au dépôt de l'équipe" };
  try {
    const tok = await teamToken();
    const b = await readPublic('equipes/' + id + '/pools.json', dr, tok);
    const d = b ? openWith(Buffer.from(hex, 'hex'), b) : null;
    return { ok: true, id, name: t.equipe || id, semaines: ((d && d.semaines) || []).sort((a, x) => a.debut.localeCompare(x.debut)), bonus: cleanBonus(d && d.bonus) };
  } catch (e) { return { ok: false, error: 'pools de ' + (t.equipe || id) + ' illisibles : ' + String((e && e.message) || e) }; }
}
// Le créateur accepte, refuse ou retire un membre d'une autre équipe (Bravo…), depuis Admin › Équipes FIRE.
async function teamMembre(id, slug, ok, role) {
  if (!rosterCan(id)) return { ok: false, error: 'tu peux voir cette équipe, mais seul son staff (ou le créateur) peut la modifier' };
  const t = teamsReach().find((x) => x.id === id);
  if (!t) return { ok: false, error: "active d'abord cette équipe avec son code" };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "Team Manager eSport n'est pas connecté à l'équipe" };
  const key = t.key, p = t.pre + MEMBRES;
  try {
    for (let i = 0; i < 4; i++) {
      const cur = await ghGet(tok, p, dr);
      const l = (cur && cur.json ? (openWith(key, cur.json).membres || []) : []).map(cleanMembre).filter(Boolean);
      const x = l.find((y) => y.slug === slug);
      if (!x) return { ok: false, error: 'membre introuvable' };
      let next = l;
      if (ok === 'retirer') next = l.filter((y) => y.slug !== slug);
      else { x.statut = ok ? 'ok' : 'refus'; if (ROLE_RE.test(String(role || ''))) x.role = role; x.par = 'Créateur'; x.decide = Date.now(); }
      const r = await ghPut(tok, p, sealWith(key, { membres: next }, MEMBRES), cur && cur.sha, (ok === 'retirer' ? 'Membre retiré' : ok ? 'Membre accepté' : 'Membre refusé') + ' (' + id + ')', dr);
      if (r.ok) return { ok: true, membres: next };
    }
    return { ok: false, error: 'la liste a changé pendant l’envoi, réessaie' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Effectif : postes, titulaires et remplaçants, joueurs ajoutés, retirés ou passés dans une autre équipe ----------
// Un fichier par équipe (effectif.json, chiffré avec SA clé), posé par-dessus joueurs.json et membres.json :
// le créateur (ou le staff de l'équipe) règle tout depuis Admin › Équipes, sans republier l'app.
const EFFECTIF = 'effectif.json';
const POSTES = ['Top', 'Jungle', 'Mid', 'ADC', 'Support'];
const effSlug = (s) => String(s || '').replace(/[^\w%.~-]/g, '').slice(0, 80);
function cleanEff(d) {
  const src = d && d.joueurs && typeof d.joueurs === 'object' ? d.joueurs : {}, out = {};
  for (const [s, v] of Object.entries(src).slice(0, 120)) {
    const slug = effSlug(s);
    if (slug.length < 3 || !v || typeof v !== 'object') continue;
    const e = { at: Number(v.at) || 0, par: str(v.par, 80) };
    if (POSTES.includes(v.poste)) e.poste = v.poste;
    if (typeof v.sub === 'boolean') e.sub = v.sub;
    if (v.add) e.add = true;
    if (v.out) { e.out = true; e.vers = str(v.vers, 20).replace(/[^\w-]/g, ''); }
    if (str(v.pseudo, 40)) e.pseudo = str(v.pseudo, 40);
    if (typeof v.pool === 'string') e.pool = str(v.pool, 120);
    if (v.de) e.de = str(v.de, 20).replace(/[^\w-]/g, '');
    out[slug] = e;
  }
  return { joueurs: out, at: Number(d && d.at) || 0 };
}
const posteOf = (r) => POSTES.find((p) => String(r || '').toLowerCase().startsWith(p.toLowerCase())) || 'Mid';
// Même calcul que l'app : joueurs.json, puis membres acceptés, puis l'effectif par-dessus.
function rosterCompute(base, membres, eff) {
  const L = [], seen = new Set();
  for (const p of base || []) if (p && p.slug && !seen.has(p.slug)) { seen.add(p.slug); L.push({ slug: p.slug, pseudo: p.pseudo || p.slug, poste: posteOf(p.role), sub: !!(p.remplacant || /rempla/i.test(p.role || '')), pool: p.pool || '', src: 'base' }); }
  for (const m of (membres || []).filter((x) => x.statut === 'ok')) if (!seen.has(m.slug)) { seen.add(m.slug); L.push({ slug: m.slug, pseudo: m.pseudo, poste: posteOf(m.role), sub: /rempla/i.test(m.role), pool: '', src: 'membre', par: m.par || '' }); }
  for (const [slug, e] of Object.entries((eff && eff.joueurs) || {})) {
    let x = L.find((p) => p.slug === slug);
    if (!x && e.add) { x = { slug, pseudo: e.pseudo || slug, poste: 'Mid', sub: false, pool: '', src: 'ajout', de: e.de || '' }; L.push(x); }
    if (!x) continue;
    if (e.poste) x.poste = e.poste;
    if (typeof e.sub === 'boolean') x.sub = e.sub;
    if (typeof e.pool === 'string') x.pool = e.pool;
    if (e.pseudo) x.pseudo = e.pseudo;
    if (e.out) { x.out = true; x.vers = e.vers || ''; }
    x.modif = { at: e.at, par: e.par };
  }
  return L;
}
// Qui peut MODIFIER l'effectif d'une équipe : le créateur partout ; le staff (capitaine, coach, admin) de SON équipe ;
// un coach qui a aussi le code coach d'une autre équipe (ou le code « toutes les équipes ») pour celle-là aussi.
function rosterCan(id) {
  if (adminOn()) return true;
  const cur = getConfig().team_id || 'alpha';
  if (id === cur) return isStaffHere();
  return !!coachState().coach && teamsReach().some((t) => t.id === id);
}
// Voir les autres équipes sans pouvoir les modifier : chaque équipe publie un résumé de son effectif, chiffré avec une clé
// commune à toutes les équipes. Le créateur range cette clé dans chaque équipe (chiffrée avec la clé de l'équipe).
const LIEN = 'lien-equipes.json';
const VUE = (id) => 'equipes/_vue/' + id + '.json';
async function lienKey(tok, dr) {
  for (const t of bugTeamsHere()) {
    try { const b = await readPublic(t.pre + LIEN, dr, tok); const d = b ? openWith(t.key, b) : null; if (d && /^[0-9a-f]{64}$/.test(d.k)) return Buffer.from(d.k, 'hex'); } catch (e) { /* équipe suivante */ }
  }
  return null;
}
async function lienSetup(tok, dr) {
  let k = await lienKey(tok, dr);
  if (!adminOn()) return k;
  if (!k) k = crypto.randomBytes(32);
  for (const t of bugTeamsHere()) {
    try {
      const cur = await ghGet(tok, t.pre + LIEN, dr);
      let same = false;
      try { const d = cur && cur.json ? openWith(t.key, cur.json) : null; same = !!(d && d.k === k.toString('hex')); } catch (e) { same = false; }
      if (!same) await ghPut(tok, t.pre + LIEN, sealWith(t.key, { k: k.toString('hex') }, LIEN), cur && cur.sha, 'Lien entre équipes (' + t.name + ')', dr);
    } catch (e) { /* hors ligne */ }
  }
  return k;
}
const vueOf = (t) => ({ id: t.id, name: t.name, joueurs: t.joueurs.map((p) => ({ slug: p.slug, pseudo: p.pseudo, poste: p.poste, sub: !!p.sub, src: p.src, ...(p.out ? { out: true, vers: p.vers || '' } : {}), ...(p.de ? { de: p.de } : {}), ...(p.pool ? { pool: p.pool } : {}) })),
  attente: (t.attente || []).map((m) => ({ slug: m.slug, pseudo: m.pseudo, role: m.role })) });
async function vueWrite(kx, t, tok, dr) {
  const v = vueOf(t);
  const cur = await ghGet(tok, VUE(t.id), dr);
  let old = null;
  try { old = cur && cur.json && cur.json.id === 'vue:' + t.id ? openWith(kx, cur.json) : null; } catch (e) { old = null; }
  if (old && JSON.stringify({ ...old, at: 0 }) === JSON.stringify({ ...v, at: 0 }) && Date.now() - (old.at || 0) < 7 * 86400000) return;
  await ghPut(tok, VUE(t.id), sealWith(kx, { ...v, at: Date.now() }, 'vue:' + t.id), cur && cur.sha, 'Effectif visible des autres équipes (' + t.name + ')', dr);
}
async function vueRead(kx, id, tok, dr) {
  try {
    const b = await readPublic(VUE(id), dr, tok);
    if (!b || b.id !== 'vue:' + id) return null;
    const d = openWith(kx, b);
    return d && d.id === id ? d : null;
  } catch (e) { return null; }
}
async function rosterAll() {
  if (!(adminOn() || multiOn() || isStaffHere())) return { ok: false, error: 'réservé au créateur, aux admins, aux coachs et aux capitaines' };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, error: "Team Manager eSport n'est pas connecté au dépôt de l'équipe" };
  const tok = await teamToken().catch(() => null);
  const raw = getRaw() || {}, out = [];
  const here = bugTeamsHere();
  await Promise.all(here.map(async (t, i) => {
    const cfgT = t.id === 'alpha' ? raw : (raw.equipes || {})[t.id] || {};
    const rd = async (rel) => { try { const b = await readPublic(t.pre + rel, dr, tok); return b ? openWith(t.key, b) : null; } catch (e) { return undefined; } };
    const [mb, ef] = await Promise.all([rd(MEMBRES), rd(EFFECTIF)]);
    const membres = (mb && Array.isArray(mb.membres) ? mb.membres : []).map(cleanMembre).filter(Boolean);
    out[i] = { id: t.id, name: t.name, joueurs: rosterCompute(Array.isArray(cfgT.joueurs) ? cfgT.joueurs : [], membres, cleanEff(ef)), attente: membres.filter((m) => m.statut === 'attente'),
      erreur: mb === undefined || ef === undefined ? 'lecture impossible (hors ligne ?)' : '', edit: rosterCan(t.id) };
  }));
  const list = out.filter(Boolean);
  // Les équipes lisibles publient leur résumé ; les autres se lisent en résumé (lecture seule).
  let kx = null;
  if (tok) { try { kx = await lienSetup(tok, dr); } catch (e) { kx = null; } }
  if (kx) await Promise.all(list.filter((t) => !t.erreur).map((t) => vueWrite(kx, t, tok, dr).catch(() => {})));
  const ids = ['alpha', ...Object.keys(raw.equipes || {})];
  for (const id of ids) {
    if (list.some((x) => x.id === id)) continue;
    const name = id === 'alpha' ? (raw.equipe || 'Alpha') : ((raw.equipes || {})[id] || {}).equipe || id;
    const v = kx && tok ? await vueRead(kx, id, tok, dr) : null;
    if (v) list.push({ id, name, joueurs: Array.isArray(v.joueurs) ? v.joueurs : [], attente: Array.isArray(v.attente) ? v.attente : [], edit: false, vue: true, at: v.at || 0, activable: adminOn() && id !== 'alpha' });
    else list.push({ id, name, joueurs: [], attente: [], ferme: true, activable: adminOn() && id !== 'alpha' });
  }
  const order = (x) => ids.indexOf(x.id);
  return { ok: true, teams: list.sort((a, b) => order(a) - order(b)), cur: getConfig().team_id || 'alpha' };
}
// Toutes les 30 minutes, le PC du créateur et du staff tient à jour le résumé de son équipe pour les autres.
async function rosterTick() { try { if (adminOn() || isStaffHere() || multiOn()) await rosterAll(); } catch (e) { /* hors ligne */ } }
// L'effectif de MON équipe (lu par toutes les applis de l'équipe pour afficher le bon roster).
async function rosterMine() {
  try { return { ok: true, eff: cleanEff(await teamRead(EFFECTIF)) }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Écrit un fichier d'une équipe lisible depuis ce PC (sa clé), où que soit l'équipe active.
async function keyedWrite(id, rel, fn, label) {
  const t = bugTeamsHere().find((x) => x.id === id);
  if (!t) throw new Error("équipe non activée sur ce PC : entre son code dans Admin › Équipes, puis « ⚡ Activer »");
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) throw new Error("Team Manager eSport n'est pas connecté à l'équipe");
  const p = t.pre + rel;
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, p, dr);
    let d = null;
    try { d = cur && cur.json ? openWith(t.key, cur.json) : null; } catch (e) { d = null; }
    const next = fn(d);
    const r = await ghPut(tok, p, sealWith(t.key, next, rel), cur && cur.sha, label + ' (' + t.name + ')', dr);
    if (r.ok) return next;
  }
  throw new Error("le fichier a changé pendant l'enregistrement, réessaie");
}
const effWrite = (id, fn, label) => keyedWrite(id, EFFECTIF, (d) => { const n = fn(cleanEff(d)); n.at = Date.now(); return n; }, label);
// patch : poste, sub (remplaçant), pool, pseudo, add (ajouté à la main), out (retiré) + vers (équipe d'arrivée), reset.
async function rosterSet(id, slug, patch, who) {
  if (!rosterCan(id)) return { ok: false, error: "réservé au créateur et au staff de cette équipe" };
  slug = effSlug(slug);
  if (slug.length < 3) return { ok: false, error: 'joueur inconnu' };
  patch = patch && typeof patch === 'object' ? patch : {};
  try {
    const d = await effWrite(id, (e) => {
      if (patch.reset) { delete e.joueurs[slug]; return e; }
      const x = { ...(e.joueurs[slug] || {}) };
      if (POSTES.includes(patch.poste)) x.poste = patch.poste;
      if (typeof patch.sub === 'boolean') x.sub = patch.sub;
      if (typeof patch.pool === 'string') x.pool = str(patch.pool, 120);
      if (str(patch.pseudo, 40)) x.pseudo = str(patch.pseudo, 40);
      if (patch.add) { x.add = true; delete x.out; delete x.vers; if (patch.de) x.de = str(patch.de, 20).replace(/[^\w-]/g, ''); }
      if (patch.out === true) { x.out = true; x.vers = str(patch.vers, 20).replace(/[^\w-]/g, ''); } else if (patch.out === false) { delete x.out; delete x.vers; }
      x.at = Date.now(); x.par = str(who, 80) || 'Créateur';
      e.joueurs[slug] = x;
      return e;
    }, 'Effectif');
    return { ok: true, eff: d };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Passer un joueur d'une équipe à l'autre : il arrive d'abord dans la nouvelle (jamais « nulle part »), puis quitte l'ancienne.
async function rosterMove(slug, from, to, info, who) {
  if (from === to) return { ok: false, error: 'même équipe' };
  if (!rosterCan(from) || !rosterCan(to)) return { ok: false, error: 'il faut gérer les deux équipes pour déplacer un joueur' };
  info = info && typeof info === 'object' ? info : {};
  const a = await rosterSet(to, slug, { add: true, de: from, pseudo: info.pseudo, poste: info.poste, sub: typeof info.sub === 'boolean' ? info.sub : undefined, pool: typeof info.pool === 'string' ? info.pool : undefined }, who);
  if (!a.ok) return a;
  const b = await rosterSet(from, slug, { out: true, vers: to }, who);
  if (!b.ok) return { ok: false, error: 'arrivé dans la nouvelle équipe mais pas retiré de l’ancienne : ' + b.error };
  return { ok: true };
}
// ---------- Espace capitaine : mot du capitaine, objectifs de l'équipe, compositions ----------
// capitaine.json (chiffré avec la clé de l'équipe) : lu par toute l'équipe, écrit par le capitaine, les coachs et les admins.
const CAPITAINE = 'capitaine.json';
const CAP_POSTES = ['Top', 'Jungle', 'Mid', 'ADC', 'Support'];
// Composition : le capitaine la PROPOSE, un coach la VALIDE (s'il n'y a aucun coach dans l'équipe, le capitaine valide lui-même).
// Le coach écrit aussi le plan de chaque session (objectif, déroulé, focus de chaque joueur) et le débrief après.
const capPostes = (o) => { const out = {}; for (const p of CAP_POSTES) if (o && o[p]) out[p] = str(o[p], 80); return out; };
const capList = (l, n) => (Array.isArray(l) ? l : []).map((x) => str(x, 80)).filter(Boolean).slice(0, n || 6);
const isYmdS = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k);
function cleanCap(d) {
  d = d && typeof d === 'object' ? d : {};
  const mot = d.mot && typeof d.mot === 'object' ? { texte: str(d.mot.texte, 500), at: Number(d.mot.at) || 0, par: str(d.mot.par, 80) } : null;
  const objectifs = (Array.isArray(d.objectifs) ? d.objectifs : []).filter((o) => o && str(o.texte, 140)).slice(0, 12)
    .map((o) => ({ id: str(o.id, 20).replace(/[^\w-]/g, '') || crypto.randomBytes(4).toString('hex'), texte: str(o.texte, 140), fait: !!o.fait, at: Number(o.at) || 0, par: str(o.par, 80) }));
  const lim = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const compos = {}, plans = {}, debriefs = {};
  for (const [date, c] of Object.entries(d.compos && typeof d.compos === 'object' ? d.compos : {})) {
    if (!isYmdS(date) || date < lim || !c || typeof c !== 'object') continue;
    const x = { postes: capPostes(c.postes), remp: capList(c.remp), note: str(c.note, 200), at: Number(c.at) || 0, par: str(c.par, 80),
      statut: c.statut === 'proposee' ? 'proposee' : 'validee', valPar: str(c.valPar, 80), valAt: Number(c.valAt) || 0 };
    if (c.prop && typeof c.prop === 'object') x.prop = { postes: capPostes(c.prop.postes), remp: capList(c.prop.remp), note: str(c.prop.note, 200), at: Number(c.prop.at) || 0, par: str(c.prop.par, 80) };
    compos[date] = x;
  }
  for (const [date, p] of Object.entries(d.plans && typeof d.plans === 'object' ? d.plans : {})) {
    if (!isYmdS(date) || date < lim || !p || typeof p !== 'object') continue;
    const focus = {};
    for (const [sl, t] of Object.entries(p.focus && typeof p.focus === 'object' ? p.focus : {}).slice(0, 12)) if (str(t, 160)) focus[str(sl, 80)] = str(t, 160);
    // Exercices du coach : cochés à la fin (fait : true = fait, false = pas fait, null = pas encore).
    const exos = (Array.isArray(p.exos) ? p.exos : []).filter((e) => e && str(e.texte, 160)).slice(0, 15)
      .map((e) => ({ id: str(e.id, 20).replace(/[^\w-]/g, '') || crypto.randomBytes(4).toString('hex'), texte: str(e.texte, 160), fait: e.fait === true ? true : e.fait === false ? false : null, note: str(e.note, 200), par: str(e.par, 80), at: Number(e.at) || 0 }));
    const x = { objectif: str(p.objectif, 200), deroule: str(p.deroule, 800), texte: str(p.texte, 6000), exos, focus, at: Number(p.at) || 0, par: str(p.par, 80) };
    // Préparation de l'adversaire (scrim, match) : visible par l'équipe dans 🎯 Séances.
    const a = p.adv && typeof p.adv === 'object' ? { equipe: str(p.adv.equipe, 60), picks: str(p.adv.picks, 300), draft: str(p.adv.draft, 1500), notes: str(p.adv.notes, 1500) } : null;
    if (a && (a.equipe || a.picks || a.draft || a.notes)) x.adv = a;
    // Draft du soir : un champion par poste, les bans, et un mot.
    const cid2 = (v) => (/^[A-Za-z]{2,20}$/.test(String(v || '')) ? String(v) : '');
    const D = p.draft && typeof p.draft === 'object' ? p.draft : null;
    if (D) {
      const picks = {}; for (const k of CAP_POSTES) { const v = cid2((D.picks || {})[k]); if (v) picks[k] = v; }
      const bans = (Array.isArray(D.bans) ? D.bans : []).map(cid2).filter(Boolean).slice(0, 5);
      const note = str(D.note, 800);
      if (Object.keys(picks).length || bans.length || note) x.draft = { picks, bans, note };
    }
    if (x.objectif || x.deroule || x.texte || exos.length || Object.keys(focus).length || x.adv || x.draft) plans[date] = x;
  }
  for (const [date, b] of Object.entries(d.debriefs && typeof d.debriefs === 'object' ? d.debriefs : {})) {
    if (!isYmdS(date) || date < lim || !b || typeof b !== 'object') continue;
    const notes = {};
    for (const [sl, t] of Object.entries(b.notes && typeof b.notes === 'object' ? b.notes : {}).slice(0, 12)) if (str(t, 200)) notes[str(sl, 80)] = str(t, 200);
    const x = { bien: str(b.bien, 600), travailler: str(b.travailler, 600), texte: str(b.texte, 6000), mvp: str(b.mvp, 80), resultat: ['victoire', 'defaite', 'mixte', ''].includes(b.resultat) ? b.resultat : '', notes, at: Number(b.at) || 0, par: str(b.par, 80) };
    if (x.bien || x.travailler || x.texte || x.mvp || x.resultat || Object.keys(notes).length) debriefs[date] = x;
  }
  // Bibliothèque du coach : exercices et séances types, réutilisables en un clic.
  const L = d.lib && typeof d.lib === 'object' ? d.lib : {};
  const cid = (x) => str(x, 20).replace(/[^\w-]/g, '') || crypto.randomBytes(4).toString('hex');
  const lib = {
    exos: (Array.isArray(L.exos) ? L.exos : []).filter((e) => e && str(e.texte, 160)).slice(0, 80).map((e) => ({ id: cid(e.id), texte: str(e.texte, 160), cat: str(e.cat, 30) })),
    seances: (Array.isArray(L.seances) ? L.seances : []).filter((x) => x && str(x.nom, 60)).slice(0, 30).map((x) => ({ id: cid(x.id), nom: str(x.nom, 60), objectif: str(x.objectif, 200), deroule: str(x.deroule, 800), texte: str(x.texte, 6000),
      exos: (Array.isArray(x.exos) ? x.exos : []).map((t) => str(t, 160)).filter(Boolean).slice(0, 15) })),
  };
  // Retour des joueurs après la séance (note sur 5, ce qu'ils ont appris, leur ressenti).
  const RESS = ['top', 'ok', 'fatigue', 'tilt', ''];
  const retours = {};
  for (const [date, m] of Object.entries(d.retours && typeof d.retours === 'object' ? d.retours : {})) {
    if (!isYmdS(date) || date < lim || !m || typeof m !== 'object') continue;
    const o = {};
    for (const [sl, r] of Object.entries(m).slice(0, 20)) {
      if (!r || typeof r !== 'object') continue;
      const note = Math.round(Number(r.note) || 0);
      if (note < 1 || note > 5) continue;
      o[str(sl, 80)] = { note, appris: str(r.appris, 500), ressenti: RESS.includes(r.ressenti) ? r.ressenti : '', anon: !!r.anon, at: Number(r.at) || 0 };
    }
    if (Object.keys(o).length) retours[date] = o;
  }
  // Objectifs personnels de chaque joueur (donnés par le staff, cochés par le joueur ou le staff).
  const joueurs = {};
  for (const [sl, j] of Object.entries(d.joueurs && typeof d.joueurs === 'object' ? d.joueurs : {}).slice(0, 40)) {
    const objs = (j && Array.isArray(j.objs) ? j.objs : []).filter((o) => o && str(o.texte, 160)).slice(0, 10)
      .map((o) => ({ id: cid(o.id), texte: str(o.texte, 160), fait: !!o.fait, faitAt: Number(o.faitAt) || 0, at: Number(o.at) || 0, par: str(o.par, 80) }));
    if (objs.length) joueurs[str(sl, 80)] = { objs };
  }
  const bilans = {};
  for (const [wk, b] of Object.entries(d.bilans && typeof d.bilans === 'object' ? d.bilans : {}).sort().slice(-12)) if (isYmdS(wk) && b) bilans[wk] = { at: Number(b.at) || 0, par: str(b.par, 80) };
  // Historique long (au-delà des 30 jours) : compo validée + résultat + joueur de la séance, pour les stats « quelle compo gagne ».
  const hist = (Array.isArray(d.hist) ? d.hist : []).filter((x) => x && isYmdS(x.d || '') && ['victoire', 'defaite', 'mixte'].includes(x.res)).slice(-150)
    .map((x) => ({ d: x.d, postes: capPostes(x.postes), res: x.res, mvp: str(x.mvp, 80) }));
  // Avertissements donnés par le staff : motif, message, qui, quand ; le joueur les voit sur son Accueil et les marque « lu ».
  const MOTIFS = ['retard', 'absence', 'planning', 'comportement', 'toxicite', 'assiduite', 'autre'];
  const avert = (Array.isArray(d.avert) ? d.avert : []).filter((x) => x && str(x.slug, 80) && MOTIFS.includes(x.motif)).slice(-200)
    .map((x) => ({ id: str(x.id, 20).replace(/[^\w-]/g, '') || crypto.randomBytes(4).toString('hex'), slug: str(x.slug, 80), motif: x.motif, texte: str(x.texte, 500), par: str(x.par, 80), at: Number(x.at) || 0, vu: Number(x.vu) || 0, retire: Number(x.retire) || 0 }));
  const R = d.reglages && typeof d.reglages === 'object' ? d.reglages : {};
  const reglages = { rappels: R.rappels !== false, bilan: R.bilan !== false, vocal: R.vocal === true };
  return { mot: mot && mot.texte ? mot : null, objectifs, compos, plans, debriefs, lib, retours, joueurs, bilans, reglages, hist, avert };
}
async function capGet() {
  try { return { ok: true, cap: cleanCap(await teamRead(CAPITAINE)) }; } catch (e) { return { ok: false, error: String((e && e.message) || e), cap: cleanCap(null) }; }
}
// L'équipe a-t-elle au moins un coach (liste d'origine ou ajouté, pas caché) ?
async function teamHasCoach() {
  try {
    const d = await teamRead(TEAM_COACHS);
    const ret = new Set(Array.isArray(d && d.retires) ? d.retires.map(String) : []);
    const all = [...coachSlugs(), ...coachClean(d && d.coachs).map((c) => c.slug)];
    return all.some((sl) => !ret.has(sl));
  } catch (e) { return coachSlugs().length > 0; }
}
// patch : { mot } | { objectif } | { compo: { date, postes, remp, note } } | { compoDel: date } | { propDel: date }
//         | { plan: { date, objectif, deroule, focus } } | { debrief: { date, bien, travailler, mvp, resultat, notes } }
async function capSet(patch, who) {
  if (!isStaffHere()) return { ok: false, error: "réservé au capitaine, aux coachs et aux admins de l'équipe" };
  patch = patch && typeof patch === 'object' ? patch : {};
  who = str(who, 80);
  const coach = !!coachState().coach || adminOn();
  const coachSeul = ['plan', 'debrief', 'propDel'].find((k) => patch[k] !== undefined);
  // Cocher un exercice (fait / pas fait) : le coach, le capitaine ou un admin.
  // Une équipe sans coach : le capitaine prépare lui-même les séances et écrit les débriefs.
  const hasCoach = patch.compo || patch.compoDel || (coachSeul && !coach) ? await teamHasCoach() : true;
  if (coachSeul && !coach && (coachSeul === 'propDel' || hasCoach)) return { ok: false, error: coachSeul === 'propDel' ? 'seul un coach peut refuser une proposition' : 'réservé aux coachs' };
  try {
    let etat = '';
    const d = await teamWrite(CAPITAINE, (cur) => {
      const c = cleanCap(cur);
      if (typeof patch.mot === 'string') c.mot = patch.mot.trim() ? { texte: str(patch.mot, 500), at: Date.now(), par: who } : null;
      if (patch.objectif && typeof patch.objectif === 'object') {
        const o = patch.objectif, id = str(o.id, 20).replace(/[^\w-]/g, '');
        const x = id && c.objectifs.find((y) => y.id === id);
        if (x && o.del) c.objectifs = c.objectifs.filter((y) => y !== x);
        else if (x) { if (typeof o.fait === 'boolean') x.fait = o.fait; if (str(o.texte, 140)) x.texte = str(o.texte, 140); }
        else if (!id && str(o.texte, 140)) { if (c.objectifs.length >= 12) throw new Error('12 objectifs au plus'); c.objectifs.push({ id: crypto.randomBytes(4).toString('hex'), texte: str(o.texte, 140), fait: false, at: Date.now(), par: who }); }
      }
      if (patch.compo && isYmdS(patch.compo.date || '')) {
        const dt = patch.compo.date, cur0 = c.compos[dt];
        const body = { postes: capPostes(patch.compo.postes), remp: capList(patch.compo.remp), note: str(patch.compo.note, 200), at: Date.now(), par: who };
        if (coach || !hasCoach) { c.compos[dt] = { ...body, statut: 'validee', valPar: who, valAt: Date.now() }; etat = 'validee'; }
        else if (cur0 && cur0.statut === 'validee') { cur0.prop = body; etat = 'prop'; } // le coach a déjà validé : le capitaine propose un changement
        else { c.compos[dt] = { ...body, statut: 'proposee', valPar: '', valAt: 0 }; etat = 'proposee'; }
      }
      if (typeof patch.compoDel === 'string' && c.compos[patch.compoDel]) {
        const x = c.compos[patch.compoDel];
        if (!coach && hasCoach && x.statut === 'validee') throw new Error('cette compo est validée par le coach : seul un coach peut la supprimer');
        delete c.compos[patch.compoDel];
      }
      if (typeof patch.propDel === 'string' && c.compos[patch.propDel]) delete c.compos[patch.propDel].prop;
      if (patch.plan && isYmdS(patch.plan.date || '')) {
        // Les coches déjà faites restent quand le coach modifie son plan.
        const before = (c.plans[patch.plan.date] && c.plans[patch.plan.date].exos) || [];
        const exos = (Array.isArray(patch.plan.exos) ? patch.plan.exos : []).map((e) => { const o = before.find((y) => y.id === e.id); return o ? { ...e, fait: o.fait, note: o.note } : { ...e, fait: null }; });
        c.plans[patch.plan.date] = { ...patch.plan, exos, at: Date.now(), par: who };
      }
      if (patch.exo && isYmdS(patch.exo.date || '')) {
        const pl = c.plans[patch.exo.date];
        const e = pl && (pl.exos || []).find((y) => y.id === str(patch.exo.id, 20));
        if (!e) throw new Error('cet exercice n’existe plus');
        if ('fait' in patch.exo) e.fait = patch.exo.fait === true ? true : patch.exo.fait === false ? false : null;
        if (typeof patch.exo.note === 'string') e.note = str(patch.exo.note, 200);
        e.par = who; e.at = Date.now();
      }
      if (patch.debrief && isYmdS(patch.debrief.date || '')) {
        const dt = patch.debrief.date;
        c.debriefs[dt] = { ...patch.debrief, at: Date.now(), par: who };
        const cp = c.compos[dt], res = patch.debrief.resultat;
        c.hist = (c.hist || []).filter((x) => x.d !== dt);
        if (cp && cp.statut === 'validee' && ['victoire', 'defaite', 'mixte'].includes(res)) c.hist = [...c.hist, { d: dt, postes: cp.postes, res, mvp: str(patch.debrief.mvp, 80) }].sort((a, b) => (a.d < b.d ? -1 : 1));
      }
      if (patch.lib && typeof patch.lib === 'object') {
        const L = patch.lib;
        if (L.addExo && str(L.addExo.texte, 160)) {
          if (c.lib.exos.some((e) => e.texte.toLowerCase() === str(L.addExo.texte, 160).toLowerCase())) throw new Error('cet exercice est déjà dans la bibliothèque');
          if (c.lib.exos.length >= 80) throw new Error('80 exercices au plus dans la bibliothèque');
          c.lib.exos.push({ id: crypto.randomBytes(4).toString('hex'), texte: str(L.addExo.texte, 160), cat: str(L.addExo.cat, 30) });
        }
        if (typeof L.delExo === 'string') c.lib.exos = c.lib.exos.filter((e) => e.id !== L.delExo);
        if (L.addSeance && str(L.addSeance.nom, 60)) {
          if (c.lib.seances.length >= 30) throw new Error('30 séances types au plus');
          const x = L.addSeance;
          c.lib.seances.push({ id: crypto.randomBytes(4).toString('hex'), nom: str(x.nom, 60), objectif: str(x.objectif, 200), deroule: str(x.deroule, 800), texte: str(x.texte, 6000), exos: (Array.isArray(x.exos) ? x.exos : []).map((t) => str(t, 160)).filter(Boolean).slice(0, 15) });
        }
        if (typeof L.delSeance === 'string') c.lib.seances = c.lib.seances.filter((x) => x.id !== L.delSeance);
      }
      if (patch.obj && typeof patch.obj === 'object' && str(patch.obj.slug, 80)) {
        const sl = str(patch.obj.slug, 80), o = patch.obj;
        const j = c.joueurs[sl] || (c.joueurs[sl] = { objs: [] });
        if (str(o.add, 160)) { if (j.objs.length >= 10) throw new Error('10 objectifs au plus par joueur'); j.objs.push({ id: crypto.randomBytes(4).toString('hex'), texte: str(o.add, 160), fait: false, faitAt: 0, at: Date.now(), par: who }); }
        const x = o.id && j.objs.find((y) => y.id === str(o.id, 20));
        if (x && o.del) j.objs = j.objs.filter((y) => y !== x);
        else if (x && typeof o.fait === 'boolean') { x.fait = o.fait; x.faitAt = o.fait ? Date.now() : 0; }
      }
      if (patch.bilan && isYmdS(patch.bilan.wk || '')) c.bilans[patch.bilan.wk] = { at: Date.now(), par: who };
      if (patch.avert && typeof patch.avert === 'object') {
        const A = patch.avert;
        if (A.slug && A.motif) {
          if (!['retard', 'absence', 'planning', 'comportement', 'toxicite', 'assiduite', 'autre'].includes(A.motif)) throw new Error('motif inconnu');
          c.avert.push({ id: crypto.randomBytes(4).toString('hex'), slug: str(A.slug, 80), motif: A.motif, texte: str(A.texte, 500), par: who, at: Date.now(), vu: 0, retire: 0 });
        }
        const x = A.id && c.avert.find((y) => y.id === str(A.id, 20));
        if (x && A.retire) x.retire = Date.now();
        if (x && A.del) c.avert = c.avert.filter((y) => y !== x);
      }
      if (patch.reglages && typeof patch.reglages === 'object') for (const k of ['rappels', 'bilan', 'vocal']) if (typeof patch.reglages[k] === 'boolean') c.reglages[k] = patch.reglages[k];
      return cleanCap(c);
    }, 'Espace capitaine');
    return { ok: true, cap: d, etat, coach, hasCoach };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Ce que chaque joueur peut écrire dans l'espace capitaine : son retour après une séance, et cocher SES objectifs.
async function capRetour(patch, who) {
  if (!teamKey()) return { ok: false, error: "entre d'abord le code de l'équipe" };
  if (coachState().remplacant) return { ok: false, error: 'réservé aux membres de l’équipe' };
  patch = patch && typeof patch === 'object' ? patch : {};
  who = str(who, 80);
  if (who.length < 3) return { ok: false, error: 'choisis d’abord qui tu es' };
  try {
    const d = await teamWrite(CAPITAINE, (cur) => {
      const c = cleanCap(cur);
      const r = patch.retour;
      if (r && isYmdS(r.date || '')) {
        const t = new Date().toISOString().slice(0, 10);
        if (r.date > t || r.date < new Date(Date.now() - 8 * 864e5).toISOString().slice(0, 10)) throw new Error('on donne son avis dans la semaine qui suit la séance');
        if (r.del) { if (c.retours[r.date]) delete c.retours[r.date][who]; }
        else {
          const note = Math.round(Number(r.note) || 0);
          if (note < 1 || note > 5) throw new Error('choisis une note de 1 à 5');
          (c.retours[r.date] || (c.retours[r.date] = {}))[who] = { note, appris: str(r.appris, 500), ressenti: ['top', 'ok', 'fatigue', 'tilt'].includes(r.ressenti) ? r.ressenti : '', anon: !!r.anon, at: Date.now() };
        }
      }
      if (patch.avertVu) { const x = c.avert.find((y) => y.id === str(patch.avertVu, 20) && y.slug === who); if (x && !x.vu) x.vu = Date.now(); }
      const o = patch.objFait;
      if (o && typeof o.fait === 'boolean') {
        const x = ((c.joueurs[who] || {}).objs || []).find((y) => y.id === str(o.id, 20));
        if (!x) throw new Error('cet objectif n’existe plus');
        x.fait = o.fait; x.faitAt = o.fait ? Date.now() : 0;
      }
      return cleanCap(c);
    }, 'Retour de séance');
    return { ok: true, cap: d };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Notes privées du staff : chiffrées avec une clé que seuls les codes coach et capitaine ouvrent ----------
// joueurs.json → staff_cle (et equipes.<id>.staff_cle) : la clé du staff, chiffrée avec chaque code (coach, capitaine,
// coach multi-équipes). Les joueurs ont la clé de l'équipe, pas celle-ci : ils ne peuvent pas lire ces notes.
const STAFF_NOTES = 'staff/notes.json';
function staffKeyNow() {
  const id = activeTeam() || 'alpha', h = (readSecret('staff.bin') || {})[id];
  return h && /^[0-9a-f]{64}$/.test(h) ? Buffer.from(h, 'hex') : null;
}
async function staffKeyTry(code) {
  const n0 = norm(code), raw = getRaw() || {};
  if (!n0) return 0;
  const found = {};
  const teams = [['alpha', raw], ...Object.entries(raw.equipes || {})];
  for (const [id, t] of teams) {
    for (const w of Object.values((t && t.staff_cle) || {})) {
      if (!w || !w.salt) continue;
      try { found[id] = (await unwrapTeamKey(n0, w)).toString('hex'); break; } catch (e) { /* autre code */ }
    }
  }
  if (Object.keys(found).length) { try { writeSecret('staff.bin', { ...(readSecret('staff.bin') || {}), ...found }); } catch (e) { return 0; } }
  return Object.keys(found).length;
}
async function staffUnlock(code) {
  if (!isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const n = await staffKeyTry(code).catch(() => 0);
  if (!n) return { ok: false, error: 'ce code n’ouvre pas les notes du staff (code coach ou capitaine d’origine)' };
  return { ok: true, has: !!staffKeyNow() };
}
function cleanNotes(d) {
  d = d && typeof d === 'object' ? d : {};
  const item = (x) => ({ id: str(x.id, 20).replace(/[^\w-]/g, '') || crypto.randomBytes(4).toString('hex'), txt: str(x.txt, 1500), par: str(x.par, 80), at: Number(x.at) || 0 });
  const joueurs = {};
  for (const [sl, l] of Object.entries(d.joueurs && typeof d.joueurs === 'object' ? d.joueurs : {}).slice(0, 60)) {
    const v = (Array.isArray(l) ? l : []).filter((x) => x && str(x.txt, 1500)).slice(0, 40).map(item);
    if (v.length) joueurs[str(sl, 80)] = v;
  }
  return { journal: (Array.isArray(d.journal) ? d.journal : []).filter((x) => x && str(x.txt, 1500)).slice(0, 80).map(item), joueurs };
}
async function staffNotesGet() {
  if (!isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const key = staffKeyNow();
  if (!key) return { ok: true, locked: true };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, error: 'pas de dépôt de données' };
  const p = STAFF_NOTES;
  try {
    const box = await readPublic(p, dr, await teamToken());
    return { ok: true, notes: cleanNotes(box ? openWith(key, box) : null) };
  } catch (e) { return { ok: false, error: /auth|decipher|tag/i.test(String(e && e.message)) ? 'clé du staff périmée : entre de nouveau ton code' : String((e && e.message) || e) }; }
}
async function staffNotesSet(patch, who) {
  if (!isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const key = staffKeyNow();
  if (!key) return { ok: false, error: 'entre d’abord ton code coach ou capitaine' };
  const dr = getConfig().data_repo || null, tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le jeton d'équipe manque" };
  patch = patch && typeof patch === 'object' ? patch : {}; who = str(who, 80);
  const p = STAFF_NOTES;
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, p, dr);
    let d = null; try { d = cur && cur.json ? openWith(key, cur.json) : null; } catch (e) { return { ok: false, error: 'clé du staff périmée : entre de nouveau ton code' }; }
    const n = cleanNotes(d);
    const it = { id: crypto.randomBytes(4).toString('hex'), txt: str(patch.txt, 1500), par: who, at: Date.now() };
    if (patch.add === 'journal' && it.txt) n.journal.unshift(it);
    if (patch.add === 'joueur' && it.txt && str(patch.slug, 80)) (n.joueurs[str(patch.slug, 80)] = n.joueurs[str(patch.slug, 80)] || []).unshift(it);
    if (patch.del) { const id = str(patch.del, 20); n.journal = n.journal.filter((x) => x.id !== id); for (const k of Object.keys(n.joueurs)) n.joueurs[k] = n.joueurs[k].filter((x) => x.id !== id); }
    const next = cleanNotes(n);
    const r = await ghPut(tok, p, sealWith(key, next, STAFF_NOTES), cur && cur.sha, 'Notes du staff', dr);
    if (r.ok) return { ok: true, notes: next };
  }
  return { ok: false, error: "le fichier a changé pendant l'enregistrement, réessaie" };
}
// ---------- Codes d'invitation : le staff les voit et les copie dans Team Manager eSport (chiffrés avec la clé du staff) ----------
const STAFF_CODES = 'staff/codes.json';
// Copie des codes chiffrée avec la clé de l'équipe : tout le staff (capitaine et coachs par leur rôle) la lit
// sans avoir à taper un code en plus. Les joueurs connaissent déjà le code d'équipe (ils l'ont tapé pour entrer),
// et la carte n'est affichée qu'au staff.
const STAFF_CODES_T = 'staff/codes-equipe.json';
const invCodesClean = (d) => ({ equipe: str((d && d.equipe) || '', 40), remplacant: str((d && d.remplacant) || '', 40) });
async function staffCodesGet() {
  if (!isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, error: 'pas de dépôt de données' };
  const hasRemp = !!getConfig().remplacant_scrypt;
  let t = null;
  try { t = await teamRead(STAFF_CODES_T); } catch (e) { t = null; }
  const key = staffKeyNow();
  let k = null;
  if (key) {
    try { const box = await readPublic(STAFF_CODES, dr, await teamToken()); k = box ? openWith(key, box) : null; } catch (e) { k = null; }
  }
  const T = invCodesClean(t), K = invCodesClean(k);
  const codes = { equipe: T.equipe || K.equipe, remplacant: T.remplacant || K.remplacant };
  // Les codes n'existaient que dans le fichier du staff : on en fait la copie lisible par tout le staff.
  if ((K.equipe && !T.equipe) || (K.remplacant && !T.remplacant)) teamWrite(STAFF_CODES_T, () => codes, 'Codes d’invitation (équipe)').catch(() => {});
  return { ok: true, codes, hasRemp };
}
async function staffCodesSet(codes) {
  if (!isStaffHere()) return { ok: false, error: 'réservé au staff' };
  const cfg = getConfig(), next = {};
  codes = codes && typeof codes === 'object' ? codes : {};
  if (codes.equipe) { if (!(await matches(codes.equipe, cfg.code_scrypt))) return { ok: false, error: 'ce n’est pas le code d’équipe' }; next.equipe = String(codes.equipe).trim().toUpperCase(); }
  if (codes.remplacant) { if (!(await matches(codes.remplacant, cfg.remplacant_scrypt))) return { ok: false, error: 'ce n’est pas le code remplaçant' }; next.remplacant = String(codes.remplacant).trim().toUpperCase(); }
  if (!next.equipe && !next.remplacant) return { ok: false, error: 'entre au moins un code' };
  const dr = cfg.data_repo || null, tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "le jeton d'équipe manque" };
  try {
    const v = await teamWrite(STAFF_CODES_T, (d) => { const c = invCodesClean(d); return { equipe: next.equipe || c.equipe, remplacant: next.remplacant || c.remplacant }; }, 'Codes d’invitation (équipe)');
    // Le fichier réservé au staff (clé du staff) est aussi tenu à jour quand ce PC a la clé.
    const key = staffKeyNow();
    if (key) {
      for (let i = 0; i < 4; i++) {
        const cur = await ghGet(tok, STAFF_CODES, dr);
        let d = {}; try { d = cur && cur.json ? openWith(key, cur.json) : {}; } catch (e) { d = {}; }
        const r = await ghPut(tok, STAFF_CODES, sealWith(key, { equipe: v.equipe || d.equipe || '', remplacant: v.remplacant || d.remplacant || '' }, STAFF_CODES), cur && cur.sha, 'Codes d’invitation (staff)', dr);
        if (r.ok) break;
      }
    }
    return { ok: true, codes: invCodesClean(v) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// ---------- Paramètres : mes réglages sur tous mes PC, et mes appareils ----------
// Fichiers de l'équipe, chiffrés avec sa clé, un par membre : reglages/<moi>.json et appareils/<moi>.json.
const meSlug = (s) => String(s || '').replace(/[^\w%.~-]/g, '').slice(0, 80);
async function diagRead() {
  try { await teamRead(MEMBRES); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function prefsPull(me) {
  me = meSlug(me);
  if (me.length < 3) return { ok: false, error: 'choisis d’abord qui tu es' };
  try { const d = await teamRead('reglages/' + me + '.json'); return { ok: true, data: d && d.prefs ? d : null }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function prefsPush(me, prefs, from) {
  me = meSlug(me);
  if (me.length < 3) return { ok: false, error: 'choisis d’abord qui tu es' };
  const txt = JSON.stringify(prefs || {});
  if (txt.length > 60000) return { ok: false, error: 'réglages trop lourds' };
  try {
    const d = await teamWrite('reglages/' + me + '.json', () => ({ prefs: JSON.parse(txt), at: Date.now(), from: str(from, 40) }), 'Réglages de ' + me);
    return { ok: true, at: d.at };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
// Mes appareils : chaque PC s'inscrit (identifiant au hasard, nom, système, version, dernière fois vu).
// « Déconnecter » range l'identifiant dans « revoques » ; le PC concerné oublie ses codes à sa prochaine vérification.
function cleanDevices(d) {
  const list = (d && Array.isArray(d.list) ? d.list : []).filter((x) => x && /^[0-9a-f]{16}$/.test(x.id || '')).slice(0, 12)
    .map((x) => ({ id: x.id, nom: str(x.nom, 40), sys: str(x.sys, 20), version: str(x.version, 12), vu: Number(x.vu) || 0, admin: !!x.admin }));
  const revoques = (d && Array.isArray(d.revoques) ? d.revoques : []).filter((x) => /^[0-9a-f]{16}$/.test(x)).slice(-20);
  return { list, revoques };
}
async function devicesSync(me, dev, op) {
  me = meSlug(me);
  if (me.length < 3 || !dev || !/^[0-9a-f]{16}$/.test(dev.id || '')) return { ok: false, error: 'appareil inconnu' };
  op = op && typeof op === 'object' ? op : {};
  try {
    let gone = false;
    const d = await teamWrite('appareils/' + me + '.json', (cur) => {
      const c = cleanDevices(cur);
      if (c.revoques.includes(dev.id)) { gone = true; c.list = c.list.filter((x) => x.id !== dev.id); c.revoques = c.revoques.filter((x) => x !== dev.id); return c; }
      const mine = c.list.find((x) => x.id === dev.id);
      const entry = { id: dev.id, nom: str(op.nom, 40) || (mine && mine.nom) || str(dev.nom, 40) || 'PC', sys: str(dev.sys, 20), version: str(dev.version, 12), vu: Date.now(), admin: adminOn() };
      c.list = [entry, ...c.list.filter((x) => x.id !== dev.id)];
      if (op.renomme && /^[0-9a-f]{16}$/.test(op.renomme.id || '')) { const t = c.list.find((x) => x.id === op.renomme.id); if (t) t.nom = str(op.renomme.nom, 40) || t.nom; }
      if (op.deconnecte && /^[0-9a-f]{16}$/.test(op.deconnecte) && op.deconnecte !== dev.id) {
        const t = c.list.find((x) => x.id === op.deconnecte);
        if (t && t.admin) throw new Error('le PC du créateur ne se déconnecte pas d’ici');
        if (!c.revoques.includes(op.deconnecte)) c.revoques.push(op.deconnecte);
      }
      if (op.oublie && /^[0-9a-f]{16}$/.test(op.oublie) && op.oublie !== dev.id) { c.list = c.list.filter((x) => x.id !== op.oublie); c.revoques = c.revoques.filter((x) => x !== op.oublie); }
      return c;
    }, 'Appareils de ' + me);
    return { ok: true, gone, list: d.list, revoques: d.revoques };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
function deviceLogout() {
  if (adminOn()) return { ok: false, error: 'le PC du créateur reste connecté' };
  for (const f of ['equipe.bin', 'coach.bin', 'chef.bin', 'remp.bin', 'coachteams.bin', 'multi.bin', 'dev.bin', 'acces.bin']) removeFile(f);
  return { ok: true };
}
// ---------- Staff (Admin › Staff) : coachs nommés, capitaine et modérateurs de chaque équipe ----------
// Les codes (admin, dev, coach, capitaine) restent dans codes.json / clés ; ici, ce qu'on voit dans l'app.
// Santé du jeton GitHub de l'équipe : sans lui, plus rien ne s'enregistre (discussion, planning, effectif…).
// GitHub renvoie la date d'expiration du jeton dans un en-tête : on prévient avant qu'il expire.
// Chaque équipe garde sa copie du jeton GitHub (coach/acces.json, chiffrée avec SA clé). Quand le créateur renouvelle
// le jeton dans son équipe, les autres équipes gardaient l'ancien (expiré) : leurs coachs ne pouvaient plus rien enregistrer.
// Sur le PC d'un admin, Team Manager eSport recopie le jeton valide dans les équipes activées sur ce PC dont le jeton est refusé ou absent.
async function tokenOk(tok, dr) {
  try { const r = await http('https://api.github.com/repos/' + dr, { headers: ghHeaders(tok) }, 15000); if (r.status === 401) return false; if (!r.ok) return null; const j = await r.json().catch(() => ({})); return !(j && j.permissions && j.permissions.push === false); } catch (e) { return null; }
}
async function tokenSync(force) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur et aux admins' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken().catch(() => null) : null;
  if (!dr || !tok) return { ok: false, error: 'pas de jeton d’équipe ici' };
  if ((await tokenOk(tok, dr)) !== true) return { ok: false, error: 'le jeton de cette équipe ne marche pas non plus' };
  const cur = getConfig().team_id || 'alpha', done = [];
  for (const t of bugTeamsHere()) {
    if (t.id === cur) continue;
    const p = t.pre + 'coach/acces.json';
    try {
      const box = await ghGet(tok, p, dr);
      let theirs = null; try { theirs = box && box.json ? openWith(t.key, box.json).token : null; } catch (e) { theirs = null; }
      if (theirs === tok) continue;
      if (theirs && !force && (await tokenOk(theirs, dr)) !== false) continue; // le leur marche encore : on n'y touche pas
      const w = await ghPut(tok, p, sealWith(t.key, { token: tok }, 'acces'), box && box.sha, 'Jeton d’équipe renouvelé (' + t.name + ')', dr);
      if (w.ok) done.push(t.name);
    } catch (e) { /* équipe suivante */ }
  }
  return { ok: true, teams: done };
}
async function tokenHealth() {
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, code: 'depot' };
  const tok = await teamToken().catch(() => null);
  if (!tok) return { ok: false, code: 'absent' };
  try {
    const r = await http('https://api.github.com/repos/' + dr, { headers: ghHeaders(tok) }, 15000);
    const exp = r.headers.get('github-authentication-token-expiration') || '';
    const expAt = exp ? Date.parse(exp.replace(' UTC', 'Z').replace(' ', 'T')) || Date.parse(exp) || 0 : 0;
    if (r.status === 401) return { ok: false, code: 'refuse', status: 401 };
    if (!r.ok) return { ok: false, code: r.status === 403 ? 'bloque' : 'erreur', status: r.status };
    const j = await r.json().catch(() => ({}));
    if (j && j.permissions && j.permissions.push === false) return { ok: false, code: 'lecture', expAt };
    return { ok: true, expAt };
  } catch (e) { return { ok: false, code: 'reseau', error: String((e && e.message) || e) }; }
}
async function staffAll() {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  const dr = getConfig().data_repo || null;
  if (!dr) return { ok: false, error: "Team Manager eSport n'est pas connecté au dépôt de l'équipe" };
  const tok = await teamToken().catch(() => null);
  const raw = getRaw() || {};
  const teams = await Promise.all(bugTeamsHere().map(async (t) => {
    const cfgT = t.id === 'alpha' ? raw : (raw.equipes || {})[t.id] || {};
    const rd = async (rel) => { try { const b = await readPublic(t.pre + rel, dr, tok); return b ? openWith(t.key, b) : null; } catch (e) { return undefined; } };
    const [ro, co, mb, ef] = await Promise.all([rd(ROLES), rd(TEAM_COACHS), rd(MEMBRES), rd(EFFECTIF)]);
    const membres = (mb && Array.isArray(mb.membres) ? mb.membres : []).map(cleanMembre).filter(Boolean);
    const retires = Array.isArray(co && co.retires) ? co.retires.map(String) : [];
    const base = coachClean(cfgT.coachs).map((c) => ({ ...c, base: true }));
    const ajout = coachClean(co && co.coachs).filter((c) => !base.some((b) => b.slug === c.slug));
    return { id: t.id, name: t.name, chef: cfgT.chef ? decodeURIComponent(String(cfgT.chef)) : '',
      coachs: [...base, ...ajout].map((c) => ({ ...c, retire: retires.includes(c.slug) })),
      modos: (ro && Array.isArray(ro.modos) ? ro.modos : []).map(String).slice(0, 20),
      joueurs: rosterCompute(Array.isArray(cfgT.joueurs) ? cfgT.joueurs : [], membres, cleanEff(ef)).filter((p) => !p.out).map((p) => ({ slug: p.slug, pseudo: p.pseudo })),
      erreur: [ro, co, mb].includes(undefined) ? 'lecture impossible (hors ligne ?)' : '' };
  }));
  const ferme = Object.entries(raw.equipes || {}).filter(([id]) => !teams.some((t) => t.id === id)).map(([id, t]) => ({ id, name: t.equipe || id }));
  return { ok: true, teams, ferme };
}
// op : 'add' (nom), 'del' (retirer de la liste affichée), 'back' (remettre).
async function staffCoach(id, op, pseudo, slug) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  pseudo = String(pseudo || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30);
  if (op === 'add') {
    if (pseudo.length < 2) return { ok: false, error: 'indique le nom du coach' };
    slug = 'coach-' + pseudo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  }
  slug = String(slug || '').replace(/[^\w-]/g, '').slice(0, 60);
  if (!slug) return { ok: false, error: 'coach inconnu' };
  try {
    await keyedWrite(id, TEAM_COACHS, (cur) => {
      const l = coachClean(cur && cur.coachs);
      let ret = (Array.isArray(cur && cur.retires) ? cur.retires : []).map(String);
      if (op === 'add') { if (!l.some((x) => x.slug === slug)) l.push({ slug, pseudo }); ret = ret.filter((x) => x !== slug); }
      else if (op === 'del') { if (!ret.includes(slug)) ret.push(slug); }
      else if (op === 'back') ret = ret.filter((x) => x !== slug);
      return { ...(cur || {}), coachs: l, retires: ret.slice(-40) };
    }, 'Coachs de l’équipe');
    return { ok: true, slug };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function staffModo(id, slug, on) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  slug = String(slug || '').slice(0, 80);
  if (!slug) return { ok: false, error: 'membre inconnu' };
  try {
    const d = await keyedWrite(id, ROLES, (cur) => {
      const l = (cur && Array.isArray(cur.modos) ? cur.modos : []).map(String).filter((x) => x !== slug);
      if (on) l.push(slug);
      return { ...(cur || {}), modos: l.slice(0, 20), maj: Date.now() };
    }, 'Rôles');
    return { ok: true, modos: d.modos };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function teamActivate(id, code) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  if (getConfig().team_id) return { ok: false, error: 'fais-le depuis ton appli en équipe Alpha' };
  const t = (getRaw().equipes || {})[id];
  if (!t) return { ok: false, error: 'équipe inconnue' };
  if (!(await matches(code, t.code_scrypt))) return { ok: false, error: 'ce n’est pas le code de cette équipe' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "Team Manager eSport n'est pas connecté à l'équipe" };
  const key = await scrypt(norm(code), t.fiches_salt);
  const p = 'equipes/' + id + '/coach/acces.json';
  try {
    for (let i = 0; i < 4; i++) { const cur = await ghGet(tok, p, dr); const r = await ghPut(tok, p, sealWith(key, { token: tok }, 'coach/acces.json'), cur && cur.sha, 'Équipe ' + (t.equipe || id) + ' : accès', dr); if (r.ok) break; }
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  writeSecret('equipes.bin', { ...teamKeys(), [id]: key.toString('hex') });
  return { ok: true };
}
// ---------- Page publique des équipes (catégorie Fan) ----------
// Un fichier en clair, signé par le créateur : composition (seulement les joueurs d'accord), rangs, 3 champions,
// actus, matchs, résultats et clips choisis. Rien d'autre ne sort de l'équipe.
const PUBLIC_FILE = 'public/equipes.json', PUB_OPTIN = 'public-optin.json';
const PUB_ROLES = ['top', 'jungle', 'mid', 'adc', 'support', 'coach', ''];
function publicClean(p) {
  p = p && typeof p === 'object' ? p : {};
  const s2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const url = (v) => { const u = s2(v, 300); return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : ''; };
  const id = (v) => s2(v, 24).replace(/[^\w-]/g, '') || crypto.randomBytes(4).toString('hex');
  const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; };
  return { teams: (Array.isArray(p.teams) ? p.teams : []).slice(0, 4).map((t) => ({
    id: s2(t && t.id, 20).replace(/[^\w-]/g, '') || 'alpha', name: s2(t && t.name, 30) || 'Équipe', tag: s2(t && t.tag, 8), desc: s2(t && t.desc, 300),
    twitch: s2(t && t.twitch, 30).replace(/[^\w]/g, '').toLowerCase(),
    players: (Array.isArray(t && t.players) ? t.players : []).slice(0, 12).map((x) => ({ name: s2(x && x.name, 24).split('#')[0] || 'Joueur', role: PUB_ROLES.includes(x && x.role) ? x.role : '',
      rank: s2(x && x.rank, 40), champs: (Array.isArray(x && x.champs) ? x.champs : []).map((c) => s2(c, 24)).filter((c) => /^[A-Za-z]+$/.test(c)).slice(0, 3) })),
    coachs: (Array.isArray(t && t.coachs) ? t.coachs : []).map((c) => s2(c, 24).split('#')[0]).filter(Boolean).slice(0, 6),
    news: (Array.isArray(t && t.news) ? t.news : []).slice(0, 20).map((n) => ({ id: id(n && n.id), t: s2(n && n.t, 80), txt: s2(n && n.txt, 500), at: num(n && n.at) })).filter((n) => n.t || n.txt),
    matches: (Array.isArray(t && t.matches) ? t.matches : []).slice(0, 30).map((m) => ({ id: id(m && m.id), at: num(m && m.at), vs: s2(m && m.vs, 40), event: s2(m && m.event, 60),
      res: ['V', 'D'].includes(m && m.res) ? m.res : '', score: s2(m && m.score, 10) })).filter((m) => m.vs && m.at),
    clips: (Array.isArray(t && t.clips) ? t.clips : []).slice(0, 12).map((c) => ({ id: id(c && c.id), title: s2(c && c.title, 80), url: url(c && c.url) })).filter((c) => c.url),
  })) };
}
let pubCache = null;
async function publicGet() {
  await planRevoked().catch(() => {}); // admins délégués à jour avant de vérifier les signatures
  const dr = getConfig().data_repo || null;
  let f = null;
  try { f = dr ? await readPublic(PUBLIC_FILE, dr, null) : null; if (f) saveCache('public', f); } catch (e) { f = loadCache('public'); }
  if (!f) f = loadCache('public');
  if (!f || !f.payload || !f.sig || !byAdminC(f.sig, canonJ(f.payload))) return { ok: true, page: null };
  pubCache = { ...publicClean(f.payload), at: Number(f.payload.at) || 0 };
  return { ok: true, page: pubCache };
}
async function publicPost(page) {
  if (!adminLike()) return { ok: false, error: 'réservé au créateur et aux admins' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "Team Manager eSport n'est pas connecté à l'équipe" };
  const payload = { v: 1, at: Date.now(), ...publicClean(page) };
  const file = { payload, sig: b64u(crypto.sign('sha256', Buffer.from(canonJ(payload)), p1363(crypto.createPrivateKey(signKey().priv)))) };
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, PUBLIC_FILE, dr);
    const r = await ghPut(tok, PUBLIC_FILE, file, cur && cur.sha, 'Page publique des équipes', dr);
    if (r.ok) { saveCache('public', file); return { ok: true, page: { ...publicClean(payload), at: payload.at } }; }
  }
  return { ok: false, error: 'la page a changé pendant l’envoi, réessaie' };
}
// ---------- Maintenance (réglée par le créateur dans le studio du Team Manager eSport Launcher) ----------
// Le launcher publie launcher/config.json, signé par le créateur. Quand Team Manager eSport y est « en maintenance », chaque Team Manager eSport
// ouvert le voit en moins d'une minute et se bloque derrière un écran de maintenance (sauf chez le créateur).
let maintCache = { at: 0, v: null };
async function maintGet() {
  codesGet().catch(() => {}); // codes retirés par le créateur : pris en compte en quelques minutes
  if (maintCache.v && Date.now() - maintCache.at < 40000) return { ...maintCache.v, admin: adminOn() };
  const dr = (getRaw() || {}).data_repo || getConfig().data_repo || 'Toka120/fire-lol-data';
  let v = maintCache.v || { team: null, kiting: null, listen: null, at: 0 };
  try {
    const r = await http('https://raw.githubusercontent.com/' + dr + '/main/launcher/config.json?t=' + Date.now(), {}, 15000);
    if (r.status === 404) v = { team: null, kiting: null, listen: null, at: 0 };
    else if (r.ok) {
      const f = JSON.parse(await r.text());
      if (f && f.payload && f.sig && byAdmin(f.sig, canonJ(f.payload))) {
        const m = (require('./launcher-clean').launcherClean(f.payload.cfg) || {}).maint || {};
        v = { team: m.team != null ? String(m.team) : null, kiting: m.kiting != null ? String(m.kiting) : null, listen: m.listen != null ? String(m.listen) : null, at: Number(f.payload.at) || 0 };
      }
    }
  } catch (e) { /* hors ligne : on garde le dernier état connu */ }
  maintCache = { at: Date.now(), v };
  return { ...v, admin: adminOn() };
}
// ---------- Récompenses du créateur : cadeaux et événements (fichier public signé, lu par toutes les formules) ----------
// Les destinataires d'un cadeau ne sont pas écrits en clair : seulement une empreinte de leur pseudo ou de leur compte.
const RW_FILE = 'public/recompenses.json';
const RW_KINDS = ['login', 'games', 'wins', 'defis', 'mult'];
const RW_LOOK = ['fx', 'font', 'grad', 'deco', 'plate', 'card', 'pfx', 'pet', 'bubble'];
const rwHash = (id) => crypto.createHash('sha256').update('fire-rw:' + String(id || '').trim().toLowerCase()).digest('hex').slice(0, 16);
function rwClean(p) {
  p = p && typeof p === 'object' ? p : {};
  const s2 = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const int = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
  const hex = (c) => /^#[0-9a-fA-F]{6}$/.test(c || '');
  const item = (x) => {
    if (!x || !RW_LOOK.includes(x.k)) return null;
    if (Array.isArray(x.v)) return x.v.length === 2 && hex(x.v[0]) && hex(x.v[1]) ? { k: x.k, v: [x.v[0], x.v[1]] } : null;
    const v = s2(x.v, 30); return /^[\w-]{1,30}$/.test(v) ? { k: x.k, v } : null;
  };
  const old = Date.now() - 90 * 864e5;
  const gifts = (Array.isArray(p.gifts) ? p.gifts : []).map((g) => ({
    id: s2(g && g.id, 24).replace(/[^\w-]/g, '') || 'g' + crypto.randomBytes(5).toString('hex'),
    to: (Array.isArray(g && g.to) ? g.to : []).map((x) => (x === '*' ? '*' : s2(x, 16).replace(/[^0-9a-f]/g, ''))).filter((x) => x === '*' || x.length === 16).slice(0, 80),
    n: int(g && g.n, -100000, 10000), item: item(g && g.item), msg: s2(g && g.msg, 160), at: int(g && g.at, 0, 4e12),
  })).filter((g) => g.to.length && (g.n || g.item) && g.at > old).slice(-200);
  const events = (Array.isArray(p.events) ? p.events : []).map((e) => ({
    id: s2(e && e.id, 24).replace(/[^\w-]/g, '') || 'e' + crypto.randomBytes(5).toString('hex'),
    ico: s2(e && e.ico, 4) || '🎉', t: s2(e && e.t, 60) || 'Événement', d: s2(e && e.d, 220),
    kind: RW_KINDS.includes(e && e.kind) ? e.kind : 'login', goal: int(e && e.goal, 1, 200), gain: int(e && e.gain, 0, 10000), mult: Math.max(1, Math.min(3, Number(e && e.mult) || 1)),
    start: int(e && e.start, 0, 4e12), end: int(e && e.end, 0, 4e12),
  })).filter((e) => e.end > e.start && e.end > old).slice(-30);
  return { gifts, events };
}
async function rwRemoteGet(ids) {
  await planRevoked().catch(() => {}); // admins délégués à jour avant de vérifier les signatures
  const dr = getConfig().data_repo || null;
  let f = null;
  try { f = dr ? await readPublic(RW_FILE, dr, null) : null; if (f) saveCache('recompenses', f); } catch (e) { f = loadCache('recompenses'); }
  if (!f) f = loadCache('recompenses');
  if (!f || !f.payload || !f.sig || !byAdminC(f.sig, canonJ(f.payload))) return { ok: true, gifts: [], events: [], all: null };
  const c = rwClean(f.payload);
  const mine = new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean).slice(0, 10).map(rwHash));
  return { ok: true, at: Number(f.payload.at) || 0, gifts: c.gifts.filter((g) => g.to.includes('*') || g.to.some((h) => mine.has(h))).map(({ to, ...g }) => ({ ...g, all: to.includes('*') })),
    events: c.events, all: adminLike() ? c : null };
}
async function rwRemotePost(data, names) {
  if (!adminLike()) return { ok: false, error: 'réservé au créateur' };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, error: "Team Manager eSport n'est pas connecté à l'équipe" };
  // Les nouveaux destinataires arrivent en clair (pseudos) : on ne publie que leurs empreintes.
  const d = { ...(data || {}) };
  d.gifts = (Array.isArray(d.gifts) ? d.gifts : []).map((g) => ({ ...g, to: (g.to || []).map((x) => (x === '*' || /^[0-9a-f]{16}$/.test(x) ? x : rwHash(x))) }));
  const payload = { v: 1, at: Date.now(), ...rwClean(d) };
  const file = { payload, sig: b64u(crypto.sign('sha256', Buffer.from(canonJ(payload)), p1363(crypto.createPrivateKey(signKey().priv)))) };
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, RW_FILE, dr);
    const r = await ghPut(tok, RW_FILE, file, cur && cur.sha, 'Récompenses : cadeaux et événements', dr);
    if (r.ok) { saveCache('recompenses', file); return { ok: true, all: rwClean(payload) }; }
  }
  return { ok: false, error: 'le fichier a changé pendant l’envoi, réessaie' };
}
// Chaque joueur choisit d'apparaître (pseudo, rang, 3 champions) ou non : fichier chiffré de l'équipe.
async function publicOptin(slug, on) {
  slug = String(slug || '').slice(0, 80);
  if (!slug) return { ok: false, error: 'choisis d’abord qui tu es' };
  try { const d = await teamWrite(PUB_OPTIN, (x) => ({ ...(x && typeof x === 'object' ? x : {}), [slug]: !!on }), 'Page publique : choix d’un joueur'); return { ok: true, optin: d }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
async function publicOptins() {
  try { const d = await teamRead(PUB_OPTIN); return { ok: true, optin: d && typeof d === 'object' ? d : {} }; } catch (e) { return { ok: false, optin: {} }; }
}
// ---------- Formules : clés Premium Joueur ----------
// « FIREPLAN1.<certificat>.<signature du créateur> » : le certificat dit qui et quelle formule. Pas de clé privée dedans :
// la clé ne sert qu'à prouver que le créateur l'a donnée. Elle se retire comme les clés des apps (liste apps/keys.json).
const PLANS = ['joueur', 'complet']; // complet : tout Team Manager eSport sauf l'espace de l'équipe Alpha
async function planKeyMake(who, plan) {
  if (!adminOn()) return { ok: false, error: 'réservé au créateur' };
  who = String(who || '').trim().slice(0, 40);
  if (!who) return { ok: false, error: 'indique pour qui est la clé' };
  if (!PLANS.includes(plan)) return { ok: false, error: 'formule inconnue' };
  const k = adminKey();
  const cert = { v: 1, id: 'pl_' + crypto.randomBytes(5).toString('hex'), who, plan, at: Date.now() };
  const c = b64u(JSON.stringify(cert));
  const key = 'FIREPLAN1.' + c + '.' + b64u(crypto.sign('sha256', Buffer.from(c), p1363(crypto.createPrivateKey(k.priv))));
  const d = appKeysLocal();
  d.issued.push({ id: cert.id, who, apps: [], plan, at: cert.at, key });
  writeSecret('appkeys.bin', d);
  let warn = null;
  try { await appKeysPublish(d); } catch (e) { warn = String((e && e.message) || e); }
  return { ok: true, id: cert.id, key, warn };
}
function planParse(str) {
  const m = /^FIREPLAN1\.([\w-]+)\.([\w-]+)$/.exec(String(str || '').replace(/\s+/g, ''));
  if (!m || !byAdmin(m[2], m[1])) return null;
  try { const c = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); return c && c.v === 1 && PLANS.includes(c.plan) && /^pl_[0-9a-f]{10}$/.test(c.id) ? c : null; } catch (e) { return null; }
}
let planRevCache = { at: 0, set: null };
async function planRevoked(fresh) {
  if (planRevCache.set && !fresh && Date.now() - planRevCache.at < 600000) return planRevCache.set;
  const dr = getConfig().data_repo || null;
  try {
    const kf = dr ? await readPublic(APPS_KEYS, dr, null) : null;
    if (kf && kf.payload && byAdmin(kf.sig, canonJ(kf.payload))) {
      planRevCache = { at: Date.now(), set: new Set((kf.payload.revoked || []).map(String)) }; saveCache('plan-revoked', [...planRevCache.set]);
      delegCache = (Array.isArray(kf.payload.delegues) ? kf.payload.delegues : []).filter((x) => x && x.pub && !planRevCache.set.has(String(x.id))).map((x) => ({ id: String(x.id), nom: String(x.nom || ''), pub: String(x.pub) }));
      saveCache('plan-deleg', delegCache); devMemo = { at: 0, v: null }; adminCache = null;
    }
  } catch (e) { /* hors ligne : dernière liste connue */ }
  if (!planRevCache.set) planRevCache.set = new Set(loadCache('plan-revoked') || []);
  return planRevCache.set;
}
async function planGet() {
  const s0 = readSecret('plan.bin');
  if (!s0 || !s0.key) return { ok: true, plan: null };
  const c = planParse(s0.key);
  if (!c) return { ok: true, plan: null, error: 'clé invalide' };
  if ((await planRevoked()).has(c.id)) return { ok: true, plan: null, revoked: true, who: c.who };
  return { ok: true, plan: c.plan, who: c.who, id: c.id };
}
async function planSet(key) {
  const c = planParse(key);
  if (!c) return { ok: false, error: 'ce n’est pas une clé Team Manager eSport valide (elle commence par FIREPLAN1.)' };
  if ((await planRevoked()).has(c.id)) return { ok: false, error: 'cette clé a été retirée par le créateur' };
  writeSecret('plan.bin', { key: String(key).replace(/\s+/g, '') });
  return planGet();
}
function planClear() { removeFile('plan.bin'); return { ok: true }; }
// ---------- Mode admin sur le PC du créateur ----------
// Sur ton PC (et seulement là où ta clé de créateur existe), Team Manager eSport crée une fois ta propre clé Kiting + Listen et la pose
// dans les deux apps : leur menu 🔧 Admin s'ouvre sans rien coller. Un repère dit au launcher de passer en mode admin.
const localDir = () => process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || process.env.HOME || '.', 'AppData', 'Local');
const APP_DIRS = { kiting: 'FIRE Kiting', listen: 'FIRE Listen' };
const creatorMark = () => path.join(localDir(), 'FIRE', 'createur.json');
function keyIdOf(str) {
  const m = /^FIREKEY1\.([\w-]+)\./.exec(String(str || '').trim());
  if (!m) return '';
  try { return String(JSON.parse(Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')).id || ''); } catch (e) { return ''; }
}
async function appSelfKey(force) {
  if (!adminOn()) { try { fs.unlinkSync(creatorMark()); } catch (e) { /* pas de repère */ } return { ok: false, error: 'réservé au créateur' }; }
  let d = appKeysLocal();
  let mine = d.issued.find((x) => x.self && x.key && !d.revoked.includes(x.id));
  if (!mine || force) {
    const r = await appKeyMake('Créateur (ce PC)', APPS);
    if (!r.ok) return r;
    d = appKeysLocal(); mine = d.issued.find((x) => x.id === r.id); mine.self = true; writeSecret('appkeys.bin', d);
  }
  const done = {};
  for (const a of APPS) {
    const f = path.join(localDir(), APP_DIRS[a], 'cle-admin.txt');
    let cur = ''; try { cur = fs.readFileSync(f, 'utf8').trim(); } catch (e) { /* aucune clé */ }
    const id = keyIdOf(cur);
    // Une clé valable déjà posée (la tienne ou une autre non révoquée) est gardée.
    if (!force && id && !d.revoked.includes(id) && d.issued.some((x) => x.id === id)) { done[a] = 'déjà là'; continue; }
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, mine.key, 'utf8'); done[a] = 'posée'; } catch (e) { done[a] = 'erreur : ' + e.message; }
  }
  try { fs.mkdirSync(path.dirname(creatorMark()), { recursive: true }); fs.writeFileSync(creatorMark(), JSON.stringify({ v: 1, on: true, at: Date.now(), key: mine.id, apps: APPS })); } catch (e) { /* */ }
  return { ok: true, key: mine.id, apps: done };
}
// ---------- Launcher de l'équipe (mode admin du créateur) ----------
// Le launcher du créateur dépose sa configuration dans le dossier d'envois ; Team Manager eSport la nettoie, la signe avec la
// clé du créateur et la publie (launcher/config.json + images). Chaque launcher vérifie la signature avant d'afficher.
const LAUNCHER_CFG = 'launcher/config.json';
async function launcherRelay() {
  const OUTBOX = outboxDir();
  let files = [];
  try { files = fs.readdirSync(OUTBOX).filter((f) => /^launcher-[\w-]+\.json$/.test(f) && !f.endsWith('.resultat.json')); } catch (e) { return { ok: true, n: 0 }; }
  if (!files.length) return { ok: true, n: 0 };
  const done = (f, res) => { try { fs.writeFileSync(path.join(OUTBOX, f.replace(/\.json$/, '') + '.resultat.json'), JSON.stringify({ ...res, at: Date.now() })); fs.rmSync(path.join(OUTBOX, f), { force: true }); } catch (e) { /* */ } };
  if (!adminOn()) { for (const f of files) done(f, { ok: false, error: 'seul le créateur peut publier le launcher' }); return { ok: false, n: 0 }; }
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, n: files.length, error: 'Team Manager eSport n’est pas connecté à l’équipe' };
  const { launcherClean, launcherImages } = require('./launcher-clean');
  // Seul le plus récent compte : les envois plus anciens sont remplacés.
  files.sort();
  for (const f of files.slice(0, -1)) done(f, { ok: true, replaced: true });
  const f = files[files.length - 1];
  try {
    const box = JSON.parse(fs.readFileSync(path.join(OUTBOX, f), 'utf8'));
    const cfg = launcherClean(box && box.cfg);
    for (const name of launcherImages(cfg)) {
      const p = 'launcher/img/' + name;
      const exists = (await http(apiOf(dr) + p + '?ref=main', { method: 'HEAD', headers: ghHeaders(tok) }).catch(() => ({ status: 0 }))).status === 200;
      if (exists) continue;
      const buf = fs.readFileSync(path.join(OUTBOX, 'launcher-assets', name));
      if (buf.length > 3 * 1048576) throw new Error('image trop lourde (3 Mo au maximum)');
      if (crypto.createHash('sha256').update(buf).digest('hex') !== name.split('.')[0]) throw new Error('image abîmée');
      await ghPutRaw(tok, p, buf, null, 'Team Manager eSport Launcher : image ajoutée', dr);
    }
    const k = adminKey();
    const payload = { v: 1, at: Date.now(), cfg };
    const file = { payload, sig: b64u(crypto.sign('sha256', Buffer.from(canonJ(payload)), p1363(crypto.createPrivateKey(k.priv)))) };
    let ok = false;
    for (let i = 0; i < 4 && !ok; i++) { const cur = await ghGet(tok, LAUNCHER_CFG, dr); const r = await ghPut(tok, LAUNCHER_CFG, file, cur && cur.sha, 'Team Manager eSport Launcher : personnalisation', dr); ok = !!r.ok; }
    if (!ok) throw new Error('la configuration a changé pendant l’envoi, réessaie');
    done(f, { ok: true });
    return { ok: true, n: 1 };
  } catch (e) { done(f, { ok: false, error: String((e && e.message) || e) }); return { ok: false, n: 1 }; }
}
async function ghPutRaw(token, p, buf, sha, message, repo) {
  p = nsPath(p);
  const body = { message, content: Buffer.from(buf).toString('base64'), branch: 'main' };
  if (sha) body.sha = sha;
  const r = await http(apiOf(repo) + p, { method: 'PUT', headers: { ...ghHeaders(token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) throw new Error(`GitHub a refusé l'envoi (${r.status})`);
  return { ok: true };
}
async function relayOne(box, revoked, dr, tok) {
  const app = box && box.app, it = box && box.item;
  if (!APPS.includes(app) || !it || it.app !== app) throw new Error('publication invalide');
  if (!/^(level|champ|spell|sound)$/.test(String(it.kind)) || !/^[\w-]{3,40}$/.test(String(it.id))) throw new Error('élément inconnu');
  const cert = appCert(it.by);
  if (!cert) throw new Error('clé admin non reconnue');
  if (!cert.apps.includes(app)) throw new Error('clé non valable pour cette app');
  if (revoked.has(cert.id)) throw new Error('clé retirée par le créateur');
  const msg = canonJ({ app, kind: it.kind, id: it.id, at: it.at, del: !!it.del, data: it.del ? null : it.data });
  const pub = crypto.createPublicKey({ key: Buffer.from(cert.pub, 'base64'), format: 'der', type: 'spki' });
  if (!crypto.verify('sha256', Buffer.from(msg), p1363(pub), Buffer.from(String(it.sig), 'base64url'))) throw new Error('signature invalide');
  if (!Number.isFinite(it.at) || Math.abs(Date.now() - it.at) > 7 * 864e5) throw new Error('publication trop ancienne : republie-la');
  if (JSON.stringify(it.data || null).length > 60000) throw new Error('élément trop lourd');
  const clean = { app, kind: it.kind, id: it.id, at: it.at, del: !!it.del, data: it.del ? null : it.data, by: it.by, sig: it.sig };
  // Un son de TMe Listen : le fichier audio part à côté, son empreinte est signée dans l'élément.
  if (app === 'listen' && it.kind === 'sound' && !it.del) {
    const d = it.data || {};
    const buf = Buffer.from(String(it.blob || ''), 'base64');
    if (!/^[0-9a-f]{64}$/.test(String(d.sha)) || !/^(mp3|ogg|wav|m4a|webm)$/.test(String(d.ext))) throw new Error('son invalide');
    const p = `apps/listen/sons/${d.sha}.${d.ext}`;
    const exists = (await http(apiOf(dr) + p + '?ref=main', { method: 'HEAD', headers: ghHeaders(tok) }).catch(() => ({ status: 0 }))).status === 200;
    if (!exists) {
      if (!buf.length || buf.length > 2.5e6) throw new Error('son manquant ou trop lourd (2,5 Mo au maximum)');
      if (crypto.createHash('sha256').update(buf).digest('hex') !== d.sha) throw new Error('son abîmé pendant l’envoi');
      await ghPutRaw(tok, p, buf, null, 'TMe Listen : son ajouté', dr);
    }
  }
  for (let i = 0; i < 4; i++) {
    const cur = await ghGet(tok, `apps/${app}.json`, dr);
    const doc = (cur && cur.json && Array.isArray(cur.json.items)) ? cur.json : { v: 1, items: [] };
    if (doc.items.some((x) => x.kind === clean.kind && x.id === clean.id && x.at >= clean.at)) return { ok: true, note: 'déjà à jour' };
    doc.items = doc.items.filter((x) => !(x.kind === clean.kind && x.id === clean.id)).concat([clean]).slice(-600);
    doc.v = 1; doc.at = Date.now();
    const r = await ghPut(tok, `apps/${app}.json`, doc, cur && cur.sha, `Team Manager eSport ${app === 'kiting' ? 'Kiting' : 'Listen'} : ${clean.del ? 'retrait' : 'publication'} (${clean.kind})`, dr);
    if (r.ok) return { ok: true };
  }
  throw new Error('les publications ont changé pendant l’envoi, réessaie');
}
let relayBusy = false;
async function appsRelay() {
  let files = [];
  const OUTBOX = outboxDir();
  try { files = fs.readdirSync(OUTBOX).filter((f) => /^(kiting|listen)-[\w-]+\.json$/.test(f) && !f.endsWith('.resultat.json')); } catch (e) { return { ok: true, n: 0 }; }
  // Nettoyage des vieux résultats (plus d'une journée).
  try { for (const f of fs.readdirSync(OUTBOX)) if (f.endsWith('.resultat.json') && Date.now() - fs.statSync(path.join(OUTBOX, f)).mtimeMs > 864e5) fs.rmSync(path.join(OUTBOX, f), { force: true }); } catch (e) { /* */ }
  if (!files.length || relayBusy) return { ok: true, n: 0 };
  const dr = getConfig().data_repo || null;
  const tok = dr ? await teamToken() : null;
  if (!dr || !tok) return { ok: false, n: files.length, error: 'Team Manager eSport n’est pas connecté à l’équipe' };
  relayBusy = true;
  let n = 0;
  try {
    let revoked = new Set();
    try {
      const kf = await readPublic(APPS_KEYS, dr, tok);
      if (kf && kf.payload && byAdmin(kf.sig, canonJ(kf.payload))) revoked = new Set((kf.payload.revoked || []).map(String));
    } catch (e) { /* pas encore de liste */ }
    for (const f of files) {
      const name = f.replace(/\.json$/, '');
      let res;
      try { res = await relayOne(JSON.parse(fs.readFileSync(path.join(OUTBOX, f), 'utf8')), revoked, dr, tok); n++; } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
      try { fs.writeFileSync(path.join(OUTBOX, name + '.resultat.json'), JSON.stringify({ ...res, at: Date.now() })); fs.rmSync(path.join(OUTBOX, f), { force: true }); } catch (e) { /* */ }
    }
  } finally { relayBusy = false; }
  return { ok: true, n };
}
// Les envois du launcher passent avec ceux de Kiting et Listen.
const appsRelay0 = appsRelay;
appsRelay = async function () { const r = await appsRelay0(); try { await launcherRelay(); } catch (e) { /* */ } return r; };

// ===== Archive des games, à vie =====
// Chaque game lue est gardée pour toujours : sur le PC (un fichier compressé par joueur, dans le dossier de Team Manager eSport)
// et dans l'espace de données de l'équipe (un fichier chiffré avec la clé d'équipe par joueur et par année),
// pour qu'un nouveau PC, un nouveau coach ou une réinstallation retrouve tout l'historique, même sur des années.
const ARCH = { mem: new Map(), meta: null, syncing: false };
const archTeam = () => getConfig().team_id || 'fire';
const archDir = () => path.join(dir(), 'archive', archTeam());
const archH = (slug) => crypto.createHash('sha256').update('archive:' + String(slug)).digest('hex').slice(0, 24);
const archYear = (m) => new Date(m.t).getUTCFullYear();
const archOk = (m) => m && m.id != null && Number.isFinite(Number(m.t)) && Number(m.t) > 1262304000000; // après 2010
function archUnion(a, b) {
  // b gagne pour une même game (lecture plus récente) ; tri du plus récent au plus ancien.
  const map = new Map();
  for (const m of a || []) if (archOk(m)) map.set(String(m.id), m);
  let added = 0;
  for (const m of b || []) { if (!archOk(m)) continue; if (!map.has(String(m.id))) added++; map.set(String(m.id), m); }
  return { list: [...map.values()].sort((x, y) => y.t - x.t), added };
}
function archRead(slug) {
  const k = archTeam() + ':' + slug;
  if (ARCH.mem.has(k)) return ARCH.mem.get(k);
  let list = [];
  try { list = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(archDir(), archH(slug) + '.json.gz'))).toString('utf8')).matches || []; } catch (e) { /* pas encore d'archive */ }
  ARCH.mem.set(k, list);
  return list;
}
function archWrite(slug, list) {
  fs.mkdirSync(archDir(), { recursive: true });
  const f = path.join(archDir(), archH(slug) + '.json.gz'), tmp = f + '.tmp';
  fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, slug, matches: list }), 'utf8')));
  fs.renameSync(tmp, f);
  ARCH.mem.set(archTeam() + ':' + slug, list);
}
function archMeta() {
  if (ARCH.meta && ARCH.meta.team === archTeam()) return ARCH.meta;
  let m = null;
  try { m = JSON.parse(fs.readFileSync(path.join(archDir(), 'meta.json'), 'utf8')); } catch (e) { /* neuf */ }
  ARCH.meta = { team: archTeam(), dirty: (m && m.dirty) || {}, rsha: (m && m.rsha) || {}, pullAt: (m && m.pullAt) || 0 };
  return ARCH.meta;
}
function archMetaSave() {
  const m = archMeta();
  try { fs.mkdirSync(archDir(), { recursive: true }); fs.writeFileSync(path.join(archDir(), 'meta.json'), JSON.stringify({ dirty: m.dirty, rsha: m.rsha, pullAt: m.pullAt })); } catch (e) { /* */ }
}
function archMerge(slug, matches, markDirty) {
  slug = String(slug || '').slice(0, 80);
  if (!slug || !Array.isArray(matches) || !matches.length) return { added: 0, total: archRead(slug).length };
  const cur = archRead(slug);
  const ids = new Set(cur.map((m) => String(m.id)));
  const { list, added } = archUnion(cur, matches);
  if (!added) return { added: 0, total: cur.length };
  archWrite(slug, list);
  if (markDirty) {
    const m = archMeta(), ys = new Set(m.dirty[slug] || []);
    for (const x of matches) if (archOk(x) && !ids.has(String(x.id))) ys.add(archYear(x));
    m.dirty[slug] = [...ys];
    archMetaSave();
  }
  return { added, total: list.length };
}
function archAdd(slug, matches) {
  try { return { ok: true, ...archMerge(slug, matches, true) }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
function archGet(slugs) {
  const data = {};
  for (const s of (Array.isArray(slugs) ? slugs : []).slice(0, 200)) { const l = archRead(String(s)); if (l.length) data[s] = l; }
  return { ok: true, data };
}
async function archPutRemote(tok, dr, p, box, sha) {
  const body = { message: 'Archive des games', content: Buffer.from(JSON.stringify(box), 'utf8').toString('base64'), branch: 'main', ...(sha ? { sha } : {}) };
  const r = await http(apiOf(dr) + nsPath(p), { method: 'PUT', headers: { ...ghHeaders(tok), 'content-type': 'application/json' }, body: JSON.stringify(body) }, 30000);
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) throw new Error(`GitHub a refusé l'envoi (${r.status})`);
  const j = await r.json().catch(() => ({}));
  return { ok: true, sha: j && j.content && j.content.sha };
}
async function archReadRemote(tok, dr, p) {
  const r = await http(apiOf(dr) + nsPath(p) + '?ref=main', { headers: { ...ghHeaders(tok), Accept: 'application/vnd.github.raw+json' } }, 30000);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub a refusé la lecture (${r.status})`);
  const box = JSON.parse(await r.text());
  const o = openGz(box);
  return Array.isArray(o && o.matches) ? o.matches : [];
}
// Envoie les années modifiées, puis (toutes les 6 h, ou sur demande) récupère ce que les autres PC ont archivé.
async function archSync(slugs, force) {
  if (ARCH.syncing) return { ok: true, busy: true };
  const dr = getConfig().data_repo;
  if (!teamKey() || !dr) return { ok: false, error: "code d'équipe manquant" };
  const tok = await teamToken().catch(() => null);
  if (!tok) return { ok: false, error: 'jeton d’équipe absent' };
  ARCH.syncing = true;
  const m = archMeta();
  let pushed = 0, pulled = 0;
  const errs = [];
  try {
    // 1) Envoi : chaque année d'un joueur où l'on a de nouvelles games.
    for (const slug of Object.keys(m.dirty)) {
      for (const year of m.dirty[slug] || []) {
        const p = `archive/${archH(slug)}/${year}.json`;
        try {
          for (let essai = 0; essai < 3; essai++) {
            const g = await http(apiOf(dr) + nsPath(p) + '?ref=main', { headers: ghHeaders(tok) }, 30000);
            let sha = null, remote = [];
            if (g.ok) { const j = await g.json(); sha = j.sha; remote = await archReadRemote(tok, dr, p); }
            else if (g.status !== 404) throw new Error(`GitHub a refusé la lecture (${g.status})`);
            archMerge(slug, remote, false); // ce que d'autres PC ont ajouté
            const mine = archRead(slug).filter((x) => archYear(x) === year);
            const u = archUnion(remote, mine);
            if (!u.added && sha) { m.rsha[p] = sha; break; }
            const box = sealGz({ v: 1, slug, year, matches: u.list }, 'archive');
            const r = await archPutRemote(tok, dr, p, box, sha);
            if (r.conflict) { await iaSleep(400 + essai * 600); continue; }
            m.rsha[p] = r.sha || null; pushed++;
            break;
          }
          m.dirty[slug] = (m.dirty[slug] || []).filter((y) => y !== year);
        } catch (e) { errs.push(String((e && e.message) || e)); }
      }
      if (!(m.dirty[slug] || []).length) delete m.dirty[slug];
      archMetaSave();
    }
    // 2) Réception : la liste des années de chaque joueur, on ne relit que les fichiers qui ont changé.
    if (force || Date.now() - m.pullAt > 6 * 3600000) {
      for (const slug of (Array.isArray(slugs) ? slugs : []).slice(0, 200)) {
        const d = `archive/${archH(slug)}`;
        try {
          const r = await http(apiOf(dr) + nsPath(d) + '?ref=main', { headers: ghHeaders(tok) }, 30000);
          if (r.status === 404) continue;
          if (!r.ok) throw new Error(`GitHub a refusé la lecture (${r.status})`);
          const items = await r.json();
          for (const it of Array.isArray(items) ? items : []) {
            if (!/^\d{4}\.json$/.test(it.name)) continue;
            const p = d + '/' + it.name;
            if (m.rsha[p] && m.rsha[p] === it.sha) continue;
            const remote = await archReadRemote(tok, dr, p);
            const res = archMerge(slug, remote, false);
            pulled += res.added;
            // Notre PC a des games de cette année que le fichier n'a pas : à renvoyer.
            const year = Number(it.name.slice(0, 4)), ids = new Set(remote.map((x) => String(x.id)));
            if (archRead(slug).some((x) => archYear(x) === year && !ids.has(String(x.id)))) { const ys = new Set(m.dirty[slug] || []); ys.add(year); m.dirty[slug] = [...ys]; }
            m.rsha[p] = it.sha;
          }
        } catch (e) { errs.push(String((e && e.message) || e)); }
      }
      if (!errs.length) m.pullAt = Date.now();
      archMetaSave();
    }
  } finally { ARCH.syncing = false; }
  return { ok: !errs.length, pushed, pulled, error: errs[0] || '' };
}

module.exports = { archAdd, archGet, archSync, staffCodesGet, staffCodesSet, tokenSync, capRetour, staffUnlock, staffNotesGet, staffNotesSet, staffKeyTry, aiAsk, aiChat, aiState, tokenHealth, capGet, capSet, diagRead, prefsPull, prefsPush, devicesSync, deviceLogout, staffAll, staffCoach, staffModo, rosterTick, rosterAll, rosterMine, rosterSet, rosterMove, poolsOf, bugsHub, bugStatut, bugAnswer, journalAdd, journalGet, journalRestore, activityOf, discordState, discordSet, discordTick, discordEvent, discordSend, codesList, codeMake, codeRevoke, codesGet, multiState, multiSwitch, teamsMine, teamMembre, devKeyMake, devSet, devClear, planningOf, coachsList, coachsAdd, maintGet, rwRemoteGet, rwRemotePost, rwPush, rwBoard, teamsInfo, teamActivate, activeTeam, publicGet, publicPost, publicOptin, publicOptins, planKeyMake, planGet, planSet, planClear, appSelfKey, appKeysList, appKeyMake, appKeyRevoke, appsRelay, _apps: { canonJ, appCert, relayOne, outboxDir }, appCfgGet, appCfgPost, appAssetPut, appAssetGet, clipShare, clipFeed, clipThumb, clipOp, clipFetch, _clipCrypto: { sealBuf, openBuf }, forumGet, forumOp, forumImg, bugReply, bugReplies, annonceGet, annoncePost, annonceLu, annonceLus, puzzleBank, puzzleRequest, puzzleGenerate, statsPush, statsGet, revues, revueGet, revueShare, revueNote, revueShots, revueIa, scrims, scrimSave, rempSeal, rempOpen, chat, chatSend, chatDelete, membres, membreDemande, membreDecision, demandesAll, envies, enviesSet, salons, salonsSave, adminSetup, roles, rolesSave, activityPush, activityAll, staffNotes, staffNoteSave, sendBug, listBugs, closeBug, pools, savePools, planning, savePlanning, champions, init, unlock, isUnlocked, coachState, coachUnlock, coachLeave, chefUnlock, chefLeave, coachSave, generate, publish, unpublish, list, message, _test: { pickJson, cleanFiche, cleanSvg, scrypt, norm } };
