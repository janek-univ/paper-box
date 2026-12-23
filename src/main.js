/* Paper Box – hlavná slučka, stavový automat a prepojenie modulov */
(function (root) {
  'use strict';
  var PB = root.PB;
  var util = PB.util;
  var doc = root.document;

  function $(id) { return doc.getElementById(id); }
  function on(el, ev, fn) { if (el && el.addEventListener) el.addEventListener(ev, fn); }

  var store = {
    get: function (k, d) {
      try { var v = root.localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; }
    },
    set: function (k, v) { try { root.localStorage.setItem(k, String(v)); } catch (e) {} }
  };

  var canvas = $('game');
  var padEl = $('pad');
  var scr = { menu: $('scr-menu'), help: $('scr-help'), pause: $('scr-pause'), roundover: $('scr-roundover') };
  var listEl = { main: $('menu-main'), pause: $('menu-pause'), roundover: $('menu-roundover') };

  // ---------- stav ----------
  var state = 'menu';         // 'menu' | 'help' | 'playing' | 'paused' | 'roundover'
  var overlayShown = false;   // je už zobrazený overlay konca kola?
  var roundBestPct = 0;       // najlepšie % človeka v tomto kole
  var recordBroken = false;   // padol v tomto kole rekord?
  var lastRoundWon = false;   // vyhral človek posledné kolo?
  var roundOverTimer = 0;
  var toastTimer = 0;

  // ---------- rekord (localStorage: paperbox_best = {"pct":0.63,"round":4}) ----------
  var best = readBest();
  function readBest() {
    try {
      var raw = store.get('paperbox_best', '');
      if (raw) {
        var o = JSON.parse(raw);
        if (o && typeof o.pct === 'number' && isFinite(o.pct) && o.pct > 0) {
          return { pct: Math.min(1, o.pct), round: o.round || 1 };
        }
      }
    } catch (e) {}
    return { pct: 0, round: 0 };
  }
  function saveBest() { store.set('paperbox_best', JSON.stringify(best)); }

  // ---------- moduly ----------
  var seedBase = ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) & 0x7fffffff) || 1;
  var game = PB.Core.createGame({ seed: seedBase, round: 1 });
  var renderer = PB.Render.create(canvas);
  var sound = PB.Sound;

  function freshSeed() {
    seedBase = (Math.imul(seedBase, 1664525) + 1013904223) & 0x7fffffff;
    if (seedBase <= 0) seedBase = 1;
    return seedBase;
  }

  function pctOf(i) {
    var p = game.players[i];
    if (!p) return 0;
    return p.territory / (game.N * game.N);
  }

  // ---------- ponuky ----------
  var menus = {
    main: {
      index: 0,
      items: [
        { text: function () { return 'Hrať'; },
          activate: function () { sound.sfx('uiSelect'); startRound(1); } },
        { text: function () { return 'Ako hrať'; },
          activate: function () { sound.sfx('uiSelect'); openHelp(); } },
        { text: function () { return 'Zvuk: ' + (sound.isEnabled() ? 'Zapnutý' : 'Vypnutý'); },
          activate: function () { toggleSound(); },
          adjust: function () { toggleSound(); } }
      ]
    },
    pause: {
      index: 0,
      items: [
        { text: function () { return 'Pokračovať'; },
          activate: function () { resume(); } },
        { text: function () { return 'Reštart kola'; },
          activate: function () { sound.sfx('uiSelect'); startRound(game.round); } },
        { text: function () { return 'Hlavné menu'; },
          activate: function () { sound.sfx('uiBack'); goMenu(); } }
      ]
    },
    roundover: {
      index: 0,
      items: [
        { text: function () {
            return lastRoundWon ? 'Ďalšie kolo (' + (game.round + 1) + ')' : 'Skús to znova (kolo ' + game.round + ')';
          },
          activate: function () {
            sound.sfx('uiSelect');
            startRound(lastRoundWon ? game.round + 1 : game.round);
          } }
      ]
    }
  };

  function renderMenu(which) {
    var m = menus[which], el = listEl[which];
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    for (var i = 0; i < m.items.length; i++) {
      var li = doc.createElement('li');
      var txt = m.items[i].text();
      if (i === m.index) {
        li.className = 'sel';
        if (m.items[i].adjust) txt = '\u2039  ' + txt + '  \u203A';
      }
      li.textContent = txt;
      el.appendChild(li);
    }
  }

  function moveMenu(which, delta) {
    var m = menus[which];
    var n = m.items.length;
    if (!n) return;
    m.index = ((m.index + delta) % n + n) % n;
    sound.sfx('uiMove');
    renderMenu(which);
  }

  function updateBestLabel() {
    var el = $('menu-best');
    if (!el) return;
    el.textContent = best.pct > 0 ? 'REKORD: ' + util.pctText(best.pct) + '  ·  kolo ' + best.round : '';
  }

  function showScreen(name) {
    for (var k in scr) {
      if (Object.prototype.hasOwnProperty.call(scr, k) && scr[k]) {
        scr[k].classList.toggle('off', k !== name);
      }
    }
    syncPad();
  }

  // ---------- ovládanie virtuálnym kurzorom (TV Bro: bodka + OK = klik na pozícii kurzora) ----------
  function syncPad() {
    if (padEl) padEl.classList.toggle('off', state !== 'playing');
  }

  function hitPad(x, y) {
    if (!padEl || padEl.classList.contains('off')) return null;
    var btns = padEl.querySelectorAll('[data-pad]');
    var padPx = Math.max(8, Math.min(root.innerWidth || 1280, root.innerHeight || 720) * 0.014);
    for (var i = 0; i < btns.length; i++) {
      var r = btns[i].getBoundingClientRect();
      if (x >= r.left - padPx && x <= r.right + padPx && y >= r.top - padPx && y <= r.bottom + padPx) return btns[i];
    }
    return null;
  }

  function flashPad(el) {
    el.classList.add('hit');
    setTimeout(function () { el.classList.remove('hit'); }, 150);
  }

  // klik na stranu obrazovky = smer (stred obrazovky je hráč)
  function zoneDir(x, y) {
    var w = root.innerWidth || 1280, h = root.innerHeight || 720;
    var dx = (x - w / 2) / (w / 2), dy = (y - h / 2) / (h / 2);
    if (Math.abs(dx) < 0.13 && Math.abs(dy) < 0.13) return null;
    if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
    return dy > 0 ? 'down' : 'up';
  }

  function hitMenuItem(which, x, y) {
    var el = listEl[which];
    if (!el) return -1;
    var items = el.children, padPx = 8;
    for (var i = 0; i < items.length; i++) {
      var r = items[i].getBoundingClientRect();
      if (x >= r.left - padPx && x <= r.right + padPx && y >= r.top - padPx && y <= r.bottom + padPx) return i;
    }
    return -1;
  }

  function toast(text) {
    var el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 1500);
  }

  // ---------- prechody stavov ----------
  function goMenu() {
    clearTimeout(roundOverTimer);
    overlayShown = false;
    state = 'menu';
    sound.music(false);
    if (PB.AI && PB.AI.reset) PB.AI.reset();
    game.reset({ round: 1, seed: freshSeed() });
    renderer.reset();
    menus.main.index = 0;
    renderMenu('main');
    updateBestLabel();
    showScreen('menu');
  }

  function openHelp() {
    state = 'help';
    showScreen('help');
  }

  function backFromHelp() {
    sound.sfx('uiBack');
    state = 'menu';
    renderMenu('main');
    showScreen('menu');
  }

  function startRound(round) {
    round = Math.max(1, round | 0);
    clearTimeout(roundOverTimer);
    overlayShown = false;
    roundBestPct = 0;
    recordBroken = false;
    game.reset({ round: round, seed: freshSeed() });
    if (PB.AI && PB.AI.reset) PB.AI.reset();
    renderer.reset();
    state = 'playing';
    showScreen(null);
    sound.unlock();
    sound.sfx('start');
    sound.music(true);
  }

  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    sound.music(false);
    sound.sfx('pause');
    var pk = $('pause-kicker');
    if (pk) pk.textContent = 'KOLO ' + game.round + '  ·  ' + util.pctText(pctOf(0)) + ' ÚZEMIA';
    menus.pause.index = 0;
    renderMenu('pause');
    showScreen('pause');
  }

  function resume() {
    if (state !== 'paused') return;
    state = 'playing';
    sound.sfx('resume');
    sound.music(true);
    showScreen(null);
  }

  function toggleSound() {
    sound.unlock();
    var enabled = sound.toggle();
    if (state === 'playing') {
      if (enabled) sound.music(true);
      else sound.music(false);
    }
    toast('Zvuk: ' + (enabled ? 'Zapnutý' : 'Vypnutý'));
    if (state === 'menu') renderMenu('main');
  }

  function checkRecord() {
    var pct = pctOf(0);
    if (pct > roundBestPct) roundBestPct = pct;
    if (pct > best.pct + 1e-9) {
      best = { pct: pct, round: game.round };
      recordBroken = true;
      saveBest();
    }
  }

  function onRoundWin(ev) {
    state = 'roundover';
    overlayShown = false;
    syncPad();
    sound.music(false);
    checkRecord();
    var winner = game.players[ev.playerId - 1];
    var humanWon = ev.playerId === 1;
    lastRoundWon = humanWon;
    var hpct = pctOf(0);
    var wasRecord = recordBroken;
    roundOverTimer = setTimeout(function () {
      if (state !== 'roundover') return;
      overlayShown = true;
      var kk = $('ro-kicker'), tt = $('ro-title'), ss = $('ro-sub'), rc = $('ro-card'), rr = $('ro-record');
      if (kk) kk.textContent = 'KONIEC KOLA ' + game.round;
      if (tt) tt.textContent = humanWon ? 'VÍŤAZSTVO!' : (winner ? winner.name.toUpperCase() + ' VYHRAL' : 'KONIEC HRY');
      if (ss) {
        ss.textContent = humanWon
          ? 'Zabral si ' + util.pctText(ev.pct) + ' mapy. Skvelá práca!'
          : util.pctText(ev.pct) + ' mapy zabral ' + (winner ? winner.name : '?') + '. Ty si mal ' + util.pctText(hpct) + '. Skús to znova!';
      }
      if (rc) rc.className = 'card card-narrow ' + (humanWon ? 'win' : 'lose');
      if (rr) {
        rr.classList.toggle('off', !wasRecord);
        rr.textContent = 'NOVÝ REKORD: ' + util.pctText(best.pct);
      }
      menus.roundover.index = 0;
      renderMenu('roundover');
      showScreen('roundover');
    }, 1100);
  }

  // ---------- vstup ----------
  on(root, 'keydown', function (e) {
    if (e && (e.ctrlKey || e.metaKey || e.altKey)) return;
    sound.unlock();
  });

  var input = PB.Input.create({
    onDir: function (dir) {
      if (state === 'playing') {
        game.setDirection(game.players[0], dir);
        return;
      }
      if (state === 'menu') {
        if (dir === 'up') moveMenu('main', -1);
        else if (dir === 'down') moveMenu('main', 1);
        else {
          var it = menus.main.items[menus.main.index];
          if (it && it.adjust) it.adjust(dir);
        }
        return;
      }
      if (state === 'paused') {
        if (dir === 'up') moveMenu('pause', -1);
        else if (dir === 'down') moveMenu('pause', 1);
      }
    },
    onConfirm: function (x, y) {
      sound.unlock();
      var hasPos = typeof x === 'number' && typeof y === 'number';
      if (state === 'playing') {
        if (hasPos) {
          var btn = hitPad(x, y);
          if (btn) {
            flashPad(btn);
            var pk = btn.getAttribute('data-pad');
            if (pk === 'pause') { pause(); return; }
            game.setDirection(game.players[0], pk);
            return;
          }
          var zd = zoneDir(x, y);
          if (zd) game.setDirection(game.players[0], zd);
          return; // klik na ploche hry nikdy nezapauzuje (na to je tlačidlo PAUZA alebo klávesa P / OK z klávesnice)
        }
        pause();
        return;
      }
      if (state === 'menu') {
        if (hasPos) {
          var mi = hitMenuItem('main', x, y);
          if (mi >= 0) { menus.main.index = mi; renderMenu('main'); }
        }
        var it = menus.main.items[menus.main.index];
        if (it) it.activate();
        return;
      }
      if (state === 'help') { backFromHelp(); return; }
      if (state === 'paused') {
        if (hasPos) {
          var pi = hitMenuItem('pause', x, y);
          if (pi >= 0) { menus.pause.index = pi; renderMenu('pause'); }
        }
        var itp = menus.pause.items[menus.pause.index];
        if (itp) itp.activate();
        return;
      }
      if (state === 'roundover') {
        if (!overlayShown) return;
        if (hasPos) {
          var ri = hitMenuItem('roundover', x, y);
          if (ri >= 0) { menus.roundover.index = ri; renderMenu('roundover'); }
        }
        var it2 = menus.roundover.items[0];
        if (it2) it2.activate();
      }
    },
    onPause: function () {
      if (state === 'playing') pause();
      else if (state === 'paused') resume();
      else if (state === 'help') backFromHelp();
    },
    onMute: function () { toggleSound(); },
    onRestart: function () {
      if (state === 'paused') {
        sound.unlock();
        sound.sfx('uiSelect');
        startRound(game.round);
      }
    }
  });

  // ---------- automatická pauza pri strate fokusu ----------
  function autoPause() { if (state === 'playing') pause(); }
  on(root, 'blur', autoPause);
  on(doc, 'visibilitychange', function () { if (doc.hidden) autoPause(); });
  on(root, 'resize', function () { renderer.resize(); });

  // ---------- hlavná slučka ----------
  var last = 0;
  function frame(now) {
    root.requestAnimationFrame(frame);
    if (!last) last = now;
    var dt = (now - last) / 1000;
    last = now;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.05) dt = 0.05;

    if (state === 'playing') {
      if (PB.AI && PB.AI.update) PB.AI.update(game, dt);
      game.update(dt);
      var evs = game.drainEvents();
      for (var i = 0; i < evs.length; i++) {
        var ev = evs[i];
        renderer.event(ev);
        sound.handleEvent(ev, 1);
        if (ev.type === 'capture' && ev.playerId === 1) checkRecord();
        else if (ev.type === 'roundwin') onRoundWin(ev);
      }
    }

    var hud = state !== 'menu' && state !== 'help';
    renderer.draw(game, state === 'paused' ? 0 : dt, { hud: hud });
  }

  // ---------- štart ----------
  renderer.resize();
  if (PB.AI && PB.AI.reset) PB.AI.reset();
  renderer.reset();
  menus.main.index = 0;
  renderMenu('main');
  updateBestLabel();
  showScreen('menu');
  state = 'menu';
  // ladiace okno pre vývojárov (napr. Playwright): len na čítanie
  PB.debug = {
    game: game,
    renderer: renderer,
    sound: sound,
    input: input,
    state: function () { return state; },
    overlayShown: function () { return overlayShown; },
    best: function () { return best; }
  };
  root.requestAnimationFrame(frame);
})(typeof window !== 'undefined' ? window : globalThis);
