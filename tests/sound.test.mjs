/* Testy PB.Sound – Node stub WebAudio + localStorage, voliteľne rýchly Playwright check */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');
const audioSource = fs.readFileSync(path.join(srcDir, 'audio.js'), 'utf8');

const SFX_NAMES = ['uiMove', 'uiSelect', 'uiBack', 'start', 'pause', 'resume', 'capture',
  'enemyCapture', 'kill', 'death', 'enemyDeath', 'respawn', 'win', 'lose', 'tick'];

let loadIdx = 0;

async function loadSound(tag) {
  await import(pathToFileURL(path.join(srcDir, 'config.js')).href);
  // audio.js je klasická IIFE (bez exportov) – spustíme čerstvú kópiu v globálnom kontexte
  vm.runInThisContext(audioSource, { filename: 'src/audio.js#' + tag + '_' + (++loadIdx) });
  return globalThis.PB.Sound;
}

function makeStorage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; },
    _data: data
  };
}

function setStorage(store) {
  Object.defineProperty(globalThis, 'localStorage', {
    value: store, configurable: true, writable: true
  });
}

// ---------- fake WebAudio ----------
function installFakeAudio(opts) {
  opts = opts || {};
  let last = null;

  function Param(v) {
    this.value = v;
    this.events = [];
  }
  Param.prototype.setValueAtTime = function (v, t) {
    if (!this.events) throw new Error('bad param');
    this.events.push({ type: 'set', v: v, t: t });
    this.value = v;
    return this;
  };
  Param.prototype.linearRampToValueAtTime = function (v, t) {
    this.events.push({ type: 'lin', v: v, t: t });
    this.value = v;
    return this;
  };
  Param.prototype.exponentialRampToValueAtTime = function (v, t) {
    if (!(v > 0)) throw new Error('exponentialRampToValueAtTime requires > 0');
    this.events.push({ type: 'exp', v: v, t: t });
    this.value = v;
    return this;
  };
  Param.prototype.setTargetAtTime = function (v, t, tc) {
    this.events.push({ type: 'target', v: v, t: t, tc: tc });
    this.value = v;
    return this;
  };
  Param.prototype.cancelScheduledValues = function (t) {
    this.events.push({ type: 'cancel', t: t });
    return this;
  };

  function FakeAudioContext() {
    const self = this;
    const log = {
      osc: [], gain: [], bufferSource: [], filter: [], buffer: [], compressor: [],
      resume: 0, created: {}
    };
    let dest;

    function Base(kind) {
      this.kind = kind;
      this.connections = [];
    }
    Base.prototype.connect = function (d) {
      if (!d || !(d instanceof Base)) throw new Error('connect to invalid destination');
      this.connections.push(d);
      return d;
    };
    Base.prototype.disconnect = function () { this.connections = []; };

    dest = new Base('destination');

    function Osc() {
      Base.call(this, 'oscillator');
      this.type = 'sine';
      this.frequency = new Param(440);
      this.detune = new Param(0);
      this._start = null;
      this._stop = null;
      log.osc.push(this);
      log.created.oscillator = (log.created.oscillator || 0) + 1;
    }
    Osc.prototype = Object.create(Base.prototype);
    Osc.prototype.constructor = Osc;
    Osc.prototype.start = function (t) {
      if (typeof t !== 'number' || !isFinite(t) || t < 0) throw new Error('bad osc start');
      if (this._start !== null) throw new Error('osc started twice');
      this._start = t;
    };
    Osc.prototype.stop = function (t) {
      if (typeof t !== 'number' || !isFinite(t) || t < 0) throw new Error('bad osc stop');
      this._stop = t;
    };

    function Gain() {
      Base.call(this, 'gain');
      this.gain = new Param(1);
      log.gain.push(this);
      log.created.gain = (log.created.gain || 0) + 1;
    }
    Gain.prototype = Object.create(Base.prototype);
    Gain.prototype.constructor = Gain;

    function BufferSource() {
      Base.call(this, 'bufferSource');
      this.buffer = null;
      this.loop = false;
      this.playbackRate = new Param(1);
      this._start = null;
      this._stop = null;
      log.bufferSource.push(this);
      log.created.bufferSource = (log.created.bufferSource || 0) + 1;
    }
    BufferSource.prototype = Object.create(Base.prototype);
    BufferSource.prototype.constructor = BufferSource;
    BufferSource.prototype.start = function (t) {
      if (typeof t !== 'number' || !isFinite(t) || t < 0) throw new Error('bad buf start');
      if (this._start !== null) throw new Error('buffer source started twice');
      this._start = t;
    };
    BufferSource.prototype.stop = function (t) {
      if (typeof t !== 'number' || !isFinite(t) || t < 0) throw new Error('bad buf stop');
      this._stop = t;
    };

    function Biquad() {
      Base.call(this, 'biquad');
      this.type = 'lowpass';
      this.frequency = new Param(350);
      this.Q = new Param(1);
      this.gain = new Param(0);
      this.detune = new Param(0);
      log.filter.push(this);
      log.created.biquad = (log.created.biquad || 0) + 1;
    }
    Biquad.prototype = Object.create(Base.prototype);
    Biquad.prototype.constructor = Biquad;

    function Compressor() {
      Base.call(this, 'compressor');
      this.threshold = new Param(-24);
      this.knee = new Param(30);
      this.ratio = new Param(12);
      this.attack = new Param(0.003);
      this.release = new Param(0.25);
      log.compressor.push(this);
    }
    Compressor.prototype = Object.create(Base.prototype);
    Compressor.prototype.constructor = Compressor;

    self.state = 'suspended';
    self.currentTime = 1.0;
    self.sampleRate = 48000;
    self.destination = dest;
    self.__log = log;
    self.__blockResume = !!opts.blockResume;

    self.createOscillator = function () { return new Osc(); };
    self.createGain = function () { return new Gain(); };
    self.createBufferSource = function () { return new BufferSource(); };
    self.createBiquadFilter = function () { return new Biquad(); };
    self.createDynamicsCompressor = function () { return new Compressor(); };
    self.createBuffer = function (channels, len, sr) {
      if (!(channels >= 1) || !(len >= 1) || !(sr > 0)) throw new Error('bad createBuffer args');
      const data = new Float32Array(len);
      const buf = {
        numberOfChannels: channels,
        length: len,
        sampleRate: sr,
        getChannelData(ch) { return data; }
      };
      log.buffer.push(buf);
      log.created.buffer = (log.created.buffer || 0) + 1;
      return buf;
    };
    self.resume = function () {
      log.resume++;
      if (self.state === 'closed') return Promise.reject(new Error('closed'));
      if (!self.__blockResume) self.state = 'running';
      return Promise.resolve();
    };
    self.suspend = function () {
      self.state = 'suspended';
      return Promise.resolve();
    };
    self.close = function () {
      self.state = 'closed';
      return Promise.resolve();
    };

    last = self;
    globalThis.__lastAC = self;
  }

  globalThis.AudioContext = FakeAudioContext;
  delete globalThis.webkitAudioContext;
  return { get last() { return last; } };
}

// ---------- fake timery (setInterval/clearInterval) ----------
function installFakeTimers() {
  const list = [];
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = function (fn, ms) {
    const t = { id: list.length + 1, fn, ms, cleared: false };
    list.push(t);
    return t;
  };
  globalThis.clearInterval = function (id) {
    if (id && typeof id === 'object') id.cleared = true;
  };
  return {
    list,
    active() { return list.filter(t => !t.cleared); },
    restore() { globalThis.setInterval = origSet; globalThis.clearInterval = origClear; }
  };
}

function oscFreqs(oscs) {
  return oscs.map(o => {
    const ev = o.frequency.events.filter(e => e.type === 'set')[0];
    return ev ? Math.round(ev.v * 1000) / 1000 : null;
  });
}

function maxLinearPeak(gains) {
  let m = 0;
  for (const g of gains) {
    for (const e of g.gain.events) {
      if (e.type === 'lin' && e.v > m) m = e.v;
    }
  }
  return m;
}

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
}
function eq(a, b, msg) {
  assert.deepEqual(a, b, msg);
}
function step(name) {
  passed++;
  console.log('  ok ' + passed + ' – ' + name);
}

// =====================================================================
async function testNoAudioContext() {
  console.log('Test A: bez AudioContext + perzistencia');
  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
  const store = makeStorage();
  setStorage(store);

  const S = await loadSound('noaudio');
  eq(Object.keys(S).sort(),
    ['handleEvent', 'isEnabled', 'music', 'setEnabled', 'sfx', 'toggle', 'unlock'],
    'verejné API PB.Sound');
  for (const k of Object.keys(S)) eq(typeof S[k], 'function', k + ' je funkcia');
  eq(S.isEnabled(), true, 'default je zapnuté');
  eq(store.getItem('paperbox_sound'), null, 'default nič nezapíše');

  assert.doesNotThrow(() => S.unlock());
  assert.doesNotThrow(() => S.unlock());
  for (const name of SFX_NAMES) assert.doesNotThrow(() => S.sfx(name, 0.8));
  assert.doesNotThrow(() => S.sfx('neexistuje'));
  assert.doesNotThrow(() => S.sfx());
  const evs = [
    { type: 'capture', playerId: 1, gained: 50, pct: 0.2, x: 1, y: 2 },
    { type: 'capture', playerId: 2, gained: 80, pct: 0.2, x: 1, y: 2 },
    { type: 'death', playerId: 1, by: 3, cause: 'trail', x: 1, y: 2, lost: 10 },
    { type: 'death', playerId: 2, by: 1, cause: 'trail', x: 1, y: 2, lost: 10 },
    { type: 'death', playerId: 3, by: 4, cause: 'trail', x: 1, y: 2, lost: 10 },
    { type: 'respawn', playerId: 1, x: 1, y: 2 },
    { type: 'respawn', playerId: 2, x: 1, y: 2 },
    { type: 'roundwin', playerId: 1, pct: 0.7 },
    { type: 'roundwin', playerId: 3, pct: 0.7 },
    null, undefined, {}, { type: 'ine' }
  ];
  for (const ev of evs) assert.doesNotThrow(() => S.handleEvent(ev, 1));
  assert.doesNotThrow(() => S.handleEvent());
  assert.doesNotThrow(() => S.music(true));
  assert.doesNotThrow(() => S.music(false));
  assert.doesNotThrow(() => S.music(true));
  assert.doesNotThrow(() => S.music(false));
  step('všetky funkcie sú bezpečné bez AudioContext');

  assert.equal(S.toggle(), false);
  eq(store.getItem('paperbox_sound'), '0', 'toggle zapíše 0');
  assert.equal(S.isEnabled(), false);
  assert.equal(S.toggle(), true);
  eq(store.getItem('paperbox_sound'), '1', 'toggle zapíše 1');
  assert.equal(S.setEnabled(false), false);
  eq(store.getItem('paperbox_sound'), '0');
  assert.equal(S.setEnabled(true), true);
  eq(store.getItem('paperbox_sound'), '1');
  step('toggle/setEnabled perzistujú do localStorage');

  // Poškodené localStorage nesmie zhodiť modul
  setStorage({ getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
  const S2 = await loadSound('badstorage');
  eq(S2.isEnabled(), true, 'pri chybe localStorage default true');
  assert.doesNotThrow(() => S2.setEnabled(false));
  eq(S2.isEnabled(), false);
  assert.doesNotThrow(() => S2.toggle());
  eq(S2.isEnabled(), true);
  step('chybné localStorage je bezpečne ošetrené');

  // Uložená hodnota '0' sa načíta pri štarte
  setStorage(makeStorage({ paperbox_sound: '0' }));
  const S3 = await loadSound('stored0');
  eq(S3.isEnabled(), false, 'načítané false z localStorage');
  setStorage(makeStorage({ paperbox_sound: '1' }));
  const S4 = await loadSound('stored1');
  eq(S4.isEnabled(), true, 'načítané true z localStorage');
  step('perzistencia sa načíta pri novom načítaní modulu');
}

// =====================================================================
async function testWithFakeAudio() {
  console.log('Test B: stub AudioContext – zvuky, eventy, hudba');
  setStorage(makeStorage());
  const fake = installFakeAudio();
  const timers = installFakeTimers();
  try {
    const S = await loadSound('audio');
    eq(fake.last, null, 'AudioContext sa nevytvára pri načítaní');
    S.sfx('uiMove');
    eq(fake.last, null, 'sfx bez kontextu nič nevytvorí');
    step('pred unlock() sa nič nevytvára');

    S.unlock();
    const ac = fake.last;
    const log = ac.__log;
    ok(ac, 'AudioContext vznikol pri unlock()');
    eq(ac.state, 'running', 'po unlock() je running');
    eq(log.resume, 1, 'resume() bol zavolaný');
    ok(log.gain.length >= 3, 'master + sfxBus + musicBus');
    eq(log.gain[0].gain.value, 0.5, 'master gain ~0.5');
    eq(log.compressor.length, 1, 'kompresor vytvorený');
    eq(log.gain[0].connections[0], log.compressor[0], 'master → kompresor');
    eq(log.compressor[0].connections[0], ac.destination, 'kompresor → destination');
    eq(log.gain[1].gain.value, 1, 'sfxBus');
    eq(log.gain[2].gain.value, 0.5, 'musicBus tichší');
    eq(log.buffer.length, 0, 'noise buffer sa vytvára lenivo');
    S.unlock();
    eq(log.resume, 1, 'druhý unlock už neresumuje running kontext');
    eq(ac.__log.created.gain, log.gain.length, 'druhý unlock nevytvára nové gainy');
    step('unlock() vytvoril AudioContext, master/kompresor a zbernice');

    // Každý sfx vytvorí zmysluplné nodes, obálky bez klikancov
    for (const name of SFX_NAMES) {
      const bOsc = log.osc.length, bGain = log.gain.length, bBuf = log.bufferSource.length;
      assert.doesNotThrow(() => S.sfx(name));
      const newOsc = log.osc.slice(bOsc);
      const newGain = log.gain.slice(bGain);
      const newBuf = log.bufferSource.slice(bBuf);
      ok(newOsc.length > 0, name + ': aspoň jeden oscilátor');
      ok(newGain.length > 0, name + ': aspoň jeden gain');
      const peak = maxLinearPeak(newGain);
      ok(peak > 0.01 && peak <= 0.25, name + ': peak ' + peak + ' je 0.01..0.25');
      for (const g of newGain) {
        for (const e of g.gain.events) {
          if (e.type === 'exp') ok(e.v > 0, name + ': exp ramp > 0');
        }
        const first = g.gain.events[0];
        ok(first && first.type === 'set' && first.v > 0, name + ': obálka začína ticho (žiadny klik)');
        ok(first.t >= ac.currentTime, name + ': čas obálky nie je v minulosti');
      }
      for (const o of newOsc) {
        ok(o.type === 'sine' || o.type === 'triangle', name + ': typ ' + o.type);
        ok(o._start >= ac.currentTime, name + ': start >= currentTime');
        ok(o._stop > o._start, name + ': stop > start');
        const f = oscFreqs([o])[0];
        ok(f >= 25 && f <= 3000, name + ': frekvencia ' + f + ' v rozumnom rozsahu');
      }
      for (const b of newBuf) {
        ok(b.loop === true, name + ': šum loop');
        ok(b._start >= ac.currentTime && b._stop > b._start, name + ': šum časovanie');
        ok(b.buffer && b.buffer.length > 0, name + ': buffer');
      }
      if (name === 'capture') ok(newBuf.length === 1, 'capture má whoosh');
      if (name === 'win') ok(newOsc.length >= 10, 'win je bohatá fanfára');
      if (name === 'enemyCapture' || name === 'enemyDeath') ok(peak <= 0.08, name + ': tiché');
    }
    step('všetkých 15 sfx vytvorí platné nodes s tichými obálkami');

    // capture – aspoň 3 úrovne bohatosti
    function captureOscCount(param) {
      const n = log.osc.length;
      S.sfx('capture', param);
      return log.osc.length - n;
    }
    const c0 = captureOscCount(0), c1 = captureOscCount(0.4), c2 = captureOscCount(0.7), c3 = captureOscCount(1);
    ok(c0 < c1 && c1 < c2 && c2 < c3, 'capture úrovne rastú: ' + [c0, c1, c2, c3].join(' < '));
    ok(new Set([c0, c1, c2, c3]).size >= 3, 'aspoň 3 rôzne úrovne');
    eq(captureOscCount(-5), c0, 'param < 0 sa oreže na 0');
    eq(captureOscCount(99), c3, 'param > 1 sa oreže na 1');
    eq(captureOscCount(NaN), captureOscCount(0.5), 'NaN → default 0.5');
    step('capture má 4 úrovne bohatosti (' + [c0, c1, c2, c3].join('/') + ' osc)');

    // trvanie win / lose
    function sfxSpan(name) {
      const b = log.osc.length;
      const t0 = ac.currentTime;
      S.sfx(name);
      let maxStop = 0;
      for (const o of log.osc.slice(b)) if (o._stop > maxStop) maxStop = o._stop;
      return maxStop - t0;
    }
    const winSpan = sfxSpan('win');
    const loseSpan = sfxSpan('lose');
    ok(winSpan >= 1.8 && winSpan <= 2.6, 'win ~2 s (namerané ' + winSpan.toFixed(2) + ' s)');
    ok(loseSpan >= 0.3 && loseSpan <= 1.5, 'lose krátka (namerané ' + loseSpan.toFixed(2) + ' s)');
    ok(loseSpan < winSpan, 'lose je kratšia ako win');
    step('win ~' + winSpan.toFixed(2) + ' s, lose ~' + loseSpan.toFixed(2) + ' s');

    // ---- handleEvent mapovanie ----
    function sfxFreqs(name, param) {
      const b = log.osc.length;
      S.sfx(name, param);
      return oscFreqs(log.osc.slice(b));
    }
    function eventFreqs(ev, humanId) {
      const b = log.osc.length;
      S.handleEvent(ev, humanId);
      return oscFreqs(log.osc.slice(b));
    }
    function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
    function checkEv(ev, humanId, expectedName, expectedParam, label) {
      const expected = sfxFreqs(expectedName, expectedParam);
      const got = eventFreqs(ev, humanId);
      ok(got.length > 0, label + ': niečo zahralo');
      eq(got, expected, label + ' → ' + expectedName);
    }

    checkEv({ type: 'capture', playerId: 1, gained: 30 }, 1, 'capture', clamp(30 / 150, 0.1, 1), 'capture človeka 30');
    checkEv({ type: 'capture', playerId: 1, gained: 400 }, 1, 'capture', 1, 'capture človeka 400');
    checkEv({ type: 'capture', playerId: 1, gained: 0 }, 1, 'capture', 0.1, 'capture človeka 0 (min 0.1)');
    checkEv({ type: 'capture', playerId: 2, gained: 100 }, 1, 'enemyCapture', undefined, 'capture bota');
    checkEv({ type: 'death', playerId: 1, by: 3, cause: 'trail' }, 1, 'death', undefined, 'smrť človeka');
    checkEv({ type: 'death', playerId: 2, by: 1, cause: 'trail' }, 1, 'kill', undefined, 'človek zabil bota');
    checkEv({ type: 'death', playerId: 3, by: 4, cause: 'trail' }, 1, 'enemyDeath', undefined, 'bot zabil bota');
    checkEv({ type: 'death', playerId: 4, by: 0, cause: 'self' }, 1, 'enemyDeath', undefined, 'bot zomrel sám');
    checkEv({ type: 'respawn', playerId: 1 }, 1, 'respawn', undefined, 'respawn človeka');
    checkEv({ type: 'death', playerId: 5, by: 0, cause: 'self' }, 5, 'death', undefined, 'iné humanId – smrť');
    checkEv({ type: 'death', playerId: 2, by: 5, cause: 'trail' }, 5, 'kill', undefined, 'iné humanId – kill');

    let b = log.osc.length, bBuf = log.bufferSource.length;
    S.handleEvent({ type: 'respawn', playerId: 2 }, 1);
    eq(log.osc.length, b, 'respawn bota je ticho');
    eq(log.bufferSource.length, bBuf, 'respawn bota nič');
    for (const ev of [null, undefined, {}, { type: 'nic' }, { type: 'capture' }]) {
      // {type:'capture'} bez playerId nie je human → enemyCapture; ostatné nič
      if (ev && ev.type === 'capture') continue;
      const n = log.osc.length;
      assert.doesNotThrow(() => S.handleEvent(ev, 1));
      eq(log.osc.length, n, 'neznámy event nič nezahrá');
    }
    step('handleEvent mapuje capture/death/respawn presne podľa špecifikácie');

    // ---- hudba + lookahead scheduler ----
    eq(timers.active().length, 0, 'pred music(true) žiadny timer');
    const bMusic = log.osc.length;
    const bGainMusic = log.gain.length;
    S.music(true);
    S.music(true);
    eq(timers.active().length, 1, 'práve jeden scheduler interval');
    eq(timers.active()[0].ms, 100, 'interval 100 ms');
    const musicOsc = log.osc.slice(bMusic);
    ok(musicOsc.length > 0, 'hudba hneď naplánovala tóny');
    for (const o of musicOsc) {
      ok(o._start >= ac.currentTime && o._start <= ac.currentTime + 0.3 + 0.29 + 0.02,
        'lookahead ≤ ~0.3 s (start ' + (o._start - ac.currentTime).toFixed(3) + ')');
      const f = oscFreqs([o])[0];
      ok(f >= 60 && f <= 2000, 'hudobná frekvencia ' + f);
    }
    const musicPeak = maxLinearPeak(log.gain.slice(bGainMusic));
    ok(musicPeak > 0 && musicPeak <= 0.15, 'hudba je tichá (peak ' + musicPeak + ')');
    ok(log.bufferSource.length > 0, 'hudba má jemný šumový brush');

    const timer1 = timers.active()[0];
    const nBeforeTick = log.osc.length;
    ac.currentTime += 0.5;
    timer1.fn();
    ok(log.osc.length > nBeforeTick, 'scheduler po ticku naplánuje ďalšie tóny');
    for (const o of log.osc.slice(nBeforeTick)) {
      ok(o._start >= ac.currentTime - 0.001, 'nové tóny nie sú v minulosti');
    }
    const lastStopBefore = Math.max.apply(null, log.osc.slice(nBeforeTick).map(o => o._stop));
    ok(lastStopBefore <= ac.currentTime + 0.3 + 1.1, 'stop čas v rozumnom lookahead okne');

    S.music(false);
    eq(timer1.cleared, true, 'music(false) zruší interval');
    eq(timers.active().length, 0);
    const nAfterStop = log.osc.length;
    ac.currentTime += 0.5;
    timer1.fn();
    eq(log.osc.length, nAfterStop, 'po music(false) sa nič nenaplánuje');
    step('hudba: lookahead scheduler, tichá, music(false) zastaví');

    // roundwin → win/lose + music(false)
    S.music(true);
    eq(timers.active().length, 1);
    const timerRw = timers.active()[0];
    checkEv({ type: 'roundwin', playerId: 1, pct: 0.7 }, 1, 'win', undefined, 'roundwin človeka');
    eq(timerRw.cleared, true, 'roundwin zruší hudbu');
    eq(timers.active().length, 0);
    checkEv({ type: 'roundwin', playerId: 3, pct: 0.7 }, 1, 'lose', undefined, 'roundwin bota');
    step('roundwin → win/lose a zastaví hudbu');

    // setEnabled(false) vypne efekty aj hudbu; true obnoví rozohranú hudbu
    S.music(true);
    eq(timers.active().length, 1);
    const tEnabled = timers.active()[0];
    eq(S.setEnabled(false), false);
    eq(timers.active().length, 0, 'setEnabled(false) zastaví scheduler');
    eq(tEnabled.cleared, true);
    eq(store_get(), '0');
    const nDisabled = log.osc.length, bDisabled = log.bufferSource.length;
    for (const name of SFX_NAMES) S.sfx(name, 1);
    S.handleEvent({ type: 'capture', playerId: 1, gained: 200 }, 1);
    S.music(true);
    eq(log.osc.length, nDisabled, 'vypnuté: sfx nič nevytvorí');
    eq(log.bufferSource.length, bDisabled, 'vypnuté: šum nič');
    eq(timers.active().length, 0, 'vypnuté: hudba sa nespustí');
    // hudba bola žiadaná → po zapnutí sa obnoví
    eq(S.setEnabled(true), true);
    eq(store_get(), '1');
    eq(timers.active().length, 1, 'setEnabled(true) obnoví hudbu');
    const nEnabled = log.osc.length;
    S.sfx('tick');
    ok(log.osc.length > nEnabled, 'po zapnutí sfx opäť hrá');
    step('setEnabled(false/true) vypne a obnoví efekty aj rozohranú hudbu');

    // toggle
    eq(S.toggle(), false);
    eq(store_get(), '0');
    eq(timers.active().length, 0);
    eq(S.toggle(), true);
    eq(store_get(), '1');
    eq(timers.active().length, 1, 'toggle(true) obnoví hudbu, lebo bola žiadaná');
    S.music(false);
    S.toggle();
    eq(S.isEnabled(), false);
    S.toggle();
    eq(S.isEnabled(), true);
    eq(timers.active().length, 0, 'po music(false) sa toggle(true) hudbu nespustí');
    step('toggle vracia nový stav a rešpektuje hudbu');

    // Perzistencia pri novom načítaní
    S.setEnabled(false);
    eq(store_get(), '0');
    const S2 = await loadSound('reload0');
    eq(S2.isEnabled(), false, 'nové načítanie prečíta 0');
    S2.setEnabled(true);
    eq(store_get(), '1');
    const S3 = await loadSound('reload1');
    eq(S3.isEnabled(), true, 'nové načítanie prečíta 1');
    step('perzistencia prežije nové načítanie modulu');

    function store_get() {
      return globalThis.localStorage.getItem('paperbox_sound');
    }
  } finally {
    timers.restore();
    delete globalThis.AudioContext;
    delete globalThis.__lastAC;
  }
}

// =====================================================================
async function testSuspended() {
  console.log('Test C: pozastavený AudioContext');
  setStorage(makeStorage());
  const fake = installFakeAudio({ blockResume: true });
  const timers = installFakeTimers();
  try {
    const S = await loadSound('suspended');
    S.unlock();
    const ac = fake.last;
    const log = ac.__log;
    ok(ac, 'kontext vznikol');
    eq(ac.state, 'suspended', 'resume je zablokovaný (autoplay policy)');
    ok(log.resume >= 1, 'resume bol skúsený');
    for (const name of SFX_NAMES) assert.doesNotThrow(() => S.sfx(name, 1));
    assert.doesNotThrow(() => S.handleEvent({ type: 'capture', playerId: 1, gained: 150 }, 1));
    S.music(true);
    eq(log.osc.length, 0, 'pozastavený kontext: žiadne tóny');
    eq(log.bufferSource.length, 0, 'pozastavený kontext: žiadny šum');
    eq(timers.active().length, 0, 'pozastavený kontext: scheduler nebeží');
    eq(S.isEnabled(), true, 'preferencia zostáva zapnutá');
    step('pozastavený kontext je bezpečný a tichý');

    // prebudenie
    ac.__blockResume = false;
    S.unlock();
    await Promise.resolve();
    eq(ac.state, 'running');
    ok(log.osc.length > 0, 'po prebudení sa rozohraná hudba naplánuje');
    eq(timers.active().length, 1, 'scheduler beží po prebudení');
    S.sfx('capture', 1);
    ok(log.osc.length > 0);
    step('po prebudení sa hudba aj efekty rozbehnú');

    // zatvorený / zlyhávajúci kontext
    ac.state = 'closed';
    const n = log.osc.length;
    S.sfx('win');
    S.music(false);
    S.music(true);
    S.setEnabled(false);
    S.setEnabled(true);
    eq(log.osc.length, n, 'closed kontext: nič sa neprehrá');
    step('closed kontext nič neprehrá a nič nezhodí');
  } finally {
    timers.restore();
    delete globalThis.AudioContext;
    delete globalThis.__lastAC;
  }
}

// =====================================================================
async function testPlaywrightAudio() {
  console.log('Test D: Playwright – reálny AudioContext');
  let chromium = null;
  try {
    ({ chromium } = require('playwright'));
  } catch (e) {
    try {
      const groot = execSync('npm root -g', { encoding: 'utf8' }).trim();
      ({ chromium } = require(path.join(groot, 'playwright')));
    } catch (e2) {
      chromium = null;
    }
  }
  if (!chromium) {
    console.log('  (preskočené – Playwright nie je dostupný)');
    return;
  }
  const browser = await chromium.launch({
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']
  });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.route('http://paperbox.test/', route => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body><h1>Paper Box sound</h1></body></html>'
    }));
    await page.goto('http://paperbox.test/');
    await page.evaluate(() => {
      window.__ctxs = [];
      var Orig = window.AudioContext || window.webkitAudioContext;
      if (Orig) {
        var Wrapped = function () {
          var c = new Orig();
          window.__ctxs.push(c);
          return c;
        };
        Wrapped.prototype = Orig.prototype;
        window.AudioContext = Wrapped;
        window.webkitAudioContext = Wrapped;
      }
      window.__err = null;
      window.addEventListener('error', function (e) { window.__err = String(e.message || e.error); });
    });
    await page.addScriptTag({ path: path.join(srcDir, 'config.js') });
    await page.addScriptTag({ path: path.join(srcDir, 'audio.js') });

    const r = await page.evaluate(async () => {
      var out = { failed: null };
      try {
        PB.Sound.unlock();
        await new Promise(function (res) { setTimeout(res, 150); });
        var ctx = window.__ctxs[0];
        out.state1 = ctx ? ctx.state : 'none';
        out.ctxCount = window.__ctxs.length;
        var names = ['uiMove', 'uiSelect', 'uiBack', 'start', 'pause', 'resume', 'capture',
          'enemyCapture', 'kill', 'death', 'enemyDeath', 'respawn', 'win', 'lose', 'tick'];
        for (var i = 0; i < names.length; i++) {
          if (names[i] === 'capture') PB.Sound.sfx(names[i], 1);
          else PB.Sound.sfx(names[i]);
        }
        PB.Sound.handleEvent({ type: 'capture', playerId: 1, gained: 95, pct: 0.2, x: 10, y: 10 }, 1);
        PB.Sound.handleEvent({ type: 'death', playerId: 2, by: 1, cause: 'trail', x: 5, y: 5, lost: 12 }, 1);
        PB.Sound.music(true);
        await new Promise(function (res) { setTimeout(res, 350); });
        out.state2 = ctx ? ctx.state : 'none';
        PB.Sound.music(false);
        PB.Sound.setEnabled(false);
        out.enabledOff = PB.Sound.isEnabled();
        PB.Sound.setEnabled(true);
        out.enabledOn = PB.Sound.isEnabled();
        out.stored = window.localStorage.getItem('paperbox_sound');
      } catch (e) {
        out.failed = String(e && e.stack ? e.stack : e);
      }
      out.err = window.__err;
      return out;
    });

    eq(r.failed, null, 'žiadna výnimka v prehliadači');
    eq(r.err, null, 'žiadna chyba na stránke');
    eq(pageErrors, [], 'žiadne pageerror');
    eq(r.ctxCount, 1, 'jeden AudioContext');
    eq(r.state1, 'running', 'po unlock() je AudioContext running');
    eq(r.state2, 'running', 'po prehratí zvukov a hudby stále running');
    eq(r.enabledOff, false);
    eq(r.enabledOn, true);
    eq(r.stored, '1');
    step('reálny prehliadač: unlock → running, všetky sfx + hudba bez chyby');
  } finally {
    await browser.close();
  }
}

// =====================================================================
try {
  await testNoAudioContext();
  await testWithFakeAudio();
  await testSuspended();
  await testPlaywrightAudio();
  console.log('\nsound.test.mjs: OK (' + passed + ' skupín testov prešlo)');
} catch (e) {
  console.error('\nsound.test.mjs: ZLYHALO');
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
}
