// Team Manager eSport - salon vocal de l'équipe, avec caméra et partage d'écran.
// Voix et images passent directement d'un PC à l'autre (WebRTC, chiffré), sans serveur à nous.
// Le serveur public PeerJS sert seulement à se trouver : chaque membre a une adresse dérivée du nom
// du salon et de son pseudo.
//
// Le micro passe par une petite chaîne Web Audio (filtre, gain, porte de bruit) avant d'être envoyé :
// on peut changer de micro ou de réglage en plein appel sans couper les autres.
(function () {
  'use strict';
  const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }];
  const CFG_KEY = 'fire.vocal.cfg', VOL_KEY = 'fire.vocal.vols', LMUTE_KEY = 'fire.vocal.lmute';
  const DEF = { mic: '', out: '', cam: '', ns: true, ai: true, clarity: true, keys: true, vad: 'auto', recvQ: 'auto', streamSound: true, duck: true, duckAmt: 0.5, ec: true, agc: false, hp: true, gain: 1, gate: 20, outVol: 1, sounds: true, screenFps: 15, screenRes: 'auto', net: 'auto' };
  const rd = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const wr = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* plein */ } };

  const V = {
    on: false, joining: false, err: '', me: null, prefix: '', ids: [], peer: null,
    cfg: (() => {
      const c = Object.assign({}, DEF, rd(CFG_KEY, {}));
      if (!c.vad) { c.vad = 'auto'; c.gate = 20; }
      // 1.10.77 : nouveaux réglages de base pour tout le monde (filtres au maximum, gain automatique de Windows coupé :
      // il remontait le micro entre les phrases et faisait entendre les voix au fond de la pièce).
      if ((c.audioRev || 0) < 2) { Object.assign(c, { ai: true, ns: true, ec: true, agc: false, hp: true, clarity: true, keys: true, vad: c.vad === 'off' ? 'auto' : c.vad, audioRev: 2 }); wr(CFG_KEY, c); }
      return c;
    })(), vols: rd(VOL_KEY, {}), lmute: rd(LMUTE_KEY, {}),
    mute: false, deaf: false, monitor: false, level: 0, gateOpen: false, gateUntil: 0,
    conns: {}, vout: {}, vin: {}, cam: null, screen: null, speaking: {}, listeners: [],
    ctx: null, g: null, raw: null, rawSrc: null, timer: null, probe: null
  };
  const emit = () => V.listeners.forEach((f) => { try { f(); } catch (e) { /* vue */ } });

  async function sha(s) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  const pid = (slug) => V.prefix + slug.replace(/[^a-zA-Z0-9]/g, '').slice(0, 40);
  const slugOf = (id) => V.ids.find((s) => pid(s) === id) || null;

  // ---------- Audio ----------
  // Chaîne du micro : [suppression du bruit par IA (RNNoise)] → filtre anti-souffle (24 dB/octave)
  //                    → [anti-clavier + anti-réverbération (voice-fx.js)] → voix claire (moins de résonance grave,
  //                    plus de présence, niveau régulier) → volume → (analyse) → petit retard de 80 ms → porte de bruit → envoi.
  // Le retard laisse le temps de reconnaître une voix avant d'ouvrir la porte : le début des phrases n'est pas coupé,
  // et un clic de clavier (trop court pour être une voix) ne l'ouvre pas.
  function audioCtx() {
    if (!V.ctx) {
      let c;
      try { c = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); } catch (e) { c = new AudioContext(); }
      V.ctx = c;
      const g = V.g = {};
      g.master = c.createGain(); g.master.gain.value = V.cfg.outVol; g.master.connect(c.destination);
      g.hp = c.createBiquadFilter(); g.hp.type = 'highpass'; g.hp.frequency.value = V.cfg.hp ? 75 : 1; g.hp.Q.value = 0.54;
      g.hp2 = c.createBiquadFilter(); g.hp2.type = 'highpass'; g.hp2.frequency.value = V.cfg.hp ? 75 : 1; g.hp2.Q.value = 1.31;
      g.fxIn = c.createGain(); g.fxOut = c.createGain();
      // Voix claire : -4 dB vers 250 Hz (résonance de la pièce, voix « dans un carton »), +3 dB vers 3 kHz (articulation),
      // coupe au-dessus de 15 kHz (souffle), puis compression douce pour un niveau régulier et un limiteur anti-saturation.
      g.mud = c.createBiquadFilter(); g.mud.type = 'peaking'; g.mud.frequency.value = 300; g.mud.Q.value = 1.4;
      g.pres = c.createBiquadFilter(); g.pres.type = 'peaking'; g.pres.frequency.value = 3500; g.pres.Q.value = 0.8;
      g.air = c.createBiquadFilter(); g.air.type = 'lowpass'; g.air.frequency.value = 15000; g.air.Q.value = 0.7;
      g.comp = c.createDynamicsCompressor(); g.comp.knee.value = 8; g.comp.attack.value = 0.005; g.comp.release.value = 0.18;
      g.makeup = c.createGain();
      g.lim = c.createDynamicsCompressor(); g.lim.threshold.value = -2; g.lim.knee.value = 0; g.lim.ratio.value = 20; g.lim.attack.value = 0.001; g.lim.release.value = 0.08;
      clarity(g, V.cfg.clarity);
      g.inGain = c.createGain(); g.inGain.gain.value = V.cfg.gain;
      g.delay = c.createDelay(0.5); g.delay.delayTime.value = V.cfg.vad === 'off' ? 0 : 0.08;
      g.gate = c.createGain(); g.gate.gain.value = 0;
      g.an = c.createAnalyser(); g.an.fftSize = 1024; g.an.smoothingTimeConstant = 0;
      g.td = new Float32Array(1024); g.fd = new Float32Array(512);
      g.send = c.createMediaStreamDestination();
      g.hp.connect(g.hp2); g.hp2.connect(g.fxIn); g.fxIn.connect(g.fxOut);
      g.fxOut.connect(g.mud); g.mud.connect(g.pres); g.pres.connect(g.air); g.air.connect(g.comp); g.comp.connect(g.makeup); g.makeup.connect(g.lim);
      g.lim.connect(g.inGain); g.inGain.connect(g.an); g.inGain.connect(g.delay); g.delay.connect(g.gate); g.gate.connect(g.send);
      if (V.cfg.out && c.setSinkId) c.setSinkId(V.cfg.out).catch(() => {});
      loadAi(); loadFx();
    }
    if (V.ctx.state === 'suspended') V.ctx.resume().catch(() => {});
    return V.ctx;
  }
  function clarity(g, on) {
    // Doux : -1,5 dB vers 300 Hz et +1,5 dB vers 3,5 kHz. Plus fort, la voix perdait son corps et sonnait « en boîte de conserve ».
    g.mud.gain.value = on ? -1.5 : 0; g.pres.gain.value = on ? 1.5 : 0; g.air.frequency.value = on ? 16000 : 22000;
    g.comp.threshold.value = on ? -24 : 0; g.comp.ratio.value = on ? 2.2 : 1; g.makeup.gain.value = on ? 1.35 : 1;
  }
  // Anti-clavier et anti-réverbération (voice-fx.js), branchés entre le filtre anti-souffle et la voix claire.
  const FX = { node: null, loading: null };
  function loadFx() {
    if (FX.loading || !V.ctx || !V.ctx.audioWorklet) return FX.loading;
    FX.loading = V.ctx.audioWorklet.addModule('voice-fx.js').then(() => {
      FX.node = new AudioWorkletNode(V.ctx, 'fire-voice-fx', { processorOptions: { keys: V.cfg.keys, dry: V.cfg.clarity } });
      try { V.g.fxIn.disconnect(V.g.fxOut); } catch (e) { /* */ }
      V.g.fxIn.connect(FX.node); FX.node.connect(V.g.fxOut);
    }).catch(() => { FX.node = null; });
    return FX.loading;
  }
  function blip(up) {
    if (!V.cfg.sounds) return;
    try {
      const c = audioCtx(); const o = c.createOscillator(); const g = c.createGain();
      o.frequency.setValueAtTime(up ? 520 : 660, c.currentTime); o.frequency.linearRampToValueAtTime(up ? 780 : 440, c.currentTime + 0.14);
      g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.12, c.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.22);
      o.connect(g); g.connect(V.g.master); o.start(); o.stop(c.currentTime + 0.25);
    } catch (e) { /* pas de son */ }
  }
  // Petit signal sonore quand on change un réglage au clavier (utile en pleine partie, sans regarder Team Manager eSport).
  function cue(on) {
    try {
      const c = audioCtx();
      [0, 0.09].forEach((d, k) => {
        const o = c.createOscillator(); const g = c.createGain(); const t = c.currentTime + d;
        o.frequency.value = on ? (k ? 880 : 660) : (k ? 440 : 600);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.1, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
        o.connect(g); g.connect(V.g.master); o.start(t); o.stop(t + 0.1);
      });
    } catch (e) { /* pas de son */ }
  }
  function meter(stream) {
    const c = audioCtx(); const src = c.createMediaStreamSource(stream); const an = c.createAnalyser();
    an.fftSize = 512; src.connect(an); const buf = new Uint8Array(512);
    return () => { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); return m; };
  }
  // (Re)branche le micro. Le flux envoyé aux autres ne change pas : pas besoin de les rappeler.
  async function openMic() {
    audioCtx();
    const c = V.cfg;
    const raw = await navigator.mediaDevices.getUserMedia({ video: false, audio: {
      // Deux réductions de bruit l'une sur l'autre (celle du navigateur + l'IA RNNoise) donnent une voix métallique,
      // « en boîte de conserve » : quand l'IA tourne, celle du navigateur est coupée.
      deviceId: c.mic ? { exact: c.mic } : undefined, echoCancellation: c.ec, noiseSuppression: c.ns && !(c.ai && AI.failed !== true && V.ctx && V.ctx.sampleRate === 48000), autoGainControl: c.agc, channelCount: 1 } });
    if (V.rawSrc) { try { V.rawSrc.disconnect(); } catch (e) { /* */ } }
    if (V.raw) V.raw.getTracks().forEach((t) => t.stop());
    V.raw = raw; V.rawSrc = V.ctx.createMediaStreamSource(raw);
    wireMic();
  }
  // ---------- Suppression du bruit par IA (RNNoise, comme dans Jitsi) : efface clavier, souris, ventilateur ----------
  const AI = { ready: false, loading: null, node: null, wasm: null };
  function xhrBuf(url) {
    return new Promise((ok, ko) => { const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'arraybuffer'; x.onload = () => (x.status === 0 || x.status === 200 ? ok(x.response) : ko(new Error('HTTP ' + x.status))); x.onerror = () => ko(new Error('chargement')); x.send(); });
  }
  function loadAi() {
    if (AI.loading || !V.ctx || !V.ctx.audioWorklet) return AI.loading;
    const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    AI.loading = Promise.all([xhrBuf(simd ? 'vendor/rnnoise_simd.wasm' : 'vendor/rnnoise.wasm'), V.ctx.audioWorklet.addModule('vendor/rnnoise-worklet.js')])
      .then(([wasm]) => { AI.wasm = wasm; AI.ready = true; wireMic(); })
      .catch(() => { AI.ready = false; AI.failed = true; if (V.raw && V.cfg.ns) openMic().catch(() => {}); }); // sans IA : on reprend la réduction du navigateur
    return AI.loading;
  }
  // Branche le micro sur la chaîne, avec ou sans l'IA selon le réglage.
  function wireMic() {
    if (!V.rawSrc || !V.g) return;
    try { V.rawSrc.disconnect(); } catch (e) { /* */ }
    if (AI.node) { try { AI.node.disconnect(); AI.node.port.postMessage('destroy'); } catch (e) { /* */ } AI.node = null; }
    // Deux chemins : « sec » (micro brut) et « IA » (RNNoise). Normalement l'IA passe ; quand tu chuchotes, Team Manager eSport bascule
    // un instant sur le chemin sec, sinon RNNoise efface le chuchotement comme un bruit.
    const g = V.g, c = V.ctx;
    if (!g.dryG) {
      g.dryG = c.createGain(); g.wetG = c.createGain(); g.dryG.connect(g.hp); g.wetG.connect(g.hp);
      g.rawAn = c.createAnalyser(); g.rawAn.fftSize = 1024; g.rawAn.smoothingTimeConstant = 0;
      g.rawTd = new Float32Array(1024); g.rawFd = new Float32Array(512);
    }
    V.rawSrc.connect(g.rawAn);
    V.rawSrc.connect(g.dryG);
    if (V.cfg.ai && AI.ready && V.ctx.sampleRate === 48000) {
      try {
        AI.node = new AudioWorkletNode(V.ctx, '@sapphi-red/web-noise-suppressor/rnnoise', { processorOptions: { maxChannels: 1, wasmBinary: AI.wasm.slice(0) } });
        V.rawSrc.connect(AI.node); AI.node.connect(g.wetG);
        g.wetG.gain.value = 1; g.dryG.gain.value = 0; return;
      } catch (e) { AI.node = null; }
    }
    g.wetG.gain.value = 0; g.dryG.gain.value = 1;
  }
  function closeMic() {
    if (V.rawSrc) { try { V.rawSrc.disconnect(); } catch (e) { /* */ } }
    if (AI.node) { try { AI.node.disconnect(); AI.node.port.postMessage('destroy'); } catch (e) { /* */ } AI.node = null; }
    if (V.raw) V.raw.getTracks().forEach((t) => t.stop());
    V.raw = V.rawSrc = null;
  }
  // Volume d'une personne : jusqu'à 500 % (comme Discord monte à 200 %).
  const VOL_MAX = 5;
  function remoteGain(slug) { return V.deaf || V.lmute[slug] ? 0 : Math.min(VOL_MAX, (V.vols[slug] ?? 1) * (V.cfg.outVol ?? 1)); }
  // Les voix des autres sont jouées par un élément audio (et non par Web Audio) : c'est ce son-là que
  // l'annulation d'écho de Windows/Chrome connaît et retire de ton micro. Sinon, avec des haut-parleurs
  // ou un casque fort, ton micro renvoie leurs voix et ils s'entendent en écho.
  function sinkOf(el) { if (V.cfg.out && el.setSinkId) el.setSinkId(V.cfg.out).catch(() => {}); }
  function playRemote(slug, stream) {
    audioCtx();
    const el = new Audio(); el.autoplay = true; el.srcObject = stream; sinkOf(el); el.play().catch(() => {});
    const out = { el, stream, level: meter(stream) };
    setOut(out, remoteGain(slug));
    return out;
  }
  // Jusqu'à 100 % : l'élément audio (l'annulation d'écho le connaît). Au-delà, l'élément se tait et la voix passe par
  // un amplificateur Web Audio suivi d'un limiteur (pas de saturation). Avec des haut-parleurs, un écho reste possible au-delà de 100 %.
  function setOut(o, gv) {
    if (gv <= 1) {
      o.el.muted = false; o.el.volume = Math.max(0, gv);
      if (o.g) o.g.gain.value = 0;
      return;
    }
    if (!o.g) {
      try {
        const c = audioCtx();
        o.src = c.createMediaStreamSource(o.stream);
        o.g = c.createGain();
        o.lim = c.createDynamicsCompressor();
        o.lim.threshold.value = -6; o.lim.knee.value = 0; o.lim.ratio.value = 20; o.lim.attack.value = 0.002; o.lim.release.value = 0.12;
        o.src.connect(o.g); o.g.connect(o.lim); o.lim.connect(c.destination);
      } catch (e) { o.g = null; o.el.muted = false; o.el.volume = 1; return; }
    }
    o.el.muted = true;
    o.g.gain.value = gv;
  }
  function dropOut(o) {
    try { o.el.pause(); o.el.srcObject = null; } catch (e) { /* */ }
    try { if (o.src) o.src.disconnect(); if (o.g) o.g.disconnect(); if (o.lim) o.lim.disconnect(); } catch (e) { /* */ }
  }
  function applyGains() { for (const [s, k] of Object.entries(V.conns)) if (k.out) setOut(k.out, remoteGain(s)); }

  // Détection de la voix, toutes les 20 ms. Pour que le salon n'entende QUE toi :
  // - voisement : une voix a une hauteur (vibration des cordes vocales, 70-400 Hz) ; un clic de clavier, un coup sur
  //   le bureau ou sur le micro n'en ont pas, ils n'ouvrent donc jamais le micro ;
  // - proximité : Team Manager eSport apprend le niveau de TA voix (près du micro). Une voix au fond de la pièce arrive 15 à 30 dB
  //   plus bas : elle n'ouvre pas le micro ;
  // - ouverture : il faut 3 mesures de voix de suite (60 ms), le retard de 80 ms évite de manger le début du mot ;
  // - maintien : une fois ouvert, le micro reste ouvert tant que tu parles (même les consonnes et fins de mots
  //   plus faibles), puis 700 ms après la dernière syllabe : ta voix n'est plus hachée.
  const VAD = { run: 0, nf: -70, rnf: -70, me: -30, learned: 0, lastVoice: -1e9, lastWhisper: -1e9, wrun: 0, dry: false, ds: new Float32Array(256) };
  // Hauteur de la voix : autocorrélation sur le signal ramené à 12 kHz (léger, 20 ms de son).
  function voicing(td, sr) {
    const f = Math.max(1, Math.round(sr / 12000)), ds = VAD.ds, n = Math.min(ds.length, Math.floor(td.length / f));
    let mean = 0;
    for (let i = 0; i < n; i++) { let a = 0; for (let k = 0; k < f; k++) a += td[i * f + k]; ds[i] = a / f; mean += ds[i]; }
    mean /= n;
    for (let i = 0; i < n; i++) ds[i] -= mean;
    const lo = Math.floor(12000 / 400), hi = Math.min(n - 64, Math.ceil(12000 / 70));
    let best = 0;
    for (let lag = lo; lag <= hi; lag++) {
      let xy = 0, xx = 0, yy = 0;
      for (let i = 0; i + lag < n; i++) { const a = ds[i], b = ds[i + lag]; xy += a * b; xx += a * a; yy += b * b; }
      const r = xy / Math.sqrt(xx * yy + 1e-12);
      if (r > best) best = r;
    }
    return best;
  }
  // Décision (testable à part) : renvoie l'état de la porte à partir des mesures d'une trame.
  function vadStep(db, ratio, voiced, now, mode, gate) {
    if (db < VAD.nf) VAD.nf = VAD.nf * 0.7 + db * 0.3; else VAD.nf = Math.min(db, VAD.nf + 0.04);
    // Tant que ta voix n'est pas apprise, seule une voix forte (proche du micro) compte.
    const learned = VAD.learned >= 25;
    const near = learned ? Math.max(VAD.me - 14, -56) : -44;
    const isVoice = voiced > 0.5 && ratio > 0.4;
    let start, keep;
    if (mode === 'manual') {
      start = db > -60 + (gate || 0) && isVoice;
      keep = db > -66 + (gate || 0);
    } else {
      start = db > Math.max(VAD.nf + 9, near) && isVoice;
      keep = db > Math.max(VAD.nf + 5, near - 10);
    }
    // Chuchotement (pas de hauteur de voix) : il faut 160 ms de souffle continu dans la bande de la parole, au-dessus du
    // bruit de fond. Les touches du clavier et les clics sont trop courts et trop aigus ; un ventilateur est appris comme bruit de fond.
    if (mode !== 'off' && V.cfg.whisper !== false) {
      const wdb = VAD.wdb != null ? VAD.wdb : db, wnf = VAD.wnf != null ? VAD.wnf : VAD.nf;
      const wfloor = mode === 'manual' ? -66 + (gate || 0) : wnf + 7;
      const isWh = voiced < 0.5 && VAD.wr > 0.55 && VAD.hr < 0.12 && wdb > wfloor && wdb > -75;
      VAD.wrun = isWh ? (VAD.wrun || 0) + 1 : 0;
      if (VAD.wrun >= 8) { VAD.lastVoice = now; VAD.lastWhisper = now; V.gateUntil = now + 500; }
    }
    // Pendant un chuchotement, le micro brut passe (l'IA l'effacerait) ; l'IA revient dès que tu parles normalement.
    const g = V.g;
    if (g && g.dryG && AI.node) {
      const wh = now - (VAD.lastWhisper || -1e9) < 450 && !(voiced > 0.6);
      if (wh !== VAD.dry) { VAD.dry = wh; const t = V.ctx.currentTime; g.dryG.gain.setTargetAtTime(wh ? 1 : 0, t, 0.03); g.wetG.gain.setTargetAtTime(wh ? 0 : 1, t, 0.03); }
    }
    if (start) VAD.lastVoice = now;
    VAD.run = start ? VAD.run + 1 : 0;
    const open = now < V.gateUntil;
    // Le micro reste ouvert tant que tu parles : sons plus faibles (consonnes, fins de mots) tant qu'une syllabe
    // de ta voix a été entendue il y a moins de 350 ms. Un clic ou un coup, sans voix, ne le garde pas ouvert.
    if (VAD.run >= 3 || (open && keep && now - (VAD.lastVoice || -1e9) < 350)) V.gateUntil = now + 600;
    // Niveau de ta voix (le haut de ta voix normale) : monte vite, redescend lentement, appris seulement quand tu parles.
    if (VAD.run >= 3 && voiced > 0.6 && db > -50) { VAD.me = !VAD.learned ? db : db > VAD.me ? VAD.me * 0.9 + db * 0.1 : VAD.me * 0.995 + db * 0.005; VAD.learned++; }
    if (mode === 'off') return true;
    return now < V.gateUntil;
  }
  function tick() {
    if (!V.g || !V.raw) return;
    const g = V.g, c = V.cfg;
    g.an.getFloatTimeDomainData(g.td);
    let sq = 0; for (const x of g.td) sq += x * x;
    const db = 10 * Math.log10(sq / g.td.length + 1e-12);
    V.level = Math.max(0, Math.min(128, (db + 60) / 60 * 128));
    g.an.getFloatFrequencyData(g.fd);
    const hz = V.ctx.sampleRate / g.an.fftSize;
    let voice = 0, all = 0, wb = 0, hi = 0;
    for (let i = 1; i < g.fd.length; i++) { const f = i * hz; if (f < 100 || f > 12000) continue; const p = Math.pow(10, g.fd[i] / 10); all += p; if (f >= 250 && f <= 3500) voice += p; if (f >= 900 && f <= 5500) wb += p; if (f > 7000) hi += p; }
    const ratio = all > 0 ? voice / all : 0;
    // Chuchotement : souffle sans hauteur, concentré entre 0,9 et 5,5 kHz (un clic de clavier monte bien plus haut).
    // Mesuré sur le micro brut (avant l'IA, qui efface les chuchotements).
    VAD.wr = all > 0 ? wb / all : 0; VAD.hr = all > 0 ? hi / all : 0; VAD.wdb = db;
    if (g.rawAn) {
      g.rawAn.getFloatTimeDomainData(g.rawTd);
      let rs = 0; for (const x of g.rawTd) rs += x * x;
      const rdb = 10 * Math.log10(rs / g.rawTd.length + 1e-12) + 20 * Math.log10(Math.max(0.05, c.gain || 1));
      g.rawAn.getFloatFrequencyData(g.rawFd);
      let ra = 0, rw = 0, rh = 0;
      for (let i = 1; i < g.rawFd.length; i++) { const f = i * hz; if (f < 100 || f > 12000) continue; const p = Math.pow(10, g.rawFd[i] / 10); ra += p; if (f >= 900 && f <= 5500) rw += p; if (f > 7000) rh += p; }
      if (rdb < VAD.rnf) VAD.rnf = VAD.rnf * 0.7 + rdb * 0.3; else VAD.rnf = Math.min(rdb, VAD.rnf + 0.04);
      VAD.wr = ra > 0 ? rw / ra : 0; VAD.hr = ra > 0 ? rh / ra : 0; VAD.wdb = rdb; VAD.wnf = VAD.rnf;
    }
    const voiced = db > -65 ? voicing(g.td, V.ctx.sampleRate) : 0;
    V.gateOpen = vadStep(db, ratio, voiced, performance.now(), c.vad, c.gate);
    const target = (V.mute && !V.monitor) ? 0 : V.gateOpen ? 1 : 0;
    g.gate.gain.setTargetAtTime(target, V.ctx.currentTime, target ? 0.004 : 0.08);
    let ch = false;
    const set = (k, v) => { if (!!V.speaking[k] !== v) { V.speaking[k] = v; ch = true; } };
    if (V.on) {
      set(V.me, !V.mute && V.gateOpen && V.level > 25);
      for (const [s, k] of Object.entries(V.conns)) set(s, !!(k.out && !V.lmute[s] && k.out.level() > 9));
    }
    duckTick();
    if (ch) emit();
  }
  function startTick() { if (!V.timer) V.timer = setInterval(tick, 20); }

  // ---------- Contrôle (micro coupé, caméra, écran…) : un petit canal de données par membre ----------
  function myState() { return { t: 'st', mute: V.mute, deaf: V.deaf, cam: !!V.cam, screen: !!V.screen, q: V.cfg.recvQ || 'auto' }; }
  // Envoi d'un message d'un module de l'app à tout le salon (ou à une seule personne).
  function appSend(m, to) {
    let n = 0;
    for (const [s, k] of Object.entries(V.conns)) {
      if (to && s !== to) continue;
      if (k.ctl && k.ctl.open) { try { k.ctl.send({ t: 'app', m }); n++; } catch (e) { /* */ } }
    }
    return n;
  }
  function broadcast() { for (const k of Object.values(V.conns)) if (k.ctl && k.ctl.open) { try { k.ctl.send(myState()); } catch (e) { /* */ } } }
  function bindCtl(slug, dc) {
    const k = V.conns[slug];
    if (!k) { try { dc.close(); } catch (e) { /* */ } return; }
    if (k.ctl && k.ctl !== dc) { try { k.ctl.close(); } catch (e) { /* */ } }
    k.ctl = dc;
    dc.on('open', () => { try { dc.send(myState()); } catch (e) { /* */ } if (V.onPeer) V.onPeer(slug); });
    if (dc.open && V.onPeer) setTimeout(() => V.onPeer && V.onPeer(slug), 0);
    dc.on('data', (msg) => {
      // Messages des modules de l'app (tableau tactique…) : transmis tels quels.
      if (msg && msg.t === 'app') { if (V.onApp) V.onApp(slug, msg.m); return; }
      // Un spectateur demande le son de mon partage d'écran : c'est moi qui décide (fenêtre de confirmation).
      if (msg && msg.t === 'snd?' && V.screen && V.onSndReq) { V.onSndReq(slug); return; }
      // Un spectateur qui avait arrêté de regarder veut revoir mon écran : on lui renvoie le flux.
      if (msg && msg.t === 'resend' && V.screen) { closeVout(slug, 'screen'); setTimeout(() => sendVideo(slug, 'screen'), 300); return; }
      const kk = V.conns[slug]; if (!kk || !msg || msg.t !== 'st') return;
      const qBefore = kk.remote && kk.remote.q;
      kk.remote = { mute: !!msg.mute, deaf: !!msg.deaf, cam: !!msg.cam, screen: !!msg.screen, q: ['auto', 'high', 'medium', 'low'].includes(msg.q) ? msg.q : 'auto' };
      if (kk.remote.q !== qBefore) { retune('screen'); retune('cam'); }
      if (!msg.cam) closeVin(slug, 'cam');
      if (!msg.screen) closeVin(slug, 'screen');
      emit();
    });
    dc.on('close', () => { const kk = V.conns[slug]; if (kk && kk.ctl === dc) kk.ctl = null; });
  }

  // ---------- Vidéo : un appel à part par flux (caméra, écran), lancé par celui qui montre ----------
  function closeVin(slug, kind) {
    const key = slug + ':' + kind; const v = V.vin[key]; if (!v) return;
    dropSnd(v); delete V.vin[key]; try { v.call.close(); } catch (e) { /* */ } emit();
  }
  // Son des streams : chacun choisit s'il l'entend (réglage par défaut) et son volume, stream par stream.
  const SV_KEY = 'fire.vocal.svol';
  V.svol = rd(SV_KEY, {});
  function streamGain(key) {
    const slug = key.split(':')[0];
    const o = V.svol[slug] || {};
    const on = o.on == null ? V.cfg.streamSound !== false : o.on;
    return V.deaf || !on ? 0 : (o.vol ?? 0.8) * (V.duckF || 1);
  }
  // Atténuation : quand quelqu'un parle dans le salon, le son des streams baisse (réglable), puis remonte doucement.
  V.duckF = 1;
  function duckTick() {
    const talking = V.cfg.duck !== false && Object.values(V.speaking).some(Boolean);
    const target = talking ? 1 - Math.max(0, Math.min(1, V.cfg.duckAmt ?? 0.5)) : 1;
    if (Math.abs(target - V.duckF) < 0.01) return;
    // Descente rapide quand quelqu'un parle, remontée douce ensuite.
    V.duckF = target < V.duckF ? Math.max(target, V.duckF - 0.25) : Math.min(target, V.duckF + 0.04);
    applyStreamGains();
  }
  // Arrêter de regarder un stream (on ne le reçoit plus du tout) ou le regarder de nouveau.
  V.unwatch = {};
  function watchStream(slug, on) {
    if (on) {
      delete V.unwatch[slug];
      const k = V.conns[slug];
      if (k && k.ctl && k.ctl.open) { try { k.ctl.send({ t: 'resend' }); } catch (e) { /* */ } }
    } else { V.unwatch[slug] = true; closeVin(slug, 'screen'); }
    emit();
  }
  function dropSnd(v) { if (v && v.snd) { try { v.snd.el.pause(); v.snd.el.srcObject = null; } catch (e) { /* */ } v.snd = null; } }
  function applyStreamGains() { for (const [k, v] of Object.entries(V.vin)) if (v.snd) v.snd.el.volume = Math.min(1, streamGain(k)); }
  // Demander le son du stream à celui qui partage (il doit accepter).
  function requestSound(slug) {
    const k = V.conns[slug];
    if (!k || !k.ctl || !k.ctl.open) return false;
    try { k.ctl.send({ t: 'snd?' }); return true; } catch (e) { return false; }
  }
  // Ajoute le son du PC à mon partage en cours : on relance la capture du même écran, avec le son.
  async function addScreenSound() {
    if (!V.screen || V.screen.getAudioTracks().length) return;
    const src = V.screenSrc;
    stopScreen();
    await new Promise((r) => setTimeout(r, 300));
    await startScreen(src, true);
  }
  function setStreamSound(slug, patch) { V.svol[slug] = Object.assign({}, V.svol[slug] || {}, patch); wr(SV_KEY, V.svol); applyStreamGains(); emit(); }
  function closeVout(slug, kind) {
    for (const key of Object.keys(V.vout)) {
      const [s, k] = key.split(':');
      if ((slug == null || s === slug) && (kind == null || k === kind)) { try { V.vout[key].close(); } catch (e) { /* */ } delete V.vout[key]; }
    }
    retune('cam'); retune('screen');
  }
  // Réglage de l'envoi vidéo, recalculé quand le nombre de spectateurs change.
  // Chaque spectateur reçoit sa propre copie (et son propre encodage) : à plusieurs, on partage un budget
  // d'envoi et on baisse un peu la définition, sinon la connexion sature et l'image prend du retard et saccade.
  // Ma connexion (réglage « Ma connexion internet ») : budget d'envoi total pour tous les spectateurs,
  // et débit de la voix. Une petite connexion garde une image fluide en baissant la définition.
  const NET = { fibre: { up: 14000000, voice: 64000, music: 128000 }, auto: { up: 9000000, voice: 64000, music: 128000 },
    moyenne: { up: 4000000, voice: 40000, music: 96000 }, petite: { up: 1800000, voice: 28000, music: 64000 } };
  const net = () => NET[V.cfg.net] || NET.auto;
  // Définition envoyée : choisie par celui qui partage (petit PC : 720p ou 480p = beaucoup moins de calcul).
  // En Auto, Team Manager eSport part en 1080p et descend tout seul si le PC n'arrive plus à encoder.
  const RES = { auto: 1080, 1080: 1080, 720: 720, 480: 480 };
  const resMax = () => (V.cfg.screenRes === 'auto' || !V.cfg.screenRes ? (V.autoRes || 1080) : (RES[V.cfg.screenRes] || 1080));
  // Qualité par spectateur : chacun reçoit sa propre copie, on l'adapte donc à SA connexion.
  // Le spectateur choisit (Haute, Moyenne 720p, Faible connexion 480p) ou laisse en Auto : Team Manager eSport mesure alors
  // la connexion vers lui (débit disponible, retard, pertes) et baisse ou remonte la qualité tout seul.
  // On baisse d'abord la définition et le débit, pas les images/s : le jeu reste fluide même sur une petite connexion.
  const QLV = [{ maxH: 4320, rate: Infinity, fps: Infinity }, { maxH: 720, rate: 3000000, fps: Infinity }, { maxH: 480, rate: 1100000, fps: 60 }, { maxH: 360, rate: 550000, fps: 30 }];
  const QFIX = { high: 0, medium: 1, low: 2 };
  V.qlvl = {}; V.qbad = {}; V.qgood = {};
  function levelFor(slug) {
    const q = (V.conns[slug] && V.conns[slug].remote && V.conns[slug].remote.q) || 'auto';
    return q in QFIX ? QFIX[q] : (V.qlvl[slug] || 0);
  }
  function videoPlan(kind, slug) {
    const fps = kind === 'cam' ? 24 : (V.cfg.screenFps || 15);
    const viewers = Math.max(1, Object.keys(V.vout).filter((k) => k.endsWith(':' + kind)).length);
    const tr0 = kind === 'screen' && V.screen && V.screen.getVideoTracks()[0];
    const capH = Math.min(resMax(), (tr0 && tr0.getSettings && tr0.getSettings().height) || 1080);
    // Débit utile selon la définition : 720p60 ≈ 3 Mb/s, 480p60 ≈ 1,5 Mb/s (au lieu de 5 Mb/s en 1080p60).
    const resF = capH <= 480 ? 0.32 : capH <= 720 ? 0.6 : 1;
    const want = kind === 'cam' ? 450000 : Math.round((fps >= 120 ? 8000000 : fps >= 60 ? 5000000 : fps >= 30 ? 3000000 : 1800000) * resF);
    const floor = kind === 'cam' ? 150000 : Math.min(1200000, Math.round(net().up * 0.5));
    let rate = Math.max(floor, Math.min(want, Math.floor(net().up / viewers)));
    let scale = kind === 'cam' ? 1 : viewers >= 4 ? 2 : viewers >= 3 ? 1.5 : 1;
    let mfps = fps;
    const lv = QLV[levelFor(slug)];
    if (kind === 'screen') {
      const tr = V.screen && V.screen.getVideoTracks()[0];
      const srcH = (tr && tr.getSettings && tr.getSettings().height) || 1080;
      if (srcH / scale > lv.maxH) scale = srcH / lv.maxH;
      if (srcH / scale > resMax()) scale = srcH / resMax();
      rate = Math.min(rate, lv.rate); mfps = Math.min(fps, lv.fps);
    } else if (levelFor(slug) >= 2) { rate = 200000; scale = 1.5; }
    // Jeu en direct : on garde la fluidité (images/s) ; texte et replays à 15 images/s : on garde la netteté.
    return { rate, fps: mfps, scale, pref: kind === 'cam' || fps >= 30 ? 'maintain-framerate' : 'maintain-resolution' };
  }
  function tuneSender(call, kind, slug) {
    const pc = call && call.peerConnection; if (!pc || pc.connectionState !== 'connected') return;
    const pl = videoPlan(kind, slug);
    pc.getSenders().forEach((sd) => {
      if (!sd.track || sd.track.kind !== 'video') return;
      const p = sd.getParameters(); p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
      p.encodings[0].maxBitrate = pl.rate; p.encodings[0].maxFramerate = pl.fps; p.encodings[0].scaleResolutionDownBy = pl.scale;
      p.degradationPreference = pl.pref;
      sd.setParameters(p).catch(() => {});
    });
  }
  function retune(kind) { for (const [key, call] of Object.entries(V.vout)) if (key.endsWith(':' + kind)) tuneSender(call, kind, key.split(':')[0]); }
  // Mode Auto : toutes les 2 s, on regarde la connexion vers chaque spectateur de notre écran.
  async function adapt() {
    for (const [key, call] of Object.entries(V.vout)) {
      const [slug, kind] = key.split(':');
      if (kind !== 'screen' || !call.peerConnection || levelFor(slug) !== (V.qlvl[slug] || 0)) continue;
      // Les 12 premières secondes, le débit monte en puissance : on ne juge pas encore la connexion.
      if (!call.__t0) call.__t0 = Date.now();
      if (Date.now() - call.__t0 < 12000) continue;
      const q = (V.conns[slug] && V.conns[slug].remote && V.conns[slug].remote.q) || 'auto';
      if (q !== 'auto') continue;
      let avail = 0, rtt = 0, lost = 0, limit = '', sentH = 0;
      try {
        const st = await call.peerConnection.getStats();
        st.forEach((x) => {
          if (x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded') { avail = x.availableOutgoingBitrate || avail; rtt = x.currentRoundTripTime || rtt; }
          if (x.type === 'remote-inbound-rtp' && x.kind === 'video') { lost = x.fractionLost || 0; rtt = Math.max(rtt, x.roundTripTime || 0); }
          if (x.type === 'outbound-rtp' && x.kind === 'video') { limit = x.qualityLimitationReason || ''; sentH = x.frameHeight || sentH; }
        });
      } catch (e) { continue; }
      cpuWatch(limit === 'cpu');
      const lv = V.qlvl[slug] || 0;
      const plan = videoPlan('screen', slug);
      const bad = (avail && avail < plan.rate * 0.6 && limit === 'bandwidth') || rtt > 0.35 || lost > 0.05;
      const up = QLV[Math.max(0, lv - 1)];
      const good = lv > 0 && avail > Math.min(up.rate === Infinity ? 4000000 : up.rate, 4000000) * 1.5 && rtt < 0.15 && lost < 0.01 && limit !== 'bandwidth';
      V.qbad[slug] = bad ? (V.qbad[slug] || 0) + 1 : 0;
      V.qgood[slug] = good ? (V.qgood[slug] || 0) + 1 : 0;
      if (V.qbad[slug] >= 3 && lv < QLV.length - 1) { V.qlvl[slug] = lv + 1; V.qbad[slug] = 0; tuneSender(call, 'screen', slug); }
      else if (V.qgood[slug] >= 6) { V.qlvl[slug] = lv - 1; V.qgood[slug] = 0; tuneSender(call, 'screen', slug); }
    }
  }
  // Petit PC : l'encodage sature le processeur (image qui saccade pour tout le monde).
  // En Auto, on baisse la définition envoyée (1080p → 720p → 480p) ; sinon on le signale une fois.
  V.cpuBad = 0;
  function cpuWatch(bad) {
    V.cpuBad = bad ? V.cpuBad + 1 : Math.max(0, V.cpuBad - 1);
    if (V.cpuBad < 4 || !V.screen) return;
    V.cpuBad = 0;
    if (V.cfg.screenRes === 'auto' || !V.cfg.screenRes) {
      const cur = V.autoRes || 1080;
      if (cur <= 480) return;
      V.autoRes = cur > 720 ? 720 : 480;
      applyRes(); retune('screen');
      V.note = `Ton PC avait du mal à envoyer ton écran : Team Manager eSport est passé en ${V.autoRes}p pour garder l’image fluide.`; emit();
    } else if (!V.cpuTold) {
      V.cpuTold = true;
      V.note = 'Ton PC a du mal à envoyer ton écran : choisis une définition plus petite (720p ou 480p) dans Réglages › Caméra et écran.'; emit();
    }
  }
  function applyRes() {
    if (!V.screen) return;
    const hMax = resMax();
    V.screen.getVideoTracks().forEach((t) => t.applyConstraints({ frameRate: { ideal: V.cfg.screenFps || 15, max: V.cfg.screenFps || 15 }, height: { max: hMax }, width: { max: Math.round(hMax * 16 / 9) } }).catch(() => {}));
  }
  setInterval(() => { if (V.on && V.screen) adapt(); }, 2000);
  function capBitrate(call, kind) {
    const pc = call.peerConnection; if (!pc) return;
    pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'connected') retune(kind); });
  }
  // Encodage matériel : on propose d'abord le H.264 (la carte graphique s'en charge sur presque tous les PC),
  // ce qui évite que le processeur sature et que l'image saccade.
  // Opus en haute qualité : débit plus élevé (64 kb/s pour la voix, 128 kb/s stéréo pour le son d'un stream),
  // correction des paquets perdus (useinbandfec) et pas de coupure entre les mots (usedtx=0).
  function opusHQ(sdp, music) {
    try {
      const pt = (sdp.match(/a=rtpmap:(\d+) opus\/48000/i) || [])[1];
      if (!pt) return sdp;
      const want = { maxaveragebitrate: music ? net().music : net().voice, useinbandfec: 1, usedtx: 0, maxplaybackrate: 48000 };
      if (music) { want.stereo = 1; want['sprop-stereo'] = 1; }
      const re = new RegExp('a=fmtp:' + pt + ' ([^\r\n]*)');
      if (!re.test(sdp)) return sdp.replace(new RegExp('(a=rtpmap:' + pt + ' opus/48000[^\r\n]*)'), '$1\r\na=fmtp:' + pt + ' ' + Object.entries(want).map(([k, v]) => k + '=' + v).join(';'));
      return sdp.replace(re, (all, params) => {
        const kv = Object.fromEntries(params.split(';').filter(Boolean).map((x) => x.trim().split('=')));
        Object.assign(kv, want);
        return 'a=fmtp:' + pt + ' ' + Object.entries(kv).map(([k, v]) => k + '=' + v).join(';');
      });
    } catch (e) { return sdp; }
  }
  const voiceSdp = (sdp) => opusHQ(sdp, false);
  const videoSdp = (sdp) => opusHQ(preferH264(sdp), true);
  function preferH264(sdp) {
    try {
      const lines = sdp.split('\r\n');
      const mi = lines.findIndex((l) => l.startsWith('m=video'));
      if (mi < 0) return sdp;
      const h264 = lines.filter((l) => /^a=rtpmap:\d+ H264\/90000/.test(l)).map((l) => l.match(/^a=rtpmap:(\d+)/)[1])
        .filter((pt) => lines.some((l) => l.startsWith('a=fmtp:' + pt + ' ') && /packetization-mode=1/.test(l)));
      if (!h264.length) return sdp;
      const parts = lines[mi].split(' ');
      const head = parts.slice(0, 3), pts = parts.slice(3);
      lines[mi] = head.concat(h264.filter((x) => pts.includes(x)), pts.filter((x) => !h264.includes(x))).join(' ');
      return lines.join('\r\n');
    } catch (e) { return sdp; }
  }
  // Côté spectateur : on demande au navigateur de garder le moins de retard possible avant d'afficher l'image.
  function lowLatency(call) {
    const pc = call && call.peerConnection; if (!pc) return;
    pc.getReceivers().forEach((r) => { try { if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0; if ('playoutDelayHint' in r) r.playoutDelayHint = 0; } catch (e) { /* ancien navigateur */ } });
  }
  function sendVideo(slug, kind) {
    const stream = kind === 'cam' ? V.cam : V.screen;
    const key = slug + ':' + kind;
    if (!stream || V.vout[key] || !V.conns[slug] || !V.conns[slug].out) return;
    const call = V.peer.call(pid(slug), stream, { metadata: { s: V.me, k: kind }, sdpTransform: videoSdp });
    if (!call) return;
    V.vout[key] = call;
    capBitrate(call, kind);
    retune(kind);
    const gone = () => { if (V.vout[key] === call) { delete V.vout[key]; retune(kind); } };
    call.on('close', gone);
    call.on('error', gone);
  }
  function takeVideo(from, kind, call) {
    if (!V.conns[from] || (kind === 'screen' && V.unwatch[from])) { try { call.close(); } catch (e) { /* */ } return; }
    const key = from + ':' + kind;
    if (V.vin[key]) { try { V.vin[key].call.close(); } catch (e) { /* */ } }
    V.vin[key] = { call, stream: null };
    call.answer(undefined, { sdpTransform: videoSdp });
    call.on('stream', (st) => {
      lowLatency(call);
      const vin = V.vin[key];
      if (!vin || vin.call !== call) return;
      vin.stream = st;
      // Son du stream (si celui qui partage a coché « son de mon PC ») : il passe par son propre volume.
      if (st.getAudioTracks().length && !vin.snd) {
        const el = new Audio(); el.autoplay = true; el.srcObject = new MediaStream(st.getAudioTracks()); el.volume = Math.min(1, streamGain(key)); sinkOf(el); el.play().catch(() => {});
        vin.snd = { el };
      }
      emit();
    });
    const done = () => { if (V.vin[key] && V.vin[key].call === call) { dropSnd(V.vin[key]); delete V.vin[key]; emit(); } };
    call.on('close', done); call.on('error', done);
    const pc = call.peerConnection;
    if (pc) pc.addEventListener('iceconnectionstatechange', () => { if (/failed|closed/.test(pc.iceConnectionState)) done(); });
  }
  function shareAll(kind) { for (const [s, k] of Object.entries(V.conns)) if (k.out) sendVideo(s, kind); }

  async function startCam() {
    if (!V.on || V.cam) return;
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        deviceId: V.cfg.cam ? { exact: V.cfg.cam } : undefined, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 } } });
      V.cam = st; st.getVideoTracks().forEach((t) => { t.onended = stopCam; });
      shareAll('cam'); broadcast(); emit();
    } catch (e) { V.err = e && e.name === 'NotAllowedError' ? 'accès à la caméra refusé (Windows › Confidentialité › Caméra)' : e && e.name === 'NotFoundError' ? 'aucune caméra trouvée' : 'caméra indisponible'; emit(); }
  }
  function stopCam() {
    if (!V.cam) return;
    V.cam.getTracks().forEach((t) => t.stop()); V.cam = null;
    closeVout(null, 'cam'); broadcast(); emit();
  }
  // Partage d'écran : l'app choisit l'écran ou la fenêtre (window.fire.screen), puis le navigateur capture.
  async function startScreen(sourceId, withAudio) {
    if (!V.on || V.screen) return;
    try {
      const fs = window.fire && window.fire.screen;
      const audio = !!withAudio && !!fs;
      const fps = V.cfg.screenFps || 15;
      V.autoRes = 0; V.cpuBad = 0; V.cpuTold = false;
      const hMax = resMax();
      const video = { frameRate: { ideal: fps, max: fps }, width: { max: Math.round(hMax * 16 / 9) }, height: { max: hMax } };
      // Le son du PC est capté SANS le son de Team Manager eSport (voix du salon, sons de l'app, streams regardés) : piste séparée,
      // comme Discord. Windows trop ancien : on retombe sur « tout le son du PC » et on le signale.
      const own = audio && fs.ownAudio ? await fs.ownAudio().catch(() => false) : false;
      const grab = async (restrict) => {
        if (fs && sourceId) await fs.pick(sourceId, audio);
        return navigator.mediaDevices.getDisplayMedia({ audio: audio ? (restrict ? { restrictOwnAudio: true, suppressLocalAudioPlayback: false } : true) : false, video });
      };
      let st;
      try { st = await grab(own); } catch (e) { if (!own || (e && e.name === 'AbortError')) throw e; st = await grab(false); }
      const at = st.getAudioTracks()[0];
      let iso = false;
      try { iso = !!(at && at.getSettings().restrictOwnAudio); } catch (e) { /* ancien moteur */ }
      V.screenMix = !!at && !iso;
      st.getVideoTracks().forEach((t) => { t.contentHint = fps > 20 ? 'motion' : 'detail'; t.onended = stopScreen; });
      V.screen = st; V.screenSrc = sourceId; V.screenVideo = video; shareAll('screen'); broadcast(); emit();
    } catch (e) { if (!(e && e.name === 'AbortError')) { V.err = 'partage d’écran impossible'; emit(); } }
  }
  // Changer de fenêtre sans couper le partage (suivre une application, comme OBS) : seule l'image change,
  // le son du PC continue, et les coéquipiers ne voient qu'un changement d'image.
  async function switchScreen(sourceId) {
    if (!V.screen || !sourceId || sourceId === V.screenSrc || V.switching) return false;
    const fs = window.fire && window.fire.screen; if (!fs) return false;
    V.switching = true;
    try {
      await fs.pick(sourceId, false);
      const st = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: V.screenVideo || { frameRate: { ideal: 15, max: 15 } } });
      const nv = st.getVideoTracks()[0]; if (!nv) return false;
      const old = V.screen.getVideoTracks()[0];
      nv.contentHint = old ? old.contentHint : 'detail'; nv.onended = stopScreen;
      for (const [key, call] of Object.entries(V.vout)) {
        if (!key.endsWith(':screen')) continue;
        const pc = call && call.peerConnection; if (!pc) continue;
        for (const snd of pc.getSenders()) if (snd.track && snd.track.kind === 'video') { try { await snd.replaceTrack(nv); } catch (e) { /* */ } }
      }
      if (old) { old.onended = null; old.stop(); }
      V.screen = new MediaStream([nv, ...V.screen.getAudioTracks()]);
      V.screenSrc = sourceId; emit();
      return true;
    } catch (e) { return false; } finally { V.switching = false; }
  }
  function stopScreen() {
    if (!V.screen) return;
    V.screen.getTracks().forEach((t) => t.stop()); V.screen = null;
    closeVout(null, 'screen'); broadcast(); emit();
  }

  // ---------- Connexions voix ----------
  function drop(slug, sound) {
    const k = V.conns[slug]; if (!k) return;
    delete V.conns[slug]; delete V.speaking[slug];
    kill(k.call);
    if (k.ctl) kill(k.ctl);
    if (k.out) dropOut(k.out);
    closeVout(slug, null); closeVin(slug, 'cam'); closeVin(slug, 'screen');
    if (sound && k.out) blip(false);
    emit();
  }
  function watch(slug, call) {
    const pc = call.peerConnection;
    let lost = null;
    const check = () => {
      if (V.conns[slug] && V.conns[slug].call !== call) return;
      const st = pc && pc.iceConnectionState;
      if (st === 'failed' || st === 'closed') drop(slug, true);
      else if (st === 'disconnected') { clearTimeout(lost); lost = setTimeout(() => { if (pc.iceConnectionState === 'disconnected') drop(slug, true); }, 6000); }
      else if (st === 'connected' || st === 'completed') clearTimeout(lost);
    };
    if (pc) pc.addEventListener('iceconnectionstatechange', check);
    call.on('stream', (st) => {
      const k = V.conns[slug]; if (!k || k.call !== call || k.out) return;
      k.out = playRemote(slug, st); blip(true);
      // Le plus petit pseudo ouvre le canal de contrôle ; on envoie aussi nos vidéos en cours au nouvel arrivant.
      if (V.me < slug && !k.ctl) bindCtl(slug, V.peer.connect(pid(slug), { metadata: { s: V.me, k: 'ctl' }, reliable: true }));
      if (V.cam) sendVideo(slug, 'cam');
      if (V.screen) sendVideo(slug, 'screen');
      emit();
    });
    call.on('close', () => { if (V.conns[slug] && V.conns[slug].call === call) drop(slug, true); });
    call.on('error', () => { if (V.conns[slug] && V.conns[slug].call === call) drop(slug, false); });
  }
  // Deux membres qui arrivent en même temps s'appellent l'un l'autre : on garde l'appel lancé par le plus petit pseudo.
  function keep(slug, call, outgoing) {
    const cur = V.conns[slug];
    if (cur) {
      // Un appel à nous resté sans réponse depuis plus de 4 s est périmé (lancé avant que l'autre soit connecté) : on prend le sien.
      const stale = !cur.out && cur.mine && Date.now() - cur.t > 4000;
      const mineWins = V.me < slug && !stale;
      if (cur.out || (outgoing && !mineWins) || (!outgoing && mineWins)) { try { call.close(); } catch (e) { /* */ } return false; }
      drop(slug, false);
    }
    V.conns[slug] = { call, out: null, mine: outgoing, t: Date.now(), ctl: null, remote: {} };
    watch(slug, call); emit();
    // Membre absent (ou PC injoignable) : pas de voix au bout de 25 s, on libère la place pour réessayer plus tard.
    setTimeout(() => { const k = V.conns[slug]; if (k && k.call === call && !k.out) drop(slug, false); }, 25000);
    return true;
  }
  // Membre pas connecté : le serveur répond tout de suite, on libère sa place pour pouvoir l'accueillir quand il arrive.
  function unavailable(e) {
    const m = String((e && e.message) || '').match(/firelol-[a-f0-9]+-[A-Za-z0-9]+/);
    const s = m && slugOf(m[0]);
    if (s && V.conns[s] && !V.conns[s].out) drop(s, false);
  }
  function ring(slug) {
    if (!V.on || slug === V.me || V.conns[slug]) return;
    const call = V.peer.call(pid(slug), V.g.send.stream, { metadata: { s: V.me, k: 'voice' }, sdpTransform: voiceSdp });
    if (call) keep(slug, call, true);
  }

  async function join(opts) {
    if (V.on || V.joining) return;
    V.joining = true; V.err = ''; emit();
    try {
      if (!window.Peer) throw new Error('module vocal absent');
      V.me = opts.me; V.ids = [...new Set(opts.ids.concat(opts.me))]; V.room = opts.room || 'equipe';
      V.prefix = 'firelol-' + (await sha('FIRE-vocal:' + opts.code.trim().toUpperCase())).slice(0, 24) + '-';
      if (!V.raw) await openMic();
      startTick();
      // Après un plantage ou une relance rapide, l'ancienne connexion peut garder notre adresse quelques secondes : on réessaie.
      const open = () => new Promise((ok, ko) => {
        const p = new window.Peer(pid(V.me), { debug: 0, config: { iceServers: ICE } });
        const t = setTimeout(() => ko(new Error('serveur de connexion injoignable')), 15000);
        p.on('open', () => { clearTimeout(t); ok(p); });
        p.on('error', (e) => {
          clearTimeout(t);
          if (e.type === 'unavailable-id') { try { p.destroy(); } catch (x) { /* */ } ko(new Error('tu es déjà dans le salon depuis un autre PC ou une autre fenêtre')); }
          else if (e.type === 'peer-unavailable') unavailable(e);
          else if (!V.on) ko(new Error(e.type === 'network' || e.type === 'server-error' ? 'serveur de connexion injoignable' : (e.message || e.type)));
        });
      });
      for (let k = 0; ; k++) {
        try { V.peer = await open(); break; } catch (e) {
          if (k >= 4 || !/autre PC/.test(e.message)) throw e;
          await new Promise((r) => setTimeout(r, 4000));
        }
      }
      V.on = true;
      V.peer.on('call', (call) => {
        const from = slugOf(call.peer);
        if (!from || from === V.me) { try { call.close(); } catch (e) { /* */ } return; }
        const kind = call.metadata && call.metadata.k;
        if (kind === 'cam' || kind === 'screen') return takeVideo(from, kind, call);
        if (keep(from, call, false)) call.answer(V.g.send.stream, { sdpTransform: voiceSdp });
      });
      V.peer.on('connection', (dc) => {
        const from = slugOf(dc.peer);
        if (!from || from === V.me) { try { dc.close(); } catch (e) { /* */ } return; }
        bindCtl(from, dc);
      });
      V.peer.on('disconnected', () => { if (V.on) setTimeout(() => { try { if (V.on && V.peer && V.peer.disconnected) V.peer.reconnect(); } catch (e) { /* */ } }, 2000); });
      V.ids.forEach(ring);
      // Toutes les 20 s, on rappelle ceux qui ne sont pas là : un membre qui revient après une coupure est retrouvé.
      V.probe = setInterval(() => V.ids.forEach(ring), 20000);
      blip(true);
      presenceLoop();
    } catch (e) {
      // Trop de connexions WebRTC ouvertes : on libère celles du hall, puis on réessaie une fois.
      if (!opts._retry && /so many PeerConnections/i.test(String((e && e.message) || e))) {
        cleanup(); pcLimit(e); V.joining = false; emit();
        setTimeout(() => join({ ...opts, _retry: true }), 1500);
        return;
      }
      V.err = (e && e.name === 'NotAllowedError') ? 'accès au micro refusé (Windows › Paramètres › Confidentialité › Microphone)' : (e && e.name === 'NotFoundError') ? 'aucun micro trouvé' : (e && e.message) || String(e);
      cleanup();
    }
    V.joining = false; emit();
  }
  function cleanup() {
    clearInterval(V.probe); V.probe = null;
    stopCam(); stopScreen();
    Object.keys(V.conns).forEach((s) => drop(s, false));
    if (V.peer) { try { V.peer.destroy(); } catch (e) { /* */ } }
    V.peer = null; V.on = false; V.speaking = {}; V.unwatch = {};
    if (!V.monitor) { closeMic(); clearInterval(V.timer); V.timer = null; V.level = 0; }
  }
  function leave() { if (!V.on) return; if (V.testHold) { try { V.g.gate.connect(V.g.send); } catch (e) { /* */ } V.testHold = null; } blip(false); clearInterval(L.beat); beacon(false); cleanup(); emit(); }

  // ---------- Réglages ----------
  function setMute(m) { if (V.testHold) { V.testHold.mute = !!m; if (!m) V.testHold.deaf = false; emit(); return; } V.mute = !!m; if (!V.mute && V.deaf) { V.deaf = false; applyGains(); } broadcast(); emit(); }
  function setDeaf(d) { if (V.testHold) { V.testHold.deaf = !!d; V.testHold.mute = !!d; emit(); return; } V.deaf = !!d; V.mute = V.deaf; applyGains(); applyStreamGains(); broadcast(); emit(); }
  function setVol(slug, v) { V.vols[slug] = v; wr(VOL_KEY, V.vols); applyGains(); emit(); }
  function setLocalMute(slug, m) { if (m) V.lmute[slug] = true; else delete V.lmute[slug]; wr(LMUTE_KEY, V.lmute); applyGains(); emit(); }
  async function setCfg(patch) {
    const old = V.cfg; V.cfg = Object.assign({}, old, patch); wr(CFG_KEY, V.cfg);
    const c = V.cfg;
    if (V.g) {
      V.g.inGain.gain.value = c.gain; V.g.master.gain.value = c.outVol; V.g.hp.frequency.value = c.hp ? 75 : 1; V.g.hp2.frequency.value = c.hp ? 75 : 1;
      if (c.clarity !== old.clarity) clarity(V.g, c.clarity);
      if (FX.node && (c.keys !== old.keys || c.clarity !== old.clarity)) FX.node.port.postMessage({ keys: c.keys, dry: c.clarity });
      if (c.out !== old.out && V.ctx.setSinkId) V.ctx.setSinkId(c.out || '').catch(() => {});
      if (c.out !== old.out) { for (const k of Object.values(V.conns)) if (k.out && k.out.el.setSinkId) k.out.el.setSinkId(c.out || '').catch(() => {}); for (const x of Object.values(V.vin)) if (x.snd && x.snd.el.setSinkId) x.snd.el.setSinkId(c.out || '').catch(() => {}); }
      if (c.outVol !== old.outVol) { applyGains(); applyStreamGains(); }
    }
    if (c.ai !== old.ai) wireMic();
    if (c.recvQ !== old.recvQ) broadcast();
    if (c.streamSound !== old.streamSound || c.duck !== old.duck || c.duckAmt !== old.duckAmt) applyStreamGains();
    if (V.g && c.vad !== old.vad) V.g.delay.delayTime.value = c.vad === 'off' ? 0 : 0.08;
    if (V.raw && (c.mic !== old.mic || c.ns !== old.ns || c.ec !== old.ec || c.agc !== old.agc || c.ai !== old.ai)) {
      try { await openMic(); } catch (e) { V.err = 'ce micro ne répond pas'; }
    }
    if (V.cam && c.cam !== old.cam) { stopCam(); startCam(); }
    // Qualité du partage changée en plein partage : on l'applique tout de suite.
    if (V.screen && (c.screenFps !== old.screenFps || c.screenRes !== old.screenRes)) {
      if (c.screenRes !== old.screenRes) { V.autoRes = 0; V.cpuTold = false; }
      V.screen.getVideoTracks().forEach((t) => { t.contentHint = c.screenFps > 20 ? 'motion' : 'detail'; });
      applyRes();
      retune('screen');
    }
    if (c.net !== old.net) { retune('screen'); retune('cam'); }
    emit();
  }
  // « Tester mon micro » : tu t'entends (avec les réglages), même hors du salon.
  async function setMonitor(on) {
    try {
      if (on) {
        if (!V.raw) await openMic();
        // En plein appel : pendant le test, le salon ne t'entend plus et tu n'entends plus le salon (micro et casque coupés).
        if (V.on && !V.testHold) {
          V.testHold = { mute: V.mute, deaf: V.deaf };
          try { V.g.gate.disconnect(V.g.send); } catch (e) { /* */ }
          V.deaf = true; V.mute = true; applyGains(); applyStreamGains(); broadcast();
        }
        startTick(); V.g.gate.connect(V.g.master); V.monitor = true;
      } else if (V.monitor) {
        try { V.g.gate.disconnect(V.g.master); } catch (e) { /* */ }
        V.monitor = false;
        if (V.testHold) {
          const h = V.testHold; V.testHold = null;
          try { V.g.gate.connect(V.g.send); } catch (e) { /* */ }
          V.mute = h.mute; V.deaf = h.deaf; applyGains(); applyStreamGains(); broadcast();
        }
        if (!V.on) { closeMic(); clearInterval(V.timer); V.timer = null; V.level = 0; }
      }
    } catch (e) { V.err = e && e.name === 'NotAllowedError' ? 'accès au micro refusé (Windows › Paramètres › Confidentialité › Microphone)' : 'micro indisponible'; V.monitor = false; }
    emit();
  }
  async function devices() {
    try {
      const d = await navigator.mediaDevices.enumerateDevices();
      const f = (k) => d.filter((x) => x.kind === k && x.deviceId && x.deviceId !== 'default' && x.deviceId !== 'communications');
      return { mics: f('audioinput'), outs: f('audiooutput'), cams: f('videoinput') };
    } catch (e) { return { mics: [], outs: [], cams: [] }; }
  }

  // ---------- Invitations : chaque Team Manager eSport ouvert garde une petite adresse « hall » pour recevoir une invitation ----------
  const L = { peer: null, prefix: '', me: null, ids: [], onInvite: null, last: {}, timer: null, links: {}, here: {}, live: {}, status: {}, beat: null, liveBusy: false, stBusy: false,
    pend: {}, down: {}, fails: {}, failFn: {}, opts: null };
  // Présence : qui est en vocal, vu depuis n'importe quel Team Manager eSport ouvert (même sans être dans le salon).
  // Chaque membre en appel prévient les autres toutes les 20 s ; sans nouvelle depuis 60 s, on le considère parti.
  function onHall(from, m) {
    if (!m) return;
    if (m.t === 'invite' && L.onInvite) L.onInvite(from, String(m.room || 'equipe').slice(0, 20));
    if (m.t === 'chat' && m.msg && L.onChat && m.msg.from === from) L.onChat(m.msg);
    if (m.t === 'remp' && m.box && L.onRemp) { L.onRemp(from, m.box); return; }
    // Annonce du créateur (vérifiée par sa signature) et accusés de lecture des remplaçants.
    if ((m.t === 'ann' || m.t === 'annack' || m.t === 'annok' || m.t === 'bugrep' || m.t === 'forum' || m.t === 'clipfeed' || m.t === 'retard') && L.onAnn) { L.onAnn(from, m); return; }
    // Revue en direct (une partie revue ensemble, synchronisée) : jamais vers ni depuis les remplaçants.
    if (m.t === 'rv' && L.onRv && !(L.noChat && L.noChat.has(from))) { L.onRv(from, m); return; }
    // Commande de modération (déplacer, rendre muet, déconnecter, exclure…) : Team Manager eSport vérifie qui l'envoie avant d'obéir.
    if (m.t === 'mod' && m.a && L.onMod) { L.onMod(from, { a: String(m.a).slice(0, 12), room: String(m.room || '').slice(0, 20), on: !!m.on, min: Math.max(0, Math.min(10080, Number(m.min) || 0)) }); return; }
    if (m.t === 'status') { const st = cleanStatus(m.s); if (st) L.status[from] = { ...st, t: Date.now() + 150000 }; else delete L.status[from]; emit(); return; }
    if (m.t === 'live') { const g = cleanLive(m.g); if (g) L.live[from] = { g, t: Date.now() + 45000 }; else delete L.live[from]; emit(); return; }
    if (m.t === 'here') { if (m.on) L.here[from] = { t: Date.now() + 60000, room: String(m.room || 'equipe').slice(0, 20) }; else delete L.here[from]; emit(); }
  }
  // Ferme vraiment une connexion (et sa connexion WebRTC) : Chrome n'en accepte que quelques centaines par fenêtre.
  function kill(dc) {
    if (!dc) return;
    try { dc.close(); } catch (e) { /* */ }
    try { if (dc.peerConnection && dc.peerConnection.connectionState !== 'closed') dc.peerConnection.close(); } catch (e) { /* */ }
  }
  // Lien « hall » vers un coéquipier. Un seul essai à la fois par personne ; si son appli est fermée, la tentative est
  // fermée proprement et on attend avant de réessayer (20 s, puis 40 s, 80 s… jusqu'à 5 min). Sans ça, chaque message
  // vers un Team Manager eSport fermé laissait une connexion WebRTC ouverte, jusqu'à « Cannot create so many PeerConnections ».
  function link(slug) {
    const cur = L.links[slug];
    if (cur && cur.open) return Promise.resolve(cur);
    if (L.pend[slug]) return L.pend[slug];
    if ((L.down[slug] || 0) > Date.now()) return Promise.resolve(null);
    const pr = new Promise((ok) => {
      if (!L.peer || L.peer.destroyed || !L.peer.open) return ok(null);
      let dc;
      try { dc = L.peer.connect(lid(slug), { reliable: true }); } catch (e) { pcLimit(e); return ok(null); }
      let done = false;
      const fail = () => {
        if (done) return; done = true; clearTimeout(t); delete L.failFn[slug];
        kill(dc);
        const n = (L.fails[slug] || 0) + 1; L.fails[slug] = n;
        L.down[slug] = Date.now() + Math.min(300000, 20000 * Math.pow(2, n - 1));
        ok(null);
      };
      const t = setTimeout(fail, 8000);
      L.failFn[slug] = fail;
      dc.on('open', () => {
        if (done) { kill(dc); return; }
        done = true; clearTimeout(t); delete L.failFn[slug];
        L.fails[slug] = 0; L.down[slug] = 0;
        if (L.links[slug] && L.links[slug] !== dc) kill(L.links[slug]);
        L.links[slug] = dc;
        dc.on('data', (m) => onHall(slug, m));
        dc.on('close', () => { if (L.links[slug] === dc) delete L.links[slug]; kill(dc); });
        ok(dc);
      });
      dc.on('error', fail);
    }).finally(() => { delete L.pend[slug]; });
    L.pend[slug] = pr;
    return pr;
  }
  // Limite de connexions atteinte malgré tout : on referme toutes les connexions du hall et on le relance.
  function pcLimit(e) {
    if (!/so many PeerConnections/i.test(String((e && e.message) || e))) return false;
    try { if (L.peer) L.peer.destroy(); } catch (x) { /* */ }
    L.links = {}; L.pend = {}; L.failFn = {};
    if (L.opts) { L.peer = null; setTimeout(() => lobby(L.opts), 500); }
    return true;
  }
  async function beacon(on) {
    const others = L.ids.filter((x) => x !== L.me);
    const room = V.room;
    await Promise.all(others.map(async (x) => { const dc = await link(x); if (dc) { try { dc.send({ t: 'here', on, room }); } catch (e) { /* */ } } }));
  }
  function presenceLoop() {
    clearInterval(L.beat);
    if (V.on) { beacon(true); L.beat = setInterval(() => { if (V.on) beacon(true); }, 20000); }
  }
  setInterval(() => { const now = Date.now(); let ch = false; for (const obj of [L.here, L.live, L.status]) for (const [k, x] of Object.entries(obj)) if (x.t < now) { delete obj[k]; ch = true; } if (ch) emit(); }, 5000);
  // Partie en direct d'un coéquipier (lue sur son PC par l'API locale officielle de Riot) : on ne garde que des champs connus.
  function cleanLive(g) {
    if (!g || typeof g !== 'object' || !Array.isArray(g.players) || g.players.length > 12) return null;
    const str = (x, n) => String(x == null ? '' : x).slice(0, n);
    const num = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.min(99999, Number(x))) : 0);
    return {
      mode: str(g.mode, 30), time: num(g.time), me: str(g.me, 40), at: num(g.at) || Date.now(),
      queue: g.queue && typeof g.queue === 'object' ? { id: num(g.queue.id), name: str(g.queue.name, 40), ranked: !!g.queue.ranked } : null,
      players: g.players.map((p) => ({ n: str(p.n, 40), c: str(p.c, 30).replace(/[^A-Za-z0-9]/g, ''), team: p.team === 'CHAOS' ? 'CHAOS' : 'ORDER',
        k: num(p.k), d: num(p.d), a: num(p.a), cs: num(p.cs), lvl: num(p.lvl), pos: str(p.pos, 10),
        it: Array.isArray(p.it) ? p.it.slice(0, 7).map(num) : [], sp: Array.isArray(p.sp) ? p.sp.slice(0, 2).map((x) => str(x, 30).replace(/[^A-Za-z0-9]/g, '')) : [], dead: num(p.dead), ward: num(p.ward) })),
      puuid: str(g.puuid, 100).replace(/[^\w-]/g, ''),
      obj: g.obj && typeof g.obj === 'object' ? Object.fromEntries(['ORDER', 'CHAOS'].map((t) => { const o = g.obj[t] || {};
        return [t, { drag: Array.isArray(o.drag) ? o.drag.slice(0, 10).map((x) => str(x, 10).replace(/[^A-Za-z]/g, '')) : [], baron: num(o.baron), herald: num(o.herald), grubs: num(o.grubs), atakhan: num(o.atakhan), tower: num(o.tower), inhib: num(o.inhib), kills: num(o.kills) }]; })) : null,
      feed: Array.isArray(g.feed) ? g.feed.slice(-14).map((f) => ({ t: num(f.t), x: str(f.x, 8).replace(/[^a-z]/g, ''), team: f.team === 'CHAOS' ? 'CHAOS' : f.team === 'ORDER' ? 'ORDER' : '',
        kc: str(f.kc, 30).replace(/[^A-Za-z0-9]/g, ''), vc: str(f.vc, 30).replace(/[^A-Za-z0-9]/g, ''), what: str(f.what, 10).replace(/[^A-Za-z]/g, ''), n: num(f.n), st: !!f.st, kk: ['tour', 'sbire', 'monstre', 'exec'].includes(f.kk) ? f.kk : '' })) : [],
    };
  }
  // Statut et petite carte de profil d'un coéquipier (Paramètres › Mon profil) : seulement des champs connus et courts.
  // Boutique Team Manager eSport (gratuite) : effets de pseudo, décorations… seulement des valeurs connues.
  const LOOK = { fx: ['shine', 'neon', 'rainbow', 'feu', 'givre', 'glitch', 'pulse', 'or', 'spectre', 'sang', 'aurore', 'phenix'], font: ['cinzel', 'orbitron', 'bangers', 'fredoka', 'press', 'marker', 'bebas', 'mono'],
    deco: ['flammes', 'neon', 'arc', 'petales', 'givre', 'hextech', 'couronne', 'void', 'eclair', 'coeurs', 'ailes', 'cornes', 'halo', 'epines', 'prisme', 'phenix'], pfx: ['petales', 'neige', 'etincelles', 'braises', 'etoiles', 'confettis', 'bulles', 'coeurs', 'regards', 'sourire', 'chauves', 'ombres', 'brume', 'toiles'],
    plate: ['aube', 'ocean', 'foret', 'nuit', 'lave', 'neon', 'or', 'glace', 'sakura', 'matrix', 'galaxie', 'abime', 'hantee', 'sangp', 'inferno', 'prisme'],
    pet: ['flammi', 'givro', 'slimy', 'boo', 'neko', 'robo', 'shroom', 'astro', 'drako', 'bulle'] };
  function cleanLook(l) {
    if (!l || typeof l !== 'object') return null;
    const hex = (c) => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : '');
    const two = (a) => (Array.isArray(a) && hex(a[0]) && hex(a[1]) ? [a[0], a[1]] : null);
    const o = {};
    // Articles ajoutés par le créateur dans la Boutique : identifiants « s_… » (images envoyées depuis le menu Admin).
    const sid = (v) => (/^s_[a-z0-9]{3,20}$/.test(String(v || '')) ? v : '');
    for (const k of Object.keys(LOOK)) if (LOOK[k].includes(l[k]) || (k !== 'font' && k !== 'fx' && sid(l[k]))) o[k] = l[k];
    if (sid(l.bubble)) o.bubble = l.bubble;
    if (two(l.grad)) o.grad = two(l.grad);
    if (two(l.card)) o.card = two(l.card);
    return Object.keys(o).length ? o : null;
  }
  function cleanStatus(x) {
    if (!x || typeof x !== 'object') return null;
    const str = (v, n) => String(v == null ? '' : v).slice(0, n);
    const st = ['online', 'busy', 'away'].includes(x.st) ? x.st : 'online';
    const color = /^#[0-9a-fA-F]{6}$/.test(x.color || '') ? x.color : '';
    const banner = x.banner && /^s_[a-z0-9]{3,20}$/.test(String(x.banner.a || '')) ? { a: x.banner.a } : x.banner && /^[A-Za-z]{2,20}$/.test(x.banner.c || '') && Number.isInteger(x.banner.n) && x.banner.n >= 0 && x.banner.n < 200 ? { c: x.banner.c, n: x.banner.n } : null;
    const games = (Array.isArray(x.games) ? x.games : []).map((g) => str(g, 24)).filter(Boolean).slice(0, 8);
    // Nom affiché choisi par le joueur : 2 à 20 caractères visibles, sans caractères de contrôle ni invisibles.
    const nom = String(x.nom == null ? '' : x.nom).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    const photo = typeof x.photo === 'string' && x.photo.length <= 40000 && /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(x.photo) ? x.photo : '';
    // Ses 3 champions et skins favoris (affichés en grand sur sa carte de profil).
    const favs = (Array.isArray(x.favs) ? x.favs : []).filter((f) => f && /^[A-Za-z]{2,20}$/.test(f.c || '') && Number.isInteger(f.n) && f.n >= 0 && f.n < 200).slice(0, 3).map((f) => ({ c: f.c, n: f.n }));
    return { st, game: !!x.game, nom: nom.length >= 2 ? nom : '', photo, bio: str(x.bio, 140), color, banner, dm: ['all', 'coach', 'none'].includes(x.dm) ? x.dm : 'all', games, look: cleanLook(x.look), favs };
  }
  // Mon statut envoyé à l'équipe (toutes les minutes et à chaque changement) ; null = invisible (les autres ne me voient plus).
  async function statusSend(st) {
    if (L.stBusy || !L.peer) return;
    L.stBusy = true;
    try {
      const others = L.ids.filter((x) => x !== L.me);
      await Promise.all(others.map(async (x) => { const dc = await link(x); if (dc) { try { dc.send({ t: 'status', s: st }); } catch (e) { /* */ } } }));
    } finally { L.stBusy = false; }
  }
  // Envoi d'une commande de modération à un membre (son appli l'applique s'il me reconnaît comme staff).
  async function modSend(to, cmd) {
    if (!L.peer || !to || to === L.me) return false;
    const dc = await link(to);
    if (!dc) return false;
    try { dc.send({ t: 'mod', ...cmd }); return true; } catch (e) { return false; }
  }
  // Ma partie en direct envoyée à l'équipe (Team Manager eSport ouvert chez eux), toutes les 15 s pendant une game ; null à la fin.
  async function liveSend(g) {
    if (L.liveBusy || !L.peer) return;
    L.liveBusy = true;
    try {
      const others = L.ids.filter((x) => x !== L.me);
      // Un coéquipier injoignable ne doit pas bloquer les envois suivants (avant : la partie restait figée chez les autres).
      const within = (pr, ms) => Promise.race([pr, new Promise((ok) => setTimeout(() => ok(null), ms))]);
      await Promise.all(others.map(async (x) => { const dc = await within(link(x), 4000); if (dc) { try { dc.send({ t: 'live', g }); } catch (e) { if (L.links[x] === dc) delete L.links[x]; try { dc.close(); } catch (er) { /* */ } } } }));
    } finally { L.liveBusy = false; }
  }
  const lid = (slug) => L.prefix + 'hall' + slug.replace(/[^a-zA-Z0-9]/g, '').slice(0, 40);
  async function lobby(opts) {
    if (!window.Peer || !opts || !opts.me) return;
    const prefix = 'firelol-' + (await sha('FIRE-vocal:' + opts.code.trim().toUpperCase())).slice(0, 24) + '-';
    L.ids = [...new Set(opts.ids.concat(opts.me))]; L.onInvite = opts.onInvite || L.onInvite; L.opts = opts;
    L.noChat = new Set(opts.noChat || []); // remplaçants : la discussion de l'équipe ne leur est pas envoyée
    if (L.peer && !L.peer.destroyed && L.me === opts.me && L.prefix === prefix) return;
    if (L.peer) { try { L.peer.destroy(); } catch (e) { /* */ } }
    L.prefix = prefix; L.me = opts.me;
    const start = () => {
      const p = L.peer = new window.Peer(lid(L.me), { debug: 0, config: { iceServers: ICE } });
      p.on('connection', (dc) => {
        const from = L.ids.find((x) => lid(x) === dc.peer);
        if (!from || from === L.me) { kill(dc); return; }
        // Il vient de se connecter : son appli est ouverte, on peut de nouveau lui écrire tout de suite.
        L.down[from] = 0; L.fails[from] = 0;
        const old = L.links[from];
        L.links[from] = dc;
        if (old && old !== dc) setTimeout(() => kill(old), 2000);
        dc.on('data', (m) => onHall(from, m));
        dc.on('close', () => { if (L.links[from] === dc) delete L.links[from]; kill(dc); });
      });
      p.on('disconnected', () => { setTimeout(() => { try { if (L.peer === p && !p.destroyed) p.reconnect(); } catch (e) { /* */ } }, 3000); });
      // Adresse encore prise (relance rapide) ou serveur coupé : on réessaie un peu plus tard.
      p.on('error', (e) => {
        // « Could not connect to peer … » : ce coéquipier n'est pas en ligne, on abandonne tout de suite la tentative.
        if (e.type === 'peer-unavailable') { const msg = String(e.message || ''); for (const [s, f] of Object.entries(L.failFn)) if (msg.includes(lid(s))) f(); return; }
        if (pcLimit(e)) return;
        if (e.type === 'unavailable-id' || e.type === 'network' || e.type === 'server-error') { clearTimeout(L.timer); L.timer = setTimeout(() => { if (L.peer === p) { try { p.destroy(); } catch (x) { /* */ } start(); } }, 15000); } });
    };
    start();
  }
  // Envoie une invitation : renvoie 'ok', 'off' (Team Manager eSport fermé chez lui) ou 'wait' (déjà invité il y a moins de 30 s).
  function invite(slug) {
    return new Promise((ok) => {
      if (!L.peer || L.peer.destroyed || !L.peer.open) return ok('off');
      if (Date.now() - (L.last[slug] || 0) < 30000) return ok('wait');
      L.last[slug] = Date.now();
      let done = false;
      const end = (r) => { if (!done) { done = true; ok(r); } };
      link(slug).then((dc) => { if (!dc) return end('off'); try { dc.send({ t: 'invite', room: V.room || 'equipe' }); end('ok'); } catch (e) { end('off'); } });
    });
  }

  // Discussion écrite : le message part tout de suite vers chaque Team Manager eSport ouvert (l'historique est enregistré à part).
  async function chatSend(msg) {
    const others = L.ids.filter((x) => x !== L.me && !(L.noChat && L.noChat.has(x)));
    let n = 0;
    await Promise.all(others.map(async (x) => { const dc = await link(x); if (dc) { try { dc.send({ t: 'chat', msg }); n++; } catch (e) { /* */ } } }));
    return n;
  }

  window.FireVoice = {
    join, leave, setMute, setDeaf, setVol, setLocalMute, setCfg, setMonitor, devices, startCam, stopCam, startScreen, stopScreen, switchScreen, cue, setStreamSound, requestSound, addScreenSound, watchStream,
    onSoundRequest: (f) => { V.onSndReq = f; }, appSend, liveSend, statusSend, modSend, onMod: (f) => { L.onMod = f; }, onApp: (f) => { V.onApp = f; }, onPeer: (f) => { V.onPeer = f; }, lobby, invite, chatSend, onChat: (f) => { L.onChat = f; },
    clearErr: () => { V.err = ''; V.note = ''; emit(); },
    onRemp: (f) => { L.onRemp = f; },
    onAnn: (f) => { L.onAnn = f; },
    onRv: (f) => { L.onRv = f; },
    // Envoi à toute l'équipe titulaire dont Team Manager eSport est ouvert (pas aux remplaçants).
    rvBroadcast: async (msg) => { const others = L.ids.filter((x) => x !== L.me && !(L.noChat && L.noChat.has(x))); await Promise.all(others.map(async (x) => { const dc = await link(x); if (dc) { try { dc.send(msg); } catch (e) { /* */ } } })); },
    hallSend: async (slug, msg) => { const dc = await link(slug); if (!dc) return false; try { dc.send(msg); return true; } catch (e) { return false; } },
    isOn: () => !!V.on,
    // Définition et images/s de chaque écran partagé que je reçois (affichées sur la vidéo).
    // Ce que mon partage d'écran envoie vraiment (le meilleur de mes spectateurs).
    sendInfo: async () => {
      let best = null;
      for (const [key, call] of Object.entries(V.vout)) {
        if (!key.endsWith(':screen') || !call.peerConnection) continue;
        try { const st = await call.peerConnection.getStats(); st.forEach((x) => { if (x.type === 'outbound-rtp' && x.kind === 'video' && (!best || (x.framesPerSecond || 0) > best.fps)) best = { h: x.frameHeight || 0, fps: Math.round(x.framesPerSecond || 0), limit: x.qualityLimitationReason || '' }; }); } catch (e) { /* */ }
      }
      const tr = V.screen && V.screen.getVideoTracks()[0];
      let src = 0; try { src = Math.round((tr && tr.getSettings().frameRate) || 0); } catch (e) { /* */ }
      return best ? { ...best, src, want: V.cfg.screenFps || 15 } : null;
    },
    recvInfo: async () => {
      const out = {};
      for (const [key, v] of Object.entries(V.vin)) {
        const pc = v.call && v.call.peerConnection; if (!pc) continue;
        try { const st = await pc.getStats(); st.forEach((x) => { if (x.type === 'inbound-rtp' && x.kind === 'video') out[key] = { h: x.frameHeight || 0, fps: Math.round(x.framesPerSecond || 0) }; }); } catch (e) { /* */ }
      }
      return out;
    },
    // Diagnostic (console) : codec, débit et images/s de chaque vidéo envoyée ou reçue.
    _stats: async () => {
      const one = async (call, dir) => {
        const pc = call && call.peerConnection; if (!pc) return null;
        const r = await pc.getStats(); const out = { dir };
        r.forEach((x) => {
          if (x.type === (dir === 'out' ? 'outbound-rtp' : 'inbound-rtp') && x.kind === 'video') { out.fps = x.framesPerSecond; out.w = x.frameWidth; out.h = x.frameHeight; out.codecId = x.codecId; out.limit = x.qualityLimitationReason; }
        });
        if (out.codecId) { const c = r.get(out.codecId); out.codec = c && c.mimeType; delete out.codecId; }
        if (dir === 'out') { const sd = pc.getSenders().find((x) => x.track && x.track.kind === 'video'); if (sd) { const p = sd.getParameters(); out.max = p.encodings && p.encodings[0] && p.encodings[0].maxBitrate; out.pref = p.degradationPreference; } }
        return out;
      };
      const res = {};
      for (const [k, c] of Object.entries(V.vout)) res['→' + k] = await one(c, 'out');
      for (const [k, v] of Object.entries(V.vin)) res['←' + k] = await one(v.call, 'in');
      return res;
    },
    level: () => V.level, gateOpen: () => V.gateOpen, fxReady: () => !!FX.node,
    // Ta voix telle que le salon l'entend (pour les clips), seulement pendant un appel.
    micStream: () => (V.on && V.g ? V.g.send.stream : null),
    _vad: { voicing, vadStep, state: VAD, reset: () => { Object.assign(VAD, { run: 0, nf: -70, me: -30, learned: 0, lastVoice: -1e9 }); V.gateUntil = 0; } },
    onChange: (f) => V.listeners.push(f),
    state: () => ({
      on: V.on, joining: V.joining, err: V.err, note: V.note || '', me: V.me, mute: V.mute, deaf: V.deaf, monitor: V.monitor,
      cfg: Object.assign({}, V.cfg), vols: Object.assign({}, V.vols), lmute: Object.assign({}, V.lmute), speaking: Object.assign({}, V.speaking),
      cam: V.cam, screen: V.screen, ai: !!AI.node,
      members: Object.entries(V.conns).map(([s, k]) => ({ slug: s, ok: !!k.out, remote: k.remote || {} })),
      here: Object.keys(L.here).filter((x) => x !== V.me && L.here[x].t > Date.now()),
      lives: Object.fromEntries(Object.entries(L.live).filter(([, x]) => x.t > Date.now()).map(([k, x]) => [k, x.g])),
      statuses: Object.fromEntries(Object.entries(L.status).filter(([, x]) => x.t > Date.now()).map(([k, x]) => [k, x])),
      rooms: Object.fromEntries(Object.entries(L.here).filter(([x, e]) => x !== V.me && e.t > Date.now()).map(([x, e]) => [x, e.room])),
      room: V.room,
      videos: Object.entries(V.vin).filter(([, v]) => v.stream).map(([key, v]) => ({ slug: key.split(':')[0], kind: key.split(':')[1], stream: v.stream, sound: !!v.snd })),
      screenAudio: !!(V.screen && V.screen.getAudioTracks().length),
      screenMix: !!(V.screen && V.screen.getAudioTracks().length && V.screenMix),
      unwatch: Object.keys(V.unwatch),
      svol: Object.assign({}, V.svol)
    })
  };
  window.addEventListener('beforeunload', () => { try { if (V.on) beacon(false); V.monitor = false; cleanup(); } catch (e) { /* */ } });
})();
