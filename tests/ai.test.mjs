// Testy AI (PB.AI) – mock vetva sa použije iba ak src/core.js ešte neexistuje.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../src/config.js';
import '../src/ai.js';

const PB = globalThis.PB;
const here = path.dirname(fileURLToPath(import.meta.url));
const corePath = path.join(here, '..', 'src', 'core.js');
const hasRealCore = fs.existsSync(corePath);
if (hasRealCore) {
  await import('../src/core.js');
}

// ============================================================================
// Mock core (podľa DESIGN.md 2.1–2.6) – používa sa len bez src/core.js
// ============================================================================
function createMockCore() {
  const C = PB.CONFIG;
  const DIRS = ['up', 'down', 'left', 'right'];

  function defaults(round) {
    const ro = C.roundOptions(round);
    return {
      seed: 12345,
      round: ro.round,
      size: C.GRID,
      botCount: ro.botCount,
      targetPct: ro.targetPct,
      botSpeed: ro.botSpeed,
      humanSpeed: C.HUMAN_SPEED,
      humanBlob: C.HUMAN_BLOB,
      botBlobMin: C.BOT_BLOB_MIN,
      botBlobMax: C.BOT_BLOB_MAX,
      respawnHuman: C.RESPAWN_HUMAN,
      respawnBotMin: C.RESPAWN_BOT_MIN,
      respawnBotMax: C.RESPAWN_BOT_MAX,
      spawnMinDistHuman: C.SPAWN_MIN_DIST_HUMAN,
      spawnMinDistBot: C.SPAWN_MIN_DIST_BOT,
      spawnMargin: C.SPAWN_MARGIN
    };
  }

  function createGame(options) {
    options = options || {};
    const round0 = options.round || 1;
    let opts = Object.assign(defaults(round0), options);
    const game = {
      N: 120,
      options: opts,
      round: 1,
      state: 'playing',
      winnerId: 0,
      elapsed: 0,
      players: [],
      grid: new Uint8Array(0),
      trailOwner: new Uint8Array(0),
      gridVersion: 0
    };
    let rand = PB.rng(1);
    let events = [];
    let total = 0;

    function cellAtPos(x, y) {
      return PB.util.wrap(Math.floor(x), game.N) + PB.util.wrap(Math.floor(y), game.N) * game.N;
    }

    function inRange(v, lo, hi) { return v >= lo && v <= hi; }

    function tryPlace(w, h, minDist) {
      const N = game.N, m = opts.spawnMargin;
      const spanX = N - 2 * m - w + 1, spanY = N - 2 * m - h + 1;
      if (spanX <= 0 || spanY <= 0) return null;
      for (let attempt = 0; attempt < 400; attempt++) {
        const tx = m + Math.floor(rand() * spanX);
        const ty = m + Math.floor(rand() * spanY);
        let ok = true;
        const y0 = Math.max(0, ty - 2), y1 = Math.min(N - 1, ty + h - 1 + 2);
        const x0 = Math.max(0, tx - 2), x1 = Math.min(N - 1, tx + w - 1 + 2);
        for (let yy = y0; yy <= y1 && ok; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const ci = yy * N + xx;
            if (game.grid[ci] !== 0 || game.trailOwner[ci] !== 0) { ok = false; break; }
          }
        }
        if (!ok) continue;
        if (minDist > 0) {
          const cx = tx + w / 2, cy = ty + h / 2;
          for (const q of game.players) {
            if (!q.alive) continue;
            if (PB.util.wrapDist(cx, cy, q.x, q.y, N) < minDist * N) { ok = false; break; }
          }
        }
        if (ok) return { tx, ty };
      }
      return null;
    }

    function place(p, w, h, minDist) {
      let pos = tryPlace(w, h, minDist);
      if (!pos) pos = tryPlace(w, h, 0);
      if (!pos) return false;
      for (let yy = 0; yy < h; yy++) {
        for (let xx = 0; xx < w; xx++) {
          game.grid[(pos.ty + yy) * game.N + (pos.tx + xx)] = p.id;
        }
      }
      p.x = pos.tx + w / 2;
      p.y = pos.ty + h / 2;
      p.territory = w * h;
      p.alive = true;
      p.trail = [];
      p.trailStartX = 0;
      p.trailStartY = 0;
      p.dirQueue = [];
      p.dir = DIRS[Math.floor(rand() * 4)];
      p.curCell = cellAtPos(p.x, p.y);
      p.respawnTimer = 0;
      return true;
    }

    function die(p, by, cause) {
      if (!p.alive) return;
      for (const ci of p.trail) {
        if (game.trailOwner[ci] === p.id) game.trailOwner[ci] = 0;
      }
      p.trail = [];
      let lost = 0;
      for (let i = 0; i < total; i++) {
        if (game.grid[i] === p.id) { game.grid[i] = 0; lost++; }
      }
      p.territory = 0;
      p.alive = false;
      p.deaths++;
      p.dirQueue = [];
      p.respawnTimer = p.isBot
        ? opts.respawnBotMin + rand() * (opts.respawnBotMax - opts.respawnBotMin)
        : opts.respawnHuman;
      if (by) {
        const k = game.players[by - 1];
        if (k) k.kills++;
      }
      game.gridVersion++;
      events.push({
        type: 'death', playerId: p.id, by: by, cause: cause,
        x: Math.floor(p.x), y: Math.floor(p.y), lost: lost
      });
    }

    function closeTrail(p) {
      const N = game.N;
      let gained = 0;
      for (const ci of p.trail) {
        if (game.grid[ci] !== p.id) { game.grid[ci] = p.id; gained++; }
        game.trailOwner[ci] = 0;
      }
      p.trail = [];
      // komponenty buniek, ktoré nie sú p.id
      const visited = new Uint8Array(total);
      const comps = [];
      const qx = new Int32Array(total);
      for (let start = 0; start < total; start++) {
        if (visited[start] || game.grid[start] === p.id) continue;
        let head = 0, tail = 0, size = 0, minIdx = start;
        qx[tail++] = start;
        visited[start] = 1;
        const cells = [];
        while (head < tail) {
          const c = qx[head++];
          cells.push(c);
          size++;
          if (c < minIdx) minIdx = c;
          const cx = c % N, cy = (c - cx) / N;
          const nb = [
            (cy > 0 ? c - N : c + (N - 1) * N),
            (cy < N - 1 ? c + N : c - (N - 1) * N),
            (cx > 0 ? c - 1 : c + N - 1),
            (cx < N - 1 ? c + 1 : c - (N - 1))
          ];
          for (const n of nb) {
            if (!visited[n] && game.grid[n] !== p.id) { visited[n] = 1; qx[tail++] = n; }
          }
        }
        comps.push({ size, minIdx, cells });
      }
      // najväčší komponent = vonkajšok (pri zhode najmenší minIdx)
      let outside = 0;
      for (let i = 1; i < comps.length; i++) {
        const a = comps[i], b = comps[outside];
        if (a.size > b.size || (a.size === b.size && a.minIdx < b.minIdx)) outside = i;
      }
      for (let i = 0; i < comps.length; i++) {
        if (i === outside) continue;
        for (const c of comps[i].cells) {
          if (game.grid[c] === 0) { game.grid[c] = p.id; gained++; }
        }
      }
      p.territory += gained;
      p.trailStartX = 0;
      p.trailStartY = 0;
      game.gridVersion++;
      events.push({
        type: 'capture', playerId: p.id, gained: gained,
        pct: p.territory / total, x: Math.floor(p.x), y: Math.floor(p.y)
      });
      if (p.territory / total >= opts.targetPct - 1e-9) {
        game.state = 'roundover';
        game.winnerId = p.id;
        events.push({ type: 'roundwin', playerId: p.id, pct: p.territory / total });
      }
    }

    function enterCell(p, newCell) {
      p.curCell = newCell;
      const owner = game.trailOwner[newCell];
      if (owner === p.id) { die(p, 0, 'self'); return; }
      if (owner !== 0) {
        const q = game.players[owner - 1];
        if (q && q.alive) die(q, p.id, 'trail');
        if (!p.alive) return;
      }
      if (game.grid[newCell] === p.id) {
        if (p.trail.length > 0) closeTrail(p);
      } else {
        if (p.trail.length === 0) { p.trailStartX = p.x; p.trailStartY = p.y; }
        p.trail.push(newCell);
        game.trailOwner[newCell] = p.id;
      }
    }

    function step(h) {
      const N = game.N;
      const alive = [];
      for (const p of game.players) if (p.alive) alive.push(p);
      const moves = new Map();
      for (const p of alive) {
        const oldCell = p.curCell;
        if (p.dirQueue.length > 0) p.dir = p.dirQueue.shift();
        const d = PB.util.dirs[p.dir];
        p.x = PB.util.wrap(p.x + d.x * p.speed * h, N);
        p.y = PB.util.wrap(p.y + d.y * p.speed * h, N);
        moves.set(p.id, { old: oldCell, neu: cellAtPos(p.x, p.y) });
      }
      // čelný stret
      for (let i = 0; i < alive.length; i++) {
        for (let j = i + 1; j < alive.length; j++) {
          const a = alive[i], b = alive[j];
          if (!a.alive || !b.alive) continue;
          const ma = moves.get(a.id), mb = moves.get(b.id);
          if ((ma.neu === mb.neu) || (ma.old === mb.neu && mb.old === ma.neu && ma.neu !== mb.neu)) {
            die(a, 0, 'headon');
            die(b, 0, 'headon');
          }
        }
      }
      // vstup do bunky
      for (const p of alive) {
        if (!p.alive) continue;
        if (game.state !== 'playing') break;
        const mv = moves.get(p.id);
        if (mv.neu !== p.curCell) enterCell(p, mv.neu);
      }
      // časovače oživenia
      if (game.state === 'playing') {
        for (const p of game.players) {
          if (p.alive) continue;
          p.respawnTimer -= h;
          if (p.respawnTimer <= 0) {
            const w = p.isBot ? opts.botBlobMin + Math.floor(rand() * (opts.botBlobMax - opts.botBlobMin + 1)) : opts.humanBlob;
            const hh = p.isBot ? opts.botBlobMin + Math.floor(rand() * (opts.botBlobMax - opts.botBlobMin + 1)) : opts.humanBlob;
            const md = p.isBot ? opts.spawnMinDistBot : opts.spawnMinDistHuman;
            if (place(p, w, hh, md)) {
              events.push({ type: 'respawn', playerId: p.id, x: p.x, y: p.y });
            } else {
              p.respawnTimer = 0.2;
            }
          }
        }
      }
    }

    game.reset = function (overrides) {
      overrides = overrides || {};
      if (overrides.round !== undefined && overrides.botCount === undefined &&
          overrides.targetPct === undefined && overrides.botSpeed === undefined) {
        const ro = C.roundOptions(overrides.round);
        opts = Object.assign(opts, ro);
      }
      opts = Object.assign(opts, overrides);
      game.options = opts;
      game.round = opts.round;
      game.N = Math.max(20, Math.floor(opts.size || C.GRID));
      game.N = Math.min(game.N, 512);
      opts.size = game.N;
      opts.botCount = PB.util.clamp(Math.floor(opts.botCount || 0), 0, C.MAX_BOTS);
      total = game.N * game.N;
      game.grid = new Uint8Array(total);
      game.trailOwner = new Uint8Array(total);
      game.state = 'playing';
      game.winnerId = 0;
      game.elapsed = 0;
      game.gridVersion++;
      events = [];
      rand = PB.rng(opts.seed);
      game.players = [];
      const mk = (id, name, color, isBot, speed) => ({
        id, name, color, isBot, speed,
        x: 0, y: 0, dir: 'up', dirQueue: [], alive: false, respawnTimer: 0,
        territory: 0, trail: [], trailStartX: 0, trailStartY: 0, curCell: 0,
        kills: 0, deaths: 0
      });
      const human = mk(1, 'Ty', C.COLORS.HUMAN, false, opts.humanSpeed);
      game.players.push(human);
      place(human, opts.humanBlob, opts.humanBlob, opts.spawnMinDistHuman);
      for (let i = 1; i <= opts.botCount; i++) {
        const bot = mk(1 + i, C.BOT_NAMES[i % C.BOT_NAMES.length], C.COLORS.BOTS[(i - 1) % C.COLORS.BOTS.length], true, opts.botSpeed);
        game.players.push(bot);
        const w = opts.botBlobMin + Math.floor(rand() * (opts.botBlobMax - opts.botBlobMin + 1));
        const h = opts.botBlobMin + Math.floor(rand() * (opts.botBlobMax - opts.botBlobMin + 1));
        place(bot, w, h, opts.spawnMinDistBot);
      }
      return game;
    };

    game.setDirection = function (playerOrId, dir) {
      if (game.state !== 'playing' || !PB.util.isDir(dir)) return;
      let p = null;
      if (typeof playerOrId === 'number') p = game.players[playerOrId - 1];
      else if (playerOrId && typeof playerOrId === 'object') p = playerOrId;
      if (!p || !p.alive) return;
      if (p.dirQueue.length >= 2) return;
      const ref = p.dirQueue.length ? p.dirQueue[p.dirQueue.length - 1] : p.dir;
      const opp = { up: 'down', down: 'up', left: 'right', right: 'left' };
      if (dir === ref || dir === opp[ref]) return;
      p.dirQueue.push(dir);
    };

    game.update = function (dt) {
      if (game.state !== 'playing' || !(dt > 0)) return;
      if (dt > 0.25) dt = 0.25;
      game.elapsed += dt;
      let maxSpeed = 0;
      for (const p of game.players) if (p.alive && p.speed > maxSpeed) maxSpeed = p.speed;
      const n = maxSpeed > 0 ? Math.ceil(maxSpeed * dt / C.MAX_SUBSTEP_MOVE) : 1;
      const h = dt / n;
      for (let s = 0; s < n; s++) {
        if (game.state !== 'playing') break;
        step(h);
      }
    };

    game.drainEvents = function () {
      const out = events;
      events = [];
      return out;
    };

    game.reset(options);
    return game;
  }

  return { createGame };
}

const PB_MOCK_CORE = hasRealCore ? null : createMockCore();
const createGame = hasRealCore ? PB.Core.createGame : PB_MOCK_CORE.createGame;

// ============================================================================
// Pomocníci na simuláciu a metriky
// ============================================================================
function dist2D(ax, ay, bx, by, N) {
  const dx = PB.util.wrapDelta(ax - bx, N);
  const dy = PB.util.wrapDelta(ay - by, N);
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Simuluje hru so statickým človekom.
 * opts: { seconds, gameOptions, onFrame }
 */
function simulate(gameOptions, seconds, hooks) {
  hooks = hooks || {};
  PB.AI.reset();
  const game = createGame(Object.assign({ seed: 12345, size: 120, botCount: 7 }, gameOptions || {}));
  const N = game.N, total = N * N, dt = 1 / 60;
  const frames = Math.round(seconds * 60);
  const m = {
    botCount: game.players.length - 1,
    peakBotPct: 0, peakBotPctAt: 0, peakBotPctTime: null,
    botPctEvery10s: [],
    peakTerritory: new Array(game.players.length).fill(0),
    selfDeaths: 0, selfDeathsFirst10: 0,
    trailDeaths: 0, trailDeathsFirst10: 0,
    headonDeaths: 0,
    humanDeaths: 0,
    killsByBot: 0,
    captures: 0, capturesFirst10: 0,
    maxGained: 0, botMaxGained: 0, captureGainedSum: 0, botCaptureGainedSum: 0, botCaptures: 0,
    trailLenAtCaptureSum: 0,
    moves: [],        // zlyhania pohybu (bot sa za 2 s posunul < 5 buniek)
    minMoveDist: Infinity,
    violations: [],   // AI zavolalo setDirection na človeka / v zlom stave
    roundWinAt: null, winnerId: 0,
    finalBotPct: 0, finalPct: 0,
    timeline: []
  };
  const trailLenBefore = new Map();

  // pohyb: kumulatívna vzdialenosť v 2 s oknách
  let prevX = game.players.map(p => p.x), prevY = game.players.map(p => p.y);
  let winStart = game.players.map(p => ({ alive: p.alive, deaths: p.deaths }));
  let winDist = game.players.map(() => 0);
  let winFrames = 0;

  // sledovanie setDirection
  const realSetDirection = game.setDirection.bind(game);
  game.setDirection = function (playerOrId, dir) {
    let pid = typeof playerOrId === 'number' ? playerOrId : (playerOrId && playerOrId.id);
    if (game.state !== 'playing') m.violations.push('setDirection v stave ' + game.state);
    if (pid === 1) m.violations.push('setDirection na človeka');
    if (!(pid >= 1 && pid <= 1 + (m.botCount || 0))) m.violations.push('setDirection na nehráča ' + pid);
    return realSetDirection(playerOrId, dir);
  };

  const t0 = Date.now();
  for (let f = 0; f < frames; f++) {
    if (game.state !== 'playing') break;
    const t = f / 60;
    // dĺžka stopy pred updatom (na metriku)
    for (const p of game.players) if (p.isBot) trailLenBefore.set(p.id, p.trail.length);

    PB.AI.update(game, dt);
    if (hooks.beforeUpdate) hooks.beforeUpdate(game, f);
    game.update(dt);

    // pohybové okná
    for (let i = 0; i < game.players.length; i++) {
      const p = game.players[i];
      const d = dist2D(p.x, p.y, prevX[i], prevY[i], N);
      if (p.alive && winStart[i].alive && p.deaths === winStart[i].deaths) winDist[i] += d;
      prevX[i] = p.x; prevY[i] = p.y;
    }
    winFrames++;
    if (winFrames >= 120) {
      for (let i = 1; i < game.players.length; i++) {
        const p = game.players[i];
        if (winStart[i].alive && p.alive && p.deaths === winStart[i].deaths) {
          const d = winDist[i];
          if (d < m.minMoveDist) m.minMoveDist = d;
          if (d < 5) m.moves.push({ id: p.id, t: t + 2, dist: d });
        }
      }
      winStart = game.players.map(p => ({ alive: p.alive, deaths: p.deaths }));
      winDist = game.players.map(() => 0);
      winFrames = 0;
    }

    const evs = game.drainEvents();
    for (const ev of evs) {
      if (ev.type === 'death') {
        if (ev.playerId === 1) {
          m.humanDeaths++;
        } else {
          if (ev.cause === 'self') {
            m.selfDeaths++;
            if (t < 10) m.selfDeathsFirst10++;
          } else if (ev.cause === 'trail') {
            m.trailDeaths++;
            if (t < 10) m.trailDeathsFirst10++;
            m.killsByBot++;
          } else if (ev.cause === 'headon') {
            m.headonDeaths++;
          }
        }
      } else if (ev.type === 'capture') {
        if (ev.playerId !== 1) {
          m.botCaptures++;
          m.captures++;
          if (t < 10) m.capturesFirst10++;
          if (ev.gained > m.maxGained) m.maxGained = ev.gained;
          if (ev.gained > m.botMaxGained) m.botMaxGained = ev.gained;
          m.captureGainedSum += ev.gained;
          m.botCaptureGainedSum += ev.gained;
          const tl = trailLenBefore.get(ev.playerId) || 0;
          m.trailLenAtCaptureSum += tl;
        } else {
          m.captures++;
        }
      } else if (ev.type === 'roundwin') {
        m.roundWinAt = t;
        m.winnerId = ev.playerId;
      }
    }

    // metriky územia
    let botCells = 0, humanCells = 0;
    for (let i = 0; i < game.players.length; i++) {
      const p = game.players[i];
      if (p.territory > m.peakTerritory[i]) m.peakTerritory[i] = p.territory;
      if (p.id === 1) humanCells += p.territory; else botCells += p.territory;
    }
    const botPct = botCells / total;
    if (botPct > m.peakBotPct) { m.peakBotPct = botPct; m.peakBotPctAt = t; }
    if (f % 600 === 0) {
      m.botPctEvery10s.push({ t, bots: botPct, human: humanCells / total, selfDeaths: m.selfDeaths, trailDeaths: m.trailDeaths });
    }
    if (hooks.onFrame) hooks.onFrame(game, f, m);
    if (game.state !== 'playing') break;
  }
  m.ms = Date.now() - t0;
  m.finalElapsed = game.elapsed;
  let botCells = 0;
  for (const p of game.players) if (p.id !== 1) botCells += p.territory;
  m.finalBotPct = botCells / total;
  m.playersAtEnd = game.players.map(p => ({ id: p.id, territory: p.territory, alive: p.alive, deaths: p.deaths, kills: p.kills }));
  m.endState = game.state;
  return m;
}

function formatReport(m) {
  const bots60 = m.peakTerritory.slice(1).filter(v => v >= 60).length;
  return {
    ms: m.ms,
    peakBotPct: +(m.peakBotPct * 100).toFixed(1),
    finalBotPct: +(m.finalBotPct * 100).toFixed(1),
    botsReached60: bots60,
    botsPeak: m.peakTerritory.slice(1),
    selfDeaths: m.selfDeaths,
    selfDeathsFirst10: m.selfDeathsFirst10,
    trailDeaths: m.trailDeaths,
    headonDeaths: m.headonDeaths,
    humanDeaths: m.humanDeaths,
    botCaptures: m.botCaptures,
    maxGained: m.maxGained,
    botMaxGained: m.botMaxGained,
    avgGained: m.botCaptures ? +(m.botCaptureGainedSum / m.botCaptures).toFixed(1) : 0,
    avgTrailAtCapture: m.botCaptures ? +(m.trailLenAtCaptureSum / m.botCaptures).toFixed(1) : 0,
    moveViolations: m.moves.length,
    minMoveDist: +m.minMoveDist.toFixed(2),
    violations: m.violations.length,
    roundWinAt: m.roundWinAt,
    winnerId: m.winnerId,
    timeline: m.botPctEvery10s
  };
}

// ============================================================================
// Testy
// ============================================================================
const R1 = { seed: 12345, size: 120, botCount: 7, round: 1 };

let round1Cache = null;
function runRound1() {
  if (!round1Cache) round1Cache = simulate(R1, 60);
  return round1Cache;
}

test('round 1 / 60 s: bez výnimiek, rýchlosť < 2 s, žiadne porušenie setDirection', () => {
  const m = runRound1();
  assert.equal(m.violations.length, 0, 'AI nesmie volať setDirection na človeka ani mimo hry');
  assert.ok(m.ms < 2000, `simulácia trvala ${m.ms} ms (limit 2000 ms)`);
});

test('round 1 / 60 s: boti zaberajú územie (≥ 10 % mapy aspoň raz, ≥ 5 z 8 hráčov ≥ 60 buniek)', () => {
  const m = runRound1();
  const bots60 = m.peakTerritory.slice(1).filter(v => v >= 60).length;
  if (process.env.AI_VERBOSE) console.info('R1 report:', JSON.stringify(formatReport(m), null, 1));
  assert.ok(m.peakBotPct >= 0.10, `max podiel botov na mape bol ${(m.peakBotPct * 100).toFixed(1)} % (< 10 %)`);
  assert.ok(bots60 >= 5, `počet hráčov (botov) s ≥ 60 bunkami kedykoľvek bol ${bots60} z 8 (treba ≥ 5)`);
});

test('round 1 / 60 s: boti nie sú samovražední (self-death < 12, za prvých 10 s < 2)', () => {
  const m = runRound1();
  assert.ok(m.selfDeaths < 12, `self-death eventov botov za 60 s: ${m.selfDeaths} (limit < 12)`);
  assert.ok(m.selfDeathsFirst10 < 2, `self-death eventov botov za prvých 10 s: ${m.selfDeathsFirst10} (limit < 2)`);
});

test('round 1 / 60 s: každý živý bot sa za 2 s posunie aspoň o 5 buniek (nikto nestojí)', () => {
  const m = runRound1();
  if (m.moves.length) {
    console.info('pohybové prehrešky:', JSON.stringify(m.moves.slice(0, 5)));
  }
  assert.equal(m.moves.length, 0, 'niektorý živý bot sa za 2 s posunul menej ako 5 buniek');
  assert.ok(m.minMoveDist >= 5, `najmenšia 2 s vzdialenosť bola ${m.minMoveDist.toFixed(2)}`);
});

test('round 1 / 60 s: boti vracajú územie (capture s gained ≥ 20 aspoň raz)', () => {
  const m = runRound1();
  assert.ok(m.botMaxGained >= 20, `najväčší gained bota bol ${m.botMaxGained} (treba ≥ 20)`);
});

test('round 1: boti nevyhrajú príliš skoro so statickým človekom (žiadny roundwin do 90 s, ale sú aktívni)', () => {
  const m = simulate(R1, 90);
  if (process.env.AI_VERBOSE) console.info('R1 90s report:', JSON.stringify(formatReport(m)));
  assert.equal(m.roundWinAt, null, `kolo sa skončilo v čase ${m.roundWinAt} s (víťaz id ${m.winnerId})`);
  assert.ok(m.peakBotPct >= 0.10, `boti boli počas 90 s viditeľne aktívni (${(m.peakBotPct * 100).toFixed(1)} %)`);
});

test('round 1 dlhodobo (240 s): boti zostávajú aktívni a nevybuchne hra (informatívne kedy 70 %)', () => {
  const m = simulate(R1, 240);
  const r = formatReport(m);
  if (process.env.AI_VERBOSE) console.info('R1 240s report:', JSON.stringify(r));
  assert.equal(m.violations.length, 0);
  assert.ok(m.peakBotPct >= 0.35, `vrchol územia botov za 240 s bol ${(m.peakBotPct * 100).toFixed(1)} % (očakávame ≥ 35 %)`);
  if (m.roundWinAt !== null) assert.ok(m.roundWinAt >= 90, `ak boti vyhrajú, až po 90 s (bolo ${m.roundWinAt} s)`);
});

test('round 2 vs round 1: agresivita / DPS rastie (dlhšie slučky, väčší zisk, viac killov cez stopu)', () => {
  // 4 pevné seedy (deterministické) → agregát je odolný voči drobným zmenám v core.
  // (Od kola 3 je aktívny closer režim, preto sa agresivita starších kôl meria na kole 2.)
  const seeds = [12345, 7919, 15838, 23757];
  const agg = (round) => {
    const a = { caps: 0, gain: 0, trail: 0, kills: 0, elapsed: 0, self: 0, peak: 0, violations: 0 };
    for (const seed of seeds) {
      // round 2 má predvolene 8 botov (roundOptions(2)); simulate() inak dáva default botCount 7
      const m = simulate({ seed, size: 120, round, botCount: round === 1 ? 7 : 7 + (round - 1) }, 60);
      a.caps += m.botCaptures;
      a.gain += m.botCaptureGainedSum;
      a.trail += m.trailLenAtCaptureSum;
      a.kills += m.killsByBot;
      a.elapsed += m.finalElapsed;
      a.self += m.selfDeaths;
      a.peak = Math.max(a.peak, m.peakBotPct);
      a.violations += m.violations.length;
    }
    a.avgTrail = a.trail / Math.max(1, a.caps);
    a.avgGain = a.gain / Math.max(1, a.caps);
    a.dps = a.kills / Math.max(1, a.elapsed);
    return a;
  };
  const r1 = agg(1);
  const r2 = agg(2);
  if (process.env.AI_VERBOSE) {
    console.info('R1 vs R2 (4 seedy):', JSON.stringify({
      avgTrail1: +r1.avgTrail.toFixed(1), avgTrail2: +r2.avgTrail.toFixed(1),
      avgGain1: +r1.avgGain.toFixed(1), avgGain2: +r2.avgGain.toFixed(1),
      kills1: r1.kills, kills2: r2.kills,
      dps1: +r1.dps.toFixed(3), dps2: +r2.dps.toFixed(3),
      peak1: +r1.peak.toFixed(2), peak2: +r2.peak.toFixed(2),
      self1: r1.self, self2: r2.self
    }));
  }
  assert.equal(r2.violations, 0);
  assert.equal(r1.violations, 0);
  assert.ok(r2.avgTrail > r1.avgTrail * 1.1,
    `priemerná dĺžka stopy pri capture: round 2 ${r2.avgTrail.toFixed(1)} vs round 1 ${r1.avgTrail.toFixed(1)} (treba > 1,1×)`);
  assert.ok(r2.avgGain > r1.avgGain * 1.15,
    `priemerný gained: round 2 ${r2.avgGain.toFixed(1)} vs round 1 ${r1.avgGain.toFixed(1)} (treba > 1,15×)`);
  assert.ok(r2.kills > r1.kills && r2.dps > r1.dps,
    `DPS (zabitia cez stopu/s): round 2 ${r2.dps.toFixed(3)} (${r2.kills} killov) vs round 1 ${r1.dps.toFixed(3)} (${r1.kills} killov)`);
  assert.ok(r2.peak >= 0.10, `round 2: boti mali aspoň 10 % mapy (${(r2.peak * 100).toFixed(1)} %)`);
  assert.equal(r2.self, 0, `round 2: self-deathy botov ${r2.self} (očakávame 0)`);
});

test('round 4 (closer): líder-bot vyhrá aspoň 2 z 3 pevných seedov do 240 s (roundwin bota)', { skip: !hasRealCore }, () => {
  const seeds = [1, 2, 3];
  const res = seeds.map((seed) => {
    // round 4: 9 botov, botSpeed 8.66, targetPct 0.76 (roundOptions(4))
    const m = simulate({ seed, size: 120, round: 4, botCount: 9 }, 240);
    return {
      seed,
      winAt: m.roundWinAt === null ? null : +m.roundWinAt.toFixed(1),
      winner: m.winnerId,
      self: m.selfDeaths,
      peakBotPct: +(m.peakBotPct * 100).toFixed(1),
      ms: m.ms,
      violations: m.violations.length
    };
  });
  if (process.env.AI_VERBOSE) console.info('Closer round 4 (seedy 1,2,3):', JSON.stringify(res));
  const wins = res.filter((r) => r.winAt !== null);
  assert.ok(wins.length >= 2,
    `round 4: bot vyhral len v ${wins.length}/3 seedoch (treba ≥ 2): ${JSON.stringify(res)}`);
  for (const r of res) {
    assert.equal(r.violations, 0);
    assert.equal(r.self, 0, `seed ${r.seed}: self-deathy botov v round 4 = ${r.self} (očakávame 0)`);
    if (r.winAt !== null) {
      assert.ok(r.winAt <= 240, `seed ${r.seed}: výhra až v ${r.winAt} s (> 240 s)`);
      assert.ok(r.winner >= 2, `seed ${r.seed}: víťazom musí byť bot (id ${r.winner})`);
    }
  }
});

test('PB.AI.reset(): zabudne pamäť aj RNG – čerstvá simulácia je rovnaká', () => {
  PB.AI.reset();
  const g1 = createGame(Object.assign({}, R1));
  for (let f = 0; f < 180; f++) { PB.AI.update(g1, 1 / 60); g1.update(1 / 60); }
  const snap1 = g1.players.map(p => [p.x, p.y, p.territory, p.deaths, p.alive]);
  // reset uprostred hry: boti v strede stopy musia dostať nový plán, nič nespadne
  PB.AI.reset();
  for (let f = 0; f < 120; f++) {
    PB.AI.update(g1, 1 / 60);
    g1.update(1 / 60);
    g1.drainEvents();
  }
  assert.equal(g1.players[0].id, 1);
  // čerstvá simulácia po reseti dá rovnaký výsledok ako prvá (RNG sa re-seedol)
  PB.AI.reset();
  const g2 = createGame(Object.assign({}, R1));
  for (let f = 0; f < 180; f++) { PB.AI.update(g2, 1 / 60); g2.update(1 / 60); }
  const snap2 = g2.players.map(p => [p.x, p.y, p.territory, p.deaths, p.alive]);
  assert.deepEqual(snap2, snap1, 'po PB.AI.reset() musí čerstvá hra dopadnúť rovnako');
  assert.ok(g1.elapsed > 4.5, 'hra po resete AI beží ďalej');
});

test('game.reset({round}) + PB.AI.reset(): AI sa prispôsobí novému kolu (noví hráči, žiadne staré plány)', () => {
  PB.AI.reset();
  const g = createGame({ seed: 12345, size: 120, round: 1 });
  for (let f = 0; f < 360; f++) { PB.AI.update(g, 1 / 60); g.update(1 / 60); g.drainEvents(); }
  const bots1 = g.players.length - 1;
  g.reset({ round: 4, seed: 777 });
  PB.AI.reset();
  for (let f = 0; f < 360; f++) {
    PB.AI.update(g, 1 / 60);
    g.update(1 / 60);
    g.drainEvents();
  }
  let botCells = 0;
  for (const p of g.players) if (p.isBot) botCells += p.territory;
  assert.equal(g.round, 4);
  assert.equal(g.players.length - 1, g.options.botCount);
  assert.equal(g.options.botCount, Math.min(PB.CONFIG.BOT_COUNT + 3, PB.CONFIG.MAX_BOTS), 'round 4 má viac botov');
  assert.ok(bots1 >= 7);
  assert.ok(botCells > 0, 'po resete kola boti opäť zaberajú územie');
  assert.ok(g.elapsed >= 5.9 && g.elapsed <= 6.1, `elapsed=${g.elapsed}`);
});

test('PB.AI.think(game, player): ručné rozhodnutie pre jedného bota a mimo hry nič nerobí', () => {
  PB.AI.reset();
  const g = createGame(Object.assign({}, R1));
  const bot = g.players[1];
  // mimo stavu 'playing' sa nesmie nič diať
  g.state = 'roundover';
  const before = bot.dirQueue.length;
  PB.AI.think(g, bot);
  assert.equal(bot.dirQueue.length, before);
  g.state = 'playing';
  // požiadaj bota o rozhodnutie a hneď ho pohni
  PB.AI.think(g, bot);
  const x0 = bot.x, y0 = bot.y;
  g.update(1 / 60);
  g.drainEvents();
  assert.ok(Math.abs(PB.util.wrapDelta(bot.x - x0, g.N)) + Math.abs(PB.util.wrapDelta(bot.y - y0, g.N)) > 0, 'bot sa musí pohnúť');
  // AI.update v stave roundover je no-op
  g.state = 'roundover';
  const dirsBefore = g.players.map(p => [p.dir, p.dirQueue.length]);
  PB.AI.update(g, 1 / 60);
  assert.deepEqual(g.players.map(p => [p.dir, p.dirQueue.length]), dirsBefore);
  // človek sa AI neriadi
  const human = g.players[0];
  const hx = human.x, hy = human.y;
  g.state = 'playing';
  PB.AI.update(g, 1 / 60);
  assert.equal(human.dirQueue.length, 0, 'AI nesmie radiť človeka');
});
