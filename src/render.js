/* Paper Box – vykreslenie hry (svet + HUD) na canvas 2D.
 * Rozhranie: PB.Render.create(canvas) -> { resize, reset, event, draw }
 * Render iba číta herný stav, nikdy ho nemení. ES2017-safe, bez závislostí.
 */
(function (root) {
  'use strict';
  var PB = root.PB = root.PB || {};

  var TAU = Math.PI * 2;
  var VIEW_H = 42;              // vertikálne vidno 42 buniek (výška bunky = h / 42)
  var TEX_CELL = 12;            // px na bunku v cache území (off-screen canvas)
  var MINI_SIZE = 240;          // px minimapy (cache)
  var MAX_PARTICLES = 460;
  var MAX_RINGS = 32;
  var MAX_FLOATERS = 28;
  var MAX_PENDING = 64;

  var PANEL_BG = 'rgba(24,20,32,0.90)';
  var PANEL_BORDER = 'rgba(255,255,255,0.14)';
  var GOLD = '#ffd23f';
  var INK = '#2c2236';
  var CREAM = '#fffdf7';

  // ---------- čisté pomocné funkcie ----------
  function parseHex(hex) {
    if (typeof hex !== 'string') return [200, 200, 200];
    var s = hex.charAt(0) === '#' ? hex.substring(1) : hex;
    if (s.length === 3) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
    var n = parseInt(s, 16);
    if (isNaN(n)) return [200, 200, 200];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function mixRgb(a, b, t) {
    return [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t)
    ];
  }
  function rgbCss(c, a) {
    if (a == null) return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function easeOutCubic(t) { t = t < 0 ? 0 : (t > 1 ? 1 : t); var q = 1 - t; return 1 - q * q * q; }
  function easeOutBack(t) {
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    var c1 = 1.70158, c3 = c1 + 1, p = t - 1;
    return 1 + c3 * p * p * p + c1 * p * p;
  }
  // zaoblený obdĺžnik (bez ctx.roundRect kvôli starším WebView)
  function rrPath(c, x, y, ww, hh, r) {
    if (r > ww * 0.5) r = ww * 0.5;
    if (r > hh * 0.5) r = hh * 0.5;
    if (r < 0) r = 0;
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + ww - r, y);
    c.quadraticCurveTo(x + ww, y, x + ww, y + r);
    c.lineTo(x + ww, y + hh - r);
    c.quadraticCurveTo(x + ww, y + hh, x + ww - r, y + hh);
    c.lineTo(x + r, y + hh);
    c.quadraticCurveTo(x, y + hh, x, y + hh - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  PB.Render = {
    create: function (canvas) {
      if (!canvas || !canvas.getContext) throw new Error('PB.Render.create: chýba canvas');
      var ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('PB.Render.create: canvas 2D nie je dostupný');

      // ---------- rozmery / štýly ----------
      var w = 1280, h = 720, dpr = 1, u = 1, cellPx = 720 / VIEW_H;
      var fonts = {};
      var bg = { canvas: null, ctx: null, valid: false };
      var grainPattern = null;
      var hintW = 0;
      // cache mriežky (dlaždica 10x10 buniek -> pattern vykreslený jedným fillRect)
      var gridPat = null, gridTileCss = 0;

      // ---------- kamera ----------
      var camX = 60, camY = 60, camValid = false, wasAlive = false;

      // ---------- animačný čas ----------
      var t = 0;

      // ---------- efekty (pooly – žiadne alokácie za frame) ----------
      var parts = [], partNext = 0;
      for (var pi = 0; pi < MAX_PARTICLES; pi++) {
        parts.push({ active: false, kind: 0, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, size: 0.2, rot: 0, spin: 0, color: '#fff', grav: 0, drag: 0, wob: 0 });
      }
      var rings = [], ringNext = 0;
      for (var ri = 0; ri < MAX_RINGS; ri++) {
        rings.push({ active: false, x: 0, y: 0, r0: 0, r1: 1, life: 0, max: 1, delay: 0, color: '#fff', alpha: 1, width: 0.2 });
      }
      var floats = [], floatNext = 0;
      for (var fi = 0; fi < MAX_FLOATERS; fi++) {
        floats.push({ active: false, x: 0, y: 0, text: '', color: '#fff', stroke: '#000', sizeU: 17, life: 0, max: 1, rise: 1.3 });
      }
      var pending = [];
      var shake = 0;                // otras kamery v bunkách
      var flashColor = '#ffffff', flashA = 0;

      // ---------- HUD stav ----------
      var pctShown = 0, pctInit = false, pctPop = 0;
      var lbKey = '', lbOrder = [];
      var lastDeath = null;         // { cause, by }
      var deathAnim = 0;            // 0..1 pop-in panelu smrti
      var aliveById = [];
      var popById = [];

      // ---------- cache území / minimapy ----------
      var tex = { canvas: null, c: null, mini: null, mc: null, key: '', gridRef: null, N: 0 };

      // ---------- cache farieb a gradientov ----------
      var colorCache = {};
      var gradCache = {};

      function styleFor(hex) {
        var st = colorCache[hex];
        if (st) return st;
        var c = parseHex(hex);
        var light = mixRgb(c, [255, 255, 255], 0.58);
        var softer = mixRgb(c, [255, 255, 255], 0.30);
        var pale = mixRgb(c, [255, 255, 255], 0.82);
        var deep = mixRgb(c, [22, 12, 34], 0.52);
        st = {
          base: rgbCss(c), rgb: c,
          light: rgbCss(light), softer: rgbCss(softer), pale: rgbCss(pale),
          deep: rgbCss(deep),
          glow: rgbCss(light, 0.30),
          core: rgbCss(mixRgb(c, [255, 255, 255], 0.72), 0.92),
          soft: rgbCss(c, 0.16),
          halo: rgbCss(light, 0.55),
          burst: [rgbCss(light), rgbCss(c), rgbCss(softer)]
        };
        colorCache[hex] = st;
        return st;
      }
      function bodyGrad(hex) {
        var g = gradCache[hex];
        if (g) return g;
        var c = parseHex(hex);
        var top = mixRgb(c, [255, 255, 255], 0.42);
        var mid = mixRgb(c, [255, 255, 255], 0.06);
        var bot = mixRgb(c, [15, 8, 40], 0.18);
        g = ctx.createLinearGradient(0, -0.46, 0, 0.46);
        g.addColorStop(0, rgbCss(top));
        g.addColorStop(0.5, rgbCss(mid));
        g.addColorStop(1, rgbCss(bot));
        gradCache[hex] = g;
        return g;
      }

      // ---------- resize ----------
      function resize() {
        var cssW = canvas.clientWidth, cssH = canvas.clientHeight;
        if (!cssW || !cssH) {
          cssW = (canvas.width ? canvas.width / Math.min(root.devicePixelRatio || 1, 2) : 0) || 1280;
          cssH = (canvas.height ? canvas.height / Math.min(root.devicePixelRatio || 1, 2) : 0) || 720;
        }
        var nd = Math.min(root.devicePixelRatio || 1, 2);
        if (!(nd > 0)) nd = 1;
        w = Math.max(320, Math.round(cssW));
        h = Math.max(180, Math.round(cssH));
        dpr = nd;
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
        u = h / 720;
        cellPx = h / VIEW_H;
        buildFonts();
        buildBackdrop();
        buildGridPattern();
        hintW = 0;
      }

      // mriežka sveta ako dlaždica 10 x 10 buniek (pattern; oveľa lacnejšie ako 120 čiar za frame)
      function buildGridPattern() {
        var gDev = cellPx * dpr;                       // zariadením px na bunku
        var tileDev = Math.max(10, Math.round(10 * gDev));
        var tc = document.createElement('canvas');
        tc.width = tileDev; tc.height = tileDev;
        var g = tc.getContext('2d');
        var step = tileDev / 10;
        var i, x, lw;
        for (i = 0; i <= 10; i++) {
          x = i * step;
          if (i % 10 === 0) {
            lw = 1.6 * dpr; g.fillStyle = 'rgba(80,62,40,0.165)';
          } else {
            lw = 1.15 * dpr; g.fillStyle = 'rgba(80,62,40,0.085)';
          }
          g.fillRect(x - lw * 0.5, 0, lw, tileDev);
          g.fillRect(0, x - lw * 0.5, tileDev, lw);
        }
        gridPat = ctx.createPattern(tc, 'repeat');
        gridTileCss = tileDev;             // dlaždica v zariadením px (kreslíme v device space)
      }

      function buildFonts() {
        var F = PB.FONT;
        function f(px) { return (px * u).toFixed(2) + 'px ' + F; }
        fonts = {
          kolo: 'bold ' + f(17),
          big: 'bold ' + f(60),
          label: 'bold ' + f(12.5),
          goal: 'bold ' + f(13.5),
          rowRank: 'bold ' + f(12.5),
          rowName: 'bold ' + f(15),
          rowPct: 'bold ' + f(15),
          hint: 'bold ' + f(14.5),
          deadTitle: 'bold ' + f(46),
          deadSub: 'bold ' + f(24),
          deadReason: '600 ' + f(16.5)
        };
      }

      function makeGrainPattern(targetCtx) {
        var pc = document.createElement('canvas');
        pc.width = 180; pc.height = 180;
        var p = pc.getContext('2d');
        var rnd = PB.rng(90210);
        var i, x, y, r, dark;
        for (i = 0; i < 560; i++) {
          x = rnd() * 180; y = rnd() * 180; r = 0.3 + rnd() * 1.15;
          dark = rnd() < 0.55;
          p.fillStyle = dark
            ? 'rgba(96,78,54,' + (0.025 + rnd() * 0.045).toFixed(3) + ')'
            : 'rgba(255,255,255,' + (0.10 + rnd() * 0.16).toFixed(3) + ')';
          p.beginPath(); p.arc(x, y, r, 0, TAU); p.fill();
        }
        // jemné vlákna papiera
        for (i = 0; i < 26; i++) {
          x = rnd() * 180; y = rnd() * 180;
          var len = 6 + rnd() * 16, ang = rnd() * TAU;
          p.strokeStyle = rnd() < 0.5 ? 'rgba(96,78,54,0.035)' : 'rgba(255,255,255,0.13)';
          p.lineWidth = 0.7;
          p.beginPath(); p.moveTo(x, y); p.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len); p.stroke();
        }
        return targetCtx.createPattern(pc, 'repeat');
      }

      function buildBackdrop() {
        var W = canvas.width, H = canvas.height;
        if (!bg.canvas) {
          bg.canvas = document.createElement('canvas');
          bg.ctx = bg.canvas.getContext('2d');
        }
        if (bg.canvas.width !== W || bg.canvas.height !== H) {
          bg.canvas.width = W; bg.canvas.height = H;
        }
        var b = bg.ctx;
        b.setTransform(dpr, 0, 0, dpr, 0, 0);
        // teplý papierový gradient
        var g = b.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.42, Math.sqrt(w * w + h * h) * 0.62);
        g.addColorStop(0, '#fbf9f4');
        g.addColorStop(0.55, '#f5f1e9');
        g.addColorStop(1, '#eae4d8');
        b.fillStyle = g;
        b.fillRect(0, 0, w, h);
        // zrno papiera
        if (!grainPattern) grainPattern = makeGrainPattern(b);
        b.fillStyle = grainPattern;
        b.fillRect(0, 0, w, h);
        // teplý vignette
        var vg = b.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.40, w * 0.5, h * 0.5, Math.sqrt(w * w + h * h) * 0.58);
        vg.addColorStop(0, 'rgba(86,64,36,0)');
        vg.addColorStop(1, 'rgba(86,64,36,0.17)');
        b.fillStyle = vg;
        b.fillRect(0, 0, w, h);
        bg.valid = true;
      }

      // ======================= CACHE ÚZEMIA + MINIMAPY =======================
      // Dlaždica územia pre danú farbu: základ + jemné bodky (2 bunky). Vzor sa priamo používa ako výplň
      // behov buniek, takže netreba druhý priechod cez celý offscreen canvas.
      var patCache = {};
      function texPatternFor(hex, targetCtx) {
        var item = patCache[hex];
        if (item && item.owner === targetCtx) return item.pat;
        var T = TEX_CELL * 2;
        var pc = document.createElement('canvas');
        pc.width = T; pc.height = T;
        var p = pc.getContext('2d');
        p.fillStyle = hex;
        p.fillRect(0, 0, T, T);
        p.fillStyle = 'rgba(255,255,255,0.062)';
        p.beginPath();
        p.arc(T * 0.25, T * 0.25, TEX_CELL * 0.17, 0, TAU);
        p.arc(T * 0.75, T * 0.75, TEX_CELL * 0.17, 0, TAU);
        p.fill();
        p.fillStyle = 'rgba(20,10,30,0.05)';
        p.beginPath();
        p.arc(T * 0.75, T * 0.25, TEX_CELL * 0.11, 0, TAU);
        p.arc(T * 0.25, T * 0.75, TEX_CELL * 0.11, 0, TAU);
        p.fill();
        var pat = targetCtx.createPattern(pc, 'repeat');
        patCache[hex] = { owner: targetCtx, pat: pat };
        return pat;
      }

      function ensureCaches(game) {
        var players = game.players || [];
        var sig = game.N + '|' + game.gridVersion + '|' + players.length + '|';
        for (var i = 0; i < players.length; i++) sig += players[i].color + ',';
        if (sig === tex.key && game.grid === tex.gridRef) return;
        tex.key = sig;
        tex.gridRef = game.grid;
        tex.N = game.N;
        buildTex(game);
        buildMini(game);
      }

      function buildTex(game) {
        var N = game.N, T = TEX_CELL, size = N * T;
        if (!tex.canvas) {
          tex.canvas = document.createElement('canvas');
          tex.c = tex.canvas.getContext('2d');
        }
        if (tex.canvas.width !== size || tex.canvas.height !== size) {
          tex.canvas.width = size; tex.canvas.height = size;
        }
        var c = tex.c;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = 'source-over';
        c.globalAlpha = 1;
        c.clearRect(0, 0, size, size);
        var grid = game.grid, players = game.players || [];
        var styles = [], i;
        for (i = 0; i < players.length; i++) styles[players[i].id] = texPatternFor(players[i].color, c);
        var y, x, row, id, x0;
        // 1) plochy území (behy buniek) – priamo s bodkovaným vzorom farby hráča
        for (y = 0; y < N; y++) {
          row = y * N; x = 0;
          while (x < N) {
            id = grid[row + x];
            if (!id) { x++; continue; }
            x0 = x;
            while (x < N && grid[row + x] === id) x++;
            c.fillStyle = styles[id] || '#9a9a9a';
            c.fillRect(x0 * T, y * T, (x - x0) * T, T);
          }
        }
        // 2) tmavší okraj na hraniciach území (jedna cesta, jeden fill) – jemný „papierový“ rám
        c.fillStyle = 'rgba(20,12,28,0.32)';
        c.beginPath();
        var e = 1.3;
        for (y = 0; y < N; y++) {
          row = y * N;
          var rowNext = (y + 1 === N ? 0 : y + 1) * N;
          for (x = 0; x < N; x++) {
            id = grid[row + x];
            if (!id) continue;
            if (grid[row + (x + 1 === N ? 0 : x + 1)] !== id) c.rect((x + 1) * T - e, y * T, e, T);
            if (grid[rowNext + x] !== id) c.rect(x * T, (y + 1) * T - e, T, e);
          }
        }
        c.fill();
      }

      function buildMini(game) {
        var S = MINI_SIZE, N = game.N, cs = S / N;
        if (!tex.mini) {
          tex.mini = document.createElement('canvas');
          tex.mini.width = S; tex.mini.height = S;
          tex.mc = tex.mini.getContext('2d');
        }
        var c = tex.mc;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = 'source-over';
        c.globalAlpha = 1;
        c.clearRect(0, 0, S, S);
        var grid = game.grid, players = game.players || [];
        var fills = [];
        for (var i = 0; i < players.length; i++) fills[players[i].id] = players[i].color;
        for (var y = 0; y < N; y++) {
          var row = y * N, x = 0;
          while (x < N) {
            var id = grid[row + x];
            if (!id) { x++; continue; }
            var x0 = x;
            while (x < N && grid[row + x] === id) x++;
            c.fillStyle = fills[id] || '#9a9a9a';
            c.fillRect(x0 * cs, y * cs, (x - x0) * cs, cs + 0.35);
          }
        }
      }

      // ======================= EFEKTY =======================
      function addRing(x, y, r0, r1, life, color, alpha, width, delay) {
        var r = rings[ringNext];
        ringNext = (ringNext + 1) % MAX_RINGS;
        r.active = true; r.x = x; r.y = y; r.r0 = r0; r.r1 = r1; r.life = life; r.max = life;
        r.delay = delay || 0; r.color = color; r.alpha = alpha; r.width = width;
      }
      function addFloater(x, y, text, color, stroke, sizeU, life) {
        var f = floats[floatNext];
        floatNext = (floatNext + 1) % MAX_FLOATERS;
        f.active = true; f.x = x; f.y = y; f.text = text; f.color = color; f.stroke = stroke;
        f.sizeU = sizeU; f.life = life; f.max = life;
      }
      function spawnPart(kind, x, y, vx, vy, life, size, color, grav, drag, spin) {
        var p = parts[partNext];
        partNext = (partNext + 1) % MAX_PARTICLES;
        p.active = true; p.kind = kind; p.x = x; p.y = y; p.vx = vx; p.vy = vy;
        p.life = life; p.max = life; p.size = size; p.color = color;
        p.grav = grav; p.drag = drag; p.spin = spin; p.rot = Math.random() * TAU; p.wob = Math.random() * TAU;
        return p;
      }
      function burst(x, y, st, big) {
        var n = big ? 28 : 13, i, a, sp, col;
        for (i = 0; i < n; i++) {
          a = Math.random() * TAU;
          sp = (big ? 2.4 : 1.7) + Math.random() * (big ? 7.6 : 4.8);
          col = i % 5 === 0 ? '#ffffff' : st.burst[i % 3];
          spawnPart(0, x, y, Math.cos(a) * sp, Math.sin(a) * sp - (big ? 1.4 : 0.6),
            (big ? 0.5 : 0.4) + Math.random() * 0.55,
            (big ? 0.10 : 0.08) + Math.random() * (big ? 0.17 : 0.11),
            col, 6.5 + Math.random() * 4.5, 1.5, (Math.random() * 2 - 1) * 9);
        }
        var ns = big ? 14 : 7;
        for (i = 0; i < ns; i++) {
          a = Math.random() * TAU; sp = 3 + Math.random() * (big ? 8.5 : 5.5);
          spawnPart(1, x, y, Math.cos(a) * sp, Math.sin(a) * sp,
            0.2 + Math.random() * 0.32, 0.05 + Math.random() * 0.065,
            i % 2 ? st.light : '#ffffff', 0, 3.4, 0);
        }
      }
      var CONFETTI = ['#ff2e63', '#2563eb', '#16a34a', '#f59e0b', '#8b5cf6', '#0891b2', '#ea580c', '#c026d3', '#65a30d', '#ffd23f', '#ffffff'];
      function confetti(x, y, st) {
        for (var i = 0; i < 170; i++) {
          var a = -Math.PI * 0.5 + (Math.random() - 0.5) * Math.PI * 1.7;
          var sp = 3.0 + Math.random() * 10.5;
          var col = i % 11 === 0 ? st.base : CONFETTI[(Math.random() * CONFETTI.length) | 0];
          spawnPart(2, x + (Math.random() - 0.5) * 2.4, y + (Math.random() - 0.5) * 0.9,
            Math.cos(a) * sp, Math.sin(a) * sp - 3.0,
            2.0 + Math.random() * 1.8, 0.24 + Math.random() * 0.22,
            col, 4.6 + Math.random() * 2.8, 0.72, (Math.random() * 2 - 1) * 11);
        }
      }

      function updateFx(dt) {
        var i, p;
        if (dt > 0) {
          for (i = 0; i < MAX_PARTICLES; i++) {
            p = parts[i];
            if (!p.active) continue;
            p.life -= dt;
            if (p.life <= 0) { p.active = false; continue; }
            p.vy += p.grav * dt;
            var dr = Math.exp(-p.drag * dt);
            p.vx *= dr; p.vy *= dr;
            p.x += p.vx * dt; p.y += p.vy * dt;
            p.rot += p.spin * dt;
          }
          for (i = 0; i < MAX_RINGS; i++) {
            var r = rings[i];
            if (!r.active) continue;
            if (r.delay > 0) { r.delay -= dt; if (r.delay > 0) continue; }
            r.life -= dt;
            if (r.life <= 0) r.active = false;
          }
          for (i = 0; i < MAX_FLOATERS; i++) {
            var f = floats[i];
            if (!f.active) continue;
            f.life -= dt;
            if (f.life <= 0) f.active = false;
          }
          if (shake > 0) { shake *= Math.exp(-dt * 6.5); if (shake < 0.012) shake = 0; }
          if (flashA > 0) { flashA *= Math.exp(-dt * 7.5); if (flashA < 0.004) flashA = 0; }
        }
      }

      // ======================= UDALOSTI =======================
      function event(ev) {
        if (!ev || !ev.type) return;
        if (pending.length >= MAX_PENDING) pending.shift();
        pending.push(ev);
      }

      function findPlayer(players, id) {
        for (var i = 0; i < players.length; i++) if (players[i].id === id) return players[i];
        return null;
      }

      function processEvents(game) {
        if (!pending.length) return;
        var list = pending;
        pending = [];
        var N = game.N, players = game.players || [];
        if (!players.length) return;
        var human = players[0], humanId = human.id;
        var areaInv = 1 / (N * N);
        for (var k = 0; k < list.length; k++) {
          var ev = list[k];
          if (!ev || !ev.type) continue;
          var type = ev.type;
          if (type === 'capture') {
            var cp = findPlayer(players, ev.playerId);
            var cst = styleFor(cp ? cp.color : '#888888');
            var isH = ev.playerId === humanId;
            var cxp = ev.x, cyp = ev.y;
            addRing(cxp, cyp, 0.5, isH ? 6.8 : 3.8, isH ? 0.66 : 0.52, cst.light, isH ? 0.24 : 0.13, isH ? 0.46 : 0.26, 0);
            addRing(cxp, cyp, 0.2, isH ? 4.2 : 2.6, isH ? 0.44 : 0.34, '#ffffff', isH ? 0.6 : 0.3, isH ? 0.16 : 0.09, 0.09);
            var gained = ev.gained || 0;
            if (gained > 0) {
              addFloater(cxp, cyp - (isH ? 1.35 : 0.85), '+' + PB.util.pctText(gained * areaInv), isH ? '#ffffff' : cst.pale, isH ? cst.deep : 'rgba(20,14,26,0.85)', isH ? 30 : 17, isH ? 1.35 : 0.95);
            }
            if (isH) pctPop = 1;
          } else if (type === 'death') {
            var dp = findPlayer(players, ev.playerId);
            var dst = styleFor(dp ? dp.color : '#888888');
            var isHD = ev.playerId === humanId;
            burst(ev.x, ev.y, dst, isHD);
            addRing(ev.x, ev.y, 0.3, isHD ? 4.8 : 3.0, 0.48, dst.light, isHD ? 0.62 : 0.32, isHD ? 0.32 : 0.18, 0);
            addRing(ev.x, ev.y, 0.1, isHD ? 2.6 : 1.8, 0.34, '#ffffff', isHD ? 0.65 : 0.35, 0.12, 0.05);
            if (isHD) {
              flashColor = dst.light; flashA = 0.26;
              shake = Math.min(shake + 0.62, 0.95);
              lastDeath = { cause: ev.cause, by: ev.by };
              deathAnim = 0;
              pctPop = 1;
            } else {
              var dd = PB.util.wrapDist(ev.x, ev.y, camX, camY, N);
              if (dd < 30) {
                shake = Math.min(shake + 0.13, 0.5);
                flashColor = dst.light; flashA = Math.max(flashA, 0.055);
              }
            }
          } else if (type === 'respawn') {
            var rp = findPlayer(players, ev.playerId);
            var rst = styleFor(rp ? rp.color : '#888888');
            popById[ev.playerId] = 1;
            addRing(ev.x, ev.y, 0.2, 2.9, 0.52, rst.light, 0.6, 0.26, 0);
            addRing(ev.x, ev.y, 0.1, 1.7, 0.38, '#ffffff', 0.55, 0.13, 0.06);
            for (var s = 0; s < 10; s++) {
              var sa = Math.random() * TAU, ss = 1.6 + Math.random() * 3.4;
              spawnPart(1, ev.x, ev.y, Math.cos(sa) * ss, Math.sin(sa) * ss, 0.32 + Math.random() * 0.3, 0.05 + Math.random() * 0.06, s % 2 ? rst.light : '#ffffff', 0, 2.6, 0);
            }
          } else if (type === 'roundwin') {
            var wp = findPlayer(players, ev.playerId);
            var wst = styleFor(wp ? wp.color : '#ff2e63');
            var wx = wp ? wp.x : camX, wy = wp ? wp.y : camY;
            confetti(ev.x != null ? ev.x : wx, ev.y != null ? ev.y : wy, wst);
            addRing(wx, wy, 0.6, 8.5, 0.95, '#ffffff', 0.5, 0.5, 0);
            addRing(wx, wy, 0.4, 5.5, 0.8, wst.light, 0.5, 0.34, 0.12);
            flashColor = '#ffffff'; flashA = Math.max(flashA, 0.16);
          }
        }
      }

      // ======================= RESET =======================
      function reset() {
        camValid = false; wasAlive = false;
        pending = [];
        for (var i = 0; i < MAX_PARTICLES; i++) parts[i].active = false;
        for (i = 0; i < MAX_RINGS; i++) rings[i].active = false;
        for (i = 0; i < MAX_FLOATERS; i++) floats[i].active = false;
        partNext = 0; ringNext = 0; floatNext = 0;
        shake = 0; flashA = 0; flashColor = '#ffffff';
        lastDeath = null; deathAnim = 0;
        aliveById = []; popById = [];
        pctInit = false; pctPop = 0; pctShown = 0;
        lbKey = ''; lbOrder = [];
        tex.key = ''; tex.gridRef = null;
        t = 0;
      }

      // ======================= SVET =======================
      function drawBackground() {
        if (bg.canvas) ctx.drawImage(bg.canvas, 0, 0, w, h);
        else { ctx.fillStyle = '#f4f1ea'; ctx.fillRect(0, 0, w, h); }
      }

      function drawGridWorld() {
        if (!gridPat) buildGridPattern();
        var step = gridTileCss, d = dpr;
        // kreslíme v zariadením px, aby dlaždica patternu sedela 1:1 (žiadne rozťahovanie)
        var ox = ((w * d * 0.5 + camOffX * d - camX * cellPx * d) % step + step) % step;
        var oy = ((h * d * 0.5 + camOffY * d - camY * cellPx * d) % step + step) % step;
        // celočíselný posun = pattern sa iba kopíruje (subpixelový posun by vynútil filtrovanie a je ~10x pomalsi)
        ox = Math.round(ox) % step;
        oy = Math.round(oy) % step;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.translate(ox, oy);
        ctx.fillStyle = gridPat;
        ctx.fillRect(-ox, -oy, w * d, h * d);
        ctx.restore();
      }

      // offsety otrasu kamery v screen px (vyplní draw)
      var camOffX = 0, camOffY = 0;

      function drawTerritoryWorld(game) {
        if (!tex.canvas) return;
        var N = game.N;
        var hw = w / (2 * cellPx) + 1.5, hh = h / (2 * cellPx) + 1.5;
        var x0 = camX - hw, x1 = camX + hw, y0 = camY - hh, y1 = camY + hh;
        var ix0 = Math.floor(x0 / N), ix1 = Math.floor(x1 / N), iy0 = Math.floor(y0 / N), iy1 = Math.floor(y1 / N);
        // cache je 12 px/bunka a vždy sa zvačšuje (cellPx >= 12) -> nearest drží hrany ostré a je ~4x lacnejší
        var prevSmooth = ctx.imageSmoothingEnabled;
        ctx.imageSmoothingEnabled = cellPx * dpr < TEX_CELL;
        for (var iy = iy0; iy <= iy1; iy++) {
          var dy = iy * N;
          if (dy > y1 || dy + N < y0) continue;
          for (var ix = ix0; ix <= ix1; ix++) {
            var dx = ix * N;
            if (dx > x1 || dx + N < x0) continue;
            ctx.drawImage(tex.canvas, dx, dy, N, N);
          }
        }
        ctx.imageSmoothingEnabled = prevSmooth;
      }

      // pomocný buffer pre rozbalené body stopy (aby sme nealokovali každý frame)
      var trailPts = new Float64Array(1024);
      function ensureTrailScratch(n) {
        if (trailPts.length < n) {
          var cap = trailPts.length;
          while (cap < n) cap *= 2;
          trailPts = new Float64Array(cap);
        }
      }

      function drawTrailsWorld(game) {
        var N = game.N, players = game.players || [];
        var hw = w / (2 * cellPx) + 2, hh = h / (2 * cellPx) + 2;
        var x0 = camX - hw, x1 = camX + hw, y0 = camY - hh, y1 = camY + hh;
        for (var i = 0; i < players.length; i++) {
          var p = players[i];
          if (!p.alive || !p.trail || !p.trail.length) continue;
          var st = styleFor(p.color);
          var tr = p.trail, m = tr.length;
          ensureTrailScratch(m + 4);
          var n = 0, px = p.trailStartX, py = p.trailStartY;
          var minX = px, maxX = px, minY = py, maxY = py;
          trailPts[0] = px; trailPts[1] = py; n = 1;
          for (var k = 0; k < m; k++) {
            var idx = tr[k];
            var tx = (idx % N) + 0.5, ty = ((idx / N) | 0) + 0.5;
            var nx = px + PB.util.wrapDelta(tx - px, N), ny = py + PB.util.wrapDelta(ty - py, N);
            if (Math.abs(nx - px) + Math.abs(ny - py) < 0.02) continue;
            trailPts[n * 2] = nx; trailPts[n * 2 + 1] = ny; n++;
            if (nx < minX) minX = nx; if (nx > maxX) maxX = nx;
            if (ny < minY) minY = ny; if (ny > maxY) maxY = ny;
            px = nx; py = ny;
          }
          // koniec stopy = aktuálna pozícia hráča (rozbalená nadväzne na posledný bod)
          var ex = px + PB.util.wrapDelta(p.x - px, N), ey = py + PB.util.wrapDelta(p.y - py, N);
          if (Math.abs(ex - px) + Math.abs(ey - py) > 0.02) {
            trailPts[n * 2] = ex; trailPts[n * 2 + 1] = ey; n++;
            if (ex < minX) minX = ex; if (ex > maxX) maxX = ex;
            if (ey < minY) minY = ey; if (ey > maxY) maxY = ey;
          }
          if (n < 2) continue;
          // kópie posunuté o násobky N (torus)
          var kx0 = Math.floor((x0 - maxX) / N) - 1, kx1 = Math.ceil((x1 - minX) / N) + 1;
          var ky0 = Math.floor((y0 - maxY) / N) - 1, ky1 = Math.ceil((y1 - minY) / N) + 1;
          for (var ky = ky0; ky <= ky1; ky++) {
            var oy = ky * N;
            if (maxY + oy < y0 || minY + oy > y1) continue;
            for (var kx = kx0; kx <= kx1; kx++) {
              var ox = kx * N;
              if (maxX + ox < x0 || minX + ox > x1) continue;
              ctx.save();
              ctx.translate(ox, oy);
              ctx.lineJoin = 'round';
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(trailPts[0], trailPts[1]);
              for (var q = 1; q < n; q++) ctx.lineTo(trailPts[q * 2], trailPts[q * 2 + 1]);
              // žiara
              ctx.strokeStyle = st.glow; ctx.lineWidth = 1.34; ctx.stroke();
              // telo stopy
              ctx.strokeStyle = st.base; ctx.lineWidth = 0.72; ctx.stroke();
              // svetlé jadro
              ctx.strokeStyle = st.core; ctx.lineWidth = 0.30; ctx.stroke();
              // štartová bodka
              ctx.fillStyle = st.base;
              ctx.beginPath(); ctx.arc(trailPts[0], trailPts[1], 0.40, 0, TAU); ctx.fill();
              ctx.fillStyle = st.core;
              ctx.beginPath(); ctx.arc(trailPts[0], trailPts[1], 0.17, 0, TAU); ctx.fill();
              ctx.restore();
            }
          }
        }
      }

      function drawCrown(cx, cy, s, rot) {
        if (s < 2) return;
        ctx.save();
        ctx.translate(cx, cy);
        if (rot) ctx.rotate(rot);
        ctx.scale(s, s);
        // telo koruny
        ctx.beginPath();
        ctx.moveTo(-0.54, 0.34);
        ctx.lineTo(-0.64, -0.28);
        ctx.lineTo(-0.28, 0.04);
        ctx.lineTo(0, -0.44);
        ctx.lineTo(0.28, 0.04);
        ctx.lineTo(0.64, -0.28);
        ctx.lineTo(0.54, 0.34);
        ctx.closePath();
        ctx.fillStyle = GOLD;
        ctx.fill();
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#8a5600';
        ctx.lineWidth = 0.13;
        ctx.stroke();
        // spodná stuha
        rrPath(ctx, -0.54, 0.16, 1.08, 0.22, 0.07);
        ctx.fillStyle = '#f5a800';
        ctx.fill();
        ctx.lineWidth = 0.10;
        ctx.stroke();
        // guličky na hrotoch
        ctx.fillStyle = GOLD;
        ctx.beginPath();
        ctx.arc(-0.64, -0.28, 0.12, 0, TAU);
        ctx.arc(0, -0.45, 0.12, 0, TAU);
        ctx.arc(0.64, -0.28, 0.12, 0, TAU);
        ctx.fill();
        ctx.lineWidth = 0.085;
        ctx.stroke();
        ctx.restore();
      }

      function drawPlayers(game, shx, shy) {
        var N = game.N, players = game.players || [];
        var cx = w * 0.5 + shx, cy = h * 0.5 + shy, Wpx = N * cellPx;
        var leader = null, li, lp;
        for (li = 0; li < players.length; li++) {
          lp = players[li];
          if (!lp.alive) continue;
          if (!leader || lp.territory > leader.territory) leader = lp;
        }
        var pad = 2.4 * cellPx;
        for (var i = 0; i < players.length; i++) {
          var p = players[i];
          if (!p.alive) continue;
          var isHuman = i === 0;
          var st = styleFor(p.color);
          var sx = (p.x - camX) * cellPx + cx, sy = (p.y - camY) * cellPx + cy;
          var kx0 = Math.ceil((-pad - sx) / Wpx), kx1 = Math.floor((w + pad - sx) / Wpx);
          var ky0 = Math.ceil((-pad - sy) / Wpx), ky1 = Math.floor((h + pad - sy) / Wpx);
          if (kx1 < kx0 || ky1 < ky0) continue;
          var pop = popById[p.id] || 0;
          var popS = pop > 0 ? 1 + 0.46 * Math.sin((1 - pop) * Math.PI) : 1;
          var dirV = PB.util.dirs[p.dir] || PB.util.dirs.right;
          var dx = dirV.x, dy = dirV.y, nx = -dy, ny = dx;
          var bob = Math.sin(t * (isHuman ? 5.2 : 4.6) + i * 1.9) * 0.016;
          var tilt = Math.sin(t * 7.1 + i * 1.7) * 0.03;
          var cycle = (t * 0.78 + i * 0.63 + 0.9) % 3.6;
          var blink = cycle < 0.12 ? Math.max(0.08, Math.abs(cycle - 0.06) / 0.06) : 1;
          var sc = cellPx * popS * (isHuman ? (1.0 + 0.018 * Math.sin(t * 3.4)) : 0.94);
          for (var ky = ky0; ky <= ky1; ky++) {
            for (var kx = kx0; kx <= kx1; kx++) {
              var px = sx + kx * Wpx, py = sy + ky * Wpx;
              // svätožiara hráča (pulz)
              if (isHuman) {
                var hr = (0.86 + 0.05 * Math.sin(t * 3.4)) * sc;
                ctx.fillStyle = st.soft;
                ctx.beginPath(); ctx.arc(px, py + 0.04 * sc, hr, 0, TAU); ctx.fill();
                ctx.strokeStyle = st.halo; ctx.lineWidth = 2.2 * u;
                ctx.beginPath(); ctx.arc(px, py + 0.04 * sc, hr, 0, TAU); ctx.stroke();
              }
              // mäkký tieň pod postavičkou
              ctx.fillStyle = 'rgba(48,33,18,0.20)';
              ctx.beginPath(); ctx.ellipse(px, py + 0.43 * sc, 0.42 * sc, 0.13 * sc, 0, 0, TAU); ctx.fill();
              // telo postavičky v lokálnych jednotkách (1 = bunka)
              ctx.save();
              ctx.translate(px, py + bob * sc);
              ctx.rotate(tilt);
              ctx.scale(sc, sc);
              // smerový „papierový“ výbežok (za telom)
              ctx.beginPath();
              ctx.moveTo(dx * 0.30 + nx * 0.25, dy * 0.30 + ny * 0.25);
              ctx.lineTo(dx * 0.66, dy * 0.66);
              ctx.lineTo(dx * 0.30 - nx * 0.25, dy * 0.30 - ny * 0.25);
              ctx.closePath();
              ctx.fillStyle = st.base; ctx.fill();
              ctx.strokeStyle = CREAM; ctx.lineWidth = 0.085; ctx.lineJoin = 'round'; ctx.stroke();
              // telo
              rrPath(ctx, -0.45, -0.45, 0.9, 0.9, 0.27);
              ctx.fillStyle = bodyGrad(p.color); ctx.fill();
              ctx.strokeStyle = CREAM; ctx.lineWidth = 0.085; ctx.stroke();
              // lesk na papieri
              ctx.fillStyle = 'rgba(255,255,255,0.26)';
              ctx.beginPath(); ctx.ellipse(-0.12, -0.275, 0.23, 0.078, -0.14, 0, TAU); ctx.fill();
              // oči
              var exo = dx * 0.04, eyo = dy * 0.035;
              for (var side = -1; side <= 1; side += 2) {
                var cxE = side * 0.175 + exo * 0.5, cyE = -0.055 + eyo * 0.5;
                ctx.fillStyle = '#ffffff';
                ctx.beginPath(); ctx.ellipse(cxE, cyE, 0.125, 0.148 * blink, 0, 0, TAU); ctx.fill();
                ctx.strokeStyle = 'rgba(28,18,40,0.24)'; ctx.lineWidth = 0.024; ctx.stroke();
                if (blink > 0.3) {
                  ctx.fillStyle = INK;
                  ctx.beginPath(); ctx.ellipse(cxE + dx * 0.05, cyE + dy * 0.046, 0.062, 0.07, 0, 0, TAU); ctx.fill();
                  ctx.fillStyle = 'rgba(255,255,255,0.92)';
                  ctx.beginPath(); ctx.arc(cxE + dx * 0.05 - 0.022, cyE + dy * 0.046 - 0.028, 0.021, 0, TAU); ctx.fill();
                }
              }
              // úsmev
              ctx.strokeStyle = 'rgba(38,26,48,0.62)';
              ctx.lineWidth = 0.044; ctx.lineCap = 'round';
              ctx.beginPath(); ctx.arc(0, 0.135, 0.078, Math.PI * 0.16, Math.PI * 0.84); ctx.stroke();
              ctx.restore();
              // korunka pre lídra
              if (p === leader && p.territory > 0) {
                drawCrown(px, py - 0.70 * sc + bob * sc, 0.62 * sc, tilt * 1.5);
              }
            }
          }
        }
      }

      function drawRingsAndParts(game, cx, cy) {
        var N = game.N, i, r, p;
        // prstence
        for (i = 0; i < MAX_RINGS; i++) {
          r = rings[i];
          if (!r.active || r.delay > 0) continue;
          var prog = 1 - r.life / r.max;
          if (prog < 0) prog = 0; else if (prog > 1) prog = 1;
          var e = easeOutCubic(prog);
          var rad = (r.r0 + (r.r1 - r.r0) * e) * cellPx;
          if (rad < 0.5) continue;
          var wx = r.x + Math.round((camX - r.x) / N) * N;
          var wy = r.y + Math.round((camY - r.y) / N) * N;
          var sx = (wx - camX) * cellPx + cx, sy = (wy - camY) * cellPx + cy;
          if (sx + rad < 0 || sx - rad > w || sy + rad < 0 || sy - rad > h) continue;
          var a = r.alpha * Math.pow(1 - prog, 1.35);
          ctx.globalAlpha = a;
          ctx.strokeStyle = r.color;
          ctx.lineWidth = Math.max(1, r.width * cellPx * (0.5 + 0.5 * (1 - prog)));
          ctx.beginPath(); ctx.arc(sx, sy, rad, 0, TAU); ctx.stroke();
        }
        ctx.globalAlpha = 1;
        // častice (papieriky, iskry, konfety)
        for (i = 0; i < MAX_PARTICLES; i++) {
          p = parts[i];
          if (!p.active) continue;
          var pwx = p.x + Math.round((camX - p.x) / N) * N;
          var pwy = p.y + Math.round((camY - p.y) / N) * N;
          var psx = (pwx - camX) * cellPx + cx, psy = (pwy - camY) * cellPx + cy;
          var sz = p.size * cellPx;
          var m = sz * 2 + 4;
          if (psx < -m || psx > w + m || psy < -m || psy > h + m) continue;
          var al = p.kind === 1 ? Math.min(1, p.life / (p.max * 0.6)) : Math.min(1, p.life / (p.max * 0.3));
          if (p.kind === 0) {
            ctx.globalAlpha = al;
            ctx.fillStyle = p.color;
            ctx.save(); ctx.translate(psx, psy); ctx.rotate(p.rot);
            rrPath(ctx, -sz * 0.5, -sz * 0.5, sz, sz, sz * 0.28); ctx.fill();
            ctx.restore();
          } else if (p.kind === 1) {
            ctx.fillStyle = p.color;
            ctx.globalAlpha = al * 0.35;
            ctx.beginPath(); ctx.arc(psx, psy, sz * 1.9, 0, TAU); ctx.fill();
            ctx.globalAlpha = al;
            ctx.beginPath(); ctx.arc(psx, psy, sz, 0, TAU); ctx.fill();
          } else {
            var flip = 0.35 + 0.65 * Math.abs(Math.cos(p.rot * 1.35 + p.wob));
            ctx.globalAlpha = al;
            ctx.fillStyle = p.color;
            ctx.save(); ctx.translate(psx, psy); ctx.rotate(p.rot); ctx.scale(1, flip);
            ctx.fillRect(-sz * 0.5, -sz * 0.34, sz, sz * 0.68);
            ctx.restore();
          }
        }
        ctx.globalAlpha = 1;
        // plávajúce čísla
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (i = 0; i < MAX_FLOATERS; i++) {
          var f = floats[i];
          if (!f.active) continue;
          var fp = 1 - f.life / f.max;
          var rise = easeOutCubic(fp) * f.rise;
          var fwx = f.x + Math.round((camX - f.x) / N) * N;
          var fwy = f.y - rise + Math.round((camY - (f.y - rise)) / N) * N;
          var fsx = (fwx - camX) * cellPx + cx, fsy = (fwy - camY) * cellPx + cy;
          var fpad = f.sizeU * u * 2 + 20;
          if (fsx < -fpad || fsx > w + fpad || fsy < -fpad || fsy > h + fpad) continue;
          var pin = fp < 0.18 ? easeOutBack(fp / 0.18) : 1;
          var fsc = 0.5 + 0.5 * pin;
          var fa = fp > 0.7 ? Math.max(0, (1 - fp) / 0.3) : Math.min(1, fp / 0.06);
          var fpx = f.sizeU * u * fsc;
          ctx.globalAlpha = Math.max(0, Math.min(1, fa));
          ctx.font = 'bold ' + fpx.toFixed(2) + 'px ' + PB.FONT;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = f.stroke;
          ctx.lineWidth = Math.max(2, fpx * 0.19);
          ctx.strokeText(f.text, fsx, fsy);
          ctx.fillStyle = f.color;
          ctx.fillText(f.text, fsx, fsy);
        }
        ctx.globalAlpha = 1;
      }

      // ======================= HUD =======================
      function panel(x, y, ww, hh, r, fill, border, shadow) {
        if (shadow !== false) {
          ctx.fillStyle = 'rgba(35,22,18,0.10)';
          rrPath(ctx, x - 2 * u, y + 3 * u, ww + 4 * u, hh + 2 * u, r + 2 * u); ctx.fill();
          ctx.fillStyle = 'rgba(35,22,18,0.13)';
          rrPath(ctx, x, y + 6 * u, ww, hh, r); ctx.fill();
        }
        ctx.fillStyle = fill || PANEL_BG;
        rrPath(ctx, x, y, ww, hh, r); ctx.fill();
        if (border !== false) {
          ctx.strokeStyle = border || PANEL_BORDER;
          ctx.lineWidth = 1.4 * u;
          rrPath(ctx, x + 0.7 * u, y + 0.7 * u, ww - 1.4 * u, hh - 1.4 * u, Math.max(1, r - 0.7 * u));
          ctx.stroke();
        }
      }

      function drawPillBar(x, y, ww, hh, frac, color) {
        var r = hh * 0.5;
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        rrPath(ctx, x, y, ww, hh, r); ctx.fill();
        frac = clamp(frac, 0, 1);
        if (frac <= 0) return;
        var fw = ww * frac;
        if (fw < 3 * u) fw = 3 * u;
        ctx.fillStyle = color;
        rrPath(ctx, x, y, fw, hh, Math.min(r, fw * 0.5)); ctx.fill();
        // jemný lesk hore
        if (fw > hh * 1.2) {
          ctx.fillStyle = 'rgba(255,255,255,0.24)';
          rrPath(ctx, x + r * 0.6, y + hh * 0.16, fw - r * 1.2, hh * 0.26, hh * 0.13); ctx.fill();
        }
      }

      function drawHud(game, human, dt) {
        var N = game.N, players = game.players || [], area = N * N;
        var humanId = human.id, st = styleFor(human.color);
        var pct = (human.territory || 0) / area;
        var target = (game.options && game.options.targetPct) || PB.CONFIG.TARGET_PCT || 0.70;
        var m = 24 * u, pad = 20 * u;

        // vyhladené percento + pop
        if (!pctInit) { pctShown = pct; pctInit = true; pctPop = 0; }
        if (dt > 0) {
          pctShown += (pct - pctShown) * (1 - Math.exp(-dt * 9));
          if (Math.abs(pct - pctShown) < 0.00006) pctShown = pct;
          if (pctPop > 0) { pctPop -= dt / 0.38; if (pctPop < 0) pctPop = 0; }
        }
        var pScale = 1 + 0.13 * pctPop;

        // ---------- VĽAVO HORE: kolo, %, progress ----------
        var lx = m, ly = m, lw = 292 * u, lh = 206 * u;
        panel(lx, ly, lw, lh, 22 * u);
        // farebný akcent hráča
        ctx.fillStyle = st.base;
        rrPath(ctx, lx + 13 * u, ly + 20 * u, 5 * u, lh - 40 * u, 2.5 * u); ctx.fill();
        var tx = lx + 31 * u;

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = fonts.kolo;
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.fillText('KOLO ' + (game.round || 1), tx, ly + 31 * u);

        ctx.save();
        ctx.translate(tx, ly + 104 * u);
        ctx.scale(pScale, pScale);
        ctx.font = fonts.big;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(PB.util.pctText(pctShown), 0, 0);
        ctx.restore();

        ctx.textBaseline = 'middle';
        ctx.font = fonts.label;
        ctx.fillStyle = 'rgba(255,255,255,0.60)';
        ctx.fillText('TVOJE ÚZEMIE', tx, ly + 132 * u);

        var barX = tx, barW = lw - 31 * u - pad, barH = 13 * u, barY = ly + 174 * u;
        var reached = pct >= target - 1e-9;
        ctx.font = fonts.goal;
        ctx.fillStyle = reached ? '#ffe08a' : 'rgba(255,255,255,0.80)';
        ctx.fillText('CIEĽ ' + Math.round(target * 100) + ' %', tx, ly + 160 * u);
        drawPillBar(barX, barY, barW, barH, pct, st.base);
        // značka cieľa
        var mkX = barX + barW * clamp(target, 0.02, 1);
        ctx.fillStyle = 'rgba(20,12,25,0.55)';
        rrPath(ctx, mkX - 3.2 * u, barY - 7 * u, 6.4 * u, barH + 14 * u, 3.2 * u); ctx.fill();
        ctx.fillStyle = GOLD;
        rrPath(ctx, mkX - 2.0 * u, barY - 5.5 * u, 4.0 * u, barH + 11 * u, 2.0 * u); ctx.fill();

        // ---------- VPRAVO HORE: minimapa + rebríček ----------
        var rw = 254 * u, rx = w - m - rw, ry = m;
        var mmPad = 16 * u, mmSize = 158 * u, mmH = mmSize + 2 * mmPad;
        panel(rx, ry, rw, mmH, 20 * u);
        var mmX = rx + (rw - mmSize) * 0.5, mmY = ry + mmPad;
        ctx.save();
        rrPath(ctx, mmX, mmY, mmSize, mmSize, 12 * u);
        ctx.clip();
        ctx.fillStyle = '#efeae0';
        ctx.fillRect(mmX, mmY, mmSize, mmSize);
        if (tex.mini) ctx.drawImage(tex.mini, mmX, mmY, mmSize, mmSize);
        // bodky hráčov
        var i, p;
        for (i = 0; i < players.length; i++) {
          p = players[i];
          if (i === 0 || !p.alive) continue;
          var bx = mmX + (PB.util.wrap(p.x, N) / N) * mmSize;
          var by = mmY + (PB.util.wrap(p.y, N) / N) * mmSize;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.arc(bx, by, 3.4 * u, 0, TAU); ctx.fill();
          ctx.fillStyle = p.color;
          ctx.beginPath(); ctx.arc(bx, by, 2.3 * u, 0, TAU); ctx.fill();
        }
        if (human.alive) {
          var hx = mmX + (PB.util.wrap(human.x, N) / N) * mmSize;
          var hy = mmY + (PB.util.wrap(human.y, N) / N) * mmSize;
          var hrad = (5.6 + 0.9 * Math.sin(t * 4.2)) * u;
          ctx.fillStyle = 'rgba(255,255,255,0.35)';
          ctx.beginPath(); ctx.arc(hx, hy, hrad + 3.6 * u, 0, TAU); ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.arc(hx, hy, hrad, 0, TAU); ctx.fill();
          ctx.fillStyle = human.color;
          ctx.beginPath(); ctx.arc(hx, hy, hrad - 2.0 * u, 0, TAU); ctx.fill();
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1.5 * u;
        rrPath(ctx, mmX + 0.75 * u, mmY + 0.75 * u, mmSize - 1.5 * u, mmSize - 1.5 * u, 11.5 * u); ctx.stroke();

        // rebríček
        var sig = players.length + '|';
        for (i = 0; i < players.length; i++) sig += players[i].territory + ',';
        if (sig !== lbKey) {
          lbKey = sig;
          lbOrder = players.slice().sort(function (a, b) {
            return (b.territory - a.territory) || (a.id - b.id);
          });
        }
        var rowH = 29 * u, lbPad = 9 * u, rowCount = lbOrder.length;
        var lbH = lbPad * 2 + rowH * rowCount;
        var lbY = ry + mmH + 10 * u;
        panel(rx, lbY, rw, lbH, 20 * u);
        ctx.textBaseline = 'middle';
        for (var k = 0; k < rowCount; k++) {
          p = lbOrder[k];
          var isH = p.id === humanId;
          var rowY = lbY + lbPad + k * rowH;
          var midY = rowY + rowH * 0.5;
          ctx.save();
          if (!p.alive) ctx.globalAlpha = 0.58;
          if (isH) {
            ctx.fillStyle = 'rgba(255,255,255,0.15)';
            rrPath(ctx, rx + 6 * u, rowY + 1.5 * u, rw - 12 * u, rowH - 3 * u, 10 * u); ctx.fill();
            ctx.fillStyle = styleFor(p.color).base;
            rrPath(ctx, rx + 6 * u, rowY + 5.5 * u, 4 * u, rowH - 11 * u, 2 * u); ctx.fill();
          }
          // poradie
          ctx.font = fonts.rowRank;
          ctx.textAlign = 'left';
          ctx.fillStyle = 'rgba(255,255,255,0.55)';
          ctx.fillText((k + 1) + '.', rx + 17 * u, midY + 0.5 * u);
          // farebný štítok
          var chipX = rx + 42 * u, chipS = 16 * u, chipY = midY - chipS * 0.5;
          ctx.fillStyle = p.color;
          rrPath(ctx, chipX, chipY, chipS, chipS, 5 * u); ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.72)';
          ctx.lineWidth = 1.5 * u;
          rrPath(ctx, chipX + 0.75 * u, chipY + 0.75 * u, chipS - 1.5 * u, chipS - 1.5 * u, 4.3 * u); ctx.stroke();
          // meno
          ctx.font = fonts.rowName;
          ctx.fillStyle = isH ? '#ffffff' : 'rgba(255,255,255,0.92)';
          var nameX = rx + 66 * u;
          ctx.fillText(p.name, nameX, midY + 0.5 * u);
          // percento
          ctx.font = fonts.rowPct;
          ctx.textAlign = 'right';
          ctx.fillStyle = isH ? '#ffffff' : 'rgba(255,255,255,0.88)';
          ctx.fillText(PB.util.pctText((p.territory || 0) / area), rx + rw - 16 * u, midY + 0.5 * u);
          ctx.restore();
          // korunka pre prvého
          if (k === 0) {
            var nw = measureName(p.name);
            drawCrown(nameX + nw + 15 * u, midY - 1.0 * u, 17 * u, 0);
          }
        }

        // ---------- DOLE V STREDE: hint ----------
        var el = game.elapsed || 0;
        if (el < 25.5) {
          var ha = 1;
          if (el < 0.8) ha = el / 0.8;
          if (el > 22.5) ha = Math.max(0, (25.5 - el) / 3);
          ha = clamp(ha, 0, 1);
          if (ha > 0.01) {
            var hintText = 'ŠÍPKY = SMER   OK / P = PAUZA   M = ZVUK';
            ctx.font = fonts.hint;
            if (!hintW) hintW = ctx.measureText(hintText).width;
            var hw2 = hintW + 46 * u, hh2 = 36 * u;
            var hx2 = (w - hw2) * 0.5, hy2 = h - m - hh2;
            ctx.save();
            ctx.globalAlpha = ha;
            panel(hx2, hy2, hw2, hh2, 18 * u, 'rgba(25,21,34,0.70)', 'rgba(255,255,255,0.10)', false);
            ctx.font = fonts.hint;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.fillText(hintText, w * 0.5, hy2 + hh2 * 0.5 + 0.5 * u);
            ctx.restore();
          }
        }

        // ---------- PANEL SMRTI (stmavenie okolia kreslí draw() ešte pred HUD) ----------
        if (!human.alive) {
          var sc = 0.82 + 0.18 * easeOutBack(deathAnim);
          var pa = Math.min(1, deathAnim * 2.4);
          var reason = deathReason(game, lastDeath);
          var pw = 440 * u, ph = (reason ? 190 * u : 152 * u);
          var pcx = w * 0.5, pcy = h * 0.5 - 4 * u;
          ctx.save();
          ctx.globalAlpha = pa;
          ctx.translate(pcx, pcy);
          ctx.scale(sc, sc);
          ctx.translate(-pcx, -pcy);
          panel(pcx - pw * 0.5, pcy - ph * 0.5, pw, ph, 26 * u, 'rgba(22,15,28,0.93)', 'rgba(255,110,125,0.55)');
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = fonts.deadTitle;
          ctx.fillStyle = '#ffffff';
          ctx.fillText('UMREL SI!', pcx, pcy - ph * 0.5 + 48 * u);
          var timer = human.respawnTimer || 0;
          var sub;
          if (timer > 0) {
            sub = 'Ožiješ o ' + (Math.max(0, Math.ceil(timer * 10 - 1e-6) / 10)).toFixed(1).replace('.', ',') + ' s';
          } else {
            sub = 'Oživujem…';
          }
          ctx.font = fonts.deadSub;
          ctx.fillStyle = timer > 0 ? '#ffd9a0' : '#9ff0c0';
          ctx.fillText(sub, pcx, pcy - ph * 0.5 + (reason ? 94 * u : 98 * u));
          if (reason) {
            ctx.font = fonts.deadReason;
            ctx.fillStyle = 'rgba(255,255,255,0.84)';
            ctx.fillText(reason, pcx, pcy - ph * 0.5 + 132 * u);
          }
          ctx.restore();
        } else {
          deathAnim = 0;
        }
      }

      var nameWCache = {};
      function measureName(name) {
        var key = fonts.rowName + '|' + name;
        var v = nameWCache[key];
        if (v == null) {
          ctx.save();
          ctx.font = fonts.rowName;
          v = ctx.measureText(name).width;
          ctx.restore();
          nameWCache[key] = v;
        }
        return v;
      }

      function deathReason(game, info) {
        if (!info) return '';
        if (info.cause === 'self') return 'Vlastná stopa';
        if (info.cause === 'headon') return 'Čelný stret';
        if (info.cause === 'trail') {
          var killer = findPlayer(game.players || [], info.by);
          return 'Zrazil ťa ' + (killer ? killer.name : 'súper');
        }
        return '';
      }

      // ======================= DRAW =======================
      function draw(game, dt, opts) {
        if (!game || !game.players || !game.players.length) return;
        if (!(dt > 0)) dt = 0; else if (dt > 0.05) dt = 0.05;
        if (!bg.valid) resize();
        t += dt;

        var players = game.players;
        var human = players[0];
        var N = game.N || PB.CONFIG.GRID || 120;

        // kamera
        if (!camValid) {
          camX = human.x; camY = human.y;
          camValid = true; wasAlive = human.alive;
        }
        if (human.alive) {
          if (!wasAlive) {
            camX = human.x; camY = human.y;
          } else if (dt > 0) {
            var k = 1 - Math.exp(-dt * 9.5);
            camX = PB.util.wrap(camX + PB.util.wrapDelta(human.x - camX, N) * k, N);
            camY = PB.util.wrap(camY + PB.util.wrapDelta(human.y - camY, N) * k, N);
          }
          wasAlive = true;
        } else {
          wasAlive = false;
        }

        // cache území + minimapy
        ensureCaches(game);

        // udalosti (až tu poznáme N, mená a farby)
        processEvents(game);

        // pop animácie pri oživení / štarte (sledujeme prechod alive)
        for (var i = 0; i < players.length; i++) {
          var pl = players[i];
          var was = aliveById[pl.id] === true;
          if (pl.alive && !was) popById[pl.id] = 1;
          aliveById[pl.id] = !!pl.alive;
        }
        if (dt > 0) {
          for (var pid in popById) {
            if (Object.prototype.hasOwnProperty.call(popById, pid) && popById[pid] > 0) {
              popById[pid] -= dt / 0.42;
              if (popById[pid] < 0) popById[pid] = 0;
            }
          }
        }

        updateFx(dt);

        // otras kamery v px
        var shx = 0, shy = 0;
        if (shake > 0.001) {
          shx = (Math.random() * 2 - 1) * shake * cellPx;
          shy = (Math.random() * 2 - 1) * shake * cellPx;
        }

        // reset stavu kontextu
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.imageSmoothingEnabled = true;

        // 1) papierové pozadie (cache)
        drawBackground();

        // 2) jemná mriežka buniek (cache pattern, zarovnaná na svet)
        camOffX = shx; camOffY = shy;
        drawGridWorld();

        // 3) svet v transformácii kamery
        ctx.save();
        ctx.translate(w * 0.5 + shx, h * 0.5 + shy);
        ctx.scale(cellPx, cellPx);
        ctx.translate(-camX, -camY);
        drawTerritoryWorld(game);
        drawTrailsWorld(game);
        ctx.restore();

        // 4) postavičky
        drawPlayers(game, shx, shy);

        // 5) efekty (prstence, častice, čísla)
        drawRingsAndParts(game, w * 0.5 + shx, h * 0.5 + shy);

        // 5) farebný záblesk
        if (flashA > 0.004) {
          ctx.globalAlpha = Math.min(1, flashA);
          ctx.fillStyle = flashColor;
          ctx.fillRect(0, 0, w, h);
          ctx.globalAlpha = 1;
        }

        // 6) HUD (+ stmavenie okolia pri smrti človeka – pod HUD, aby HUD zostal čitateľný)
        var showHud = !(opts && opts.hud === false);
        if (showHud) {
          if (!human.alive) {
            if (deathAnim < 1) deathAnim = Math.min(1, deathAnim + (dt > 0 ? dt / 0.26 : 1));
            var da = 0.46 * easeOutCubic(deathAnim);
            if (da > 0.003) {
              ctx.fillStyle = 'rgba(14,8,20,' + da.toFixed(3) + ')';
              ctx.fillRect(0, 0, w, h);
            }
          } else if (deathAnim !== 0) {
            deathAnim = 0;
          }
          drawHud(game, human, dt);
        }
      }

      var api = {
        resize: resize,
        reset: reset,
        event: event,
        draw: draw
      };
      return api;
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
