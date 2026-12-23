/* Paper Box – simulácia (herné pravidlá). Žiadne DOM/AI/sound závislosti. */
(function (root) {
  'use strict';
  var PB = root.PB = root.PB || {};

  var DIRS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 }
  };
  var DIR_LIST = ['up', 'down', 'left', 'right'];
  var OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };

  function isDir(d) {
    return d === 'up' || d === 'down' || d === 'left' || d === 'right';
  }

  function defaultOptions(round) {
    var c = PB.CONFIG;
    var ro = c.roundOptions(round);
    return {
      seed: 12345,
      round: ro.round,
      size: c.GRID,
      botCount: ro.botCount,
      targetPct: ro.targetPct,
      botSpeed: ro.botSpeed,
      humanSpeed: c.HUMAN_SPEED,
      humanBlob: c.HUMAN_BLOB,
      botBlobMin: c.BOT_BLOB_MIN,
      botBlobMax: c.BOT_BLOB_MAX,
      respawnHuman: c.RESPAWN_HUMAN,
      respawnBotMin: c.RESPAWN_BOT_MIN,
      respawnBotMax: c.RESPAWN_BOT_MAX,
      spawnMinDistHuman: c.SPAWN_MIN_DIST_HUMAN,
      spawnMinDistBot: c.SPAWN_MIN_DIST_BOT,
      spawnMargin: c.SPAWN_MARGIN
    };
  }

  function createGame(userOptions) {
    var initial = userOptions || {};
    var startRound = Math.max(1, Math.floor(initial.round || 1));
    var options = defaultOptions(startRound);
    Object.assign(options, initial);
    options.round = startRound;

    var game = {};
    var events = [];
    var rng = PB.rng(options.seed);
    var compLabels = null;
    var bfsQueue = null;
    var oldCells = null;
    var newCells = null;
    var flags = null;
    var unwrappedX = null;
    var unwrappedY = null;

    game.options = options;
    game.N = PB.CONFIG.GRID;
    game.round = 1;
    game.state = 'playing';
    game.winnerId = 0;
    game.elapsed = 0;
    game.players = [];
    game.grid = new Uint8Array(0);
    game.trailOwner = new Uint8Array(0);
    game.gridVersion = 0;

    function emit(ev) { events.push(ev); }

    function cellAt(x, y) {
      var N = game.N;
      var cx = Math.floor(x) % N;
      if (cx < 0) cx += N;
      var cy = Math.floor(y) % N;
      if (cy < 0) cy += N;
      return cy * N + cx;
    }

    // ---------- štartovacie plochy (blob) ----------

    function anyOtherTooClose(p, cx, cy, minDist) {
      var N = game.N, ps = game.players;
      for (var i = 0; i < ps.length; i++) {
        var q = ps[i];
        if (q === p || !q.alive) continue;
        if (PB.util.wrapDist(cx, cy, q.x, q.y, N) < minDist) return true;
      }
      return false;
    }

    // celý blob + okolie do vzdialenosti 2 bunky (štvorec zväčšený o 2, orež v rámci mapy)
    function blobAreaFree(tx, ty, w, h) {
      var N = game.N, grid = game.grid, to = game.trailOwner;
      if (tx < 0 || ty < 0 || w < 1 || h < 1 || tx + w > N || ty + h > N) return false;
      var x0 = tx - 2; if (x0 < 0) x0 = 0;
      var y0 = ty - 2; if (y0 < 0) y0 = 0;
      var x1 = tx + w - 1 + 2; if (x1 > N - 1) x1 = N - 1;
      var y1 = ty + h - 1 + 2; if (y1 > N - 1) y1 = N - 1;
      for (var yy = y0; yy <= y1; yy++) {
        var row = yy * N;
        for (var xx = x0; xx <= x1; xx++) {
          var c = row + xx;
          if (grid[c] !== 0 || to[c] !== 0) return false;
        }
      }
      return true;
    }

    function drawBlobSize(p) {
      if (!p.isBot) {
        var hs = Math.floor(options.humanBlob);
        return hs >= 1 ? hs : 1;
      }
      var lo = Math.max(1, Math.floor(options.botBlobMin));
      var hi = Math.max(lo, Math.floor(options.botBlobMax));
      return lo + Math.floor(rng() * (hi - lo + 1));
    }

    // 400 pokusov s podmienkou vzdialenosti, potom 400 bez nej; inak null
    function chooseBlob(p, minDist) {
      var N = game.N;
      var size = drawBlobSize(p);
      var w = size, h = size;
      if (w > N || h > N) return null;
      var M = Math.floor(options.spawnMargin);
      if (!(M >= 0)) M = 0;
      var loX = M, hiX = N - M - w;
      var loY = M, hiY = N - M - h;
      // poistka pri extrémnych nastaveniach (blob sa musí zmestiť do mapy)
      if (hiX < loX) { loX = 0; hiX = N - w; }
      if (hiY < loY) { loY = 0; hiY = N - h; }
      var spanX = hiX - loX + 1, spanY = hiY - loY + 1;
      var attempt, tx, ty, cx, cy;
      for (attempt = 0; attempt < 400; attempt++) {
        tx = loX + Math.floor(rng() * spanX);
        ty = loY + Math.floor(rng() * spanY);
        if (!blobAreaFree(tx, ty, w, h)) continue;
        cx = tx + w / 2;
        cy = ty + h / 2;
        if (anyOtherTooClose(p, cx, cy, minDist)) continue;
        return { tx: tx, ty: ty, w: w, h: h };
      }
      for (attempt = 0; attempt < 400; attempt++) {
        tx = loX + Math.floor(rng() * spanX);
        ty = loY + Math.floor(rng() * spanY);
        if (!blobAreaFree(tx, ty, w, h)) continue;
        return { tx: tx, ty: ty, w: w, h: h };
      }
      return null;
    }

    function spawnPlayer(p, isRespawn) {
      var N = game.N;
      var minDist = (p.isBot ? options.spawnMinDistBot : options.spawnMinDistHuman) * N;
      var spot = chooseBlob(p, minDist);
      if (!spot) return false;
      var tx = spot.tx, ty = spot.ty, w = spot.w, h = spot.h;
      var grid = game.grid;
      for (var yy = ty; yy < ty + h; yy++) {
        var row = yy * N;
        for (var xx = tx; xx < tx + w; xx++) grid[row + xx] = p.id;
      }
      p.x = tx + w / 2;
      p.y = ty + h / 2;
      p.territory = w * h;
      p.alive = true;
      p.respawnTimer = 0;
      p.trail.length = 0;
      p.trailStartX = p.x;
      p.trailStartY = p.y;
      p.dir = DIR_LIST[Math.floor(rng() * 4)];
      p.dirQueue.length = 0;
      p.curCell = cellAt(p.x, p.y);
      if (isRespawn) {
        game.gridVersion++;
        emit({ type: 'respawn', playerId: p.id, x: p.x, y: p.y });
      }
      return true;
    }

    // ---------- smrť ----------

    function killPlayer(p, by, cause, deathCell) {
      var N = game.N, grid = game.grid, to = game.trailOwner;
      var cx = (deathCell % N) + 0.5;
      var cy = Math.floor(deathCell / N) + 0.5;
      var tr = p.trail, i;
      for (i = 0; i < tr.length; i++) to[tr[i]] = 0;
      tr.length = 0;
      var lost = 0;
      for (i = 0; i < grid.length; i++) {
        if (grid[i] === p.id) { grid[i] = 0; lost++; }
      }
      p.territory = 0;
      p.alive = false;
      p.deaths++;
      if (p.isBot) {
        var rmin = options.respawnBotMin, rmax = options.respawnBotMax;
        p.respawnTimer = rmin + rng() * (rmax - rmin);
      } else {
        p.respawnTimer = options.respawnHuman;
      }
      p.dirQueue.length = 0;
      p.x = cx;
      p.y = cy;
      p.curCell = deathCell;
      p.trailStartX = cx;
      p.trailStartY = cy;
      game.gridVersion++;
      emit({ type: 'death', playerId: p.id, by: by || 0, cause: cause, x: cx, y: cy, lost: lost });
    }

    // ---------- uzavretie stopy + flood-fill na toruse ----------

    function closeTrail(p, N) {
      var grid = game.grid, to = game.trailOwner, players = game.players;
      var id = p.id, trail = p.trail, len = trail.length;
      var total = N * N;
      var gained = 0, i, c, prev;
      // 1. bunky stopy sa stanú územím hráča (súper na ceste stráca bunky)
      for (i = 0; i < len; i++) {
        c = trail[i];
        prev = grid[c];
        if (prev !== id) {
          if (prev !== 0) {
            var oldOwner = players[prev - 1];
            if (oldOwner) oldOwner.territory--;
          }
          grid[c] = id;
          gained++;
        }
        to[c] = 0;
      }
      // 2. komponenty (4-susedia na toruse) buniek, ktoré nie sú hráčove
      compLabels.fill(0);
      var ncomp = 0;
      var counts = [];
      var mins = [];
      var start, qh, qt, count, minIdx, cell, cxx, cyy, nb;
      for (start = 0; start < total; start++) {
        if (grid[start] === id || compLabels[start] !== 0) continue;
        ncomp++;
        qh = 0; qt = 0; count = 0; minIdx = start;
        compLabels[start] = ncomp;
        bfsQueue[qt++] = start;
        while (qh < qt) {
          cell = bfsQueue[qh++];
          count++;
          if (cell < minIdx) minIdx = cell;
          cxx = cell % N;
          cyy = (cell - cxx) / N;
          nb = cxx === 0 ? cell + N - 1 : cell - 1;
          if (grid[nb] !== id && compLabels[nb] === 0) { compLabels[nb] = ncomp; bfsQueue[qt++] = nb; }
          nb = cxx === N - 1 ? cell - (N - 1) : cell + 1;
          if (grid[nb] !== id && compLabels[nb] === 0) { compLabels[nb] = ncomp; bfsQueue[qt++] = nb; }
          nb = cyy === 0 ? cell + (N - 1) * N : cell - N;
          if (grid[nb] !== id && compLabels[nb] === 0) { compLabels[nb] = ncomp; bfsQueue[qt++] = nb; }
          nb = cyy === N - 1 ? cell - (N - 1) * N : cell + N;
          if (grid[nb] !== id && compLabels[nb] === 0) { compLabels[nb] = ncomp; bfsQueue[qt++] = nb; }
        }
        counts.push(count);
        mins.push(minIdx);
      }
      // 3. najväčší komponent = vonkajšok (pri zhode najmenší min. index)
      var outside = 0;
      if (ncomp > 0) {
        outside = 1;
        for (i = 2; i <= ncomp; i++) {
          if (counts[i - 1] > counts[outside - 1] ||
              (counts[i - 1] === counts[outside - 1] && mins[i - 1] < mins[outside - 1])) {
            outside = i;
          }
        }
      }
      // 4. uzavreté komponenty: neutrálne bunky pripadnú hráčovi, súperove zostávajú
      var extra = 0;
      if (outside > 0) {
        for (i = 0; i < total; i++) {
          if (compLabels[i] !== 0 && compLabels[i] !== outside && grid[i] === 0) {
            grid[i] = id;
            extra++;
          }
        }
      }
      gained += extra;
      p.territory += gained;
      trail.length = 0;
      p.trailStartX = p.x;
      p.trailStartY = p.y;
      game.gridVersion++;
      var pct = p.territory / total;
      emit({ type: 'capture', playerId: id, gained: gained, pct: pct, x: p.x, y: p.y });
      if (pct >= options.targetPct - 1e-9) {
        game.state = 'roundover';
        game.winnerId = id;
        emit({ type: 'roundwin', playerId: id, pct: pct });
      }
    }

    // ---------- vstup do bunky ----------

    function processEntry(p, cell, idx) {
      var N = game.N, grid = game.grid, to = game.trailOwner;
      var id = p.id;
      if (grid[cell] === id) {
        if (p.trail.length > 0) closeTrail(p, N);
        return;
      }
      var tid = to[cell];
      if (tid === id) {
        // vlastná stopa
        killPlayer(p, 0, 'self', cell);
        return;
      }
      if (tid !== 0) {
        // cudzia stopa -> zomiera jej vlastník
        var q = game.players[tid - 1];
        if (q && q.alive) {
          p.kills++;
          killPlayer(q, id, 'trail', cellAt(q.x, q.y));
        } else {
          to[cell] = 0;
        }
      }
      if (p.trail.length === 0) {
        // presná (continuous) pozícia v momente prechodu do prvej bunky stopy
        var dv = DIRS[p.dir];
        var sx, sy;
        if (dv.x !== 0) {
          sx = dv.x > 0 ? Math.floor(unwrappedX[idx]) : Math.ceil(unwrappedX[idx]);
          sx = PB.util.wrap(sx, N);
          sy = p.y;
        } else {
          sx = p.x;
          sy = dv.y > 0 ? Math.floor(unwrappedY[idx]) : Math.ceil(unwrappedY[idx]);
          sy = PB.util.wrap(sy, N);
        }
        p.trailStartX = sx;
        p.trailStartY = sy;
      }
      p.trail.push(cell);
      to[cell] = id;
    }

    // ---------- jeden podkrok ----------

    function substep(h) {
      var N = game.N, players = game.players, P = players.length;
      var i, j, p, dv, nx, ny;
      // 1. pohyb
      for (i = 0; i < P; i++) {
        p = players[i];
        if (!p.alive) { oldCells[i] = -1; newCells[i] = -1; continue; }
        if (p.dirQueue.length > 0) p.dir = p.dirQueue.shift();
        dv = DIRS[p.dir];
        oldCells[i] = p.curCell;
        nx = p.x + dv.x * p.speed * h;
        ny = p.y + dv.y * p.speed * h;
        unwrappedX[i] = nx;
        unwrappedY[i] = ny;
        p.x = PB.util.wrap(nx, N);
        p.y = PB.util.wrap(ny, N);
        newCells[i] = cellAt(p.x, p.y);
      }
      // 2. čelný stret (rovnaká nová bunka alebo výmena buniek)
      flags.fill(0);
      var anyFlag = false;
      for (i = 0; i < P; i++) {
        if (oldCells[i] < 0) continue;
        for (j = i + 1; j < P; j++) {
          if (oldCells[j] < 0) continue;
          if (newCells[i] === newCells[j] ||
              (oldCells[i] === newCells[j] && oldCells[j] === newCells[i] && newCells[i] !== newCells[j])) {
            flags[i] = 1;
            flags[j] = 1;
            anyFlag = true;
          }
        }
      }
      if (anyFlag) {
        for (i = 0; i < P; i++) {
          if (flags[i]) killPlayer(players[i], 0, 'headon', newCells[i]);
        }
      }
      // 3. vstup do bunky
      for (i = 0; i < P; i++) {
        p = players[i];
        if (!p.alive) continue;
        if (newCells[i] !== p.curCell) {
          processEntry(p, newCells[i], i);
          p.curCell = newCells[i];
          if (game.state !== 'playing') return;
        }
      }
      // 4. časovače oživenia
      for (i = 0; i < P; i++) {
        p = players[i];
        if (p.alive) continue;
        p.respawnTimer -= h;
        if (p.respawnTimer <= 0) {
          if (!spawnPlayer(p, true)) p.respawnTimer = 0.2;
        }
      }
    }

    // ---------- verejné API ----------

    game.update = function (dt) {
      if (game.state !== 'playing') return;
      if (!(dt > 0)) return;
      if (dt > 0.25) dt = 0.25;
      var players = game.players, P = players.length, i;
      game.elapsed += dt;
      var maxSpeed = 0;
      for (i = 0; i < P; i++) {
        if (players[i].alive && players[i].speed > maxSpeed) maxSpeed = players[i].speed;
      }
      var n = 1;
      if (maxSpeed > 0) {
        n = Math.ceil(maxSpeed * dt / PB.CONFIG.MAX_SUBSTEP_MOVE);
        if (!(n >= 1)) n = 1;
      }
      var h = dt / n;
      for (i = 0; i < n; i++) {
        if (game.state !== 'playing') break;
        substep(h);
      }
    };

    game.setDirection = function (playerOrId, dir) {
      if (game.state !== 'playing') return;
      if (!isDir(dir)) return;
      var p = null;
      if (typeof playerOrId === 'number') {
        p = game.players[playerOrId - 1] || null;
      } else if (playerOrId && typeof playerOrId === 'object') {
        p = game.players[playerOrId.id - 1] || null;
        if (p !== playerOrId) p = null;
      }
      if (!p || !p.alive) return;
      var q = p.dirQueue;
      var ref = q.length > 0 ? q[q.length - 1] : p.dir;
      if (dir === ref || OPPOSITE[ref] === dir) return;
      if (q.length >= 2) return;
      q.push(dir);
    };

    game.drainEvents = function () {
      var out = events;
      events = [];
      return out;
    };

    game.reset = function (overrides) {
      overrides = overrides || {};
      var prevRound = Math.max(1, Math.floor(options.round || 1));
      var newRound = overrides.round !== undefined
        ? Math.max(1, Math.floor(overrides.round || 1))
        : prevRound;
      var roundChanged = newRound !== prevRound;
      Object.assign(options, overrides);
      options.round = newRound;
      if (roundChanged &&
          overrides.botCount === undefined &&
          overrides.targetPct === undefined &&
          overrides.botSpeed === undefined) {
        var ro = PB.CONFIG.roundOptions(newRound);
        options.botCount = ro.botCount;
        options.targetPct = ro.targetPct;
        options.botSpeed = ro.botSpeed;
      }
      var size = Math.floor(options.size);
      if (!(size >= 20)) size = 20;
      var botCount = Math.floor(options.botCount);
      if (!(botCount >= 0)) botCount = 0;
      if (botCount > PB.CONFIG.MAX_BOTS) botCount = PB.CONFIG.MAX_BOTS;
      options.size = size;
      options.botCount = botCount;
      options.round = newRound;
      if (typeof options.seed !== 'number' || options.seed !== options.seed) {
        var numericSeed = Number(options.seed);
        options.seed = (numericSeed === numericSeed) ? numericSeed : 12345;
      }

      game.options = options;
      game.N = size;
      game.round = newRound;
      game.state = 'playing';
      game.winnerId = 0;
      game.elapsed = 0;
      var total = size * size;
      game.grid = new Uint8Array(total);
      game.trailOwner = new Uint8Array(total);
      events = [];
      rng = PB.rng(options.seed);
      compLabels = new Int32Array(total);
      bfsQueue = new Int32Array(total);
      var P = botCount + 1;
      oldCells = new Int32Array(P);
      newCells = new Int32Array(P);
      flags = new Uint8Array(P);
      unwrappedX = new Float64Array(P);
      unwrappedY = new Float64Array(P);

      var players = [];
      var colors = PB.CONFIG.COLORS;
      var names = PB.CONFIG.BOT_NAMES;
      for (var i = 0; i < P; i++) {
        var isBot = i > 0;
        var botIdx = i - 1;
        players.push({
          id: i + 1,
          name: isBot ? names[botIdx % names.length] : 'Ty',
          color: isBot ? colors.BOTS[botIdx % colors.BOTS.length] : colors.HUMAN,
          isBot: isBot,
          speed: isBot ? options.botSpeed : options.humanSpeed,
          x: 0,
          y: 0,
          dir: 'right',
          dirQueue: [],
          alive: false,
          respawnTimer: 0,
          territory: 0,
          trail: [],
          trailStartX: 0,
          trailStartY: 0,
          curCell: 0,
          kills: 0,
          deaths: 0
        });
      }
      game.players = players;
      // poradie: človek, potom boti 1..botCount
      for (var k = 0; k < players.length; k++) {
        if (!spawnPlayer(players[k], false)) {
          players[k].alive = false;
          players[k].respawnTimer = 0;
        }
      }
      game.gridVersion++;
      events = [];
      return game;
    };

    game.reset();
    return game;
  }

  PB.Core = {
    createGame: createGame
  };
})(typeof window !== 'undefined' ? window : globalThis);
