/* Paper Box – procedurálny zvuk a hudba (WebAudio, bez zvukových súborov) */
(function (root) {
  'use strict';
  var PB = root.PB = root.PB || {};

  var STORAGE_KEY = 'paperbox_sound';
  var MASTER_VOL = 0.5;
  var MUSIC_BUS_VOL = 0.5;
  var NOISE_SECONDS = 1.0;
  var MUSIC_BPM = 104;
  var STEP_DUR = 60 / MUSIC_BPM / 2;   // osminka pri 104 BPM
  var LOOKAHEAD = 0.3;                 // plánovanie dopredu (s)
  var TICK_MS = 100;                   // interval schedulera (ms)
  var MUSIC_STEPS = 32;                // 4 takty po 8 osminiek

  // Pentatonická stupnica G dur (G4, A4, H4, D5, E5, G5, A5, H5, D6)
  var SCALE = [392.00, 440.00, 493.88, 587.33, 659.25, 783.99, 880.00, 987.77, 1174.66];

  // Akordy hudby: 4 takty (C – Am – F – G); bass = [root, fifth], arp = 4 tóny
  var BARS = [
    { bass: [130.81, 196.00], arp: [523.25, 659.25, 783.99, 659.25] },  // C
    { bass: [110.00, 164.81], arp: [440.00, 523.25, 659.25, 523.25] },  // Am
    { bass: [87.31, 130.81],  arp: [349.23, 440.00, 523.25, 440.00] },  // F
    { bass: [98.00, 146.83],  arp: [392.00, 493.88, 587.33, 493.88] }   // G
  ];
  var ARP_PATTERN = [0, 2, 1, 2, 3, 2, 1, 2];

  var enabled = readEnabled();
  var musicWanted = false;
  var ctx = null;
  var master = null;
  var sfxBus = null;
  var musicBus = null;
  var noiseBuf = null;
  var musicTimer = null;
  var nextStepTime = 0;
  var stepIndex = 0;

  function clamp(v, a, b) {
    return v < a ? a : (v > b ? b : v);
  }

  function noop() {}

  // ---- perzistencia preferencie zvuku (localStorage) ----
  function readEnabled() {
    try {
      var st = root.localStorage;
      if (!st) return true;
      var v = st.getItem(STORAGE_KEY);
      if (v === '0' || v === 'false' || v === 'off') return false;
      if (v === '1' || v === 'true' || v === 'on') return true;
    } catch (e) { /* localStorage môže byť zakázané */ }
    return true;
  }

  function writeEnabled(v) {
    try {
      var st = root.localStorage;
      if (st) st.setItem(STORAGE_KEY, v ? '1' : '0');
    } catch (e) { /* ignore */ }
  }

  // ---- AudioContext a zbernice ----
  function ensureCtx() {
    if (ctx) return ctx;
    try {
      var AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return null;
      var c = new AC();
      var m = c.createGain();
      m.gain.value = MASTER_VOL;

      var comp = null;
      if (typeof c.createDynamicsCompressor === 'function') {
        try { comp = c.createDynamicsCompressor(); } catch (e1) { comp = null; }
      }
      if (comp) {
        try {
          if (comp.threshold) comp.threshold.value = -12;
          if (comp.knee) comp.knee.value = 18;
          if (comp.ratio) comp.ratio.value = 6;
          if (comp.attack) comp.attack.value = 0.004;
          if (comp.release) comp.release.value = 0.18;
        } catch (e2) { /* staršie implementácie */ }
        try {
          m.connect(comp);
          comp.connect(c.destination);
        } catch (e3) {
          comp = null;
          try { m.connect(c.destination); } catch (e4) { /* ignore */ }
        }
      } else {
        m.connect(c.destination);
      }

      var sb = c.createGain();
      sb.gain.value = 1;
      sb.connect(m);
      var mb = c.createGain();
      mb.gain.value = MUSIC_BUS_VOL;
      mb.connect(m);

      ctx = c;
      master = m;
      sfxBus = sb;
      musicBus = mb;
      noiseBuf = null;
    } catch (e) {
      if (root.console && typeof root.console.warn === 'function') {
        try { root.console.warn('Paper Box: zvuk sa nepodarilo spustiť', e); } catch (e5) {}
      }
      ctx = null; master = null; sfxBus = null; musicBus = null; noiseBuf = null;
    }
    return ctx;
  }

  function nowT() {
    return (ctx && typeof ctx.currentTime === 'number' && isFinite(ctx.currentTime)) ? ctx.currentTime : 0;
  }

  function rampParam(param, value, tc) {
    if (!param) return;
    try {
      if (typeof param.setTargetAtTime === 'function') param.setTargetAtTime(value, nowT(), tc || 0.02);
      else param.value = value;
    } catch (e) {
      try { param.value = value; } catch (e2) {}
    }
  }

  function unlock() {
    var c = ensureCtx();
    if (!c) return;
    try {
      if (c.state !== 'running' && typeof c.resume === 'function') {
        var pr = c.resume();
        if (pr && typeof pr.then === 'function') {
          pr.then(function () { startMusicIfReady(); }, noop);
        }
      }
    } catch (e) { /* ignore */ }
    if (musicWanted) startMusicIfReady();
  }

  // ---- tóny a šum ----
  // Jeden tón s krátkym attackom a exponenciálnym doznením (žiadne klikance).
  function tone(o) {
    if (!ctx) return;
    try {
      var t0 = typeof o.t === 'number' ? o.t : nowT() + (o.delay || 0);
      var dur = Math.max(0.03, o.dur || 0.2);
      var vol = Math.max(0.0002, o.vol || 0.15);
      var att = Math.min(o.attack != null ? o.attack : 0.006, dur * 0.5);
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      osc.type = o.type || 'sine';
      if (osc.frequency && typeof osc.frequency.setValueAtTime === 'function') {
        osc.frequency.setValueAtTime(o.freq, t0);
        if (o.endFreq && typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
          osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.endFreq), t0 + dur);
        }
      } else if (osc.frequency) {
        osc.frequency.value = o.freq;
      }
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + att);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      osc.connect(g);
      var dest = o.dest || sfxBus || master;
      if (o.lp && typeof ctx.createBiquadFilter === 'function') {
        var f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        if (f.frequency) f.frequency.setValueAtTime(o.lp, t0);
        if (f.Q) f.Q.value = 0.6;
        g.connect(f);
        f.connect(dest);
      } else {
        g.connect(dest);
      }
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    } catch (e) { /* zvuk nesmie zhodiť hru */ }
  }

  // Marimba/pluck: sínusový základ + tichý triangle o oktávu vyššie (rýchlo doznie).
  function pluck(freq, t, dur, vol, dest, lp) {
    tone({ freq: freq, t: t, dur: dur, vol: vol, type: 'sine', attack: 0.005, dest: dest, lp: lp });
    tone({ freq: freq * 2, t: t, dur: dur * 0.5, vol: vol * 0.28, type: 'triangle', attack: 0.004, dest: dest, lp: lp || 3600 });
  }

  function getNoiseBuf() {
    if (noiseBuf || !ctx) return noiseBuf;
    try {
      var sr = ctx.sampleRate || 44100;
      var len = Math.max(1, Math.floor(sr * NOISE_SECONDS));
      var buf = ctx.createBuffer(1, len, sr);
      var data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      noiseBuf = buf;
    } catch (e) {
      noiseBuf = null;
    }
    return noiseBuf;
  }

  // Šumový prelet (whoosh) s pohybom filtra; použitie aj na jemný "brush" v hudbe.
  function whoosh(t, dur, vol, f0, f1, dest, q, type) {
    if (!ctx) return;
    try {
      var buf = getNoiseBuf();
      if (!buf) return;
      var src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      var f = ctx.createBiquadFilter();
      f.type = type || 'bandpass';
      if (f.Q) f.Q.value = q || 1.1;
      f.frequency.setValueAtTime(Math.max(40, f0), t);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
      var g = ctx.createGain();
      var att = Math.min(0.04, Math.max(0.005, dur * 0.35));
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + att);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f);
      f.connect(g);
      g.connect(dest || sfxBus || master);
      src.start(t);
      src.stop(t + dur + 0.03);
    } catch (e) { /* ignore */ }
  }

  // ---- efekty ----
  function sfx(name, param) {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    try {
      var t = nowT() + 0.005;
      var p = clamp(typeof param === 'number' && isFinite(param) ? param : 0.5, 0, 1);
      var i, f;

      switch (name) {
        case 'uiMove':
          pluck(587.33, t, 0.06, 0.085);
          break;

        case 'uiSelect':
          pluck(523.25, t, 0.13, 0.125);
          pluck(783.99, t + 0.07, 0.2, 0.135);
          break;

        case 'uiBack':
          pluck(659.25, t, 0.11, 0.105);
          pluck(392.00, t + 0.07, 0.18, 0.115);
          break;

        case 'start':
          whoosh(t, 0.34, 0.075, 500, 2200, sfxBus, 0.9);
          tone({ freq: 261.63, t: t, dur: 0.45, vol: 0.11, type: 'sine', attack: 0.01 });
          pluck(523.25, t + 0.00, 0.22, 0.115);
          pluck(659.25, t + 0.07, 0.24, 0.12);
          pluck(783.99, t + 0.14, 0.26, 0.125);
          pluck(1046.50, t + 0.21, 0.40, 0.14);
          break;

        case 'pause':
          pluck(659.25, t, 0.14, 0.105);
          pluck(440.00, t + 0.09, 0.24, 0.11);
          break;

        case 'resume':
          pluck(440.00, t, 0.12, 0.105);
          pluck(659.25, t + 0.07, 0.22, 0.115);
          break;

        case 'capture': {
          // 4 úrovne bohatosti podľa p: 3 / 4 / 5 / 8 tónov stúpajúcej pentatoniky
          var count = p < 0.25 ? 3 : (p < 0.5 ? 4 : (p < 0.75 ? 5 : 8));
          var gap = 0.056 - 0.012 * p;
          var vol = 0.115 + 0.02 * p;
          whoosh(t, 0.22, 0.03 + 0.03 * p, 700 + 300 * p, 1600 + 1200 * p, sfxBus, 1.1);
          if (p >= 0.75) {
            tone({ freq: 196.00, t: t, dur: 0.55, vol: 0.10, type: 'sine', attack: 0.008 });
            tone({ freq: 392.00, t: t, dur: 0.42, vol: 0.055, type: 'triangle', attack: 0.008, lp: 900 });
          }
          for (i = 0; i < count; i++) {
            f = SCALE[i];
            pluck(f, t + 0.02 + i * gap, i === count - 1 ? 0.36 : 0.24, vol);
          }
          if (p >= 0.75) {
            // jemný iskrový vrchol na konci veľkého záberu
            pluck(SCALE[8], t + 0.02 + count * gap, 0.30, 0.09, sfxBus, 4200);
          }
          break;
        }

        case 'enemyCapture':
          pluck(440.00, t, 0.2, 0.055, sfxBus, 650);
          pluck(329.63, t + 0.09, 0.26, 0.05, sfxBus, 650);
          break;

        case 'kill':
          whoosh(t, 0.16, 0.055, 900, 2400, sfxBus, 1.2);
          pluck(392.00, t, 0.2, 0.09);
          pluck(587.33, t + 0.00, 0.24, 0.135);
          pluck(783.99, t + 0.06, 0.26, 0.14);
          pluck(987.77, t + 0.12, 0.34, 0.145);
          break;

        case 'death':
          pluck(392.00, t + 0.00, 0.22, 0.135);
          pluck(329.63, t + 0.14, 0.24, 0.125);
          pluck(261.63, t + 0.28, 0.28, 0.12);
          pluck(196.00, t + 0.44, 0.50, 0.115);
          tone({ freq: 155.00, endFreq: 55.00, t: t + 0.44, dur: 0.5, vol: 0.10, type: 'sine', attack: 0.008 });
          whoosh(t + 0.42, 0.38, 0.055, 260, 90, sfxBus, 0.7, 'lowpass');
          break;

        case 'enemyDeath':
          pluck(329.63, t, 0.2, 0.055, sfxBus, 600);
          pluck(246.94, t + 0.12, 0.3, 0.05, sfxBus, 600);
          break;

        case 'respawn':
          whoosh(t, 0.30, 0.04, 400, 1700, sfxBus, 1.0);
          pluck(523.25, t + 0.00, 0.22, 0.115);
          pluck(659.25, t + 0.07, 0.24, 0.12);
          pluck(783.99, t + 0.14, 0.26, 0.125);
          pluck(1046.50, t + 0.21, 0.36, 0.135);
          tone({ freq: 1318.51, t: t + 0.25, dur: 0.32, vol: 0.045, type: 'sine', attack: 0.008 });
          break;

        case 'win': {
          // veselá fanfára ~2 s
          var melody = [
            [392.00, 0.00, 0.16, 0.135],
            [523.25, 0.13, 0.16, 0.14],
            [659.25, 0.26, 0.18, 0.145],
            [783.99, 0.39, 0.34, 0.155],
            [659.25, 0.78, 0.14, 0.125],
            [783.99, 0.90, 0.14, 0.13],
            [1046.50, 1.02, 0.42, 0.155]
          ];
          whoosh(t, 0.32, 0.05, 500, 2600, sfxBus, 0.9);
          for (i = 0; i < melody.length; i++) {
            pluck(melody[i][0], t + melody[i][1], melody[i][2], melody[i][3]);
          }
          // záverečný akord C dur + bas
          var tc = t + 1.42;
          tone({ freq: 130.81, t: tc, dur: 0.6, vol: 0.13, type: 'triangle', attack: 0.01, lp: 600 });
          var chord = [523.25, 659.25, 783.99, 1046.50];
          for (i = 0; i < chord.length; i++) {
            pluck(chord[i], tc, 0.55, 0.095, sfxBus, 2800);
          }
          whoosh(tc, 0.45, 0.035, 2600, 1200, sfxBus, 0.8);
          break;
        }

        case 'lose':
          // krátka zostupná melódia
          pluck(392.00, t + 0.00, 0.26, 0.13, sfxBus, 1600);
          pluck(329.63, t + 0.16, 0.28, 0.12, sfxBus, 1500);
          pluck(261.63, t + 0.32, 0.30, 0.115, sfxBus, 1400);
          pluck(196.00, t + 0.50, 0.50, 0.115, sfxBus, 1200);
          tone({ freq: 98.00, t: t + 0.50, dur: 0.52, vol: 0.09, type: 'sine', attack: 0.01 });
          break;

        case 'tick':
          pluck(880.00, t, 0.05, 0.065, sfxBus, 3000);
          break;

        default:
          break;
      }
    } catch (e) { /* ignore */ }
  }

  // ---- hudba (lookahead scheduler) ----
  function scheduleStep(step, time) {
    try {
      var barIdx = Math.floor(step / 8) % BARS.length;
      var s = step % 8;
      var bar = BARS[barIdx];

      if (s === 0 || s === 4) {
        var bassFreq = bar.bass[s === 0 ? 0 : 1];
        tone({ freq: bassFreq, t: time, dur: s === 0 ? 1.05 : 0.5, vol: s === 0 ? 0.10 : 0.075,
               type: 'triangle', attack: 0.02, dest: musicBus, lp: 520 });
        tone({ freq: bassFreq, t: time, dur: s === 0 ? 0.9 : 0.42, vol: s === 0 ? 0.065 : 0.045,
               type: 'sine', attack: 0.02, dest: musicBus });
      }

      // jemné dýchnutie na konci každého druhého taktu
      var rest = (s === 7 && barIdx % 2 === 1);
      if (!rest) {
        var note = bar.arp[ARP_PATTERN[s]];
        var accent = (s === 0 || s === 4) ? 1 : (s % 2 === 0 ? 0.8 : 0.62);
        pluck(note, time, 0.34, 0.07 * accent, musicBus, 2600);
      }

      // veľmi tichý šumový "brush"
      if (s === 2 || s === 6) {
        whoosh(time, 0.09, 0.014, 5200, 3600, musicBus, 0.8, 'bandpass');
      }
    } catch (e) { /* ignore */ }
  }

  function scheduleMusic() {
    if (!ctx || !enabled || !musicWanted || ctx.state !== 'running') return;
    try {
      if (nextStepTime < ctx.currentTime - 0.05) nextStepTime = ctx.currentTime + 0.05;
      var guard = 0;
      while (nextStepTime < ctx.currentTime + LOOKAHEAD && guard < 32) {
        scheduleStep(stepIndex, nextStepTime);
        nextStepTime += STEP_DUR;
        stepIndex = (stepIndex + 1) % MUSIC_STEPS;
        guard++;
      }
    } catch (e) { /* ignore */ }
  }

  function stopMusicScheduler() {
    if (musicTimer !== null && musicTimer !== undefined) {
      try { root.clearInterval(musicTimer); } catch (e) {}
      musicTimer = null;
    }
  }

  function startMusicIfReady() {
    if (musicTimer !== null && musicTimer !== undefined) return;
    if (!enabled || !musicWanted) return;
    if (!ctx || ctx.state !== 'running') return;
    nextStepTime = nowT() + 0.08;
    stepIndex = 0;
    try {
      musicTimer = root.setInterval(scheduleMusic, TICK_MS);
    } catch (e) {
      musicTimer = null;
      return;
    }
    scheduleMusic();
  }

  function music(on) {
    musicWanted = !!on;
    if (!musicWanted) {
      stopMusicScheduler();
      return;
    }
    if (!enabled) return;
    unlock();
    startMusicIfReady();
  }

  // ---- verejné rozhranie ----
  function isEnabled() {
    return enabled;
  }

  function setEnabled(on) {
    var v = !!on;
    enabled = v;
    writeEnabled(v);
    if (!v) {
      stopMusicScheduler();
      if (sfxBus) rampParam(sfxBus.gain, 0, 0.02);
      if (musicBus) rampParam(musicBus.gain, 0, 0.02);
    } else {
      if (sfxBus) rampParam(sfxBus.gain, 1, 0.02);
      if (musicBus) rampParam(musicBus.gain, MUSIC_BUS_VOL, 0.02);
      if (ctx) {
        try {
          if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
            var pr = ctx.resume();
            if (pr && typeof pr.then === 'function') pr.then(startMusicIfReady, noop);
          }
        } catch (e) { /* ignore */ }
      }
      if (musicWanted) {
        unlock();
        startMusicIfReady();
      }
    }
    return enabled;
  }

  function toggle() {
    setEnabled(!enabled);
    return enabled;
  }

  function handleEvent(ev, humanId) {
    try {
      if (!ev || typeof ev !== 'object') return;
      if (humanId === undefined || humanId === null) humanId = 1;
      var id = ev.playerId;
      if (ev.type === 'capture') {
        if (id === humanId) {
          var gained = typeof ev.gained === 'number' && isFinite(ev.gained) ? ev.gained : 0;
          sfx('capture', clamp(gained / 150, 0.1, 1));
        } else {
          sfx('enemyCapture');
        }
      } else if (ev.type === 'death') {
        if (id === humanId) sfx('death');
        else if (ev.by === humanId) sfx('kill');
        else if (id !== humanId) sfx('enemyDeath');
      } else if (ev.type === 'respawn') {
        if (id === humanId) sfx('respawn');
      } else if (ev.type === 'roundwin') {
        sfx(id === humanId ? 'win' : 'lose');
        music(false);
      }
    } catch (e) { /* ignore */ }
  }

  PB.Sound = {
    unlock: unlock,
    isEnabled: isEnabled,
    setEnabled: setEnabled,
    toggle: toggle,
    sfx: sfx,
    music: music,
    handleEvent: handleEvent
  };
})(typeof window !== 'undefined' ? window : globalThis);
