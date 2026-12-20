// Team Manager eSport V2 — la nouvelle interface (active par défaut ; l'ancienne reste disponible dans Paramètres).
// Avec l'ancienne interface, ce fichier ne change rien. Avec : classe html.v2, barre latérale à gauche,
// icônes Lucide (icons.json) à la place des emojis « système ». Les données restent intactes.
(function () {
  'use strict';
  // V2 pour tout le monde depuis la 1.10.76 ; chacun peut revenir à l'ancienne interface dans Paramètres.
  let on = true;
  try { on = JSON.parse(localStorage.getItem('fire.ui.v1')) !== true; } catch (e) { on = true; }
  const LUC = window.FIRE_LUCIDE || {};
  const DICT = window.FIRE_ICONS || {};
  const SVGNS = 'http://www.w3.org/2000/svg';

  // Nom d'icône : « Library », ou une entrée du dictionnaire « navigation.POOL », ou un alias.
  function resolve(name) {
    if (!name) return null;
    if (LUC[name]) return name;
    const al = DICT.aliases && DICT.aliases[name];
    const ref = al || name;
    const [g, ...rest] = String(ref).split('.');
    const v = DICT[g] && DICT[g][rest.join('.')];
    return v && LUC[v] ? v : null;
  }
  function icon(name, cls) {
    const n = resolve(name);
    if (!n) return null;
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'v2i' + (cls ? ' ' + cls : ''));
    s.dataset.i = n;
    s.innerHTML = LUC[n];
    return s;
  }

  // Rubriques : identifiant Team Manager eSport -> libellé du dictionnaire (et donc son icône).
  const NAV = {
    accueil: 'Accueil', recompenses: 'Récompenses', stats: 'Stats des joueurs', pool: 'POOL', planning: 'Planning', draft: 'Draft', overlay: 'Overlay en jeu', train: 'Micro', jeux: 'Détente',
    guides: 'Lanes et principes', coach: 'Parole du coach', worlds: 'E-sport', lolpatch: 'Patchs LoL', chat: 'Discussion', idees: 'Boîte à idées', vocal: 'Vocal', carnet: 'Carnet de bord', annonces: 'Annonces', boutique: 'Boutique', clips: 'Clips', reunion: 'Salle de réunion', outils: 'Outils', parties: 'Analyse de parties', parcours: 'Parcours', puzzle: 'Puzzle du jour', apprendre: 'Apprendre en jouant', puzdraft: 'Puzzles de draft', scrims: 'Scrims', stream: 'Stream', revue: 'Revue de parties',
    patch: 'Patch notes', settings: 'Paramètres', admin: 'Admin',
  };
  const GROUPS = [['Équipe', ['accueil', 'recompenses', 'stats', 'pool', 'planning', 'seances']], ['Jeu', ['draft', 'overlay', 'train', 'jeux']],
    ['Apprendre', ['parcours', 'apprendre', 'puzzle', 'puzdraft', 'guides', 'coach', 'lexique', 'worlds', 'lolpatch']], ['Outils', ['notes', 'revue', 'scrims', 'parties', 'outils', 'reunion']], ['Social', ['chat', 'idees', 'vocal', 'clips', 'stream', 'boutique']], [null, ['admin', 'annonces', 'carnet', 'patch', 'settings']]];

  // Sous-catégories des grandes catégories (une rubrique rangée nulle part reste dans la catégorie, à la fin).
  const SUBS = {
    'Apprendre': [['Se former', ['parcours', 'apprendre', 'puzzle', 'puzdraft']], ['Fiches et coach', ['guides', 'coach', 'lexique']], ['Actu LoL', ['worlds', 'lolpatch']]],
    'Social': [['Parler', ['chat', 'vocal', 'idees']], ['Partager', ['clips', 'stream', 'boutique']]],
  };
  // Catégories repliables : repliées par défaut sauf « Équipe » ; celle de la page ouverte est toujours dépliée.
  const FOLD_KEY = 'fire.nav.fold';
  const DEF_CLOSED = ['Apprendre', 'Outils', 'Social', 'Autres', 'Pages'];
  // Accordéon clair (2.0.92) : un seul niveau de tiroirs, plus de sous-catégories repliables (on ne savait plus ce qui était caché où).
  const FLAT = true;
  const foldGet = () => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (e) { return {}; } };
  // Menu étroit (icônes seules) : pas de titres visibles, donc tout reste déplié.
  const NARROW = window.matchMedia ? window.matchMedia('(max-width: 1279px)') : null;
  if (NARROW) { try { NARROW.addEventListener('change', () => { if (lastNav) nav(...lastNav); }); } catch (e) { /* */ } }
  const isClosed = (k) => { if (NARROW && NARROW.matches) return false; const f = foldGet(); return k in f ? !!f[k] : DEF_CLOSED.includes(k); };
  function foldSet(k, closed) { const f = foldGet(); f[k] = closed; try { localStorage.setItem(FOLD_KEY, JSON.stringify(f)); } catch (e) { /* */ } }
  let lastNav = null;
  // ----- Dock en bas (2.0.93) : jusqu’à 12 rubriques favorites (5 au départ ; 8 en 2.0.98 ; 12 depuis la 2.0.101) toujours à portée, « Tout » pour le reste. Remplace la colonne de gauche
  // (Paramètres › Menu à ta façon pour revenir à la colonne). Les ★ du dock sont les favoris du menu (fire.nav.fav).
  const DOCK_KEY = 'fire.nav.dock', DOCK_MAX = 12, DOCK_DEF = ['accueil', 'pool', 'planning', 'draft', 'chat'];
  const dockOn = () => { try { const v = JSON.parse(localStorage.getItem(DOCK_KEY)); return v == null ? true : !!v; } catch (e) { return true; } };
  let dockAll = false, dockMsg = '';
  function dockClass() { document.documentElement.classList.toggle('dock', !!on && dockOn()); }
  function dockRender(G, by, current, go, opts) {
    let el = document.getElementById('v2-dock');
    if (!el) { el = document.createElement('nav'); el.id = 'v2-dock'; el.setAttribute('aria-label', 'Menu'); document.body.append(el); }
    const favAll = (opts.fav || []).filter((id) => by[id]);
    const fav = (favAll.length ? favAll : DOCK_DEF.filter((id) => by[id])).slice(0, DOCK_MAX);
    const icoOf = (id) => { const ic = NAV[id] ? icon('navigation.' + NAV[id]) : null; if (ic) return ic; const e = document.createElement('span'); e.className = 'v2i v2-emo'; e.textContent = (by[id] && by[id].ico) || '📄'; return e; };
    const badgeOf = (it, cls) => { if (!it || !it.badge) return null; const n = document.createElement('span'); n.className = cls + (it.soft ? ' soft' : ''); n.textContent = it.soft ? '' : it.badge; n.title = it.soft ? 'Du nouveau' : 'À voir'; return n; };
    const close = () => { dockAll = false; dockMsg = ''; if (lastNav) nav(...lastNav); };
    const open = (id) => { dockAll = false; dockMsg = ''; go(id); };
    const btn = (id, extra) => {
      const it = by[id]; const b = document.createElement('button'); b.type = 'button';
      b.className = 'dk' + (current === id && !dockAll ? ' on' : '') + (extra ? ' ' + extra : ''); b.dataset.dock = id; b.title = it.label;
      b.setAttribute('aria-label', it.label + (it.badge ? ` (${it.badge})` : '')); if (current === id) b.setAttribute('aria-current', 'page');
      const l = document.createElement('span'); l.className = 'dk-l'; l.textContent = it.label;
      b.append(icoOf(id), l); const bd = badgeOf(it, 'dk-b'); if (bd) b.append(bd);
      b.addEventListener('click', () => open(id));
      return b;
    };
    const bar = document.createElement('div'); bar.className = 'dock-bar';
    // La page ouverte, si elle n'est pas dans le dock, apparaît à gauche (pour savoir où l'on est).
    if (current && by[current] && !fav.includes(current) && !dockAll) { bar.append(btn(current, 'cur')); const sp = document.createElement('span'); sp.className = 'dk-sep'; bar.append(sp); }
    for (const id of fav) bar.append(btn(id));
    const sep = document.createElement('span'); sep.className = 'dk-sep'; bar.append(sep);
    const all = document.createElement('button'); all.type = 'button'; all.className = 'dk dk-all' + (dockAll ? ' on' : '');
    all.setAttribute('aria-expanded', String(dockAll)); all.title = dockAll ? 'Fermer' : 'Toutes les rubriques';
    const ai = document.createElement('span'); ai.className = 'dk-ai'; ai.textContent = dockAll ? '✕' : '▦';
    const al = document.createElement('span'); al.className = 'dk-l'; al.textContent = dockAll ? 'Fermer' : 'Tout';
    all.append(ai, al);
    const hidden = G.flatMap(([, ids]) => ids).filter((id) => by[id] && !fav.includes(id));
    const nb = hidden.reduce((x, id) => x + (by[id].badge && !by[id].soft ? Number(by[id].badge) || 1 : 0), 0);
    if (!dockAll && nb) { const n = document.createElement('span'); n.className = 'dk-b'; n.textContent = String(nb); n.title = 'À voir dans les autres rubriques'; all.append(n); }
    else if (!dockAll && hidden.some((id) => by[id].badge)) { const n = document.createElement('span'); n.className = 'dk-b soft'; n.title = 'Du nouveau dans les autres rubriques'; all.append(n); }
    all.addEventListener('click', () => { dockAll = !dockAll; dockMsg = ''; if (lastNav) nav(...lastNav); });
    bar.append(all);
    const kids = [bar];
    if (dockAll) {
      const sh = document.createElement('div'); sh.className = 'dock-sheet'; sh.setAttribute('role', 'dialog'); sh.setAttribute('aria-label', 'Toutes les rubriques');
      const hint = document.createElement('p'); hint.className = 'ds-hint';
      hint.textContent = dockMsg || `Clique une rubrique pour l’ouvrir, ou son ☆ pour la mettre dans ton dock (${DOCK_MAX} au maximum).`;
      if (dockMsg) hint.classList.add('warn');
      const cols = document.createElement('div'); cols.className = 'ds-cols';
      for (const [t, ids] of G) {
        const list = ids.filter((id) => by[id]); if (!list.length) continue;
        const c = document.createElement('div'); c.className = 'ds-col';
        const ht = document.createElement('p'); ht.className = 'ds-t'; ht.textContent = t || 'Plus'; c.append(ht);
        for (const id of list) {
          const it = by[id]; const r = document.createElement('div'); r.className = 'ds-it' + (current === id ? ' on' : ''); r.setAttribute('role', 'button'); r.tabIndex = 0;
          const l = document.createElement('span'); l.className = 'ds-l'; l.textContent = it.label;
          r.append(icoOf(id), l); const bd = badgeOf(it, 'ds-b'); if (bd) r.append(bd);
          const inDock = fav.includes(id);
          if (opts.onPin) {
            const p = document.createElement('button'); p.type = 'button'; p.className = 'ds-pin' + (inDock ? ' on' : ''); p.textContent = inDock ? '★' : '☆';
            p.title = inDock ? 'Retirer du dock' : 'Mettre dans le dock';
            p.addEventListener('click', (e) => {
              e.stopPropagation();
              if (!favAll.length) { try { localStorage.setItem('fire.nav.fav', JSON.stringify(fav)); } catch (x) { /* */ } }
              if (!inDock && fav.length >= DOCK_MAX) { dockMsg = `Ton dock est plein (${DOCK_MAX}) : retire d’abord une rubrique avec son ★.`; if (lastNav) nav(...lastNav); return; }
              dockMsg = ''; opts.onPin(id, true);
            });
            r.append(p);
          }
          r.addEventListener('click', () => open(id));
          r.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(id); } });
          c.append(r);
        }
        cols.append(c);
      }
      sh.append(hint, cols);
      const veil = document.createElement('div'); veil.className = 'dock-veil'; veil.addEventListener('click', close);
      kids.unshift(veil, sh);
    }
    el.replaceChildren(...kids);
  }
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dockAll) { e.stopPropagation(); e.preventDefault(); dockAll = false; dockMsg = ''; if (lastNav) nav(...lastNav); } }, true);
  // items : [{ id, label, badge, cls }] ; go(id) ouvre la rubrique.
  // custom : catégories choisies par le créateur dans le menu Admin ([[titre, [ids]]]). Une rubrique rangée nulle part
  // va dans « Autres » : rien ne disparaît par erreur.
  // opts (facultatif) : { fav: [ids] épinglés en haut, more: [ids] rangés dans « Plus » (replié), moreOpen, onMore(v), onPin(id), onAll() }.
  function nav(box, items, current, go, custom, opts) {
    lastNav = [box, items, current, go, custom, opts];
    opts = opts || {};
    const by = Object.fromEntries(items.map((x) => [x.id, x]));
    const foot = GROUPS[GROUPS.length - 1];
    let G = Array.isArray(custom) && custom.length ? custom.map(([t, ids]) => [t || '', (ids || []).filter((id) => !foot[1].includes(id))]).concat([foot]) : GROUPS.slice();
    // Ordre choisi par le joueur (Paramètres › Menu) : appliqué dans chaque groupe.
    if (Array.isArray(opts.order) && opts.order.length) {
      const pos = new Map(opts.order.map((id, i) => [id, i]));
      G = G.map(([t, ids, k]) => [t, ids.map((id, i) => [id, i]).sort((a, b) => (pos.has(a[0]) && pos.has(b[0]) ? pos.get(a[0]) - pos.get(b[0]) : a[1] - b[1])).map(([id]) => id), k]);
    }
    let placed = new Set(G.flatMap(([, ids]) => ids));
    // Menu personnalisé : une rubrique nouvelle (ajoutée après coup) va dans sa catégorie habituelle si elle existe
    // dans ce menu (ex. « Mon carnet » dans « Outils »), au lieu de « Autres ».
    if (Array.isArray(custom) && custom.length) {
      const low = (t) => String(t || '').trim().toLowerCase();
      for (const x of items) {
        if (placed.has(x.id)) continue;
        const def = GROUPS.find(([t, ids]) => t && ids.includes(x.id));
        const tgt = def && G.find(([t]) => low(t) === low(def[0]));
        if (tgt) { tgt[1] = [...tgt[1], x.id]; placed.add(x.id); }
      }
      placed = new Set(G.flatMap(([, ids]) => ids));
    }
    const rest = items.map((x) => x.id).filter((id) => !placed.has(id));
    if (rest.length) G.splice(G.length - 1, 0, [Array.isArray(custom) && custom.length ? 'Autres' : 'Pages', rest]);
    dockClass();
    if (on && dockOn()) dockRender(G.map(([t, ids]) => [t, ids.slice()]), by, current, go, opts);
    else { const d = document.getElementById('v2-dock'); if (d) d.remove(); }
    // Favoris en haut, rubriques jamais ouvertes dans « Plus » : chaque rubrique n'apparaît qu'une fois.
    const fav = (opts.fav || []).filter((id) => by[id]), more = (opts.more || []).filter((id) => by[id] && !fav.includes(id));
    const moved = new Set([...fav, ...more]);
    G = G.map(([t, ids]) => [t, ids.filter((id) => by[id] && !moved.has(id))]).filter(([t, ids]) => ids.length || !t);
    if (fav.length) G.unshift(['★ Favoris', fav, 'fav']);
    if (more.length) G.splice(G.length - 1, 0, ['Plus', more, 'more']);
    const groups = G.map(([title, ids, kind]) => {
      const g = document.createElement('div');
      g.className = 'v2-group' + (title ? '' : ' foot') + (kind ? ' v2-' + kind : '');
      if (kind === 'more') {
        const open = !!opts.moreOpen;
        const t = document.createElement('button'); t.className = 'v2-group-t v2-more-t'; t.type = 'button';
        t.textContent = (open ? '▾ ' : '▸ ') + (opts.moreLabel || 'Plus') + ' (' + ids.length + ')'; t.title = 'Les rubriques que tu n’as encore jamais ouvertes';
        t.addEventListener('click', () => opts.onMore && opts.onMore(!open));
        g.append(t);
        if (!open) return g;
      }
      const btnOf = (id) => {
        const it = by[id];
        if (!it) return document.createComment("");
        const b = document.createElement('button');
        b.className = 'navbtn' + (it.cls ? ' ' + it.cls : '');
        if (current === id) b.setAttribute('aria-current', 'page');
        b.title = it.label; b.dataset.id = id;
        b.setAttribute('aria-label', it.label + (it.badge ? ` (${it.badge})` : ''));
        b.addEventListener('click', () => go(id));
        const ic = NAV[id] ? icon('navigation.' + NAV[id]) : null;
        if (ic) b.append(ic);
        else { const e = document.createElement('span'); e.className = 'v2i v2-emo'; e.textContent = it.ico || '📄'; b.append(e); }
        const l = document.createElement('span'); l.className = 'v2-lab'; l.textContent = it.label; b.append(l);
        if (it.badge) { const n = document.createElement('span'); n.className = 'nbadge' + (it.soft ? ' soft' : ''); n.textContent = it.soft ? '' : it.badge; if (it.soft) n.title = 'Du nouveau'; b.append(n); }
        if (opts.onPin && title) {
          const isFav = (opts.fav || []).includes(id);
          const pin = document.createElement('span'); pin.className = 'v2-pin' + (isFav ? ' on' : ''); pin.textContent = isFav ? '★' : '☆';
          pin.title = isFav ? 'Retirer des favoris' : 'Épingler en haut du menu'; pin.setAttribute('role', 'button');
          pin.addEventListener('click', (e) => { e.stopPropagation(); opts.onPin(id); });
          b.append(pin);
        }
        return b;
      };
      // En-tête repliable : ▸ / ▾, avec le total des pastilles quand c'est replié pour ne rien rater.
      // Une catégorie fermée reste fermée même si la page ouverte est dedans : seule cette page reste affichée en dessous.
      const fold = (key, label, list, cls) => {
        const open = !isClosed(key);
        const t = document.createElement('button'); t.type = 'button'; t.className = cls + (open ? ' open' : '');
        t.setAttribute('aria-expanded', String(open));
        const ICO = { 'Équipe': '👥', 'Jeu': '🎮', 'Apprendre': '📚', 'Outils': '🧰', 'Social': '💬', 'Pages': '📄', 'Autres': '✨' };
        if (cls.includes('v2-fold') && ICO[label]) { const ic = document.createElement('span'); ic.className = 'v2-fold-ic'; ic.textContent = ICO[label]; t.append(ic); }
        const l = document.createElement('span'); l.className = 'v2-fold-l'; l.textContent = label; t.append(l);
        if (!open) {
          // Fermée : combien de pages elle range, et un point (ou le nombre) s'il y a du nouveau dedans.
          const n = list.reduce((x, id) => x + (by[id] && by[id].badge && !by[id].soft ? Number(by[id].badge) || 1 : 0), 0);
          const soft = list.some((id) => by[id] && by[id].badge);
          const cnt = list.filter((id) => by[id]).length;
          const k = document.createElement('span'); k.className = 'v2-fold-k'; k.textContent = cnt + (cnt > 1 ? ' pages' : ' page'); t.append(k);
          if (n || soft) { const c = document.createElement('span'); c.className = 'v2-fold-n' + (n ? ' hot' : ' soft'); c.textContent = n ? String(n) : ''; c.title = 'Du nouveau dedans'; t.append(c); }
        }
        const ar = document.createElement('span'); ar.className = 'v2-fold-ar'; ar.setAttribute('aria-hidden', 'true'); ar.textContent = '›'; t.append(ar);
        t.title = open ? 'Replier' : 'Déplier : ' + list.map((id) => by[id] && by[id].label).filter(Boolean).join(', ');
        t.addEventListener('click', () => { foldSet(key, open); if (lastNav) nav(...lastNav); });
        return [t, open];
      };
      const subs = !FLAT && !kind && title && SUBS[title] ? SUBS[title].map(([st, sids]) => [st, sids.filter((id) => ids.includes(id))]).filter(([, l]) => l.length) : null;
      if (!title || kind === 'more') { for (const id of ids) if (by[id]) g.append(btnOf(id)); }
      else if (kind === 'fav') { const t = document.createElement('p'); t.className = 'v2-group-t'; t.textContent = title; g.append(t); for (const id of ids) if (by[id]) g.append(btnOf(id)); }
      else {
        const [hd, open] = fold(title, title, ids, 'v2-group-t v2-fold');
        g.append(hd);
        if (!open && ids.includes(current) && by[current]) { const b = btnOf(current); b.classList.add('v2-peek'); b.title = by[current].label + ' (page ouverte, catégorie repliée)'; g.append(b); }
        if (open) {
          const inSub = new Set((subs || []).flatMap(([, l]) => l));
          const loose = ids.filter((id) => !inSub.has(id));
          const body = document.createElement('div'); body.className = 'v2-fold-body';
          for (const id of loose) if (by[id]) body.append(btnOf(id));
          for (const [st, l] of subs || []) {
            if (l.length < 2 && !loose.length) { for (const id of l) body.append(btnOf(id)); continue; }
            const sg = document.createElement('div'); sg.className = 'v2-sub';
            const [sh, so] = fold(title + '/' + st, st, l, 'v2-sub-t');
            sg.append(sh);
            if (so) { for (const id of l) if (by[id]) sg.append(btnOf(id)); } else if (l.includes(current) && by[current]) sg.append(btnOf(current));
            body.append(sg);
          }
          g.append(body);
        }
      }
      if (kind === 'more' && opts.onAll) { const a = document.createElement('button'); a.type = 'button'; a.className = 'v2-more-all'; a.textContent = opts.allLabel || 'Tout remettre dans le menu'; a.addEventListener('click', () => opts.onAll()); g.append(a); }
      return g;
    });
    box.replaceChildren(...groups);
  }

  // Emojis « système » des en-têtes de page -> icône Lucide (le texte des pages n'est pas touché).
  const HERO = {
    '🔥': 'Users', '📊': 'navigation.Stats des joueurs', '🧙': 'navigation.POOL', '🗓️': 'navigation.Planning', '📅': 'navigation.Planning',
    '🎓': 'controls.Coach', '✏️': 'controls.Modifier', '🎮': 'navigation.Détente', '🎯': 'navigation.Micro', '🎙️': 'navigation.Vocal',
    '⚡': 'controls.Draft en direct', '🧩': 'controls.Puzzles de draft', '🏆': 'navigation.E-sport', '📚': 'navigation.Lanes et principes',
    '📣': 'navigation.Parole du coach', '🆕': 'navigation.Patch notes', '📜': 'navigation.Patchs LoL', '⚙️': 'navigation.Paramètres',
    '🛡️': 'roles.Top', '🌲': 'roles.Jungle', '✨': 'roles.Mid', '🏹': 'roles.ADC', '💞': 'roles.Support',
  };
  // Emojis en tête d'un libellé système (onglets, titres de carte, discussion) -> icône. Un emoji inconnu reste tel quel.
  const LABEL = {
    ...HERO, '🔥': 'ribbons.L’acharné', '✨': 'Sparkles', '👤': 'settings.Mon profil', '🔄': 'settings.Version', '🎨': 'settings.Thème',
    '🔔': 'settings.Notifications', '🔐': 'settings.Accès', '🔒': 'settings.Accès', 'ℹ️': 'settings.À propos', '🐞': 'patchNotes.Signaler un bug',
    '💬': 'controls.Discussion', '📊': 'navigation.Stats des joueurs', '🎯': 'controls.Objectif de la semaine', '🗓️': 'navigation.Planning',
    '📈': 'ribbons.En progression', '👑': 'ribbons.Chef d’équipe', '🌠': 'ribbons.Étoile montante', '⚔️': 'controls.Gérer ses fights',
    '🔁': 'sessions.Flex', '🏆': 'sessions.5c5', '⚠️': 'controls.Notification importante', '⚠': 'controls.Notification importante',
    '➕': 'controls.Ajouter', '➖': 'Minus', '💀': 'controls.Morts', '⏱️': 'controls.Heure', '🐉': 'esport.Dragons', '🪱': 'esport.Larves',
    '👾': 'esport.Barons', '🩸': 'Droplet', '👁️': 'controls.La vision', '🌾': 'Wheat', '⭐': 'controls.Maîtrisé', '❔': 'controls.Incertain',
    '✅': 'CircleCheck', '❌': 'CircleX', '💪': 'BicepsFlexed', '📖': 'BookOpen', '🧭': 'Compass', '🤝': 'micro.Duo', '👥': 'Users',
    '🥶': 'TrendingDown', '❤️': 'Heart', '👉': 'controls.Suivant', '🧑‍🏫': 'controls.Coach', '📜': 'navigation.Patch notes', '🧙': 'navigation.POOL',
    '🏰': 'esport.Tours', '⌛': 'controls.Sans réponse', '🐢': 'Turtle', '🙋': 'controls.Identité',
    '💤': 'Moon', '😴': 'Moon', '🔎': 'controls.Recherche', '👌': 'controls.Valider', '💡': 'Lightbulb', '💾': 'Save',
    '🧠': 'controls.Mental et progression', '✍️': 'controls.Modifier', '⏳': 'controls.Sans réponse',
    '🕒': 'controls.Heure', '📝': 'controls.Modifier', '🎥': 'sessions.Review', '📌': 'sessions.Autre',
    '⏱': 'controls.Heure', '⬇': 'Download', '🔵': 'Circle', '🔴': 'Circle',
    '📨': 'controls.Envoyer', '↗': 'ExternalLink', '🎞️': 'controls.Diaporama', '🆕': 'patchNotes.Nouveau', '🛠️': 'patchNotes.Corrigé', '🎮': 'navigation.Détente',
    '🌊': 'detente.Lis la wave', '🧪': 'detente.Recettes d’objets', '💰': 'controls.Recall, golds et objets', '🏳️': 'controls.Savoir concéder', '🧭': 'controls.Les bases de LoL',
  };
  // Le même emoji sert à plusieurs choses : le texte qui suit décide quand il est clair (« 🏆 Win rate » ≠ « 🏆 5c5 »).
  const BYTEXT = [
    [/^Stats et contenu/, 'settings.Stats et contenu'], [/^Tier list/, 'ChartNoAxesColumnIncreasing'], [/^Points forts/, 'Network'], [/^Arbre des points forts/, 'Network'], [/^Matchups/, 'Swords'], [/^Actualiser/, 'controls.Actualiser'],
    [/^Win rate/i, 'controls.Win rate'], [/^KDA/, 'controls.KDA'], [/^Morts/, 'controls.Morts'], [/^Vision/, 'controls.La vision'],
    [/^Remplaçants/, 'ArrowLeftRight'], [/^Golds à 15/, 'controls.Recall, golds et objets'], [/^Premier sang/, 'Droplet'],
    [/^Obligatoire/, 'controls.Obligatoire'], [/^Maîtrisé/, 'controls.Maîtrisé'], [/^(Hors pool|Autres champions)/, 'controls.Incertain'],
    [/^Dragons/, 'esport.Dragons'], [/^Baron/, 'esport.Barons'], [/^Larves/, 'esport.Larves'], [/^Coachs?\b/, 'controls.Coach'],
    [/^Plus de détails/, 'controls.Ajouter'], [/^Moins de détails/, 'Minus'], [/^Détails/, 'controls.Ajouter'], [/^Masquer les détails/, 'Minus'], [/^(Vos )?[Pp]oints forts/, 'BicepsFlexed'],
    [/^À travailler/, 'controls.Notification importante'], [/^Mauvaises actions/, 'CircleX'], [/^Bonnes actions/, 'CircleCheck'],
    [/^La stratégie/, 'controls.Objectifs et macro'], [/^Comprendre les stats/, 'BookOpen'], [/^Bilan et stratégie/, 'Compass'],
    [/^Qui joue avec qui/, 'micro.Duo'], [/^Stats de l’équipe · .*5c5/, 'sessions.5c5'], [/^Stats de l’équipe/, 'sessions.Flex'],
    [/victoires? de suite/, 'ribbons.L’acharné'], [/défaites? de suite/, 'TrendingDown'], [/hors pool/, 'controls.Incertain'],
    [/^Scrim/, 'sessions.Scrim'], [/^Sélection des champions/, 'voice.EN DIRECT'], [/^Objectif/, 'controls.Objectif de la semaine'], [/^5c5/, 'sessions.5c5'], [/^Flex/, 'sessions.Flex'],
  ];
  const LABEL_SEL = '.tab, .plan-tab, .chip, .card > h2, .settings-card h2, .hub-sec > span, .chat-t, .seg';
  // Stats, profils et analyse d'équipe : libellés système uniquement (jamais les notes, fiches ou messages).
  const STAT_SEL = '.tile-h, .acol > h3, .cgroup > h3, .catpill, .bdg, .team-kick, .hp, .more-btn, .tags > .tag:not(.tag-cap), '
    + '.objline > span, .hub-coachs, .team-h, .ta-k, .ta-keep, .wr-g, .tg-q, .pstatus, .cc .m > span, .bonus-l, .sec-hero p.muted.small, '
    + '.btn-fire, .btn-ghost, .pool-more, .fld-inline, .verdict, .pk-mode, .pc-head > .tag, .plan-type, .plan-note, .pc-name, .pc-hr, .plan-hours, '
    + '.dr-live, .dr-timer, .dr-teams h3, .card > h3, '
    + '.jt-label, .cchip, .diapo-tag, .tr-head b, .pk-tag, .nrow > span, h2:not(.md h2)';
  // Planning : réponses des joueurs et demandes de créneau (Présent ✓, Incertain ?, Absent ✕, Sans réponse ⌛).
  const PLAN = { '✅': 'controls.Valider', '❔': 'controls.Incertain', '❌': 'controls.Fermer', '⏳': 'controls.Sans réponse' };
  const PLAN_SEL = '.plan-count > span, .plan-btn, .pc-state > span, .pc-me > span, .pc-req > span, .plan-tabs .tab';
  // Vocal : salons, petite barre d'appel, bandeau « en direct ».
  const ROOMS = { '🔊': 'Salon de l’équipe', '🎧': 'navigation.Vocal', '🎓': 'controls.Coach', '🎙️': 'navigation.Vocal' };
  const VOICE = { '🎙️': 'navigation.Vocal', '🎤': 'voice.Micro actif', '🔇': 'voice.Micro coupé', '🎧': 'navigation.Vocal',
    '🔕': 'voice.Casque coupé', '📞': 'voice.Quitter', '🔴': 'voice.EN DIRECT', '👑': 'ribbons.Chef d’équipe' };
  const ROLES = { '🛡️': 'roles.Top', '🌲': 'roles.Jungle', '✨': 'roles.Mid', '🏹': 'roles.ADC', '💞': 'roles.Support' };
  // Petites icônes seules (cartes d'analyse, points forts d'équipe, objectifs d'une game).
  const ICO_SEL = '.acard-ico, .tf-ico, .pz-lane, .cat-ico, .pj-ico, .princ-ico, .lens-ico, .pc-ico, .tier-ico, .pk-b, .ibtn, .apill-ico, .mini-tag, .pool-card table.t td';
  // Libellés où 🎯 ⭐ ❔ apparaissent au milieu du texte (légendes POOL, changements de tierlist).
  const CAT_SEL = '.acard-chip, .chg, .catleg > span, .pool-hero p, .week-banner .wb-main .muted.small, .card-editor > p.muted.small';
  const OBJ = { '🩸': 'Droplet', '⚔️': 'Swords', '🐉': 'esport.Dragons', '🪱': 'esport.Larves', '👾': 'esport.Barons', '⏱️': 'controls.Heure', '🏰': 'esport.Tours' };
  const ICO = { ...LABEL, '🛡️': 'roles.Top', '🎯': 'Goal', '🌲': 'roles.Jungle', '✨': 'roles.Mid', '🏹': 'roles.ADC', '💞': 'roles.Support', '⚔️': 'Swords', '💰': 'controls.Recall, golds et objets', '🧠': 'controls.Mental et progression' };
  const EMO = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*\uFE0F?/gu;
  const LEAD_RUN = /^\s*((?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*\uFE0F?)+)\s*/u;
  // Libellé exact du dictionnaire (« Passif », « Gérer ses fights », « Nouveau »…) -> son icône, quel que soit l'emoji d'origine.
  const norm = (x) => String(x).toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
  const NAMES = {};
  for (const g of ['detente', 'micro', 'patchNotes', 'controls', 'sessions', 'settings', 'navigation', 'esport']) {
    for (const k of Object.keys(DICT[g] || {})) NAMES[norm(k)] = g + '.' + k;
  }
  for (const k of Object.keys(DICT.aliases || {})) if (!/[/]/.test(k)) NAMES[norm(k)] = k;
  function pick(em, rest, map) {
    if (map === LABEL) for (const [re, n] of BYTEXT) if (re.test(rest)) return n;
    if (map === LABEL && rest && NAMES[norm(rest)]) return NAMES[norm(rest)];
    return map[em] || map[em.replace(/\uFE0F/g, '')] || map[em + '\uFE0F'];
  }
  // Remplace l'emoji (ou la suite d'emojis, « 🎯⭐ ») en tête du premier texte de l'élément. Rien n'est remplacé si un seul est inconnu.
  function leadIcon(el, map) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let t = w.nextNode();
    while (t && !t.textContent.trim()) t = w.nextNode();
    if (!t) return;
    const m = t.textContent.match(LEAD_RUN);
    if (!m) return;
    const rest = t.textContent.slice(m[0].length);
    const ems = m[1].match(EMO) || [];
    // Suite d'emojis : ce sont les catégories de champions (« 🎯⭐ Obligatoire et maîtrisé »).
    const names = ems.length === 1 ? [pick(ems[0], rest, map)] : ems.map((e) => pick(e, '', { ...map, '🎯': 'controls.Obligatoire' }));
    const ics = names.map((n) => n && icon(n));
    if (!ics.length || ics.some((x) => !x)) return;
    t.textContent = rest;
    ics.forEach((ic) => t.parentNode.insertBefore(ic, t));
  }
  // Bandeaux : le thème des données décide de l'icône (DECISIONS-V2 §2). Thème inconnu : Award.
  const RIBBON = { ruby: 'ribbons.Le pilier', fire: 'ribbons.L’acharné', gold: 'ribbons.Chef d’équipe', star: 'ribbons.Étoile montante',
    emerald: 'ribbons.En progression', blade: 'ribbons.Monstre OTP Irelia' };
  const THEMES = Object.keys(RIBBON);
  const LEAD_EMOJI = /^\s*(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s+/u;
  function ribbon(el, holder) {
    const theme = holder && THEMES.find((t) => holder.classList.contains('b-' + t));
    const first = el.firstChild;
    if (first && first.nodeType === 3) first.textContent = first.textContent.replace(LEAD_EMOJI, '');
    const ic = icon(theme ? RIBBON[theme] : 'Award');
    if (ic) el.prepend(ic);
  }
  // Catégories de champions au milieu d'un libellé (« 23 obligatoires · ⭐ 2 maîtrisés · ❔ 2 autres »).
  const CAT = { '🎯': 'controls.Obligatoire', '⭐': 'controls.Maîtrisé', '❔': 'controls.Incertain' };
  function inlineIcons(el, map) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let t = w.nextNode(); t; t = w.nextNode()) if (/\p{Extended_Pictographic}/u.test(t.textContent)) nodes.push(t);
    for (const t of nodes) {
      const parts = t.textContent.split(/(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*\uFE0F?)\s?/u);
      const out = parts.map((x, i) => (i % 2 ? (pick(x, '', map) && icon(pick(x, '', map))) || document.createTextNode(x) : document.createTextNode(x)));
      t.replaceWith(...out);
    }
  }
  function once(root, sel, fn) {
    root.querySelectorAll(sel).forEach((el) => { if (el.dataset.v2l === el.textContent) return; fn(el); el.dataset.v2l = el.textContent; });
  }

  function decorate(root) {
    once(root, LABEL_SEL, (el) => leadIcon(el, LABEL));
    once(root, STAT_SEL, (el) => leadIcon(el, LABEL));
    once(root, '.tg-obj > span', (el) => leadIcon(el, OBJ));
    once(root, CAT_SEL, (el) => inlineIcons(el, CAT));
    once(root, PLAN_SEL, (el) => leadIcon(el, PLAN));
    once(root, '.sec-hero p.muted', (el) => inlineIcons(el, PLAN));
    // Mode de Micro : l'icône suit le nom du mode (dictionnaire « micro »).
    once(root, '.jg-ico', (el) => {
      const lab = el.parentNode && el.parentNode.querySelector('.jg-txt b');
      const n = lab && NAMES[norm(lab.textContent)];
      const ic = n && icon(n);
      if (ic) el.replaceChildren(ic);
    });
    once(root, '.jg-cur', (el) => leadIcon(el, LABEL));
    once(root, '.tr-ico', (el) => {
      const lab = el.parentNode && el.parentNode.querySelector('b');
      const n = lab && NAMES[norm(lab.textContent)];
      const ic = n && icon(n);
      if (ic) el.replaceChildren(ic);
    });
    // Cases d'indices du jeu Classique : vert / ambre / rouge (DECISIONS-V2 §7).
    once(root, '.card > p.muted', (el) => inlineIcons(el, { '🟩': 'Square', '🟧': 'Square', '🟥': 'Square' }));
    // Pastille du thème Team Manager eSport : la couleur suffit, pas d'icône.
    once(root, '.theme-sw', (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let t = w.nextNode(); t; t = w.nextNode()) if (t.textContent.trim()) { t.textContent = t.textContent.replace(LEAD_RUN, ''); break; } });
    once(root, '.vr-ico', (el) => { const n = ROOMS[el.textContent.trim()]; const ic = n && icon(n); if (ic) el.replaceChildren(ic); });
    once(root, '.vs-rh, .vc-live-pill', (el) => leadIcon(el, ROOMS));
    once(root, '.vc-ghost, .vb-go, .vl-txt', (el) => leadIcon(el, { ...VOICE, '🎧': 'Tester mon micro' }));
    once(root, '.vb-btn', (el) => { const n = VOICE[el.textContent.trim()]; const ic = n && icon(n); if (ic) el.replaceChildren(ic); });
    once(root, '.vb-live, .vt-name', (el) => inlineIcons(el, VOICE));
    // Petite barre d'appel : en haut de la zone de contenu, sous la barre d'état (DECISIONS-V2 §4).
    const bar = document.getElementById('vbar');
    const view = document.getElementById('view');
    if (bar && view && bar.parentNode === document.body) view.before(bar);
    once(root, '.plan-grid tr.night .plan-hr', (el) => { const ic = icon('Moon'); if (ic) el.prepend(ic); });
    once(root, '.plan-p', (el) => {
      const st = el.firstElementChild;
      const em = st && st.textContent.trim();
      const ic = em && PLAN[em] && icon(PLAN[em]);
      if (ic) st.replaceChildren(ic);
      inlineIcons(el, ROLES);
    });
    once(root, ICO_SEL, (el) => {
      // Seulement si l'élément ne contient que des emojis connus (« 🎯⭐ » donne deux icônes).
      const em = el.textContent.trim();
      const ems = em.match(EMO) || [];
      if (!ems.length || ems.join('') !== em.replace(/\s+/g, '')) return;
      const cat = ems.length > 1 || el.matches('.tier-ico, .pk-b, .mini-tag, .ibtn, td');
      const ics = ems.map((e) => { const n = pick(e, '', cat ? { ...ICO, ...CAT } : ICO); return n && icon(n); });
      if (ics.every(Boolean)) el.replaceChildren(...ics);
    });
    root.querySelectorAll('.role > .ico:not([data-v2])').forEach((el) => { el.dataset.v2 = '1'; const ic = HERO[el.textContent.trim()] && icon(HERO[el.textContent.trim()]); if (ic) el.replaceChildren(ic); });
    root.querySelectorAll('.sec-ico:not([data-v2])').forEach((el) => {
      el.dataset.v2 = '1';
      const name = HERO[el.textContent.trim()];
      const ic = name && icon(name);
      if (ic) el.replaceChildren(ic);
    });
    root.querySelectorAll('.pcap:not([data-v2])').forEach((el) => { el.dataset.v2 = '1'; ribbon(el, el.closest('.pcard')); });
    root.querySelectorAll('.tag.tag-cap:not([data-v2])').forEach((el) => { el.dataset.v2 = '1'; ribbon(el, el); });
  }

  // Largeur du menu de gauche réglable : on tire son bord droit (180 à 440 px). Le texte grossit avec la largeur.
  // Double-clic sur le bord : taille d'origine. Gardé sur ce PC.
  const SIDE_KEY = 'fire.side.w';
  function sideApply(w) {
    const H = document.documentElement;
    if (!w) { H.classList.remove('side-custom'); H.style.removeProperty('--side-u'); H.style.removeProperty('--side-k'); return; }
    w = Math.max(180, Math.min(440, Math.round(w)));
    H.classList.add('side-custom');
    H.style.setProperty('--side-u', w + 'px');
    H.style.setProperty('--side-k', String(Math.max(0.9, Math.min(1.45, 1 + (w - 240) / 400)).toFixed(3)));
  }
  function sideGrip() {
    if (document.querySelector('.v2-grip')) return;
    let w0 = null; try { w0 = Number(JSON.parse(localStorage.getItem(SIDE_KEY) || 'null')) || null; } catch (e) { /* */ }
    sideApply(w0);
    const g = document.createElement('div');
    g.className = 'v2-grip'; g.title = 'Glisse pour élargir ou réduire le menu (double-clic : taille d’origine)';
    g.setAttribute('role', 'separator'); g.setAttribute('aria-orientation', 'vertical'); g.setAttribute('aria-label', 'Largeur du menu'); g.tabIndex = 0;
    const save = (w) => { try { if (w) localStorage.setItem(SIDE_KEY, JSON.stringify(w)); else localStorage.removeItem(SIDE_KEY); } catch (e) { /* */ } };
    const cur = () => { const sd = document.querySelector('.v2-side'); return sd ? sd.getBoundingClientRect().width : 240; };
    g.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      const x0 = e.clientX, start = cur();
      try { g.setPointerCapture(e.pointerId); } catch (er) { /* */ }
      document.documentElement.classList.add('side-drag');
      let last = start;
      const mv = (ev) => { last = Math.max(180, Math.min(440, start + ev.clientX - x0)); sideApply(last); };
      const up = () => { g.removeEventListener('pointermove', mv); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up); document.documentElement.classList.remove('side-drag'); save(Math.round(last)); };
      g.addEventListener('pointermove', mv); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
    });
    g.addEventListener('dblclick', () => { sideApply(null); save(null); });
    g.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); const w = Math.max(180, Math.min(440, cur() + (e.key === 'ArrowRight' ? 20 : -20))); sideApply(w); save(w);
    });
    document.body.append(g);
  }
  function mount() {
    try { sideGrip(); } catch (e) { /* */ }
    const shell = document.getElementById('app');
    const top = shell && shell.querySelector('.topbar');
    if (!shell || !top || shell.querySelector('.v2-side')) return;
    const side = document.createElement('aside');
    side.className = 'v2-side';
    side.setAttribute('aria-label', 'Navigation');
    const brand = document.createElement('div');
    brand.className = 'v2-brand';
    const logo = document.createElement('img'); logo.src = '../assets/fire.png'; logo.alt = '';
    const name = document.createElement('span'); name.textContent = 'Team Manager eSport';
    brand.append(logo, name);
    side.append(brand, document.getElementById('nav'));
    const main = document.createElement('div');
    main.className = 'v2-main';
    [...shell.children].forEach((c) => main.append(c));
    shell.append(side, main);
    // Avec le dock en bas, il n'y a plus de colonne : le logo passe en haut à gauche.
    const tb = brand.cloneNode(true); tb.classList.add('dock-brand'); top.prepend(tb);
    const status = document.getElementById('status');
    const back = document.getElementById('back');
    if (status) back ? back.after(status) : top.prepend(status);
    // Tout ce qui s'affiche (pages, discussion, fenêtres) passe par le remplacement des emojis système.
    let queued = false;
    // setTimeout plutôt que requestAnimationFrame : une fenêtre cachée (barre des tâches) ne dessine plus d'images, et le remplacement ne doit pas rester en attente.
    new MutationObserver(() => { if (queued) return; queued = true; setTimeout(() => { queued = false; decorate(document.body); }, 0); })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (on) {
    document.documentElement.classList.add('v2');
    dockClass();
    mount();
  }
  window.FIREV2 = { on, icon, nav, dock: (v) => { try { localStorage.setItem(DOCK_KEY, JSON.stringify(!!v)); } catch (e) { /* */ } dockAll = false; dockClass(); if (lastNav) nav(...lastNav); }, dockOn, foldAll: (closed) => { for (const k of [...Object.keys(SUBS), ...GROUPS.map((x) => x[0]).filter(Boolean), ...Object.entries(SUBS).flatMap(([g, l]) => l.map(([st]) => g + '/' + st))]) foldSet(k, closed); if (lastNav) nav(...lastNav); }, groups: () => GROUPS.slice(0, -1).map(([t, ids]) => [t, ids.slice()]), decorate, set: (v) => { try { localStorage.setItem('fire.ui.v1', JSON.stringify(!v)); } catch (e) { /* stockage indisponible */ } location.reload(); } };
}());
