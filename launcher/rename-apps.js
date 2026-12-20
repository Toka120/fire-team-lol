// Migration des anciens noms sans toucher aux réglages des applications.
const fs = require('fs');
const path = require('path');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function migrateAppNames({ appsDir, desktop, shell }) {
  for (const [id, label] of [['kiting', 'Kiting'], ['listen', 'Listen']]) {
    const dir = path.join(appsDir, id);
    const oldName = `FIRE ${label}.exe`, newName = `TMe ${label}.exe`;
    const oldExe = path.join(dir, oldName), newExe = path.join(dir, newName);
    // Garder les anciennes copies en cas de doublon.
    const archive = (file) => {
      const folder = path.join(dir, 'anciens-noms');
      fs.mkdirSync(folder, { recursive: true });
      let dest = path.join(folder, path.basename(file));
      for (let i = 1; fs.existsSync(dest); i++) dest = path.join(folder, `${i}-${path.basename(file)}`);
      try { fs.renameSync(file, dest); } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(file);
      }
    };
    try {
      if (fs.existsSync(oldExe)) {
        if (fs.existsSync(newExe)) archive(oldExe);
        else fs.renameSync(oldExe, newExe);
      }
    } catch (e) { /* fichier ouvert ou indisponible : nouvel essai au prochain passage */ }
    if (!desktop) continue;
    const deskOld = path.join(desktop, oldName), deskNew = path.join(desktop, newName);
    const oldLink = path.join(desktop, `FIRE ${label}.lnk`), newLink = path.join(desktop, `TMe ${label}.lnk`);
    try {
      if (fs.existsSync(deskOld)) {
        if (fs.existsSync(newExe) && !fs.existsSync(deskNew)) {
          if (!fs.existsSync(newLink)) shell.writeShortcutLink(newLink, 'create', { target: newExe, cwd: dir });
          if (fs.existsSync(newLink) && same(shell.readShortcutLink(newLink).target, newExe)) archive(deskOld);
        } else if (!fs.existsSync(deskNew) && !fs.existsSync(newLink)) fs.renameSync(deskOld, deskNew);
      }
    } catch (e) { /* nouvel essai au prochain passage */ }
    try {
      if (fs.existsSync(oldLink)) {
        const link = shell.readShortcutLink(oldLink);
        const target = same(link.target, oldExe) && fs.existsSync(newExe) ? newExe
          : same(link.target, deskOld) && fs.existsSync(deskNew) ? deskNew
          : same(link.target, deskOld) && fs.existsSync(newExe) ? newExe : '';
        if (target) {
          if (!fs.existsSync(newLink)) {
            if (shell.writeShortcutLink(newLink, 'create', { ...link, target })) archive(oldLink);
          } else if (same(shell.readShortcutLink(newLink).target, target)) archive(oldLink);
        }
      }
    } catch (e) { /* raccourci indisponible */ }
  }
}

module.exports = { migrateAppNames };
