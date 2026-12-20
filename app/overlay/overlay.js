// Overlay en jeu : affiche ce que Team Manager eSport lui envoie (draft en direct, puis runes et sorts en partie).
// Tout est construit avec createElement : aucun texte venu du client LoL n'est interprété comme du HTML.
(function () {
  'use strict';
  const root = document.getElementById('ov');
  const POSN = { top: 'Top', jungle: 'Jungle', middle: 'Mid', bottom: 'ADC', utility: 'Support' };
  let D = null;
  let msg = null;
  let busy = false;
  let replacement = null;
  let dragging = null;

  function h(tag, attrs) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : (k === 'title' && window.I18N ? window.I18N.t(String(v)) : v));
    }
    for (let i = 2; i < arguments.length; i++) {
      const c = arguments[i];
      (Array.isArray(c) ? c.flat(Infinity) : [c]).forEach((x) => { if (x != null && x !== false) el.append(x.nodeType ? x : (typeof x === 'string' && window.I18N ? window.I18N.t(x) : String(x))); });
    }
    return el;
  }
  const keyName = (k) => String(k || '').replace(/Shift/g, (window.I18N && window.I18N.lang !== 'fr' ? 'Shift' : 'Maj')).replace(/Control|Ctrl/g, 'Ctrl');
  const champImg = (id, cls) => (id && D.dd ? h('img', { class: 'ic ' + (cls || ''), src: `https://ddragon.leagueoflegends.com/cdn/${D.dd.v}/img/champion/${id}.png`, alt: '' }) : h('span', { class: 'ic q ' + (cls || '') }, '?'));

  function spells() {
    const ids = (D.spells || []).filter(Boolean);
    if (!ids.length || !D.dd || !D.dd.spells) return null;
    return h('div', { class: 'spells' }, h('span', { class: 'mut' }, 'Sorts'), ids.map((id) => {
      const s = D.dd.spells[String(id)];
      return s ? h('img', { src: s.icon, alt: s.name, title: s.name }) : null;
    }));
  }
  const buildTitle = () => (D.build && D.build.vs ? 'Build contre ' + ((D.opp && (D.opp.name || D.opp.champ)) || 'ton vis-à-vis') : 'Build conseillé');
  // Build conseillé (LoLalytics) : les 6 objets dans l'ordre, avec sous chacun son % de choix et de victoires, puis l'ordre des compétences.
  function build() {
    const B = D.build;
    if (!B) return null;
    const head = D.phase === 'InProgress' ? null : h('p', { class: 'sec' }, buildTitle());
    if (B.loading) return [head, h('p', { class: 'mut' }, 'Lecture du build…')];
    if (!B.ok) return [head, h('p', { class: 'mut' }, 'Build indisponible pour ce champion.')];
    const it = (id) => (D.dd ? h('img', { class: 'it', src: `https://ddragon.leagueoflegends.com/cdn/${D.dd.v}/img/item/${id}.png`, alt: (D.dd.items && D.dd.items[id]) || '', title: (D.dd.items && D.dd.items[id]) || '' }) : null);
    const items = B.items || [];
    return [head, h('div', { class: 'build' },
      items.length ? h('div', { class: 'bits full' }, items.map((x, k) => { const o = typeof x === 'object' ? x : { id: x };
        return [k ? h('span', { class: 'arr' }, '›') : null, h('span', { class: 'itc' }, it(o.id), h('small', { class: 'ip' }, o.pick != null ? o.pick + ' %' : ''), h('small', { class: 'iw' }, o.wr != null ? o.wr + ' %' : ''))]; })) : h('p', { class: 'mut' }, 'Build indisponible.'),
      items.some((x) => x && (x.pick != null || x.wr != null)) ? h('p', { class: 'leg' }, h('span', { class: 'ip' }, '■'), ' choisi  ', h('span', { class: 'iw' }, '■'), ' victoires') : null,
      B.skills && B.skills.length ? h('div', { class: 'bits' }, h('span', { class: 'mut' }, 'Compétences'), B.skills.map((k, n) => [n ? h('span', { class: 'arr' }, '›') : null, h('span', { class: 'sk' }, k)])) : null,
      h('p', { class: 'src' }, B.source === 'OneTricks' ? 'D’après le n°1 du classement principal OneTricks · objets indicatifs' : B.wr ? `D’après LoLalytics · ${String(B.wr).replace('.', ',')} % de victoires${B.games ? ' sur ' + Number(B.games).toLocaleString('fr-FR') + ' parties' : ''}` : 'D’après LoLalytics'))];
  }
  function page(pg, i) {
    const key = pg.perks && pg.perks[0];
    return h('div', { class: 'pg' },
      h('div', { class: 'pg-h' }, key && key.icon ? h('img', { src: key.icon, alt: '' }) : null,
        h('span', null, h('b', null, (key && key.name) || 'Page ' + (i + 1)), h('small', { class: 'mut' }, [pg.primary && pg.primary.name, pg.sub && pg.sub.name].filter(Boolean).join(' + '))),
        i != null ? h('button', { class: 'btn', disabled: busy, onclick: () => importPage(i) }, busy ? '…' : 'Importer les runes') : null),
      h('div', { class: 'perks' }, (pg.perks || []).slice(1).map((p) => (p.icon ? h('img', { src: p.icon, alt: p.name, title: p.name }) : null))));
  }
  async function importPage(i, replaceId) {
    if (busy) return;
    busy = true; msg = null; replacement = null; render();
    const r = await window.ov.importPage(i, replaceId).catch((e) => ({ ok: false, error: String(e) }));
    busy = false;
    if (r && r.full && r.replace) replacement = { i, id: r.replace.id, name: r.replace.name };
    msg = r && r.ok ? { ok: true, t: `✓ Page « ${r.name} » mise dans le client` } : { ok: false, t: '⚠ ' + ((r && r.error) || 'import impossible') };
    render();
  }

  // ----- Joueurs de la partie (Alt+Maj+S) : rang, et dernières parties sur leur champion actuel -----
  const TIER = { IRON: 'Fer', BRONZE: 'Bronze', SILVER: 'Argent', GOLD: 'Or', PLATINUM: 'Platine', EMERALD: 'Émeraude', DIAMOND: 'Diamant', MASTER: 'Maître', GRANDMASTER: 'Grand Maître', CHALLENGER: 'Challenger' };
  const pct = (w, n) => (n ? Math.round((w * 100) / n) : 0);
  function scoutRow(p) {
    const r = p.rank;
    const rn = r ? `${TIER[r.tier] || r.tier}${r.div && !['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(r.tier) ? ' ' + r.div : ''} · ${r.lp} LP` : 'Non classé';
    const rw = r && r.w + r.l ? `${pct(r.w, r.w + r.l)} % · ${r.w + r.l} parties` : '';
    const cg = p.champGames || 0;
    const champ = p.champName || p.champ || 'ce champion';
    const cl = !cg ? 'first' : pct(p.champWins, cg) >= 55 ? 'good' : pct(p.champWins, cg) < 45 ? 'bad' : '';
    return h('div', { class: 'sr' + (p.me ? ' me' : '') },
      champImg(p.champ, 'sm'),
      h('span', { class: 'sn' }, h('b', null, (p.name || '').split('#')[0] || 'Joueur'), h('small', { class: 'mut' }, POSN[p.pos] || '')),
      h('span', { class: 'srk t-' + (r ? r.tier.toLowerCase() : 'none') }, h('b', null, rn), h('small', { class: 'mut' }, rw)),
      h('span', { class: 'sc ' + cl }, !cg ? h('b', null, `1ʳᵉ sur ${champ}`) : h('b', null, `${pct(p.champWins, cg)} % sur ${champ}`),
        h('small', { class: 'mut' }, cg ? `${cg} partie${cg > 1 ? 's' : ''}${p.kda != null ? ' · KDA ' + String(p.kda).replace('.', ',') : ''}` : `pas joué sur ses ${p.recent || 0} dernières`)));
  }
  function compactScoutRow(p) {
    const r = p.rank, games = r ? (r.w || 0) + (r.l || 0) : 0;
    const rank = r ? [TIER[r.tier] || r.tier, r.div, r.lp != null ? r.lp + ' LP' : ''].filter(Boolean).join(' · ') : 'Rang indisponible';
    const champRate = p.champGames ? pct(p.champWins || 0, p.champGames) + ' % · ' + p.champGames + ' parties' : 'Win rate champion indisponible';
    const rankedRate = games ? pct(r.w || 0, games) + ' % en classée' : '';
    return h('div', { class: 'csr', title: [p.name, p.champName, rank, rankedRate, p.kda != null ? 'KDA ' + p.kda : ''].filter(Boolean).join(' · ') },
      champImg(p.champ, 'sm'),
      h('span', { class: 'csr-info' }, h('b', null, (p.name || '').split('#')[0] || p.champName || 'Joueur'),
        h('small', null, rank, rankedRate ? ' · ' + rankedRate : '')),
      h('span', { class: 'csr-rate' + (p.champGames && pct(p.champWins || 0, p.champGames) < 45 ? ' bad' : '') }, champRate));
  }
  function compactScout(X) {
    return h('div', { class: 'compact-scout' }, h('p', { class: 'sec' }, 'Joueurs de la partie'),
      X.unavailable ? h('p', { class: 'mut' }, 'Statistiques indisponibles pour le moment. Nouvelle tentative automatique.') :
      X.loading || !X.allies ? h('p', { class: 'mut' }, 'Chargement des statistiques des joueurs…') :
      h('div', { class: 'compact-cols' },
        h('div', null, h('p', { class: 'mut' }, 'Ton équipe'), X.allies.map(compactScoutRow)),
        h('div', null, h('p', { class: 'mut' }, 'En face'), (X.enemies || []).map(compactScoutRow))));
  }
  function renderScout() {
    const X = D.scout;
    root.className = 'ov scout' + (D.click ? ' click' : '');
    root.style.setProperty('--a', D.click ? '.96' : String(Math.max(.25, Math.min(1, (Number(D.opacity) || 80) / 100)) * .9));
    const hd = h('div', { class: 'hd' }, h('img', { src: '../assets/fire.png', alt: '' }), h('b', null, 'Joueurs de la partie'), X.demo ? h('span', { class: 'tag' }, 'Aperçu') : null, h('span', { class: 'sp' }),
      h('span', { class: 'mut' }, `${keyName(D.keys && D.keys.scout)} pour fermer`), D.click ? h('button', { class: 'btn gh', onclick: () => window.ov.closeClick() }, 'Terminé') : null);
    if (X.unavailable) { root.replaceChildren(hd, h('p', { class: 'mut' }, 'Statistiques indisponibles pour le moment. Nouvelle tentative automatique.')); }
    else if (X.loading || !X.allies) { root.replaceChildren(hd, h('p', { class: 'mut' }, 'Lecture des joueurs de la partie…')); }
    else root.replaceChildren(hd, h('div', { class: 'scols' },
      h('div', null, h('p', { class: 'sec' }, 'Ton équipe'), X.allies.map(scoutRow)),
      h('div', null, h('p', { class: 'sec' }, 'En face'), X.enemies.map(scoutRow))),
      h('p', { class: 'ft' }, 'Rang en classée solo/duo · % sur le champion d’après les 50 dernières parties de chacun (historique du client LoL)'));
    requestAnimationFrame(() => window.ov.size(Math.ceil(root.getBoundingClientRect().height) + 2));
  }

  function renderTeam() {
    root.className = 'ov team-view' + (D.click ? ' click' : '');
    const roles = { top: 'Top', jungle: 'Jungle', mid: 'Mid', adc: 'ADC', support: 'Support' };
    const rows = (D.teamPlayers || []).map((p, i) => {
      const r = p.rank;
      const rank = r ? (TIER[r.tier] || r.tier) + (r.div && !['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(r.tier) ? ' ' + r.div : '') + ' · ' + r.lp + ' LP' :
        p.available ? 'Non classé' : D.teamPhase === 'ChampSelect' ? 'Rang non communiqué par le client' : 'Rang indisponible';
      const total = r ? r.w + r.l : 0;
      return h('div', { class: 'team-stat-row' },
        h('div', { class: 'team-stat-head' }, h('span', { class: 'team-role' }, roles[p.role] || 'Poste libre'),
          h('b', { class: 'team-name' }, p.name || 'Joueur ' + (i + 1)), p.me ? h('span', { class: 'tag' }, 'Toi') : null),
        h('div', { class: 'team-stat-metrics' }, h('span', null, rank),
          h('b', { class: 'team-wr' }, total ? Math.round(r.w * 100 / total) + ' % · ' + total + ' parties' : '—')),
        p.champ ? h('div', { class: 'team-champs' }, p.champ) : null);
    });
    root.replaceChildren(
      h('div', { class: 'hd', title: D.click || D.runeClickable ? 'Fais glisser pour déplacer l’overlay' : null },
        h('img', { src: '../assets/fire.png', alt: '' }), h('span', { class: 'live' }),
        h('b', null, D.teamPhase === 'Loading' ? 'Équipe au chargement' : 'Équipe de la draft'), h('span', { class: 'sp' }), D.teamPreview ? h('span', { class: 'tag' }, 'Aperçu') : null),
      ...(D.click ? [h('div', { class: 'clickbar' }, h('span', null, 'Glisse la barre du haut pour déplacer le panneau.'), h('button', { class: 'btn gh', onclick: () => window.ov.closeClick() }, 'Terminé'))] : []),
      ...(rows.length ? rows : [h('p', { class: 'mut' }, 'Chargement des joueurs…')]),
      h('p', { class: 'ft' }, 'Classé Solo/Duo · Partie en cours'));
    requestAnimationFrame(() => window.ov.size(Math.ceil(root.getBoundingClientRect().height) + 2));
  }

  function render() {
    if (!D) { root.hidden = true; return; }
    if (D.teamView) { root.hidden = false; renderTeam(); return; }
    if (D.scout && !D.scoutInline) { root.hidden = false; renderScout(); return; }
    const me = D.me || {};
    const opp = D.opp || null;
    const inGame = D.phase === 'InProgress';
    const loading = D.phase === 'Loading';
    root.hidden = false;
    root.className = 'ov' + (D.click ? ' click' : '') + (D.runeClickable ? ' rune-interactive' : '');
    root.style.setProperty('--a', D.click ? '.96' : String(Math.max(.25, Math.min(1, (Number(D.opacity) || 80) / 100)) * .85));
    const parts = [];
    parts.push(h('div', { class: 'hd', title: D.click ? 'Fais glisser pour déplacer l’overlay' : null }, h('img', { src: '../assets/fire.png', alt: '' }), h('span', { class: 'live' }),
      h('b', null, inGame ? (D.showBuild === false ? 'Joueurs de la partie' : buildTitle()) : loading ? 'Chargement de la partie' : 'Draft en direct'), D.demo ? h('span', { class: 'tag' }, 'Aperçu') : null, h('span', { class: 'sp' }),
      !inGame && D.timer && D.timer.left ? h('span', { class: 't' }, `${D.timer.left} s`) : null));
    if (D.click) parts.push(h('div', { class: 'clickbar' }, h('span', null, 'Mode clic : clique dans l’overlay ou fais-le glisser par sa barre du haut.'), h('button', { class: 'btn gh', onclick: () => window.ov.closeClick() }, 'Terminé')));
    // Vis-à-vis : en draft et au chargement seulement (en partie, on le connaît déjà)
    if (!inGame) parts.push(h('div', { class: 'vs' },
      h('div', { class: 'c' }, champImg(me.champ), h('span', null, h('b', null, me.name || me.champ || 'Pas encore choisi'), h('small', null, [POSN[me.pos], 'toi'].filter(Boolean).join(' · ')))),
      h('span', { class: 'x' }, 'VS'),
      h('div', { class: 'c r' }, champImg(opp && opp.champ), h('span', null, h('b', null, opp ? (opp.name || opp.champ) : 'Vis-à-vis ?'), h('small', null, opp ? (POSN[opp.pos] || '') : (D.click ? 'clique sur lui en face' : 'pas encore connu'))))));
    if (loading) {
      const c = D.cur; const key = c && c.perks && c.perks[0];
      root.className = 'ov wide' + (D.click ? ' click' : '');
      const sp = (D.spells || []).filter(Boolean).map((id) => D.dd && D.dd.spells && D.dd.spells[String(id)]).filter(Boolean);
      root.replaceChildren(h('div', { class: 'strip' }, h('img', { class: 'fox', src: '../assets/fire.png', alt: '' }),
        c ? [key && key.icon ? h('img', { class: 'key', src: key.icon, alt: '' }) : null,
          h('span', { class: 'nm' }, h('b', null, (key && key.name) || 'Tes runes'), h('small', { class: 'mut' }, [c.primary && c.primary.name, c.sub && c.sub.name].filter(Boolean).join(' + '))),
          h('span', { class: 'perks' }, (c.perks || []).slice(1).map((p) => (p.icon ? h('img', { src: p.icon, alt: p.name, title: p.name }) : null)))]
          : h('span', { class: 'mut' }, 'Lecture de ta page de runes…'),
        sp.length ? h('span', { class: 'spells' }, sp.map((x) => h('img', { src: x.icon, alt: x.name, title: x.name }))) : null,
        D.keys && D.keys.scout ? h('span', { class: 'kh' }, h('b', null, keyName(D.keys.scout)), h('small', { class: 'mut' }, 'les joueurs')) : null,
        D.click ? h('button', { class: 'btn gh', onclick: () => window.ov.closeClick() }, 'Terminé') : null));
      requestAnimationFrame(() => window.ov.size(Math.ceil(root.getBoundingClientRect().height) + 2));
      return;
    } else if (!inGame) {
      const pick = (p, enemy) => h(enemy && D.click && p.champ ? 'button' : 'span', { class: 'pk' + (p.me ? ' me' : '') + (p.hover ? ' hov' : '') + (enemy ? ' en' : '') + (enemy && opp && opp.champ === p.champ ? ' opp' : ''),
        title: p.name || '', onclick: enemy && D.click && p.champ ? () => window.ov.opp(p.champ) : null }, champImg(p.champ, 'sm'));
      parts.push(h('div', { class: 'teams' }, h('div', { class: 'team' }, (D.allies || []).map((p) => pick(p, false))), h('div', { class: 'team' }, (D.enemies || []).map((p) => pick(p, true)))));
      parts.push(spells());
      const R = D.runes;
      parts.push(h('p', { class: 'sec' }, 'Runes conseillées'));
      if (D.demo) parts.push(h('p', { class: 'mut' }, 'Pendant une vraie draft, les pages de runes conseillées pour ton champion s’affichent ici, avec un bouton pour les importer.'));
      else if (!me.champ) parts.push(h('p', { class: 'mut' }, 'Choisis ou survole ton champion.'));
      else if (!R || R.loading) parts.push(h('p', { class: 'mut' }, 'Lecture des runes…'));
      else if (!R.ok || !R.pages || !R.pages.length) parts.push(h('p', { class: 'mut' }, 'Le client n’a pas donné de runes conseillées.'));
      else R.pages.slice(0, 2).forEach((pg, i) => parts.push(page(pg, i)));
      if (msg) parts.push(h('p', { class: 'msg ' + (msg.ok ? 'ok' : 'bad') }, msg.t));
      if (replacement) parts.push(h('div', { class: 'replace-runes' },
        h('button', { class: 'btn', onclick: () => importPage(replacement.i, replacement.id) }, 'Remplacer la page « ' + replacement.name + ' »'),
        h('button', { class: 'btn gh', onclick: () => { replacement = null; msg = null; render(); } }, 'Annuler')));
    } else {
      if (D.showBuild !== false) parts.push(build());
      if (D.scout && D.scoutInline) parts.push(compactScout(D.scout));
    }
    parts.push(h('p', { class: 'ft' }, `${keyName(D.keys && D.keys.click)} : cliquer · ${keyName(D.keys && D.keys.hide)} : cacher${D.keys && D.keys.scout && (inGame || loading) ? ' · ' + keyName(D.keys.scout) + ' : joueurs' : ''}`));
    root.replaceChildren(...parts.flat().filter(Boolean));
    requestAnimationFrame(() => window.ov.size(Math.ceil(root.getBoundingClientRect().height) + 2));
  }

  // Le mode clic permet de saisir la barre du haut et de la déplacer.
  root.addEventListener('pointerdown', (e) => {
    if (!D || !(D.click || D.runeClickable) || e.button !== 0 || !e.target.closest('.hd, .strip') || e.target.closest('button')) return;
    e.preventDefault();
    dragging = e.pointerId;
    try { root.setPointerCapture(e.pointerId); } catch (err) { dragging = null; return; }
    root.classList.add('dragging');
    window.ov.dragStart();
  });
  const endDrag = (e) => {
    if (dragging == null || (e.pointerId != null && e.pointerId !== dragging)) return;
    const id = dragging; dragging = null;
    window.ov.dragEnd();
    try { if (root.hasPointerCapture(id)) root.releasePointerCapture(id); } catch (err) { /* déjà relâché */ }
    root.classList.remove('dragging');
    render();
  };
  root.addEventListener('pointerup', endDrag);
  root.addEventListener('pointercancel', endDrag);
  root.addEventListener('lostpointercapture', endDrag);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && D && D.click) { if (dragging != null) endDrag(e); window.ov.closeClick(); } });
  window.ov.onData((d) => {
    if (!D || d.phase !== D.phase || (d.me && D.me && d.me.champ !== D.me.champ)) { msg = null; replacement = null; }
    D = d;
    if (!dragging && dragging !== 0) render();
  });
})();

