/* Paper Box – AI botov (slučky z územia, návrat domov, agresivita podľa kola) */
(function (root) {
  'use strict';
  var PB = root.PB = root.PB || {};

  // Smery: 0 = up, 1 = right, 2 = down, 3 = left (len interné; navonok stringy)
  var DIR_NAMES = ['up', 'right', 'down', 'left'];
  var NAME_TO_IDX = { up: 0, right: 1, down: 2, left: 3 };
  var DX = [0, 1, 0, -1];
  var DY = [-1, 0, 1, 0];

  // Pamäť botov: WeakMap kľúčovaná objektom hráča (po smrti/oživení sa resetuje)
  var memories = new WeakMap();

  // Deterministický RNG AI (re-seed pri novom game / game.reset / PB.AI.reset)
  var rng = null;
  var rngGrid = null;
  var rngPlayers = null;

  // Zdieľané scratch buffers (žiadne veľké alokácie každý frame)
  var stampBuf = null;
  var stampN = 0;
  var stampId = 0;
  var threatBuf = null;
  var threatN = 0;
  var threatId = 0;
  var bfsPrev = null;
  var bfsQueue = null;
  var bfsCap = 0;

  // Endgame „closer“ pre vedúceho bota (len vyššie kolá; round 1–2 bez zmeny)
  var CLOSER_MIN_ROUND = 3;
  var CLOSER_MAX_LEN = 24;

  function newMem(player) {
    var m = {
      alive: true,
      deaths: player.deaths,
      lastX: player.x,
      lastY: player.y,
      route: null,      // pole indexov buniek (susedné, wraparound)
      idx: 0,           // aktuálna bunka v route
      mode: 'idle',     // 'loop' | 'home' | 'idle'
      wasOutside: false,// bola už od štartu plánu položená stopa?
      abortAt: 0,       // od tejto dĺžky stopy sa vráti najkratšou cestou (BFS)
      lastThreatReplan: -9
    };
    return m;
  }

  function resetMem(mem, player) {
    mem.alive = true;
    mem.deaths = player.deaths;
    mem.lastX = player.x;
    mem.lastY = player.y;
    mem.route = null;
    mem.idx = 0;
    mem.mode = 'idle';
    mem.wasOutside = false;
    mem.abortAt = 0;
    mem.lastThreatReplan = -9;
  }

  // ---------- Pomocné výpočty na toruse ----------

  function cellAt(x, y, N) {
    var cx = Math.floor(x) % N;
    var cy = Math.floor(y) % N;
    if (cx < 0) cx += N;
    if (cy < 0) cy += N;
    return cy * N + cx;
  }

  function neighbor(cell, d, N) {
    var cx = cell % N;
    var cy = (cell - cx) / N;
    cx += DX[d];
    cy += DY[d];
    if (cx < 0) cx += N; else if (cx >= N) cx -= N;
    if (cy < 0) cy += N; else if (cy >= N) cy -= N;
    return cy * N + cx;
  }

  // Smer medzi dvoma susednými bunkami (alebo -1)
  function dirBetween(a, b, N) {
    var ax = a % N, ay = (a - ax) / N;
    var bx = b % N, by = (b - bx) / N;
    var dx = bx - ax, dy = by - ay;
    if (dx === 1 || dx === -(N - 1)) return 1;
    if (dx === -1 || dx === N - 1) return 3;
    if (dy === 1 || dy === -(N - 1)) return 2;
    if (dy === -1 || dy === N - 1) return 0;
    return -1;
  }

  // Vzdialenosť po aktuálnom smere po hranicu aktuálnej bunky (0..1)
  function remainingToExit(player, d) {
    switch (d) {
      case 1: return Math.floor(player.x) + 1 - player.x;
      case 3: return player.x - Math.floor(player.x);
      case 2: return Math.floor(player.y) + 1 - player.y;
      default: return player.y - Math.floor(player.y);
    }
  }

  // Účinný smer, ktorým sa hráč v najbližšom update pohne
  function motionDir(player) {
    var q = player.dirQueue;
    var name = (q && q.length) ? q[0] : player.dir;
    var d = NAME_TO_IDX[name];
    return d === undefined ? 0 : d;
  }

  // Pošle smer iba ak ho core prijal (a teda sa ním bude hýbať)
  function issueDir(game, player, d) {
    var before = player.dirQueue ? player.dirQueue.length : 0;
    game.setDirection(player, DIR_NAMES[d]);
    var after = player.dirQueue ? player.dirQueue.length : 0;
    if (after > before) return true;
    // mohlo sa aplikovať hneď (queue bola plná / rovnaký smer) – over účinný smer
    return motionDir(player) === d && (before === 0 && player.dir === DIR_NAMES[d]);
  }

  function nextStamp(N) {
    if (stampN !== N || !stampBuf) {
      stampN = N;
      stampBuf = new Int32Array(N * N);
      stampId = 0;
    }
    stampId++;
    if (stampId > 0x3fffffff) {
      stampBuf.fill(0);
      stampId = 1;
    }
    return stampId;
  }

  function ensureBfs(cap) {
    if (bfsCap < cap || !bfsPrev) {
      bfsCap = cap;
      bfsPrev = new Int32Array(cap);
      bfsQueue = new Int32Array(cap);
    }
  }

  // ---------- Endgame closer: líder, ohrozenia, blokovanie okolia súperov ----------

  function isCloserRound(game) {
    var round = (game.options && game.options.round) || game.round || 1;
    return round >= CLOSER_MIN_ROUND;
  }

  // Id najväčšieho živého bota (0 ak closer neaktívny / nikto)
  function findLeaderId(game) {
    if (!isCloserRound(game)) return 0;
    var players = game.players;
    if (!players) return 0;
    var best = 0, bestT = -1;
    for (var i = 0; i < players.length; i++) {
      var p = players[i];
      if (p && p.isBot && p.alive && p.territory > bestT) { bestT = p.territory; best = p.id; }
    }
    return best;
  }

  // Označí bunky v okolí (3×3) aktuálnej a mierne predpokladanej polohy každého súpera.
  // Vráti stamp, ktorým sa dá rýchlo testovať threatBuf[cell] === stamp.
  function markThreat(game, player) {
    var N = game.N, players = game.players;
    if (threatN !== N || !threatBuf) {
      threatN = N;
      threatBuf = new Int32Array(N * N);
      threatId = 0;
    }
    threatId++;
    if (threatId > 0x3fffffff) { threatBuf.fill(0); threatId = 1; }
    var st = threatId;
    for (var i = 0; i < players.length; i++) {
      var q = players[i];
      if (!q || q === player || !q.alive) continue;
      var d = motionDir(q);
      markAround(q.x, q.y);
      markAround(q.x + DX[d] * 1.1, q.y + DY[d] * 1.1);
    }
    function markAround(x, y) {
      var cx = Math.floor(x), cy = Math.floor(y);
      for (var oy = -1; oy <= 1; oy++) {
        for (var ox = -1; ox <= 1; ox++) {
          var cell = PB.util.wrap(cy + oy, N) * N + PB.util.wrap(cx + ox, N);
          threatBuf[cell] = st;
        }
      }
    }
    return st;
  }

  // Hrozí bezprostredné nebezpečenstvo (blízky súper pri nás alebo pri našej stope)?
  function closerThreat(game, player) {
    var N = game.N, players = game.players, trail = player.trail;
    var R = 2.4, RT = 1.6;
    for (var i = 0; i < players.length; i++) {
      var q = players[i];
      if (!q || q === player || !q.alive) continue;
      if (PB.util.wrapDist(q.x, q.y, player.x, player.y, N) <= R) return true;
      var d = motionDir(q);
      var qx = PB.util.wrap(q.x + DX[d] * 0.6, N), qy = PB.util.wrap(q.y + DY[d] * 0.6, N);
      if (PB.util.wrapDist(qx, qy, player.x, player.y, N) <= R) return true;
      for (var k = 0; k < trail.length; k++) {
        var c = trail[k], cx = c % N, cy = (c - cx) / N;
        var dx = PB.util.wrapDelta(q.x - (cx + 0.5), N), dy = PB.util.wrapDelta(q.y - (cy + 0.5), N);
        if (dx * dx + dy * dy <= RT * RT) return true;
        dx = PB.util.wrapDelta(qx - (cx + 0.5), N); dy = PB.util.wrapDelta(qy - (cy + 0.5), N);
        if (dx * dx + dy * dy <= RT * RT) return true;
      }
    }
    return false;
  }

  // ---------- Plánovanie ----------

  // Postaví obvod obdĺžnika z bunky F: L1 v smere d0, L2 v smere d1,
  // L1 späť (d0+2), L2 späť (d1+2). Posledná bunka je F.
  function buildBoundary(F, d0, d1, L1, L2, N) {
    var out = [];
    var c = F, i;
    var d2 = (d0 + 2) & 3, d3 = (d1 + 2) & 3;
    for (i = 0; i < L1; i++) { c = neighbor(c, d0, N); out.push(c); }
    for (i = 0; i < L2; i++) { c = neighbor(c, d1, N); out.push(c); }
    for (i = 0; i < L1; i++) { c = neighbor(c, d2, N); out.push(c); }
    for (i = 0; i < L2; i++) { c = neighbor(c, d3, N); out.push(c); }
    return out;
  }

  // Naplánuje výpad z vlastného územia: prejde vlastným územím na hranicu (frontier)
  // a odtiaľ opíše obdĺžnikovú slučku späť na frontier (vlastná bunka → zachytenie).
  function planLoop(game, player, mem, cur, curDir, closer, leaderId) {
    var N = game.N, grid = game.grid, trailOwner = game.trailOwner, id = player.id;
    var round = (game.options && game.options.round) || 1;
    var aggressive = round >= 2;

    var lenCap = closer ? CLOSER_MAX_LEN : 12;
    var maxLen = Math.floor((N - 2) / 2);
    if (maxLen > lenCap) maxLen = lenCap;
    if (maxLen < 2) maxLen = 2;
    var base = 2 + round;            // r1: 3, r2: 4, r4: 6
    if (base > maxLen) base = maxLen;
    if (base < 2) base = 2;

    // Tvary (L1, L2): náhodné veľkosti podľa kola + malé záchranné
    var shapes = [];
    var i, j;
    if (closer) {
      // closer: veľké obdĺžniky (rýchly rast územia) – od 8 do maxLen
      var lo = Math.min(Math.max(base, 8), maxLen);
      for (i = 0; i < 6; i++) {
        var ca = lo + Math.floor(rng() * (maxLen - lo + 1));
        var cb = lo + Math.floor(rng() * (maxLen - lo + 1));
        shapes.push([ca, cb]);
      }
      var mid = Math.max(lo, Math.round(maxLen * 0.7));
      shapes.push([maxLen, maxLen], [maxLen, mid], [mid, maxLen], [lo, lo], [lo, Math.min(lo + 2, maxLen)], [Math.min(lo + 2, maxLen), lo]);
    } else {
      for (i = 0; i < 4; i++) {
        var a = base + Math.floor(rng() * 3);
        var b = base + Math.floor(rng() * 3);
        if (a > maxLen) a = maxLen;
        if (b > maxLen) b = maxLen;
        shapes.push([a, b]);
      }
      shapes.push([1, 1], [2, 2], [1, 2], [2, 1],
                  [Math.min(base + 2, maxLen), base],
                  [base, Math.min(base + 2, maxLen)]);
    }

    var dirs = [curDir, (curDir + 1) & 3, (curDir + 3) & 3];

    // Prefixy (cesta vlastným územím k hranici) pre 3 možné počiatočné smery
    var prefixes = [];
    var frontiers = [];
    var okDir = [false, false, false];
    for (i = 0; i < 3; i++) {
      var d0 = dirs[i];
      var prefix = [cur];
      var c = cur;
      var steps = 0;
      while (steps < N - 1) {
        var nb = neighbor(c, d0, N);
        if (grid[nb] !== id) break;
        c = nb;
        prefix.push(c);
        steps++;
      }
      prefixes.push(prefix);
      frontiers.push(c);
      okDir[i] = steps < N - 1; // ak je celá mapa vlastná, smer preskočíme
    }

    // Dva priechody: najprv „slušný“ (bez cudzích stôp), potom núdzový.
    // Closer je vždy slušný (vyhýba sa cudzím stopám aj súperom v okolí trasy).
    var thStamp = closer ? markThreat(game, player) : 0;
    for (var pass = 0; pass < 2; pass++) {
      var strict = closer ? (pass === 0) : ((pass === 0) && !aggressive);
      var best = null, bestScore = -1e18, bestPerim = 16;
      for (var di = 0; di < 3; di++) {
        if (!okDir[di]) continue;
        var d0c = dirs[di];
        var F = frontiers[di];
        var prefixArr = prefixes[di];
        var pstamp = nextStamp(N);
        for (i = 0; i < prefixArr.length; i++) {
          var pc = prefixArr[i];
          // prefix je vlastné územie; poistka proti vlastnej stope
          if (trailOwner[pc] === id && pc !== cur) { okDir[di] = false; break; }
          stampBuf[pc] = pstamp;
        }
        if (!okDir[di]) continue;
        for (var si = 0; si < 2; si++) {
          var d1 = si === 0 ? ((d0c + 1) & 3) : ((d0c + 3) & 3);
          for (var sh = 0; sh < shapes.length; sh++) {
            var L1 = shapes[sh][0], L2 = shapes[sh][1];
            var boundary = buildBoundary(F, d0c, d1, L1, L2, N);
            if (boundary[boundary.length - 1] !== F) continue;
            var st = nextStamp(N);
            // prefix + obvod (okrem poslednej bunky F) do stampu
            for (i = 0; i < prefixArr.length; i++) stampBuf[prefixArr[i]] = st;
            var valid = true;
            var novel = 0, enemyTrailHits = 0, leaderHits = 0;
            for (i = 0; i < boundary.length - 1; i++) {
              var cell = boundary[i];
              if (stampBuf[cell] === st) { valid = false; break; } // pretínanie trasy
              stampBuf[cell] = st;
              if (trailOwner[cell] === id) { valid = false; break; } // vlastná stopa
              if (pass === 0 && closer && threatBuf[cell] === thStamp) { valid = false; break; }
              var to = trailOwner[cell];
              if (to !== 0) {
                // ostatní boti v kolách s closerom obchádzajú stopu lídra (v núdzi sa dá)
                if (to === leaderId && leaderId !== 0 && id !== leaderId) {
                  if (pass === 0) { valid = false; break; }
                  leaderHits++;
                }
                if (strict) { valid = false; break; }
                enemyTrailHits++;
              }
              if (grid[cell] !== id) novel++;
            }
            if (!valid) continue;
            if (strict && enemyTrailHits > 0) continue;

            // neutrálne bunky vnútri obdĺžnika (tie po uzavretí zaberie)
            var neutralInside = 0;
            if (L1 > 1 && L2 > 1) {
              var rowCell = F;
              for (i = 0; i < L1 - 1; i++) {
                rowCell = neighbor(rowCell, d0c, N);
                var cc = rowCell;
                for (j = 0; j < L2 - 1; j++) {
                  cc = neighbor(cc, d1, N);
                  if (grid[cc] === 0) neutralInside++;
                }
              }
            }

            var gain = novel + neutralInside;
            var score, jitter;
            if (closer) {
              // rýchlosť rastu: zisk na bunku trasy (vrátane cesty cez vlastné územie)
              var cost = (boundary.length - 1) + (prefixArr.length - 1) * 0.5 + 4;
              score = gain * 4 / cost;
              jitter = rng() * 0.6;
              score += jitter;
              if (enemyTrailHits > 0) score -= enemyTrailHits * 3;
            } else {
              score = gain + rng() * (1 + 0.12 * gain);
              if (enemyTrailHits > 0) {
                if (aggressive) score += enemyTrailHits * (4 + 2 * round);
                else score -= enemyTrailHits * 6;
              }
              if (leaderHits > 0) score -= leaderHits * 8;
              // jemne preferuj kratšie trasy pri rovnakom zisku
              score -= boundary.length * 0.02;
            }
            if (score > bestScore) {
              bestScore = score;
              best = prefixArr.concat(boundary);
              bestPerim = boundary.length - 1; // obvod slučky (bez návratu do F)
            }
          }
        }
      }
      if (best) {
        mem.route = best;
        mem.idx = 0;
        mem.mode = 'loop';
        mem.wasOutside = false;
        // cieľová dĺžka stopy: občas sa vráti skôr najkratšou cestou (BFS skratka)
        var f = closer ? (0.9 + rng() * 0.35)
                       : (round >= 4 ? (0.72 + rng() * 0.55) : (0.58 + rng() * 0.55));
        mem.abortAt = Math.round(Math.max(6, bestPerim * f));
        // ak je vypočítaný prah nad obvodom, slučka sa dokončí celá (abortAt > obvod)
        return true;
      }
      // druhý priechod (bez obmedzenia cudzích stôp / stopy lídra) len ak prvý nič nenašiel
      if (pass === 0 && !strict && (leaderId === 0 || id === leaderId)) break;
    }
    return false;
  }

  // BFS na toruse z aktuálnej bunky k najbližšej vlastnej bunke.
  // Vyhýba sa vlastnej stope; prvý krok nesmie byť 180° protismer.
  // avoidEnemy: v „slušnom“ móde sa vyhýba aj cudzím stopám (ak sa dá).
  function bfsHome(game, player, start, curDir, avoidEnemy, threatStamp, protectLeaderId) {
    var N = game.N, total = N * N;
    var grid = game.grid, trailOwner = game.trailOwner, id = player.id;
    if (grid[start] === id) return null;
    ensureBfs(total);
    var prev = bfsPrev, queue = bfsQueue;
    for (var f = 0; f < total; f++) prev[f] = -2;
    var head = 0, tail = 0;
    queue[tail++] = start;
    prev[start] = -1;
    var target = -1;
    var opp = (curDir + 2) & 3;
    var d, c, nb, to;
    while (head < tail && target < 0) {
      c = queue[head++];
      for (d = 0; d < 4; d++) {
        if (c === start && d === opp) continue;
        nb = neighbor(c, d, N);
        if (prev[nb] !== -2) continue;
        to = trailOwner[nb];
        if (to === id) continue; // vlastná stopa = smrť
        if (to === protectLeaderId && protectLeaderId !== 0) continue; // stopa lídra je tabu
        if (avoidEnemy && to !== 0) continue; // cudzia stopa (len ak sa dá vyhnúť)
        if (threatStamp && threatBuf[nb] === threatStamp) continue; // tesne pri súperovi
        prev[nb] = c;
        if (grid[nb] === id) { target = nb; break; }
        queue[tail++] = nb;
      }
    }
    if (target < 0) return null;
    var rev = [];
    var p = target;
    while (p !== -1 && p !== start) {
      rev.push(p);
      p = prev[p];
    }
    if (p !== start) return null;
    rev.push(start);
    rev.reverse();
    return rev;
  }

  function planReturn(game, player, mem, cur, curDir, closer, leaderId) {
    var round = (game.options && game.options.round) || 1;
    var route = null;
    if (closer) {
      // najprv mimo okolia súperov, potom bez cudzích stôp, nakoniec čokoľvek bezpečné
      var th = markThreat(game, player);
      route = bfsHome(game, player, cur, curDir, true, th, 0);
      if (!route) route = bfsHome(game, player, cur, curDir, true, 0, 0);
      if (!route) route = bfsHome(game, player, cur, curDir, false, 0, 0);
    } else {
      var protect = leaderId && leaderId !== player.id ? leaderId : 0;
      if (round < 2) route = bfsHome(game, player, cur, curDir, true, 0, protect);
      if (!route) route = bfsHome(game, player, cur, curDir, false, 0, protect);
      if (!route && protect) route = bfsHome(game, player, cur, curDir, false, 0, 0); // núdza: radšej prejsť stopu lídra než zomrieť
    }
    if (!route || route.length < 2) return false;
    mem.route = route;
    mem.idx = 0;
    mem.mode = 'home';
    mem.wasOutside = true;
    mem.abortAt = 0;
    return true;
  }

  // Núdzový pohyb, keď sa nedá naplánovať trasa (nikdy nestáť)
  function emergency(game, player, mem, cur, curDir) {
    var N = game.N, trailOwner = game.trailOwner, id = player.id;
    var lid = findLeaderId(game);
    var blockId = (lid !== 0 && lid !== id) ? lid : 0;
    var order = [curDir, (curDir + 1) & 3, (curDir + 3) & 3];
    for (var i = 0; i < order.length; i++) {
      var d = order[i];
      var c1 = neighbor(cur, d, N);
      var c2 = neighbor(c1, d, N);
      if (trailOwner[c1] === id || trailOwner[c2] === id) continue;
      if (blockId && (trailOwner[c1] === blockId || trailOwner[c2] === blockId)) continue;
      if (d === curDir) return;
      if (issueDir(game, player, d)) return;
    }
    // všetko zablokované: zostaň v aktuálnom smere (core pohne vpred)
    mem.route = null;
  }

  // ---------- Rozhodovanie ----------

  // Pacifista (ne-líder v kolách s closerom): túla sa len po vlastnom území,
  // nič nezaberá (aby líder mal odkiaľ rásť). Ak ho to vytlačí von, hneď BFS domov.
  function pacifistWander(game, player, cur, curDir) {
    var N = game.N, grid = game.grid, id = player.id;
    var c1 = neighbor(cur, curDir, N);
    var rem = remainingToExit(player, curDir);
    if (grid[c1] === id && rem > 0.4) return; // vpred je bezpečne vlastné
    var order = [(curDir + 1) & 3, (curDir + 3) & 3, curDir];
    for (var i = 0; i < order.length; i++) {
      var d = order[i];
      var nb = neighbor(cur, d, N);
      if (grid[nb] !== id) continue;
      if (d === curDir) return;
      if (issueDir(game, player, d)) return;
    }
    // zúžený výbežok: niet kam odbočiť, pokračuje (von ho čaká okamžitý návrat)
  }

  function thinkInternal(game, player) {
    if (!game || !player || !player.isBot) return;
    if (game.state !== 'playing') return;

    var mem = memories.get(player);
    if (!player.alive) {
      if (mem) { mem.alive = false; mem.route = null; }
      return;
    }
    var N = game.N;
    if (!mem) {
      mem = newMem(player);
      memories.set(player, mem);
    } else {
      var tele = false;
      if (mem.alive) {
        var dx = PB.util.wrapDelta(player.x - mem.lastX, N);
        var dy = PB.util.wrapDelta(player.y - mem.lastY, N);
        if (dx * dx + dy * dy > 25) tele = true;
      }
      if (!mem.alive || mem.deaths !== player.deaths || tele) {
        resetMem(mem, player);
      } else {
        mem.lastX = player.x;
        mem.lastY = player.y;
      }
    }
    mem.alive = true;

    var grid = game.grid, trailOwner = game.trailOwner, id = player.id;
    var leaderId = findLeaderId(game);
    var closer = leaderId !== 0 && leaderId === id;
    var pacifist = leaderId !== 0 && leaderId !== id;

    for (var attempt = 0; attempt < 5; attempt++) {
      var cur = cellAt(player.x, player.y, N);
      var curDir = motionDir(player);
      var hasTrail = player.trail.length > 0;
      if (hasTrail) mem.wasOutside = true;

      // Stopa sa uzavrela (vstúpil na vlastné územie) → sme doma, plánuj novú slučku
      if (mem.wasOutside && !hasTrail && grid[cur] === id) {
        mem.route = null;
        mem.wasOutside = false;
        mem.mode = 'idle';
        mem.abortAt = 0;
      }

      if (!mem.route) {
        var planned;
        if (grid[cur] === id && !hasTrail) {
          if (pacifist) { pacifistWander(game, player, cur, curDir); return; }
          planned = planLoop(game, player, mem, cur, curDir, closer, leaderId);
        } else {
          planned = planReturn(game, player, mem, cur, curDir, closer, leaderId);
        }
        if (!planned) {
          emergency(game, player, mem, cur, curDir);
          return;
        }
      }

      // Dlhá / nebezpečná stopa → návrat najkratšou cestou (BFS)
      if (mem.mode === 'loop' && hasTrail && mem.abortAt > 0 && player.trail.length >= mem.abortAt) {
        var oldRoute = mem.route, oldIdx = mem.idx, oldMode = mem.mode, oldAbort = mem.abortAt;
        if (planReturn(game, player, mem, cur, curDir, closer, leaderId)) {
          // pokračuj s novou trasou (mode = 'home')
        } else {
          mem.route = oldRoute; mem.idx = oldIdx; mem.mode = oldMode; mem.abortAt = oldAbort;
          mem.abortAt = 0; // už neskúšaj každý frame
        }
      }

      // Closer: akýkoľvek súper pri nás / pri stope → okamžitý BFS návrat domov
      if (closer && hasTrail && mem.route && closerThreat(game, player) &&
          (mem.mode === 'loop' || !(game.elapsed - (mem.lastThreatReplan || -9) < 0.25))) {
        var sRoute = mem.route, sIdx = mem.idx, sMode = mem.mode, sAbort = mem.abortAt;
        if (planReturn(game, player, mem, cur, curDir, true, 0)) {
          mem.lastThreatReplan = game.elapsed;
        } else {
          mem.route = sRoute; mem.idx = sIdx; mem.mode = sMode; mem.abortAt = sAbort;
        }
      }

      var route = mem.route;
      var idx = mem.idx || 0;
      if (idx < 0) idx = 0;
      while (idx + 1 < route.length && route[idx + 1] === cur) idx++;
      if (route[idx] !== cur) {
        var found = -1;
        for (var k = idx + 1; k < route.length && k <= idx + 8; k++) {
          if (route[k] === cur) { found = k; break; }
        }
        if (found < 0) {
          mem.route = null; // zišiel z trasy → preplánuj
          continue;
        }
        idx = found;
      }
      mem.idx = idx;

      if (idx + 1 >= route.length) {
        // koniec trasy bez uzavretia (nemalo by nastať) → preplánuj
        mem.route = null;
        if (!hasTrail && grid[cur] === id) {
          mem.wasOutside = false; mem.mode = 'idle'; mem.abortAt = 0;
        }
        continue;
      }

      var next = route[idx + 1];
      var stepDir = dirBetween(cur, next, N);
      if (stepDir < 0 || stepDir === ((curDir + 2) & 3)) {
        mem.route = null; // neplatný krok (180° alebo nesusedá) → preplánuj
        continue;
      }

      var straightCell = neighbor(cur, curDir, N);
      // Ostatní boti v kolách s closerom sa vyhýbajú aj stope lídra (nedobijú ho náhodou)
      var blockId = (!closer && leaderId !== 0 && leaderId !== id) ? leaderId : 0;
      var straightUnsafe = trailOwner[straightCell] === id ||
                           (blockId !== 0 && trailOwner[straightCell] === blockId);

      if (stepDir !== curDir) {
        var nt = trailOwner[next];
        if (nt === id || (blockId !== 0 && nt === blockId)) { mem.route = null; continue; }
        var rem = remainingToExit(player, curDir);
        if (rem <= 0.5 || straightUnsafe) {
          if (!issueDir(game, player, stepDir)) { mem.route = null; continue; }
          return;
        }
        return; // ešte nie sme v strede zákruty, ideme rovno (bezpečné)
      } else {
        var nt2 = trailOwner[next];
        if (nt2 === id || (blockId !== 0 && nt2 === blockId)) { mem.route = null; continue; }
        return; // rovno po trase
      }
    }
    // príliš veľa pokusov: zostaň v aktuálnom smere
    mem.route = null;
  }

  function ensureRng(game) {
    if (!rng || game.grid !== rngGrid || game.players !== rngPlayers) {
      rngGrid = game.grid;
      rngPlayers = game.players;
      var o = game.options || {};
      var seed = (o.seed || 12345) >>> 0;
      seed = (seed ^ Math.imul((game.round || o.round || 1), 2654435761)) >>> 0;
      seed = (seed ^ Math.imul((game.N || 120), 40503)) >>> 0;
      seed = (seed ^ Math.imul((game.players ? game.players.length : 0), 69069)) >>> 0;
      rng = PB.rng(seed || 12345);
    }
  }

  function update(game, dt) {
    if (!game || game.state !== 'playing') return;
    ensureRng(game);
    var players = game.players;
    if (!players) return;
    for (var i = 0; i < players.length; i++) {
      var p = players[i];
      if (p && p.isBot) thinkInternal(game, p);
    }
  }

  function think(game, player) {
    if (!game || !player) return;
    if (game.state !== 'playing') return;
    ensureRng(game);
    thinkInternal(game, player);
  }

  function reset() {
    memories = new WeakMap();
    rng = null;
    rngGrid = null;
    rngPlayers = null;
  }

  PB.AI = {
    reset: reset,
    update: update,
    think: think
  };
})(typeof window !== 'undefined' ? window : globalThis);
