// Team Manager eSport — clips instantanés (comme ShadowPlay) : l'écran, le son du PC et le salon vocal sont encodés en continu
// par la carte graphique (WebCodecs, H.264), et seules les 30 dernières secondes restent en mémoire.
// Au raccourci, ces secondes deviennent un fichier MP4, sans réencodage : c'est instantané.
// Le son : le son du PC (jeu + voix des coéquipiers jouées par Team Manager eSport) mélangé à ta propre voix telle que le salon l'entend.
(function () {
  'use strict';
  const C = {
    on: false, starting: null, st: null, opts: null, venc: null, aenc: null, vmeta: null, ameta: null, acodec: null, vcodec: null,
    v: [], a: [], w: 0, h: 0, lastKey: -1e12, ac: null, mix: null, micSrc: null, deskSrc: null, err: '', stopRead: [],
  };
  const QUAL = {
    '720p30': { w: 1280, h: 720, fps: 30, rate: 5e6 },
    '1080p30': { w: 1920, h: 1080, fps: 30, rate: 8e6 },
    '1080p60': { w: 1920, h: 1080, fps: 60, rate: 12e6 },
  };
  const KEY_EVERY = 1e6; // une image clé par seconde : le clip commence au plus près du moment voulu

  function q() { return QUAL[(C.opts && C.opts.quality) || '1080p30'] || QUAL['1080p30']; }
  function secs() { return Math.max(10, Math.min(120, Number(C.opts && C.opts.seconds) || 30)); }

  async function grab() {
    if (C.opts.stream) return C.opts.stream; // tests
    const Q = q();
    const fs = window.fire && window.fire.screen;
    const vOpts = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: C.opts.sourceId, maxWidth: Q.w, maxHeight: Q.h, maxFrameRate: Q.fps } };
    let st = await navigator.mediaDevices.getUserMedia({ audio: false, video: vOpts }).catch(() => null);
    if (!st) { // dernier recours : la capture du partage d'écran
      if (!fs) throw new Error('capture');
      await fs.pick(C.opts.sourceId, false);
      st = await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { frameRate: { ideal: Q.fps, max: Q.fps }, width: { max: Q.w }, height: { max: Q.h } } });
    }
    // Le son du PC : la même capture « loopback » que le partage d'écran avec son (celle qui marche partout sous Windows).
    // Elle demande aussi une image : on la prend toute petite (1 image/s) et on la GARDE ouverte, car l'arrêter
    // coupe aussi le son sous Windows (les clips étaient muets). Elle est fermée avec le reste quand les clips s'arrêtent.
    C.snd = false;
    if (fs && C.opts.sound !== false) {
      try {
        await fs.pick(C.opts.sourceId, true);
        const a = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { width: { max: 320 }, height: { max: 180 }, frameRate: { max: 1 } } });
        const at = a.getAudioTracks()[0];
        if (at) { C.loop = a; C.snd = true; at.onended = () => { C.snd = false; changed(); }; st.addTrack(at); }
        else a.getTracks().forEach((t) => t.stop());
      } catch (e) { /* pas de son du PC : la vidéo et ta voix seulement */ }
    }
    return st;
  }

  async function pickVideoCodec(w, h) {
    const Q = q();
    const tries = [['avc', 'avc1.640033'], ['avc', 'avc1.640028'], ['avc', 'avc1.4d0028'], ['avc', 'avc1.42e01f'], ['vp9', 'vp09.00.41.08']];
    for (const hw of ['prefer-hardware', 'no-preference']) {
      for (const [kind, codec] of tries) {
        const cfg = { codec, width: w, height: h, bitrate: Q.rate, framerate: Q.fps, hardwareAcceleration: hw, latencyMode: 'realtime', bitrateMode: 'variable' };
        if (kind === 'avc') cfg.avc = { format: 'avc' };
        try { const r = await VideoEncoder.isConfigSupported(cfg); if (r && r.supported) return { kind, cfg }; } catch (e) { /* suivant */ }
      }
    }
    return null;
  }
  async function pickAudioCodec() {
    for (const [kind, codec] of [['aac', 'mp4a.40.2'], ['opus', 'opus']]) {
      const cfg = { codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
      try { const r = await AudioEncoder.isConfigSupported(cfg); if (r && r.supported) return { kind, cfg }; } catch (e) { /* suivant */ }
    }
    return null;
  }

  // Garde seulement la fenêtre utile (durée du clip + 3 s), en commençant toujours par une image clé.
  function prune() {
    if (!C.v.length) return;
    const keepFrom = C.v[C.v.length - 1].ts - (secs() + 3) * 1e6;
    let i = 0;
    for (let k = 0; k < C.v.length; k++) { if (C.v[k].ts > keepFrom) break; if (C.v[k].key) i = k; }
    if (i > 0) C.v.splice(0, i);
    const vt = C.v.length ? C.v[0].ts : 0;
    let j = 0; while (j < C.a.length && C.a[j].ts < vt) j++;
    if (j > 0) C.a.splice(0, j);
  }

  async function startVideo(track) {
    const proc = new MediaStreamTrackProcessor({ track });
    const reader = proc.readable.getReader();
    let stop = false; C.stopRead.push(() => { stop = true; try { reader.cancel(); } catch (e) { /* */ } });
    const Q = q();
    let minGap = 1e6 / Q.fps * 0.8, lastTs = -1e12;
    (async () => {
      for (;;) {
        let r; try { r = await reader.read(); } catch (e) { break; }
        if (r.done || stop) { if (r.value) r.value.close(); break; }
        const f = r.value;
        try {
          // L'image et le son du PC n'ont pas la même horloge : tout est recalé sur une horloge commune.
          if (C.vOff == null) C.vOff = performance.now() * 1000 - f.timestamp;
          if (f.timestamp - lastTs < minGap) continue;
          // Taille paire (exigée par H.264) ; si l'écran change de définition, l'encodeur repart.
          const w = f.displayWidth & ~1, h = f.displayHeight & ~1;
          if (!C.venc || w !== C.w || h !== C.h) {
            if (C.venc) { try { C.venc.close(); } catch (e) { /* */ } C.venc = null; C.v = []; C.a = []; }
            const pick = await pickVideoCodec(w, h);
            if (!pick) { C.err = 'encodeur vidéo indisponible'; changed(); continue; }
            C.vcodec = pick.kind; C.w = w; C.h = h; C.vmeta = null; C.lastKey = -1e12;
            C.venc = new VideoEncoder({
              output: (chunk, meta) => {
                const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
                if (meta && meta.decoderConfig) C.vmeta = meta;
                const ts = Math.round(chunk.timestamp + (C.vOff || 0));
                C.v.push({ d, ts, dur: chunk.duration || Math.round(1e6 / Q.fps), key: chunk.type === 'key' });
                prune();
                recVideo(d, ts, chunk.type === 'key');
              },
              error: () => { C.err = 'erreur de l’encodeur vidéo'; changed(); },
            });
            C.venc.configure(pick.cfg);
          }
          if (C.venc.encodeQueueSize > 4) continue; // la carte graphique est occupée : on saute une image
          const key = f.timestamp - C.lastKey >= KEY_EVERY;
          if (key) C.lastKey = f.timestamp;
          lastTs = f.timestamp;
          C.venc.encode(f, { keyFrame: key });
        } finally { f.close(); }
      }
    })();
  }

  async function startAudio(deskTrack) {
    const pick = await pickAudioCodec();
    if (!pick) return;
    C.acodec = pick.kind;
    C.ac = new AudioContext({ sampleRate: 48000 });
    if (C.ac.state === 'suspended') C.ac.resume().catch(() => {});
    C.ac.onstatechange = () => { if (C.ac && C.ac.state === 'suspended') C.ac.resume().catch(() => {}); };
    C.mix = C.ac.createMediaStreamDestination();
    C.mix.channelCount = 2;
    if (deskTrack) { C.deskSrc = C.ac.createMediaStreamSource(new MediaStream([deskTrack])); C.deskSrc.connect(C.mix); }
    nrLoad();
    setMic(C.opts.mic ? C.opts.mic() : null);
    // Un son silencieux permanent : la piste audio ne s'arrête jamais, même sans son.
    const sil = C.ac.createConstantSource(); sil.offset.value = 0; sil.connect(C.mix); sil.start();
    C.aenc = new AudioEncoder({
      output: (chunk, meta) => {
        const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
        if (meta && meta.decoderConfig) C.ameta = meta;
        const ts = Math.round(chunk.timestamp + (C.aOff || 0));
        C.a.push({ d, ts, dur: chunk.duration || 0 });
        C.aGot = (C.aGot || 0) + 1;
        recAudio(d, ts, chunk.duration || 0);
      },
      error: () => { C.err = 'erreur de l’encodeur audio'; },
    });
    C.aenc.configure(pick.cfg);
    const reader = new MediaStreamTrackProcessor({ track: C.mix.stream.getAudioTracks()[0] }).readable.getReader();
    let stop = false; C.stopRead.push(() => { stop = true; try { reader.cancel(); } catch (e) { /* */ } });
    (async () => {
      for (;;) {
        let r; try { r = await reader.read(); } catch (e) { break; }
        if (r.done || stop) { if (r.value) r.value.close(); break; }
        const ad = r.value;
        if (C.aOff == null) C.aOff = performance.now() * 1000 - ad.timestamp - (ad.duration || 0);
        try { if (C.aenc && C.aenc.state === 'configured') C.aenc.encode(ad); } catch (e) { /* */ } finally { ad.close(); }
      }
    })();
  }
  // ---------- Réduction de bruit du micro des clips (hors appel) ----------
  // Même traitement que le vocal : IA RNNoise (clavier, souris, ventilateur) → filtre anti-souffle → anti-clavier
  // (voice-fx.js) → porte douce qui referme le micro quand tu ne parles pas. En appel, la voix arrive déjà nettoyée.
  const NR = { loading: null, ai: false, fx: false, wasm: null };
  function nrLoad() {
    if (NR.loading || !C.ac || !C.ac.audioWorklet) return NR.loading || Promise.resolve(false);
    const ac = C.ac;
    const buf = (url) => new Promise((ok, ko) => { const x = new XMLHttpRequest(); x.open('GET', url); x.responseType = 'arraybuffer'; x.onload = () => (x.status === 0 || x.status === 200 ? ok(x.response) : ko(new Error('HTTP ' + x.status))); x.onerror = () => ko(new Error('réseau')); x.send(); });
    const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    NR.loading = Promise.all([
      Promise.all([buf(simd ? 'vendor/rnnoise_simd.wasm' : 'vendor/rnnoise.wasm'), ac.audioWorklet.addModule('vendor/rnnoise-worklet.js')]).then(([w]) => { NR.wasm = w; NR.ai = ac.sampleRate === 48000; }).catch(() => { NR.ai = false; }),
      ac.audioWorklet.addModule('voice-fx.js').then(() => { NR.fx = true; }).catch(() => { NR.fx = false; }),
    ]).then(() => NR.ai);
    return NR.loading;
  }
  function nrDrop() {
    for (const n of (C.nr || [])) { try { n.disconnect(); } catch (e) { /* */ } try { if (n.port) n.port.postMessage('destroy'); } catch (e) { /* */ } }
    C.nr = null; clearInterval(C.nrTick); C.nrTick = null;
  }
  function nrChain(src) {
    const ac = C.ac, nodes = [];
    let last = src;
    const link = (n) => { last.connect(n); last = n; nodes.push(n); return n; };
    if (NR.ai && NR.wasm) { try { link(new AudioWorkletNode(ac, '@sapphi-red/web-noise-suppressor/rnnoise', { processorOptions: { maxChannels: 1, wasmBinary: NR.wasm.slice(0) } })); } catch (e) { /* sans IA */ } }
    const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 85; hp.Q.value = 0.7; link(hp);
    if (NR.fx) { try { link(new AudioWorkletNode(ac, 'fire-voice-fx', { processorOptions: { keys: true, dry: true } })); } catch (e) { /* */ } }
    // Porte douce : un clic de clavier est trop court pour l'ouvrir ; une phrase l'ouvre et la garde ouverte 600 ms.
    const an = ac.createAnalyser(); an.fftSize = 1024; an.smoothingTimeConstant = 0; last.connect(an); nodes.push(an);
    const dl = ac.createDelay(0.2); dl.delayTime.value = 0.06; link(dl);
    const gate = ac.createGain(); gate.gain.value = 0; link(gate);
    const td = new Float32Array(1024); let run = 0, until = 0, nf = -70;
    C.nrTick = setInterval(() => {
      an.getFloatTimeDomainData(td);
      let e = 0; for (let i = 0; i < td.length; i++) e += td[i] * td[i];
      const db = 10 * Math.log10(e / td.length + 1e-12), now = performance.now();
      if (db < nf + 6) nf = nf * 0.98 + db * 0.02; else nf = Math.min(-35, nf + 0.02); // bruit de fond appris
      run = db > Math.max(-58, nf + 12) ? run + 1 : 0;
      if (run >= 3 || (now < until && db > Math.max(-64, nf + 6))) until = now + 600;
      gate.gain.setTargetAtTime(now < until ? 1 : 0.06, ac.currentTime, now < until ? 0.005 : 0.09);
    }, 20);
    C.nr = nodes;
    return last;
  }
  // Ta voix : en appel, celle que le salon entend (déjà nettoyée) ; hors appel, ton micro, nettoyé ici si clean.
  function setMic(stream, clean) {
    if (!C.ac) return;
    if (C.micSrc) { try { C.micSrc.disconnect(); } catch (e) { /* */ } C.micSrc = null; }
    nrDrop();
    if (!stream || !stream.getAudioTracks().length) return;
    C.micSrc = C.ac.createMediaStreamSource(stream);
    if (!clean) { C.micSrc.connect(C.mix); return; }
    const src = C.micSrc;
    nrLoad().then(() => { if (C.micSrc !== src || !C.ac) return; nrChain(src).connect(C.mix); });
  }

  async function start(opts) {
    if (C.on || C.starting) return C.starting;
    C.opts = opts || {}; C.err = '';
    if (!window.VideoEncoder || !window.MediaStreamTrackProcessor) { C.err = 'ton PC ne permet pas l’enregistrement'; changed(); return false; }
    C.starting = (async () => {
      try {
        C.st = await grab();
        const vt = C.st.getVideoTracks()[0];
        if (!vt) throw new Error('écran introuvable');
        C.on = true;
        await startVideo(vt);
        await startAudio(C.st.getAudioTracks()[0] || null);
        vt.onended = () => stop();
        changed();
        return true;
      } catch (e) { C.err = 'capture de l’écran impossible'; stop(); return false; } finally { C.starting = null; }
    })();
    return C.starting;
  }
  function stop() {
    // L'encodeur s'arrête : on clôt proprement la vidéo de partie en cours (sinon le fichier serait illisible).
    if (typeof R !== 'undefined' && R.on) recStop(true);
    C.stopRead.forEach((f) => f()); C.stopRead = [];
    if (C.st && !(C.opts && C.opts.stream)) C.st.getTracks().forEach((t) => t.stop());
    if (C.loop) { C.loop.getTracks().forEach((t) => t.stop()); C.loop = null; }
    C.st = null;
    for (const k of ['venc', 'aenc']) { if (C[k]) { try { C[k].close(); } catch (e) { /* */ } C[k] = null; } }
    nrDrop(); NR.loading = null; NR.ai = NR.fx = false; // les modules audio appartiennent à l'ancien contexte
    if (C.ac) { C.ac.close().catch(() => {}); C.ac = null; }
    C.mix = C.micSrc = C.deskSrc = null;
    C.v = []; C.a = []; C.w = C.h = 0; C.on = false; C.vOff = C.aOff = null; C.aGot = 0;
    changed();
  }

  // Les N dernières secondes → MP4 (pas de réencodage : les images déjà compressées sont rangées dans le fichier).
  async function save() {
    if (!C.on || !C.v.length || !C.vmeta) return null;
    try { await C.venc.flush(); } catch (e) { /* encodeur fermé entre-temps */ }
    try { if (C.aenc) await C.aenc.flush(); } catch (e) { /* */ }
    const v = C.v.slice(), a = C.a.slice();
    const end = v[v.length - 1].ts;
    const want = end - secs() * 1e6;
    let s = 0;
    for (let k = 0; k < v.length; k++) { if (v[k].ts > want) break; if (v[k].key) s = k; }
    if (!v[s].key) s = v.findIndex((x) => x.key);
    if (s < 0) return null;
    const vids = v.slice(s);
    const t0 = vids[0].ts;
    const auds = C.ameta ? a.filter((x) => x.ts >= t0 && x.ts <= end + 1e5) : [];
    const M = window.Mp4Muxer;
    const target = new M.ArrayBufferTarget();
    const Q = q();
    const muxer = new M.Muxer({
      target,
      video: { codec: C.vcodec, width: C.w, height: C.h },
      audio: auds.length ? { codec: C.acodec, sampleRate: 48000, numberOfChannels: 2 } : undefined,
      fastStart: 'in-memory',
      firstTimestampBehavior: 'cross-track-offset',
    });
    vids.forEach((x, i) => {
      const next = vids[i + 1];
      const dur = next ? Math.max(1, next.ts - x.ts) : x.dur;
      muxer.addVideoChunkRaw(x.d, x.key ? 'key' : 'delta', x.ts - t0, dur, i === 0 ? C.vmeta : undefined);
    });
    auds.forEach((x, i) => muxer.addAudioChunkRaw(x.d, 'key', x.ts - t0, x.dur, i === 0 ? C.ameta : undefined));
    muxer.finalize();
    return { buf: target.buffer, seconds: Math.round((end - t0) / 1e6), w: C.w, h: C.h };
  }

  // ----- Partie entière en vidéo (Revue de parties) : les mêmes images compressées, écrites au fur et à mesure sur le disque -----
  // Aucun encodage en plus : on range dans un 2e fichier MP4 ce que l'encodeur des clips produit déjà.
  const R = { on: false, mux: null, t0: null, lastV: null, onData: null, onEnd: null, wantKey: true };
  function recVideo(d, ts, key) {
    if (!R.on) return;
    if (R.wantKey) { if (!key || !C.vmeta) return; R.wantKey = false; R.t0 = ts; R.started = Date.now(); recMux(); }
    if (!R.mux) return;
    if (R.lastV) R.mux.addVideoChunkRaw(R.lastV.d, R.lastV.key ? 'key' : 'delta', R.lastV.ts - R.t0, Math.max(1, ts - R.lastV.ts), R.lastV.first ? C.vmeta : undefined);
    R.lastV = { d, ts, key, first: !R.lastV };
  }
  function recAudio(d, ts, dur) {
    if (!R.on || !R.mux || !R.audio || R.t0 == null || ts < R.t0) return;
    R.mux.addAudioChunkRaw(d, 'key', ts - R.t0, dur, R.firstA ? undefined : C.ameta);
    R.firstA = true;
  }
  function recMux() {
    const M = window.Mp4Muxer;
    R.audio = !!(C.ameta && C.acodec);
    R.mux = new M.Muxer({
      target: new M.StreamTarget({ onData: (data, pos) => R.onData && R.onData(data, pos), chunked: true, chunkSize: 4 * 1024 * 1024 }),
      video: { codec: C.vcodec, width: C.w, height: C.h },
      audio: R.audio ? { codec: C.acodec, sampleRate: 48000, numberOfChannels: 2 } : undefined,
      fastStart: false, firstTimestampBehavior: 'cross-track-offset',
    });
  }
  // onData(data, position) : écrire ces octets à cette position du fichier. Renvoie l'heure (ms) de la 1re image.
  function recStart(onData) {
    recStop(true);
    Object.assign(R, { on: true, mux: null, t0: null, lastV: null, onData, wantKey: true, firstA: false, started: null });
    return true;
  }
  async function recStop(silent) {
    if (!R.on) return null;
    R.on = false;
    const out = { started: R.started, seconds: R.t0 != null && R.lastV ? (R.lastV.ts - R.t0) / 1e6 : 0, w: C.w, h: C.h };
    try {
      if (R.mux) {
        if (R.lastV) R.mux.addVideoChunkRaw(R.lastV.d, R.lastV.key ? 'key' : 'delta', R.lastV.ts - R.t0, 33333, R.lastV.first ? C.vmeta : undefined);
        R.mux.finalize();
      }
    } catch (e) { out.err = String(e); }
    R.mux = null; R.lastV = null;
    return silent ? null : out;
  }

  let onChange = null;
  function changed() { if (onChange) try { onChange(); } catch (e) { /* */ } }

  window.FireClips = {
    start, stop, save, setMic, recStart, recStop, recording: () => R.on,
    nrReady: () => (C.ac ? nrLoad() : Promise.resolve(false)), nrOn: () => !!(C.nr && C.nr.length),
    state: () => ({ audioBlocks: C.aGot || 0, audioBuffered: C.a.length, snd: !!C.snd, on: C.on, starting: !!C.starting, err: C.err, buffered: C.v.length ? Math.round((C.v[C.v.length - 1].ts - C.v[0].ts) / 1e6) : 0, w: C.w, h: C.h, vcodec: C.vcodec, acodec: C.acodec }),
    onChange: (f) => { onChange = f; },
    supported: () => !!(window.VideoEncoder && window.AudioEncoder && window.MediaStreamTrackProcessor && window.Mp4Muxer),
  };
}());
