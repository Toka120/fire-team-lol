// Overlay en jeu : affiche ce que Team Manager eSport lui envoie (draft en direct, puis runes et sorts en partie).
// Tout est construit avec createElement : aucun texte venu du client LoL n'est interprété comme du HTML.
(function () {
  'use strict';
  const root = document.getElementById('ov');
  const POSN = { top: 'Top', jungle: 'Jungle', middle: 'Mid', bottom: 'ADC', utility: 'Support' };
  let D = null;
  let msg = null;
  let busy = false;

  function h(tag, attrs) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (let i = 2; i < arguments.length; i++) {
      const c = arguments[i];
      (Array.isArray(c) ? c.flat(Infinity) : [c]).forEach((x) => { if (x != null && x !== false) el.append(x.nodeType ? x : String(x)); });
    }
    return el;
  }
  const keyName = (k) => String(k || '').replace(/Shift/g, 'Maj').replace(/Control|Ctrl/g, 'Ctrl');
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
      h('p', { class: 'src' }, B.wr ? `D’après LoLalytics · ${String(B.wr).replace('.', ',')} % de victoires${B.games ? ' sur ' + Number(B.games).toLocaleString('fr-FR') + ' parties' : ''}` : 'D’après LoLalytics'))];
  }
  function page(pg, i) {
    const key = pg.perks && pg.perks[0];
    return h('div', { class: 'pg' },
      h('div', { class: 'pg-h' }, key && key.icon ? h('img', { src: key.icon, alt: '' }) : null,
        h('span', null, h('b', null, (key && key.name) || 'Page ' + (i + 1)), h('small', { class: 'mut' }, [pg.primary && pg.primary.name, pg.sub && pg.sub.name].filter(Boolean).join(' + '))),
        D.click && i != null ? h('button', { class: 'btn', disabled: busy, onclick: () => importPage(i) }, busy ? '…' : 'Importer') : null),
      h('div', { class: 'perks' }, (pg.perks || []).slice(1).map((p) => (p.icon ? h('img', { src: p.icon, alt: p.name, title: p.name }) : null))));
  }
  async function importPage(i) {
    busy = true; msg = null; render();
    const r = await window.ov.importPage(i).catch((e) => ({ ok: false, error: String(e) }));
    busy = false;
    msg = r && r.ok ? { ok: true, t: `✓ Page « ${r.name} » mise dans le client` } : { ok: false, t: '⚠ ' + ((r && r.error) || 'import impossible') };
    render();
  }

  function render() {
    if (!D) { root.hidden = true; return; }
    const me = D.me || {};
    const opp = D.opp || null;
    const inGame = D.phase === 'InProgress';
    const loading = D.phase === 'Loading';
    root.hidden = false;
    root.className = 'ov' + (D.click ? ' click' : '');
    root.style.setProperty('--a', D.click ? '.96' : String(Math.max(.25, Math.min(1, (Number(D.opacity) || 80) / 100)) * .85));
    const parts = [];
    parts.push(h('div', { class: 'hd', title: D.click ? 'Fais glisser pour déplacer l’overlay' : null }, h('img', { src: '../assets/fire.png', alt: '' }), h('span', { class: 'live' }),
      h('b', null, inGame ? buildTitle() : loading ? 'Chargement de la partie' : 'Draft en direct'), D.demo ? h('span', { class: 'tag' }, 'Aperçu') : null, h('span', { class: 'sp' }),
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
        sp.length ? h('span', { class: 'spells' }, sp.map((x) => h('img', { src: x.icon, alt: x.name, title: x.name }))) : null));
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
    } else {
      parts.push(build()); // en partie : le build seulement, les runes sont déjà choisies
    }
    parts.push(h('p', { class: 'ft' }, `${keyName(D.keys && D.keys.click)} : cliquer · ${keyName(D.keys && D.keys.hide)} : cacher`));
    root.replaceChildren(...parts.flat().filter(Boolean));
    requestAnimationFrame(() => window.ov.size(Math.ceil(root.getBoundingClientRect().height) + 2));
  }

  window.ov.onData((d) => { if (!D || d.phase !== D.phase || (d.me && D.me && d.me.champ !== D.me.champ)) msg = null; D = d; render(); });
})();
