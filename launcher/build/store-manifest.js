// Version Microsoft Store de Team Manager eSport Launcher. Microsoft a refusé la capacité restreinte « unvirtualizedResources »
// (certification du 19/11/2026, règle 10.6.3) : le paquet Store garde le fonctionnement normal de Windows (dossiers
// AppData et registre virtualisés pour le paquet). Team Manager eSport, FIRE Kiting et FIRE Listen s'installent et se lancent
// depuis le launcher : depuis la 2.0.14 (refus du 08/12/2026), main.js les range dans un vrai dossier de l'utilisateur
// et les installe et lance par l'Explorateur, hors de la bulle du Store.
// Ce script vérifie seulement que le modèle d'electron-builder ne demande aucune capacité restreinte en plus de runFullTrust.
const fs = require('fs');
const f = require.resolve('app-builder-lib/templates/appx/appxmanifest.xml');
let s = fs.readFileSync(f, 'utf8');
// Un ancien passage du script (version 2.0.12 et avant) a pu modifier le modèle dans node_modules : on le remet d'origine.
s = s.replace(/\n\s*<rescap:Capability Name="unvirtualizedResources"\/>/g, '')
  .replace(/\n\s*<desktop6:FileSystemWriteVirtualization>disabled<\/desktop6:FileSystemWriteVirtualization>/g, '')
  .replace(/\n\s*<desktop6:RegistryWriteVirtualization>disabled<\/desktop6:RegistryWriteVirtualization>/g, '')
  .replace(/\n\s*xmlns:desktop6="[^"]*"\n\s*IgnorableNamespaces="desktop6">/, '>');
fs.writeFileSync(f, s);
const bad = ['unvirtualizedResources', 'FileSystemWriteVirtualization', 'RegistryWriteVirtualization'].filter((k) => s.includes(k));
console.log(bad.length ? 'ECHEC manifeste Store : ' + bad.join(', ') : 'manifeste Store prêt (sans capacité refusée)');
if (bad.length) process.exit(1);
