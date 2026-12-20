// Vérifie le contenu du paquet Windows avant sa publication.
const fs = require('fs');
const path = require('path');
const { listPackage } = require('@electron/asar');
const dist = path.join(__dirname, 'dist');
const unpacked = fs.readdirSync(dist).find(n => n.endsWith('-unpacked') &&
  fs.existsSync(path.join(dist, n, 'resources', 'app.asar')));
if (!unpacked) throw new Error('Paquet Windows introuvable');
const archive = path.join(dist, unpacked, 'resources', 'app.asar');
const entries = new Set(listPackage(archive).map(p => p.replace(/\\/g, '/').replace(/^\/+/, '')));
const required = ['main.js', 'lcu.js', 'draft-team.js', 'preload.js',
  'overlay/team-window.js', 'overlay/team-summary.js', 'overlay/overlay.js', 'overlay/preload.js'];
const missing = required.filter(p => !entries.has(p));
if (missing.length) throw new Error('Fichiers absents du paquet : ' + missing.join(', '));
console.log('Fichiers essentiels présents dans le paquet Windows.');
