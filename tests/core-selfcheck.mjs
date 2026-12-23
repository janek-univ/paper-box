/*
 * Paper Box – vlastné smoketesty modulu src/core.js (CORE agent).
 * Spustenie:  node tests/core-selfcheck.mjs   (z priečinka paper-box)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../src/config.js';
import '../src/core.js';

const PB = globalThis.PB;
const C = PB.CONFIG;
const DT = 1 / 60;
const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------- mini runner ----------
let passed = 0;
let failed = 0;
const failures = [];
function test(name, fn) {
  try {
    const info = fn();
    passed++;
    console.log('  ok  ' + name + (info ? '  (' + info + ')' : ''));
  } catch (err) {
    failed++;
    failures.push({ name, err });
    const msg = String((err && err.stack) || err).split('\n').slice(0, 8).join('\n        ');
    console.log('FAIL  ' + name + '\n        ' + msg);
  }
}

// ---------- pomocníci ----------
const VEC = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const RIGHT_OF = { up: 'right', right: 'down', down: 'left', left: 'up' };

function mod(n, m) { return ((n % m) + m) % m; }
function idx(N, x, y) { return mod(y, N) * N + mod(x, N); }
function cellOf(N, p) { return idx(N, Math.floor(p.x), Math.floor(p.y)); }
function countGrid(game, id) {
  let c = 0;
  for (let i = 0; i < game.grid.length; i++) if (game.grid[i] === id) c++;
  return c;
}
function countTrail(game, id) {
  let c = 0;
  for (let i = 0; i < game.trailOwner.length; i++) if (game.trailOwner[i] === id) c++;
  return c;
}
function nonzeroGrid(game) {
  let c = 0;
  for (let i = 0; i < game.grid.length; i++) if (game.grid[i] !== 0) c++;
  return c;
}
function eventsOf(events, type) { return events.filter((e) => e.type === type); }
function close(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }
function allFiniteNumbers(obj, keys) {
  for (const k of keys) assert.ok(Number.isFinite(obj[k]), 'finite ' + k + ' = ' + obj[k]);
}
function drain(game) { return game.drainEvents(); }

function clearBoard(game) {
  game.grid.fill(0);
  game.trailOwner.fill(0);
  for (const p of game.players) {
    p.alive = false;
    p.respawnTimer = 0;
    p.territory = 0;
    p.trail.length = 0;
    p.dirQueue.length = 0;
    p.kills = 0;
    p.deaths = 0;
    p.trailStartX = 0;
    p.trailStartY = 0;
  }
  game.state = 'playing';
  game.winnerId = 0;
  game.elapsed = 0;
  game.drainEvents();
}

// umiestni hráča (blob size × size) s ľavým horným rohom (cx, cy)
function placeAt(game, p, cx, cy, dir = 'right', size = 1) {
  const N = game.N;
  const tx = mod(cx, N);
  const ty = mod(cy, N);
  for (let yy = 0; yy < size; yy++) {
    for (let xx = 0; xx < size; xx++) game.grid[idx(N, tx + xx, ty + yy)] = p.id;
  }
  p.territory = size * size;
  p.x = tx + size / 2;
  p.y = ty + size / 2;
  p.curCell = cellOf(N, p);
  p.alive = true;
  p.respawnTimer = 0;
  p.dir = dir;
  p.dirQueue.length = 0;
  p.trail.length = 0;
  p.trailStartX = p.x;
  p.trailStartY = p.y;
}

// prefarbí bunku a udrží territory (ownerId 0 = neutrál)
function paintCell(game, ownerId, x, y) {
  const N = game.N;
  const c = idx(N, x, y);
  const prev = game.grid[c];
  if (prev === ownerId) return;
  if (prev !== 0) game.players[prev - 1].territory--;
  game.grid[c] = ownerId;
  if (ownerId !== 0) game.players[ownerId - 1].territory++;
}

function runUntilCell(game, p, targetCell, maxFrames = 4000) {
  for (let f = 0; f < maxFrames; f++) {
    if (p.curCell === targetCell && p.alive) return f;
    if (!p.alive) return -1;
    if (game.state !== 'playing') return -1;
    game.update(DT);
  }
  throw new Error('runUntilCell: timeout');
}

// prejde 4 úseky po 3 bunky (obdĺžnik 4×4), vždy po dosiahnutí rohu sa otočí doprava
// (posledný úsek vchádza na vlastnú štartovaciu bunku a uzatvára stopu)
function driveBox(game, p, onLeg) {
  const N = game.N;
  const sx = Math.floor(p.x);
  const sy = Math.floor(p.y);
  let cx = sx, cy = sy, dir = p.dir;
  for (let leg = 0; leg < 4; leg++) {
    const v = VEC[dir];
    cx = mod(cx + v[0] * 3, N);
    cy = mod(cy + v[1] * 3, N);
    const res = runUntilCell(game, p, idx(N, cx, cy));
    if (onLeg) onLeg(leg, res);
    if (res < 0) return -1;
    if (leg < 3) {
      const next = RIGHT_OF[dir];
      game.setDirection(p, next);
      dir = next;
    }
  }
  return 0;
}

// kontrola konzistencie celého stavu hry
function checkInvariants(game) {
  const N = game.N, total = N * N, players = game.players;
  assert.equal(game.grid.length, total, 'grid length');
  assert.equal(game.trailOwner.length, total, 'trailOwner length');
  assert.ok(game.state === 'playing' || game.state === 'roundover', 'state valid');
  assert.ok(Number.isInteger(game.gridVersion), 'gridVersion int');
  assert.ok(Number.isFinite(game.elapsed) && game.elapsed >= 0, 'elapsed finite');
  assert.equal(players.length, (game.options.botCount | 0) + 1, 'players count');
  const ownerCounts = new Array(players.length + 1).fill(0);
  const trailCounts = new Array(players.length + 1).fill(0);
  let nonzero = 0;
  for (let i = 0; i < total; i++) {
    const gv = game.grid[i];
    assert.ok(Number.isInteger(gv) && gv >= 0 && gv <= players.length, 'grid value range @' + i + ': ' + gv);
    if (gv !== 0) { nonzero++; ownerCounts[gv]++; }
    const tv = game.trailOwner[i];
    assert.ok(Number.isInteger(tv) && tv >= 0 && tv <= players.length, 'trailOwner value range @' + i + ': ' + tv);
    if (tv !== 0) trailCounts[tv]++;
  }
  let sumTerr = 0;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    assert.equal(p.id, i + 1, 'player id');
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'position finite');
    assert.ok(p.x >= 0 && p.x <= N && p.y >= 0 && p.y <= N, 'position range');
    assert.ok(Number.isInteger(p.territory) && p.territory >= 0, 'territory int');
    assert.equal(p.territory, ownerCounts[p.id], 'territory === count(grid === id) for player ' + p.id);
    sumTerr += p.territory;
    assert.ok(Number.isFinite(p.respawnTimer) && p.respawnTimer >= 0, 'respawnTimer finite');
    assert.ok(Number.isInteger(p.kills) && p.kills >= 0, 'kills');
    assert.ok(Number.isInteger(p.deaths) && p.deaths >= 0, 'deaths');
    assert.ok(PB.util.isDir(p.dir), 'dir valid');
    assert.ok(Array.isArray(p.dirQueue) && p.dirQueue.length <= 2, 'dirQueue max 2');
    for (const d of p.dirQueue) assert.ok(PB.util.isDir(d), 'dirQueue entry valid');
    assert.ok(Array.isArray(p.trail), 'trail is array');
    assert.ok(Number.isFinite(p.trailStartX) && Number.isFinite(p.trailStartY), 'trailStart finite');
    const seen = new Set();
    for (const c of p.trail) {
      assert.ok(Number.isInteger(c) && c >= 0 && c < total, 'trail index valid');
      assert.equal(game.trailOwner[c], p.id, 'trailOwner consistent with trail (player ' + p.id + ')');
      assert.ok(!seen.has(c), 'trail has no duplicate cells');
      seen.add(c);
    }
    assert.equal(trailCounts[p.id], p.trail.length, 'trailOwner count matches trail length (player ' + p.id + ')');
    if (p.alive) {
      assert.equal(p.respawnTimer, 0, 'alive has respawnTimer 0');
      assert.equal(p.curCell, cellOf(N, p), 'curCell === cell under player');
      if (p.trail.length > 0) {
        assert.notEqual(game.grid[p.curCell], p.id, 'player with trail stands outside own territory');
        assert.equal(p.trail[p.trail.length - 1], p.curCell, 'trail ends at curCell');
      } else {
        assert.equal(game.grid[p.curCell], p.id, 'player without trail stands on own territory');
      }
    } else {
      assert.equal(p.territory, 0, 'dead player territory 0');
      assert.equal(p.trail.length, 0, 'dead player trail empty');
    }
  }
  assert.equal(sumTerr, nonzero, 'sum(territory) === nonzero grid cells');
  let toTotal = 0;
  for (let i = 0; i < total; i++) if (game.trailOwner[i] !== 0) toTotal++;
  assert.equal(toTotal, trailCounts.reduce((a, b) => a + b, 0), 'trailOwner total');
  for (let i = 0; i < players.length; i++) {
    if (players[i].trail.length > 0) {
      let sum = 0;
      for (let q = 0; q < total; q++) if (game.trailOwner[q] === players[i].id) sum++;
      assert.equal(sum, players[i].trail.length);
    }
  }
  return { nonzero, sumTerr };
}

// ============================================================================
// 1. STATICKÉ KONTROLY
// ============================================================================
test('core.js: zdroják dodržiava pravidlá (žiadne Math.random, console.log, ?., ??, spread)', () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'src', 'core.js'), 'utf8');
  assert.ok(src.includes("'use strict'"), 'strict mode');
  assert.ok(!/Math\.random/.test(src), 'no Math.random');
  assert.ok(!/console\.log/.test(src), 'no console.log');
  assert.ok(!/\?\./.test(src), 'no optional chaining');
  assert.ok(!/\?\?/.test(src), 'no nullish coalescing');
  assert.ok(!/\.\.\.[A-Za-z_$]/.test(src), 'no spread syntax');
  assert.ok(!/\bimport\b/.test(src) && !/\bexport\b/.test(src), 'no import/export');
  assert.ok(!/\bdocument\b/.test(src), 'no DOM document');
  assert.ok(!/window\./.test(src), 'no window.* usage (iba root wrapper)');
  // root wrapper je jediný výskyt 'window'
  assert.equal((src.match(/\bwindow\b/g) || []).length, 2, 'window iba v root wrappery');
  assert.ok(typeof PB.Core.createGame === 'function', 'PB.Core.createGame exists');
});

// ============================================================================
// 2. createGame / defaulty / malý setup / štartovacie blob podmienky
// ============================================================================
test('createGame(): defaulty z CONFIG + roundOptions(1)', () => {
  const g = PB.Core.createGame();
  assert.equal(g.N, 120);
  assert.equal(g.round, 1);
  assert.equal(g.state, 'playing');
  assert.equal(g.winnerId, 0);
  assert.equal(g.elapsed, 0);
  assert.ok(g.grid instanceof Uint8Array);
  assert.ok(g.trailOwner instanceof Uint8Array);
  assert.equal(g.grid.length, 14400);
  assert.equal(g.trailOwner.length, 14400);
  assert.equal(g.gridVersion, 1);
  assert.deepEqual(g.drainEvents(), []);
  const o = g.options;
  assert.equal(o.seed, 12345);
  assert.equal(o.round, 1);
  assert.equal(o.size, 120);
  assert.equal(o.botCount, 7);
  assert.equal(o.targetPct, 0.7);
  assert.equal(o.botSpeed, 8.0);
  assert.equal(o.humanSpeed, 9.2);
  assert.equal(o.humanBlob, 5);
  assert.equal(o.botBlobMin, 4);
  assert.equal(o.botBlobMax, 6);
  assert.equal(o.respawnHuman, 1.5);
  assert.equal(o.respawnBotMin, 2.2);
  assert.equal(o.respawnBotMax, 5.0);
  assert.equal(o.spawnMinDistHuman, 0.24);
  assert.equal(o.spawnMinDistBot, 0.14);
  assert.equal(o.spawnMargin, 3);
  assert.equal(g.players.length, 8);
  const h = g.players[0];
  assert.equal(h.id, 1);
  assert.equal(h.name, 'Ty');
  assert.equal(h.color, C.COLORS.HUMAN);
  assert.equal(h.isBot, false);
  assert.equal(h.speed, 9.2);
  for (let i = 1; i < 8; i++) {
    const b = g.players[i];
    assert.equal(b.id, i + 1);
    assert.equal(b.name, C.BOT_NAMES[i - 1]);
    assert.equal(b.color, C.COLORS.BOTS[i - 1]);
    assert.equal(b.isBot, true);
    assert.equal(b.speed, 8.0);
  }
  assert.ok(g.players.every((p) => p.alive), 'všetci hráči sa zmestili (default seed)');
  checkInvariants(g);
});

test('createGame({size:40, botCount:2, targetPct:0.4}): hráči, farby, blob podmienky', () => {
  const g = PB.Core.createGame({ size: 40, botCount: 2, targetPct: 0.4 });
  assert.equal(g.N, 40);
  assert.equal(g.options.size, 40);
  assert.equal(g.options.botCount, 2);
  assert.equal(g.options.targetPct, 0.4);
  assert.equal(g.options.seed, 12345);
  assert.equal(g.players.length, 3);
  assert.deepEqual(g.players.map((p) => p.id), [1, 2, 3]);
  assert.deepEqual(g.players.map((p) => p.isBot), [false, true, true]);
  assert.equal(g.players[0].name, 'Ty');
  assert.equal(g.players[1].name, C.BOT_NAMES[0]);
  assert.equal(g.players[2].name, C.BOT_NAMES[1]);
  assert.equal(g.players[0].color, C.COLORS.HUMAN);
  assert.equal(g.players[1].color, C.COLORS.BOTS[0]);
  assert.equal(g.players[2].color, C.COLORS.BOTS[1]);
  const N = g.N;
  // žiadne stopy na začiatku
  assert.ok(g.trailOwner.every((v) => v === 0), 'trailOwner všade 0');
  const bboxes = {};
  for (const p of g.players) {
    assert.equal(p.alive, true);
    assert.equal(p.respawnTimer, 0);
    assert.deepEqual(p.trail, []);
    assert.deepEqual(p.dirQueue, []);
    assert.equal(p.kills, 0);
    assert.equal(p.deaths, 0);
    assert.ok(PB.util.isDir(p.dir));
    assert.equal(p.curCell, cellOf(N, p));
    assert.ok(Number.isFinite(p.trailStartX) && Number.isFinite(p.trailStartY));
    // bounding box buniek hráča
    let minX = N, maxX = -1, minY = N, maxY = -1, cnt = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        if (g.grid[y * N + x] === p.id) {
          cnt++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const w = maxX - minX + 1, h = maxY - minY + 1;
    assert.equal(w, h, 'blob je štvorec');
    assert.equal(w * h, cnt, 'blob je plný štvorec bez dier');
    assert.equal(cnt, p.territory, 'territory === count');
    assert.equal(p.x, minX + w / 2, 'x = tx + w/2');
    assert.equal(p.y, minY + h / 2, 'y = ty + h/2');
    assert.ok(minX >= 3 && minX + w <= N - 3, 'margin x');
    assert.ok(minY >= 3 && minY + h <= N - 3, 'margin y');
    if (p.isBot) assert.ok(w >= 4 && w <= 6, 'bot blob 4..6');
    else assert.equal(w, 5, 'human blob 5');
    bboxes[p.id] = { tx: minX, ty: minY, w, h };
    // okolie blobu do vzdialenosti 2 v rámci mapy musí byť neutrálne
    const x0 = Math.max(0, minX - 2), x1 = Math.min(N - 1, minX + w - 1 + 2);
    const y0 = Math.max(0, minY - 2), y1 = Math.min(N - 1, minY + h - 1 + 2);
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const v = g.grid[yy * N + xx];
        assert.ok(v === 0 || v === p.id, 'v okolí blobu iba neutrál alebo vlastné bunky');
      }
    }
  }
  // okolia blobov (štvorec + 2) sa nesmú prekrývať
  const cover = new Uint8Array(N * N);
  for (const p of g.players) {
    const b = bboxes[p.id];
    const x0 = Math.max(0, b.tx - 2), x1 = Math.min(N - 1, b.tx + b.w - 1 + 2);
    const y0 = Math.max(0, b.ty - 2), y1 = Math.min(N - 1, b.ty + b.h - 1 + 2);
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        const c = yy * N + xx;
        assert.equal(cover[c], 0, 'okolia blobov sa neprekrývajú');
        cover[c] = p.id;
      }
    }
  }
  // torusová vzdialenosť botov od ostatných živých hráčov ≥ spawnMinDistBot * N
  for (let i = 1; i < g.players.length; i++) {
    for (let j = 0; j < g.players.length; j++) {
      if (i === j) continue;
      const d = PB.util.wrapDist(g.players[i].x, g.players[i].y, g.players[j].x, g.players[j].y, N);
      assert.ok(d >= g.options.spawnMinDistBot * N - 1e-9, 'minDist bot ' + d);
    }
  }
  checkInvariants(g);
});

test('štartovacie blob veľkosti botov sú náhodné 4..6, človek vždy 5', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 30; seed++) {
    const g = PB.Core.createGame({ size: 48, botCount: 2, seed });
    const human = g.players[0];
    assert.equal(human.territory, 25, 'human blob 5x5');
    for (let i = 1; i < g.players.length; i++) {
      const p = g.players[i];
      if (!p.alive) continue;
      const s = Math.sqrt(p.territory);
      assert.ok(Number.isInteger(s) && s >= 4 && s <= 6, 'bot blob size ' + s);
      seen.add(s);
    }
  }
  assert.deepEqual(Array.from(seen).sort(), [4, 5, 6]);
});

test('createGame(): botCount 0 a orezy size/botCount', () => {
  const g0 = PB.Core.createGame({ size: 40, botCount: 0 });
  assert.equal(g0.players.length, 1);
  assert.equal(g0.options.botCount, 0);
  assert.equal(g0.players[0].alive, true);
  assert.equal(g0.players[0].territory, 25);
  assert.equal(PB.Core.createGame({ size: 5 }).N, 20);
  assert.equal(PB.Core.createGame({ size: 19 }).N, 20);
  assert.equal(PB.Core.createGame({ size: 19.99 }).N, 20);
  assert.equal(PB.Core.createGame({ size: 20 }).N, 20);
  assert.equal(PB.Core.createGame({ size: 40.9 }).N, 40);
  assert.equal(PB.Core.createGame({ size: -100 }).N, 20);
  assert.equal(PB.Core.createGame({ botCount: 50 }).players.length, 10);
  assert.equal(PB.Core.createGame({ botCount: 50 }).options.botCount, 9);
  assert.equal(PB.Core.createGame({ botCount: -5 }).players.length, 1);
  // malá mapa + veľa botov: buď sa zmestia, alebo sú korektne mŕtvi s respawnTimer 0
  const gSmall = PB.Core.createGame({ size: 20, botCount: 9 });
  assert.equal(gSmall.players.length, 10);
  assert.equal(gSmall.grid.length, 400);
  checkInvariants(gSmall);
});

// ============================================================================
// 3. reset / determinizmus / roundOptions
// ============================================================================
function snapshot(game) {
  return {
    grid: Array.from(game.grid),
    trail: Array.from(game.trailOwner),
    players: game.players.map((p) => ({
      id: p.id, x: p.x, y: p.y, dir: p.dir, alive: p.alive, territory: p.territory,
      trailStartX: p.trailStartX, trailStartY: p.trailStartY, curCell: p.curCell
    }))
  };
}

test('reset: determinizmus (rovnaký seed = rovnaké rozloženie, iný seed = iné)', () => {
  const g1 = PB.Core.createGame({ size: 60, botCount: 3, seed: 42 });
  const g2 = PB.Core.createGame({ size: 60, botCount: 3, seed: 42 });
  assert.deepEqual(snapshot(g1), snapshot(g2), 'rovnaký seed');
  const g3 = PB.Core.createGame({ size: 60, botCount: 3, seed: 99 });
  const s3 = snapshot(g3);
  const s1 = snapshot(g1);
  assert.notDeepEqual({ grid: s1.grid, players: s1.players.map((p) => [p.x, p.y]) },
    { grid: s3.grid, players: s3.players.map((p) => [p.x, p.y]) }, 'iný seed = iné rozloženie');
  // reset bez overrides zopakuje rovnaké rozloženie, ale s novými objektmi hráčov
  const oldPlayers = g1.players;
  const oldVersion = g1.gridVersion;
  g1.grid.fill(7);
  g1.elapsed = 12.3;
  g1.state = 'roundover';
  g1.winnerId = 2;
  g1.drainEvents();
  const ret = g1.reset();
  assert.equal(ret, g1, 'reset vracia game');
  assert.equal(g1.gridVersion, oldVersion + 1, 'gridVersion + 1 pri reset');
  assert.equal(g1.state, 'playing');
  assert.equal(g1.winnerId, 0);
  assert.equal(g1.elapsed, 0);
  assert.deepEqual(g1.drainEvents(), []);
  assert.notEqual(g1.players, oldPlayers, 'nové pole hráčov');
  for (let i = 0; i < g1.players.length; i++) assert.notEqual(g1.players[i], oldPlayers[i], 'nové objekty hráčov');
  assert.deepEqual(snapshot(g1), snapshot(g2), 'reset = rovnaké rozloženie');
  g1.reset({ seed: 7 });
  const g4 = PB.Core.createGame({ size: 60, botCount: 3, seed: 7 });
  assert.deepEqual(snapshot(g1), snapshot(g4), 'iný seed po resete');
  g1.reset({ seed: 42 });
  assert.deepEqual(snapshot(g1), snapshot(g2), 'návrat k seedu 42');
});

test('reset: zmena round aplikuje roundOptions(round), overrides majú prednosť', () => {
  const g = PB.Core.createGame({ size: 60, botCount: 2, targetPct: 0.4, seed: 5 });
  assert.equal(g.round, 1);
  assert.equal(g.options.botCount, 2);
  assert.equal(g.options.targetPct, 0.4);
  assert.equal(g.options.botSpeed, 8.0);
  // zmena round bez botCount/targetPct/botSpeed -> roundOptions(2)
  g.reset({ round: 2, seed: 5 });
  assert.equal(g.round, 2);
  assert.equal(g.options.round, 2);
  assert.equal(g.options.botCount, 8);
  assert.ok(close(g.options.targetPct, 0.72));
  assert.ok(close(g.options.botSpeed, 8.22));
  assert.equal(g.players.length, 9);
  const fresh2 = PB.Core.createGame({ size: 60, round: 2, seed: 5 });
  assert.equal(fresh2.round, 2);
  assert.deepEqual(snapshot(g), snapshot(fresh2), 'rovnaké ako čerstvé createGame({round:2})');
  // overrides obsahuje botCount -> roundOptions sa NEAPLIKUJE
  g.reset({ round: 3, botCount: 1, seed: 5 });
  assert.equal(g.round, 3);
  assert.equal(g.options.botCount, 1);
  assert.ok(close(g.options.targetPct, 0.72), 'targetPct zostáva z round 2');
  assert.ok(close(g.options.botSpeed, 8.22), 'botSpeed zostáva z round 2');
  assert.equal(g.players.length, 2);
  assert.equal(g.players[1].speed, 8.22);
  // overrides obsahuje targetPct -> tiež sa neaplikuje
  g.reset({ round: 4, targetPct: 0.5, seed: 5 });
  assert.equal(g.round, 4);
  assert.equal(g.options.botCount, 1);
  assert.equal(g.options.targetPct, 0.5);
  assert.ok(close(g.options.botSpeed, 8.22));
  // overrides obsahuje botSpeed -> neaplikuje sa
  g.reset({ round: 5, botSpeed: 9.0, seed: 5 });
  assert.equal(g.options.botCount, 1);
  assert.equal(g.options.targetPct, 0.5);
  assert.equal(g.options.botSpeed, 9.0);
  // ďalšia zmena round bez spomínaných kľúčov -> roundOptions(round)
  g.reset({ round: 2, seed: 5 });
  assert.equal(g.round, 2);
  assert.equal(g.options.botCount, 8);
  assert.ok(close(g.options.targetPct, 0.72));
  assert.ok(close(g.options.botSpeed, 8.22));
  assert.deepEqual(snapshot(g), snapshot(fresh2), 'späť na round 2 = rovnaké ako fresh');
  g.reset({ round: 4, seed: 5 });
  assert.equal(g.options.botCount, 9);
  assert.ok(close(g.options.targetPct, 0.76));
  assert.ok(close(g.options.botSpeed, 8.66));
  // createGame({round:3}) defaulty
  const f3 = PB.Core.createGame({ round: 3 });
  assert.equal(f3.round, 3);
  assert.equal(f3.options.botCount, 9);
  assert.ok(close(f3.options.targetPct, 0.74));
  assert.ok(close(f3.options.botSpeed, 8.44));
  // reset so zmenou size oreže na min 20
  g.reset({ size: 4 });
  assert.equal(g.N, 20);
  assert.equal(g.grid.length, 400);
  checkInvariants(g);
});

// ============================================================================
// 4. update(dt), pohyb, clamp, speed 0, žiadne živé
// ============================================================================
test('update(dt): dt<=0 je no-op, dt>0.25 sa oreže, pohyb 2.3 bunky za 0.25 s', () => {
  const g = PB.Core.createGame({ size: 40, botCount: 0, humanBlob: 5, humanSpeed: 9.2, seed: 1 });
  const p = g.players[0];
  const x0 = p.x, y0 = p.y;
  g.update(0);
  g.update(-1);
  g.update(NaN);
  g.update(-Infinity);
  assert.equal(g.elapsed, 0);
  assert.equal(p.x, x0);
  assert.equal(p.y, y0);
  assert.equal(p.alive, true);
  g.update(10); // orezané na 0.25
  assert.equal(g.elapsed, 0.25);
  const moved = Math.hypot(p.x - x0, p.y - y0);
  assert.ok(close(moved, 2.3, 1e-9), 'prejde 9.2*0.25 = 2.3 bunky, bolo ' + moved);
  assert.equal(p.alive, true, 'v rámci 5x5 blobu nestojí na stope');
  assert.deepEqual(p.trail, []);
  assert.equal(p.territory, 25);
  assert.equal(p.curCell, cellOf(g.N, p));
  const x1 = p.x, y1 = p.y;
  g.update(0.0001);
  assert.ok(close(g.elapsed, 0.2501, 1e-12));
  assert.ok(Math.hypot(p.x - x1, p.y - y1) > 0, 'malý dt pohne hráčom');
  checkInvariants(g);
});

test('update: veľký dt rozdelí pohyb na podkroky a nepreskočí bunky', () => {
  const N = 60;
  const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 30, targetPct: 0.9, seed: 71 });
  const p = g.players[0];
  clearBoard(g);
  placeAt(g, p, 10, 30, 'right', 1);
  for (let i = 0; i < 5; i++) g.update(0.25); // 5 * 7.5 = 37.5 bunky
  assert.ok(close(g.elapsed, 1.25, 1e-12));
  assert.equal(p.alive, true);
  assert.ok(close(p.x, 48.0, 1e-6), 'x ≈ 10.5 + 37.5 = 48, bolo ' + p.x);
  assert.equal(p.y, 30.5);
  const len = p.trail.length;
  assert.ok(len === 37 || len === 38, 'trail po 37.5 bunkach má 37 alebo 38 buniek, bolo ' + len);
  for (let i = 0; i < len; i++) {
    assert.equal(p.trail[i], idx(N, 11 + i, 30), 'stopa ide bunku po bunke bez preskočenia (' + i + ')');
    assert.equal(g.trailOwner[p.trail[i]], 1);
  }
  assert.equal(p.territory, 1);
  assert.deepEqual(drain(g), []);
  checkInvariants(g);
});

test('update: bez živých hráčov n=1, časovač oživenia beží a humanBlob 2 sa oživí', () => {
  const g = PB.Core.createGame({ size: 40, botCount: 0, humanBlob: 2, respawnHuman: 0.1, seed: 51 });
  const p = g.players[0];
  clearBoard(g);
  p.alive = false;
  p.respawnTimer = 0.1;
  p.x = 20;
  p.y = 20;
  p.curCell = idx(40, 20, 20);
  g.update(0.05);
  assert.ok(close(p.respawnTimer, 0.05, 1e-12), 'n=1 => h=0.05');
  assert.equal(p.alive, false);
  assert.deepEqual(drain(g), []);
  g.update(0.05);
  assert.equal(p.alive, true);
  assert.equal(p.territory, 4);
  assert.equal(countGrid(g, 1), 4);
  assert.equal(p.respawnTimer, 0);
  const evs = drain(g);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'respawn');
  assert.equal(evs[0].playerId, 1);
  assert.equal(evs[0].x, p.x);
  assert.equal(evs[0].y, p.y);
  assert.ok(close(g.elapsed, 0.1, 1e-12));
  checkInvariants(g);
});

// ============================================================================
// 5. setDirection: 180° obrátka, fronta max 2, neplatné vstupy
// ============================================================================
test('setDirection: 180° ignorované, fronta max 2, validácia vstupov, objekt aj id', () => {
  const g = PB.Core.createGame({ size: 40, botCount: 1, seed: 12 });
  clearBoard(g);
  const p = g.players[0];
  const b = g.players[1];
  placeAt(g, p, 10, 10, 'right');
  placeAt(g, b, 30, 30, 'down');
  // 180° proti aktuálnemu smeru
  g.setDirection(p, 'left');
  assert.deepEqual(p.dirQueue, []);
  // neplatné smery a hráči
  g.setDirection(p, 'north');
  g.setDirection(p, 123);
  g.setDirection(p, null);
  g.setDirection(99, 'up');
  g.setDirection(0, 'up');
  g.setDirection(-1, 'up');
  g.setDirection(null, 'up');
  g.setDirection({}, 'up');
  g.setDirection(p, 'up');
  assert.deepEqual(p.dirQueue, ['up']);
  // 180° proti poslednému v fronte
  g.setDirection(p, 'down');
  assert.deepEqual(p.dirQueue, ['up']);
  // rovnaký ako ref
  g.setDirection(p, 'up');
  assert.deepEqual(p.dirQueue, ['up']);
  // kolmý na posledný v fronte -> druhy prvok
  g.setDirection(p, 'right');
  assert.deepEqual(p.dirQueue, ['up', 'right']);
  // plná fronta -> ignore (aj keď je smer inak povolený)
  g.setDirection(p, 'down');
  assert.deepEqual(p.dirQueue, ['up', 'right']);
  g.setDirection(p, 'left');
  assert.deepEqual(p.dirQueue, ['up', 'right']);
  // aplikácia fronty počas podkrokov
  g.update(DT);
  assert.equal(p.dir, 'up');
  assert.deepEqual(p.dirQueue, ['right']);
  g.update(DT);
  assert.equal(p.dir, 'right');
  assert.deepEqual(p.dirQueue, []);
  assert.equal(p.alive, true);
  // číselné id funguje rovnako ako objekt
  clearBoard(g);
  placeAt(g, p, 10, 10, 'right');
  placeAt(g, b, 30, 30, 'down');
  g.setDirection(1, 'up');
  assert.deepEqual(p.dirQueue, ['up']);
  g.setDirection(1, 'left'); // kolmo na 'up' -> povolené
  assert.deepEqual(p.dirQueue, ['up', 'left']);
  // mŕtvy hráč a roundover sa ignorujú
  clearBoard(g);
  placeAt(g, p, 10, 10, 'right');
  b.alive = false;
  g.setDirection(b, 'up');
  assert.deepEqual(b.dirQueue, []);
  g.state = 'roundover';
  g.setDirection(p, 'up');
  assert.deepEqual(p.dirQueue, []);
  g.state = 'playing';
  // cudzí objekt hráča (nie z tejto hry) sa ignoruje
  g.setDirection({ id: 1 }, 'up');
  assert.deepEqual(p.dirQueue, []);
  checkInvariants(g);
});

// ============================================================================
// 6. RUČNE RIADENÉ SCENÁRE
// ============================================================================

test('obdĺžnikové zabratie 4×4: presne 15 získaných buniek (11 stopa + 4 vnútro)', () => {
  const N = 40;
  const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, targetPct: 0.9, seed: 5 });
  const p = g.players[0];
  clearBoard(g);
  placeAt(g, p, 10, 10, 'right', 1);
  const v0 = g.gridVersion;
  let trailLegs = [];
  const ret = driveBox(g, p, (leg) => {
    if (leg < 3) {
      trailLegs.push(p.trail.length);
      if (leg === 0) {
        assert.deepEqual(p.trail, [idx(N, 11, 10), idx(N, 12, 10), idx(N, 13, 10)]);
        assert.equal(p.trailStartX, 11, 'trailStartX = hranica prechodu');
        assert.equal(p.trailStartY, 10.5);
        assert.equal(p.territory, 1);
      }
    } else {
      assert.deepEqual(p.trail, [], 'po uzavretí je stopa prázdna');
    }
  });
  assert.equal(ret, 0);
  assert.deepEqual(trailLegs, [3, 6, 9]);
  assert.equal(p.alive, true);
  assert.equal(p.territory, 16);
  assert.equal(countGrid(g, 1), 16);
  assert.equal(countTrail(g, 1), 0);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const inside = x >= 10 && x <= 13 && y >= 10 && y <= 13;
      assert.equal(g.grid[y * N + x], inside ? 1 : 0, 'bunka ' + x + ',' + y);
    }
  }
  assert.equal(g.gridVersion, v0 + 1, 'gridVersion + 1 za zachytenie');
  assert.equal(g.state, 'playing');
  assert.equal(g.winnerId, 0);
  const evs = drain(g);
  assert.equal(evs.length, 1);
  const c = evs[0];
  assert.equal(c.type, 'capture');
  assert.equal(c.playerId, 1);
  assert.equal(c.gained, 15);
  assert.ok(close(c.pct, 16 / 1600, 1e-12));
  assert.equal(c.x, p.x);
  assert.equal(c.y, p.y);
  assert.ok(Math.floor(c.x) === 10 && Math.floor(c.y) === 10, 'x,y je pozícia hráča v bunke (10,10)');
  assert.deepEqual(g.drainEvents(), []);
  checkInvariants(g);
});

test('uzavretie s nepriateľskými bunkami vnútri aj na stope: nepriateľské zostávajú, stopa áno', () => {
  const N = 40;
  const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 6, botSpeed: 0, targetPct: 0.9, seed: 6 });
  const [p, b] = g.players;
  clearBoard(g);
  placeAt(g, p, 10, 10, 'right', 1);
  placeAt(g, b, 30, 30, 'right', 1);
  paintCell(g, 2, 11, 11); // vnútro
  paintCell(g, 2, 12, 12); // vnútro
  paintCell(g, 2, 12, 10); // na stope (pravý úsek)
  assert.equal(b.territory, 4);
  const bTerrBefore = b.territory;
  const v0 = g.gridVersion;
  const ret = driveBox(g, p, (leg) => {
    if (leg === 0) {
      // stopa pretla bunku súpera, zatiaľ bez zmeny gridu
      assert.ok(p.trail.includes(idx(N, 12, 10)));
      assert.equal(g.grid[idx(N, 12, 10)], 2);
      assert.equal(b.territory, bTerrBefore);
      assert.equal(g.trailOwner[idx(N, 12, 10)], 1);
    }
  });
  assert.equal(ret, 0);
  assert.equal(p.territory, 14);
  assert.equal(countGrid(g, 1), 14);
  assert.equal(b.territory, 3, 'súper stratil bunku na stope, vnútorné mu zostali');
  assert.equal(countGrid(g, 2), 3);
  assert.equal(g.grid[idx(N, 11, 11)], 2);
  assert.equal(g.grid[idx(N, 12, 12)], 2);
  assert.equal(g.grid[idx(N, 30, 30)], 2);
  for (const [x, y] of [[12, 10], [10, 10], [11, 10], [13, 10], [13, 11], [13, 12], [13, 13],
    [12, 13], [11, 13], [10, 13], [10, 12], [10, 11], [12, 11], [11, 12]]) {
    assert.equal(g.grid[idx(N, x, y)], 1, 'bunka (' + x + ',' + y + ') patrí hráčovi');
  }
  assert.equal(g.grid[idx(N, 12, 11)], 1, 'neutrálne vnútro zachytené');
  assert.equal(g.grid[idx(N, 11, 12)], 1, 'neutrálne vnútro zachytené');
  assert.ok(g.trailOwner.every((v) => v === 0));
  assert.equal(g.gridVersion, v0 + 1);
  assert.equal(b.alive, true);
  assert.equal(b.deaths, 0);
  assert.equal(p.alive, true);
  const evs = drain(g);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'capture');
  assert.equal(evs[0].playerId, 1);
  assert.equal(evs[0].gained, 13, '11 buniek stopy + 2 neutrálne vnútorné');
  assert.ok(close(evs[0].pct, 14 / 1600, 1e-12));
  assert.equal(nonzeroGrid(g), 17);
  checkInvariants(g);
});

test('návrat na vlastné územie po prechode cez nepriateľské bunky', () => {
  const N = 40;
  const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 6, botSpeed: 0, targetPct: 0.9, seed: 7 });
  const [p, b] = g.players;
  clearBoard(g);
  placeAt(g, p, 10, 10, 'right', 1);
  placeAt(g, b, 30, 30, 'right', 1);
  paintCell(g, 2, 11, 10); // na ceste von
  paintCell(g, 2, 11, 11); // vnútri obdĺžnika
  assert.equal(b.territory, 3);
  const v0 = g.gridVersion;
  assert.ok(runUntilCell(g, p, idx(N, 12, 10)) > 0);
  assert.deepEqual(p.trail, [idx(N, 11, 10), idx(N, 12, 10)]);
  assert.equal(b.territory, 3, 'počas stopy súperove bunky ešte patria jemu');
  g.setDirection(p, 'down');
  assert.ok(runUntilCell(g, p, idx(N, 12, 11)) > 0);
  g.setDirection(p, 'left');
  assert.ok(runUntilCell(g, p, idx(N, 11, 11)) > 0);
  assert.equal(p.trail.length, 4);
  assert.ok(p.trail.includes(idx(N, 11, 11)));
  g.setDirection(p, 'left');
  assert.ok(runUntilCell(g, p, idx(N, 10, 11)) > 0);
  assert.equal(p.trail.length, 5);
  assert.equal(p.alive, true);
  assert.equal(b.territory, 3);
  g.setDirection(p, 'up');
  const res = runUntilCell(g, p, idx(N, 10, 10)); // vlastná bunka -> uzavretie
  assert.ok(res > 0, 'vrátil sa na vlastnú bunku');
  assert.equal(p.alive, true);
  assert.equal(p.territory, 6);
  assert.equal(countGrid(g, 1), 6);
  assert.equal(b.territory, 1, 'súper stratil 2 bunky, ktoré boli v stope');
  assert.equal(countGrid(g, 2), 1);
  assert.equal(g.grid[idx(N, 30, 30)], 2);
  for (const [x, y] of [[10, 10], [11, 10], [12, 10], [10, 11], [11, 11], [12, 11]]) {
    assert.equal(g.grid[idx(N, x, y)], 1, 'bunka (' + x + ',' + y + ')');
  }
  assert.ok(g.trailOwner.every((v) => v === 0));
  assert.equal(p.trail.length, 0);
  assert.equal(g.gridVersion, v0 + 1);
  assert.equal(b.alive, true);
  const evs = drain(g);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'capture');
  assert.equal(evs[0].gained, 5);
  assert.ok(close(evs[0].pct, 6 / 1600, 1e-12));
  checkInvariants(g);
});

test('smrť na vlastnú stopu: event, zmazanie územia/stopy, respawn', () => {
  const N = 40;
  const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, respawnHuman: 0.5, targetPct: 0.9, seed: 8 });
  const p = g.players[0];
  clearBoard(g);
  placeAt(g, p, 10, 10, 'right', 1);
  assert.ok(runUntilCell(g, p, idx(N, 13, 10)) > 0);
  assert.deepEqual(p.trail, [idx(N, 11, 10), idx(N, 12, 10), idx(N, 13, 10)]);
  assert.equal(p.trailStartX, 11);
  assert.equal(p.trailStartY, 10.5);
  g.setDirection(p, 'down');
  assert.ok(runUntilCell(g, p, idx(N, 13, 11)) > 0);
  g.setDirection(p, 'left');
  assert.ok(runUntilCell(g, p, idx(N, 11, 11)) > 0);
  assert.equal(p.trail.length, 6);
  assert.equal(countTrail(g, 1), 6);
  assert.equal(p.trailStartX, 11);
  assert.equal(p.trailStartY, 10.5);
  assert.equal(p.territory, 1);
  // hore do (11,10) = vlastná stopa -> smrť
  g.setDirection(p, 'up');
  let framesToDeath = -1;
  for (let f = 0; f < 30; f++) {
    g.update(DT);
    if (!p.alive) { framesToDeath = f + 1; break; }
  }
  assert.ok(framesToDeath > 0 && framesToDeath < 15, 'zomrel do 15 frameov, bolo ' + framesToDeath);
  const evs = drain(g);
  assert.equal(evs.length, 1, 'iba death event');
  const d = evs[0];
  assert.equal(d.type, 'death');
  assert.equal(d.playerId, 1);
  assert.equal(d.by, 0);
  assert.equal(d.cause, 'self');
  assert.equal(d.x, 11.5);
  assert.equal(d.y, 10.5);
  assert.equal(d.lost, 1);
  allFiniteNumbers(d, ['x', 'y', 'lost']);
  assert.equal(p.alive, false);
  assert.equal(p.deaths, 1);
  assert.equal(p.kills, 0);
  assert.equal(p.territory, 0);
  assert.deepEqual(p.trail, []);
  assert.deepEqual(p.dirQueue, []);
  assert.equal(p.curCell, idx(N, 11, 10));
  assert.equal(p.x, 11.5);
  assert.equal(p.y, 10.5);
  assert.ok(p.respawnTimer <= 0.5 && p.respawnTimer > 0.5 - 2 * DT, 'respawnTimer ~ 0.5, je ' + p.respawnTimer);
  assert.equal(nonzeroGrid(g), 0);
  assert.ok(g.trailOwner.every((v) => v === 0));
  // respawn
  let framesToRespawn = -1;
  for (let f = 0; f < 120; f++) {
    g.update(DT);
    if (p.alive) { framesToRespawn = f + 1; break; }
  }
  assert.ok(framesToRespawn > 0, 'ožil');
  const totalFrames = framesToDeath + framesToRespawn;
  assert.ok(Math.abs(totalFrames * DT - 0.5) <= 1.5 * DT, 'ožil po ~0.5 s, bolo ' + (totalFrames * DT));
  const evs2 = drain(g);
  assert.equal(evs2.length, 1);
  assert.equal(evs2[0].type, 'respawn');
  assert.equal(evs2[0].playerId, 1);
  assert.equal(evs2[0].x, p.x);
  assert.equal(evs2[0].y, p.y);
  assert.equal(p.alive, true);
  assert.equal(p.territory, 1);
  assert.equal(countGrid(g, 1), 1);
  assert.equal(p.respawnTimer, 0);
  assert.equal(p.deaths, 1);
  assert.deepEqual(p.trail, []);
  assert.deepEqual(p.dirQueue, []);
  assert.equal(p.curCell, cellOf(N, p));
  assert.ok(Math.floor(p.x) >= 3 && Math.floor(p.x) <= N - 4);
  assert.ok(Math.floor(p.y) >= 3 && Math.floor(p.y) <= N - 4);
  checkInvariants(g);
});

test('zabitie cez cudziu stopu: človek zabije bota, bot zabije človeka', () => {
  // --- časť A: človek vojde na botovu stopu -> bot zomiera ---
  {
    const N = 60;
    const g = PB.Core.createGame({
      size: N, botCount: 2, humanBlob: 1, humanSpeed: 6, botSpeed: 6,
      respawnBotMin: 0.3, respawnBotMax: 0.5, targetPct: 0.9, seed: 9
    });
    const [h, b1, b2] = g.players;
    clearBoard(g);
    placeAt(g, h, 10, 10, 'right', 1);
    placeAt(g, b1, 30, 30, 'right', 1);
    placeAt(g, b2, 45, 45, 'right', 1);
    h.speed = 6; b1.speed = 0; b2.speed = 0;
    // syntetická stopa bota v ceste človeka
    b1.trail.push(idx(N, 12, 10), idx(N, 13, 10));
    g.trailOwner[idx(N, 12, 10)] = 2;
    g.trailOwner[idx(N, 13, 10)] = 2;
    const v0 = g.gridVersion;
    let killed = false;
    for (let f = 0; f < 120; f++) {
      g.update(DT);
      if (!b1.alive) { killed = true; break; }
    }
    assert.ok(killed, 'bot zomrel na svojej stope');
    assert.equal(b1.alive, false);
    assert.equal(b1.deaths, 1);
    assert.equal(b1.territory, 0);
    assert.deepEqual(b1.trail, []);
    assert.equal(b1.respawnTimer <= 0.5 && b1.respawnTimer >= 0.3 - 2 * DT, true, 'respawnTimer v [0.3,0.5]: ' + b1.respawnTimer);
    assert.equal(g.grid[idx(N, 30, 30)], 0, 'botovo územie zmazané');
    assert.equal(h.alive, true);
    assert.equal(h.kills, 1);
    assert.equal(h.territory, 1);
    assert.deepEqual(h.trail, [idx(N, 11, 10), idx(N, 12, 10)]);
    assert.equal(g.trailOwner[idx(N, 12, 10)], 1, 'bunka stopy teraz patrí do stopy človeka');
    assert.equal(g.trailOwner[idx(N, 13, 10)], 0, 'zvyšok botovej stopy zmazaný');
    assert.equal(g.grid[idx(N, 12, 10)], 0, 'stopa ešte nie je územie');
    assert.equal(g.grid[idx(N, 11, 10)], 0);
    assert.equal(g.gridVersion, v0 + 1, 'iba smrť zmenila grid');
    const evs = drain(g);
    assert.equal(evs.length, 1);
    assert.equal(evs[0].type, 'death');
    assert.equal(evs[0].playerId, 2);
    assert.equal(evs[0].by, 1);
    assert.equal(evs[0].cause, 'trail');
    assert.equal(evs[0].x, 30.5);
    assert.equal(evs[0].y, 30.5);
    assert.equal(evs[0].lost, 1);
    // bot sa oživí: nový blob 4..6, mimo dosahu ostatných
    let respawned = false;
    for (let f = 0; f < 120; f++) {
      g.update(DT);
      if (b1.alive) { respawned = true; break; }
    }
    assert.ok(respawned, 'bot sa oživil');
    const evs2 = drain(g);
    const re = evs2.filter((e) => e.type === 'respawn');
    assert.equal(re.length, 1);
    assert.equal(re[0].playerId, 2);
    assert.equal(re[0].x, b1.x);
    assert.equal(re[0].y, b1.y);
    const size = Math.sqrt(b1.territory);
    assert.ok(Number.isInteger(size) && size >= 4 && size <= 6, 'nový blob 4..6, bolo ' + size);
    assert.equal(countGrid(g, 2), b1.territory);
    assert.equal(b1.respawnTimer, 0);
    assert.equal(b1.deaths, 1);
    assert.equal(b1.kills, 0);
    assert.equal(h.kills, 1);
    assert.equal(h.alive, true);
    checkInvariants(g);
  }
  // --- časť B: bot vojde na stopu človeka -> človek zomiera (by = 2) ---
  {
    const N = 40;
    const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 6, botSpeed: 6, targetPct: 0.9, seed: 10 });
    const [h, b] = g.players;
    clearBoard(g);
    placeAt(g, h, 5, 5, 'right', 1);
    placeAt(g, b, 10, 8, 'down', 1);
    h.speed = 0; // človek stojí (na vlastnej bunke)
    b.speed = 6;
    h.trail.push(idx(N, 10, 12), idx(N, 10, 13));
    g.trailOwner[idx(N, 10, 12)] = 1;
    g.trailOwner[idx(N, 10, 13)] = 1;
    let died = false;
    for (let f = 0; f < 120; f++) {
      g.update(DT);
      if (!h.alive) { died = true; break; }
    }
    assert.ok(died, 'človek zomrel na svojej stope');
    const evs = drain(g);
    assert.equal(evs.length, 1);
    const d = evs[0];
    assert.equal(d.type, 'death');
    assert.equal(d.playerId, 1);
    assert.equal(d.by, 2);
    assert.equal(d.cause, 'trail');
    assert.equal(d.x, 5.5);
    assert.equal(d.y, 5.5);
    assert.equal(d.lost, 1);
    assert.equal(h.alive, false);
    assert.equal(h.deaths, 1);
    assert.deepEqual(h.trail, []);
    assert.equal(countGrid(g, 1), 0);
    assert.equal(g.grid[idx(N, 5, 5)], 0);
    assert.equal(g.trailOwner[idx(N, 10, 12)], 2, 'bot si bunku pridal do svojej stopy');
    assert.equal(g.trailOwner[idx(N, 10, 13)], 0, 'zvyšok starej stopy zmazaný');
    assert.equal(b.alive, true);
    assert.equal(b.kills, 1);
    assert.equal(b.territory, 1);
    assert.deepEqual(b.trail, [idx(N, 10, 9), idx(N, 10, 10), idx(N, 10, 11), idx(N, 10, 12)]);
    assert.equal(h.respawnTimer <= g.options.respawnHuman && h.respawnTimer > g.options.respawnHuman - 2 * DT, true);
    checkInvariants(g);
  }
});

test('čelný stret: výmena buniek (presná) aj rovnaká bunka -> obaja headon', () => {
  // --- výmena buniek ---
  {
    const N = 40;
    const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 12, botSpeed: 12, targetPct: 0.9, seed: 31 });
    const [a, b] = g.players;
    clearBoard(g);
    placeAt(g, a, 10, 10, 'right', 1);
    a.x = 10.95; a.y = 10.5; a.curCell = idx(N, 10, 10);
    placeAt(g, b, 11, 10, 'left', 1);
    b.x = 11.05; b.y = 10.5; b.curCell = idx(N, 11, 10);
    const v0 = g.gridVersion;
    g.update(DT);
    assert.equal(a.alive, false);
    assert.equal(b.alive, false);
    const evs = drain(g);
    assert.equal(evs.length, 2);
    assert.equal(evs[0].type, 'death');
    assert.equal(evs[1].type, 'death');
    assert.deepEqual(evs.map((e) => e.playerId), [1, 2]);
    assert.deepEqual(evs.map((e) => e.cause), ['headon', 'headon']);
    assert.deepEqual(evs.map((e) => e.by), [0, 0]);
    assert.deepEqual(evs.map((e) => e.lost), [1, 1]);
    assert.equal(evs[0].x, 11.5); // člověk skončil v bunke (11,10)
    assert.equal(evs[0].y, 10.5);
    assert.equal(evs[1].x, 10.5); // bot skončil v bunke (10,10)
    assert.equal(evs[1].y, 10.5);
    assert.equal(a.x, 11.5); assert.equal(a.y, 10.5);
    assert.equal(b.x, 10.5); assert.equal(b.y, 10.5);
    assert.equal(nonzeroGrid(g), 0);
    assert.ok(g.trailOwner.every((v) => v === 0));
    assert.equal(g.gridVersion, v0 + 2, 'dve smrti = +2');
    assert.equal(a.deaths, 1);
    assert.equal(b.deaths, 1);
    assert.ok(a.respawnTimer <= 1.5 && a.respawnTimer >= 1.5 - 2 * DT);
    assert.ok(b.respawnTimer <= g.options.respawnBotMax && b.respawnTimer >= g.options.respawnBotMin - 2 * DT);
    assert.deepEqual(a.dirQueue, []);
    assert.deepEqual(b.dirQueue, []);
    assert.deepEqual(a.trail, []);
    assert.deepEqual(b.trail, []);
  }
  // --- rovnaká bunka (kolmý vstup z rôznych smerov) ---
  {
    const N = 40;
    const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 6, botSpeed: 6, targetPct: 0.9, seed: 32 });
    const [a, b] = g.players;
    clearBoard(g);
    placeAt(g, a, 10, 10, 'right', 1);
    a.x = 10.4; a.y = 10.5; a.curCell = idx(N, 10, 10);
    placeAt(g, b, 11, 9, 'down', 1);
    b.x = 11.5; b.y = 9.4; b.curCell = idx(N, 11, 9);
    const v0 = g.gridVersion;
    let both = false;
    for (let f = 0; f < 20; f++) {
      g.update(DT);
      if (!a.alive && !b.alive) { both = true; break; }
    }
    assert.ok(both, 'obaja zomreli v rovnakom podkroku');
    const evs = drain(g);
    assert.equal(evs.length, 2);
    assert.deepEqual(evs.map((e) => e.playerId), [1, 2]);
    assert.deepEqual(evs.map((e) => e.cause), ['headon', 'headon']);
    assert.deepEqual(evs.map((e) => e.by), [0, 0]);
    assert.deepEqual(evs.map((e) => e.lost), [1, 1]);
    for (const e of evs) {
      assert.equal(e.x, 11.5, 'obaja zomreli v bunke (11,10)');
      assert.equal(e.y, 10.5);
    }
    assert.equal(nonzeroGrid(g), 0);
    assert.ok(g.trailOwner.every((v) => v === 0));
    assert.equal(g.gridVersion, v0 + 2);
    assert.equal(a.deaths, 1);
    assert.equal(b.deaths, 1);
  }
  // --- traja v jednej bunke: všetci traja headon ---
  {
    const N = 40;
    const g = PB.Core.createGame({ size: N, botCount: 2, humanBlob: 1, humanSpeed: 6, botSpeed: 6, targetPct: 0.9, seed: 33 });
    const [a, b, c] = g.players;
    clearBoard(g);
    placeAt(g, a, 10, 10, 'right', 1); a.x = 10.95;
    placeAt(g, b, 11, 10, 'left', 1); b.x = 11.05;
    placeAt(g, c, 11, 9, 'down', 1); c.y = 9.95; c.x = 11.5;
    g.update(DT);
    assert.equal(a.alive, false);
    assert.equal(b.alive, false);
    assert.equal(c.alive, false);
    const evs = drain(g);
    assert.equal(evs.length, 3);
    assert.deepEqual(evs.map((e) => e.playerId), [1, 2, 3]);
    assert.ok(evs.every((e) => e.cause === 'headon' && e.by === 0));
    assert.equal(nonzeroGrid(g), 0);
  }
});

test('čelný stret: hráč už mŕtvy z čelného stretu už nespracuje vstup (žiadne capture)', () => {
  const N = 40;
  const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 6, botSpeed: 6, targetPct: 0.9, seed: 34 });
  const [a, b] = g.players;
  clearBoard(g);
  // člověk stojí na (5,5), jeho stopa je [(4,5),(5,5)], pred ním (6,5) je jeho územie
  // (bez headonu by vstúpil do (6,5) = vlastné územie -> capture)
  placeAt(g, a, 6, 5, 'right', 1);
  a.x = 5.5; a.y = 5.5; a.curCell = idx(N, 5, 5);
  a.trail.push(idx(N, 4, 5), idx(N, 5, 5));
  a.trailStartX = 4; a.trailStartY = 5.5;
  g.trailOwner[idx(N, 4, 5)] = 1;
  g.trailOwner[idx(N, 5, 5)] = 1;
  // bot má územie inde, ale stojí v bunke (6,5) a ide doľava
  placeAt(g, b, 10, 10, 'left', 1);
  b.x = 6.5; b.y = 5.5; b.curCell = idx(N, 6, 5);
  let done = false;
  for (let f = 0; f < 20; f++) {
    g.update(DT);
    if (!a.alive && !b.alive) { done = true; break; }
  }
  assert.ok(done, 'obaja zomreli na čelnom strete');
  const evs = drain(g);
  assert.equal(evs.length, 2, 'žiadny capture event, iba 2 death eventy');
  assert.deepEqual(evs.map((e) => e.type), ['death', 'death']);
  assert.deepEqual(evs.map((e) => e.playerId), [1, 2]);
  assert.deepEqual(evs.map((e) => e.cause), ['headon', 'headon']);
  assert.deepEqual(evs.map((e) => e.by), [0, 0]);
  assert.equal(evs[0].x, 6.5);
  assert.equal(evs[0].y, 5.5);
  assert.equal(evs[0].lost, 1);
  assert.equal(evs[1].lost, 1);
  assert.equal(a.territory, 0);
  assert.equal(b.territory, 0);
  assert.deepEqual(a.trail, []);
  assert.equal(nonzeroGrid(g), 0);
  assert.ok(g.trailOwner.every((v) => v === 0));
  assert.equal(a.alive, false);
  assert.equal(b.alive, false);
  assert.equal(a.deaths, 1);
  assert.equal(b.deaths, 1);
});

test('toruse: obdĺžnikové zachytenie cez okraj mapy (x=39 -> 0)', () => {
  const N = 40;
  const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, targetPct: 0.9, seed: 11 });
  const p = g.players[0];
  clearBoard(g);
  placeAt(g, p, 39, 20, 'right', 1);
  const v0 = g.gridVersion;
  const ret = driveBox(g, p, (leg) => {
    if (leg === 0) {
      assert.deepEqual(p.trail, [idx(N, 0, 20), idx(N, 1, 20), idx(N, 2, 20)]);
      assert.equal(p.trailStartX, 0, 'trailStart cez okraj = 0');
      assert.equal(p.trailStartY, 20.5);
    }
    if (leg === 1) assert.equal(p.trail.length, 6);
    if (leg === 2) assert.equal(p.trail.length, 9);
  });
  assert.equal(ret, 0);
  assert.equal(p.alive, true);
  assert.equal(p.territory, 16);
  assert.equal(countGrid(g, 1), 16);
  const xs = [39, 0, 1, 2];
  for (const y of [20, 21, 22, 23]) {
    for (const x of xs) {
      assert.equal(g.grid[y * N + x], 1, 'bunka (' + x + ',' + y + ') je hráčova');
    }
  }
  assert.equal(g.grid[19 * N + 39], 0);
  assert.equal(g.grid[20 * N + 38], 0);
  assert.equal(g.grid[23 * N + 3], 0);
  assert.equal(g.grid[24 * N + 0], 0);
  assert.ok(g.trailOwner.every((v) => v === 0));
  assert.equal(g.gridVersion, v0 + 1);
  const evs = drain(g);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'capture');
  assert.equal(evs[0].gained, 15);
  assert.ok(close(evs[0].pct, 16 / 1600, 1e-12));
  checkInvariants(g);
});

test('toruse: nekonktraktibilná slučka (celý riadok) nezachytí žiadne neutrálne bunky', () => {
  const N = 20;
  const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, targetPct: 0.9, seed: 12 });
  const p = g.players[0];
  clearBoard(g);
  placeAt(g, p, 0, 5, 'right', 1);
  const start = idx(N, 0, 5);
  let left = false, frames = 0;
  for (; frames < 400; frames++) {
    g.update(DT);
    if (p.curCell !== start) left = true;
    if (left && p.curCell === start) break;
  }
  assert.ok(frames < 400, 'vrátil sa na štart');
  assert.equal(p.alive, true);
  assert.equal(p.territory, 20);
  assert.equal(countGrid(g, 1), 20);
  for (let x = 0; x < N; x++) {
    assert.equal(g.grid[5 * N + x], 1, 'celý riadok 5 patrí hráčovi');
    for (let y = 0; y < N; y++) {
      if (y !== 5) assert.equal(g.grid[y * N + x], 0, 'mimo riadku 5 neutrál');
    }
  }
  assert.equal(p.trail.length, 0);
  assert.ok(g.trailOwner.every((v) => v === 0));
  const evs = drain(g);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'capture');
  assert.equal(evs[0].gained, 19, 'iba bunky stopy, žiadne neutrálne');
  assert.ok(close(evs[0].pct, 20 / 400, 1e-12));
  checkInvariants(g);
});

test('výhra kola: roundwin event, roundover a zmrazenie simulácie + reset', () => {
  const N = 20;
  // --- výhra pri presnom dosiahnutí targetPct ---
  {
    const g = PB.Core.createGame({ size: N, botCount: 1, humanBlob: 1, humanSpeed: 6, botSpeed: 0, targetPct: 0.04, seed: 41 });
    const [p, b] = g.players;
    clearBoard(g);
    placeAt(g, p, 3, 3, 'right', 1);
    placeAt(g, b, 10, 10, 'right', 1);
    const v0 = g.gridVersion;
    let stateAtLeg2 = null;
    const ret = driveBox(g, p, (leg) => {
      if (leg === 2) stateAtLeg2 = g.state;
    });
    assert.equal(ret, 0);
    assert.equal(stateAtLeg2, 'playing', 'pred dosiahnutím cieľa hra beží');
    assert.equal(g.state, 'roundover');
    assert.equal(g.winnerId, 1);
    assert.equal(p.territory, 16);
    assert.equal(countGrid(g, 1), 16);
    assert.equal(g.gridVersion, v0 + 1);
    const evs = drain(g);
    assert.equal(evs.length, 2);
    assert.equal(evs[0].type, 'capture', 'capture je pred roundwin');
    assert.equal(evs[0].playerId, 1);
    assert.equal(evs[0].gained, 15);
    assert.ok(close(evs[0].pct, 0.04, 1e-12));
    assert.equal(evs[1].type, 'roundwin');
    assert.equal(evs[1].playerId, 1);
    assert.ok(close(evs[1].pct, 0.04, 1e-12));
    assert.equal(g.drainEvents().length, 0);
    // zmrazenie: mŕtvy bot s blízkym časovačom sa už neoživí
    paintCell(g, 0, 10, 10); // zmaž botovo územie
    b.alive = false;
    b.respawnTimer = 0.01;
    b.deaths = 1;
    b.trail.length = 0;
    const snap = {
      elapsed: g.elapsed, px: p.x, py: p.y, bx: b.x, by: b.y,
      version: g.gridVersion, grid: Array.from(g.grid), trail: Array.from(g.trailOwner),
      respawn: b.respawnTimer
    };
    for (let i = 0; i < 120; i++) g.update(DT);
    g.update(0.25);
    g.update(5);
    g.update(1);
    g.update(0);
    g.update(-1);
    assert.equal(g.elapsed, snap.elapsed, 'elapsed sa nemení');
    assert.equal(p.x, snap.px);
    assert.equal(p.y, snap.py);
    assert.equal(b.x, snap.bx);
    assert.equal(b.y, snap.by);
    assert.equal(b.alive, false, 'bot sa v roundover neožije');
    assert.equal(b.respawnTimer, 0.01, 'časovač oživenia je zmrazený');
    assert.equal(g.gridVersion, snap.version);
    assert.deepEqual(Array.from(g.grid), snap.grid);
    assert.deepEqual(Array.from(g.trailOwner), snap.trail);
    assert.deepEqual(g.drainEvents(), [], 'žiadne eventy v roundover');
    g.setDirection(b, 'up');
    assert.deepEqual(b.dirQueue, [], 'setDirection je v roundover ignorované (aj pre mŕtveho)');
    g.setDirection(p, 'up');
    assert.deepEqual(p.dirQueue, [], 'setDirection je v roundover ignorované');
    assert.equal(p.territory, 16);
    // reset po výhre
    const retReset = g.reset({ seed: 41 });
    assert.equal(retReset, g);
    assert.equal(g.state, 'playing');
    assert.equal(g.winnerId, 0);
    assert.equal(g.elapsed, 0);
    assert.equal(g.gridVersion, snap.version + 1);
    assert.deepEqual(g.drainEvents(), []);
    assert.ok(g.players.every((pl) => pl.deaths === 0 && pl.kills === 0 && pl.alive));
    checkInvariants(g);
  }
  // --- tesne pod cieľom (0.05 > 0.04) -> žiadna výhra ---
  {
    const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, targetPct: 0.05, seed: 42 });
    const p = g.players[0];
    clearBoard(g);
    placeAt(g, p, 3, 3, 'right', 1);
    assert.equal(driveBox(g, p), 0);
    assert.equal(g.state, 'playing');
    assert.equal(g.winnerId, 0);
    assert.equal(p.territory, 16);
    const evs = drain(g);
    assert.equal(evs.length, 1);
    assert.equal(evs[0].type, 'capture');
    assert.ok(close(evs[0].pct, 0.04, 1e-12));
    assert.equal(countGrid(g, 1), 16);
  }
  // --- tolerancia 1e-9: cieľ 0.04 + 5e-10 sa ešte považuje za dosiahnutý ---
  {
    const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, targetPct: 0.04 + 5e-10, seed: 43 });
    const p = g.players[0];
    clearBoard(g);
    placeAt(g, p, 3, 3, 'right', 1);
    assert.equal(driveBox(g, p), 0);
    assert.equal(g.state, 'roundover');
    assert.equal(g.winnerId, 1);
    const evs = drain(g);
    assert.deepEqual(evs.map((e) => e.type), ['capture', 'roundwin']);
  }
});

// ============================================================================
// 7. RESPAWN: zlyhanie umiestnenia -> 0.2 s a ďalší pokus
// ============================================================================
test('respawn: ak sa nenájde voľné miesto, respawnTimer = 0.2 a skúsi sa neskôr', () => {
  const N = 20;
  const g = PB.Core.createGame({ size: N, botCount: 0, humanBlob: 1, humanSpeed: 6, respawnHuman: 0.05, targetPct: 0.9, seed: 61 });
  const p = g.players[0];
  clearBoard(g);
  placeAt(g, p, 5, 5, 'right', 1);
  // syntetická vlastná stopa priamo pred hráčom -> vstup na ňu = smrť
  p.trail.push(idx(N, 6, 5));
  g.trailOwner[idx(N, 6, 5)] = 1;
  p.trailStartX = 6; p.trailStartY = 5.5;
  const v0 = g.gridVersion;
  let dead = false;
  for (let f = 0; f < 20; f++) {
    g.update(DT);
    if (!p.alive) { dead = true; break; }
  }
  assert.ok(dead, 'človek zomrel na vlastnej stope');
  const evs = drain(g);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'death');
  assert.equal(evs[0].cause, 'self');
  assert.equal(g.gridVersion, v0 + 1);
  // zablokujeme celú mapu (žiadny kandidát nesplní neutralitu okolia)
  g.trailOwner.fill(1);
  let sawFail = false;
  for (let f = 0; f < 10; f++) {
    g.update(DT);
    if (!p.alive && p.respawnTimer === 0.2) { sawFail = true; break; }
  }
  assert.ok(sawFail, 'neúspešný pokus nastavil respawnTimer presne na 0.2');
  assert.equal(p.alive, false);
  assert.equal(g.gridVersion, v0 + 1, 'neúspešný pokus nemení grid');
  assert.deepEqual(drain(g), [], 'žiadny respawn event');
  // odblokujeme mapu -> po 0.2 s (12 frameov) sa oživí
  g.trailOwner.fill(0);
  let frames = -1;
  for (let f = 0; f < 60; f++) {
    g.update(DT);
    if (p.alive) { frames = f + 1; break; }
  }
  assert.ok(frames >= 10 && frames <= 14, 'oživenie po ~0.2 s (12 frameov), bolo ' + frames);
  const evs2 = drain(g);
  assert.equal(evs2.length, 1);
  assert.equal(evs2[0].type, 'respawn');
  assert.equal(evs2[0].playerId, 1);
  assert.equal(evs2[0].x, p.x);
  assert.equal(evs2[0].y, p.y);
  assert.equal(p.alive, true);
  assert.equal(p.territory, 1);
  assert.equal(countGrid(g, 1), 1);
  assert.equal(g.gridVersion, v0 + 2);
  assert.equal(p.respawnTimer, 0);
  checkInvariants(g);
});

// ============================================================================
// 8. INVARIANTY + VÝKON: náhodné hry
// ============================================================================
function randomSim(label, gameOpts, frames, checkEvery, dirRngSeed) {
  const g = PB.Core.createGame(gameOpts);
  const rng = PB.rng(dirRngSeed);
  const dirs = ['up', 'down', 'left', 'right'];
  const P = g.players.length;
  const allEvents = [];
  const counts = { capture: 0, death: 0, respawn: 0, roundwin: 0, deathBy: { self: 0, trail: 0, headon: 0 } };
  let maxAlive = 0, maxTerritory = 0, winAt = -1;
  let simNs = 0n;
  const t0 = process.hrtime.bigint();
  for (let f = 0; f < frames; f++) {
    // náhodné príkazy smeru (aj na mŕtvych / neplatné id -> majú sa ignorovať)
    const a = process.hrtime.bigint();
    const nDir = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < nDir; k++) {
      const pi = Math.floor(rng() * P);
      const dir = dirs[Math.floor(rng() * 4)];
      g.setDirection(g.players[pi], dir);
    }
    if (rng() < 0.02) g.setDirection(999, 'up');
    if (g.state === 'playing') g.update(DT);
    const b = process.hrtime.bigint();
    simNs += b - a;
    const evs = g.drainEvents();
    for (const e of evs) {
      allEvents.push(e);
      counts[e.type] = (counts[e.type] || 0) + 1;
      allFiniteNumbers(e, ['playerId', 'x', 'y']);
      if (e.type === 'death') {
        assert.ok(e.cause === 'self' || e.cause === 'trail' || e.cause === 'headon', 'cause valid');
        assert.ok(Number.isInteger(e.by) && e.by >= 0 && e.by <= P, 'by valid');
        assert.ok(Number.isInteger(e.lost) && e.lost >= 0, 'lost valid');
        counts.deathBy[e.cause]++;
      } else if (e.type === 'capture') {
        assert.ok(Number.isInteger(e.gained) && e.gained > 0, 'gained > 0');
        assert.ok(e.pct > 0 && e.pct <= 1, 'pct range');
      } else if (e.type === 'respawn') {
        assert.ok(Number.isInteger(e.playerId));
      } else if (e.type === 'roundwin') {
        assert.ok(e.pct > 0 && e.pct <= 1);
        winAt = f;
      } else {
        assert.fail('neznámy typ eventu: ' + e.type);
      }
    }
    if (f % checkEvery === 0 || f === frames - 1 || g.state === 'roundover') {
      checkInvariants(g);
      let alive = 0;
      for (const p of g.players) {
        if (p.alive) alive++;
        if (p.territory > maxTerritory) maxTerritory = p.territory;
      }
      if (alive > maxAlive) maxAlive = alive;
    }
    if (g.state === 'roundover') {
      assert.ok(winAt >= 0, 'roundover má roundwin event');
      assert.ok(g.winnerId >= 1 && g.winnerId <= P);
      const w = g.players[g.winnerId - 1];
      assert.ok(w.territory / (g.N * g.N) >= g.options.targetPct - 1e-9, 'víťaz dosiahol cieľ');
      // ďalšie update() sú no-op
      const snapElapsed = g.elapsed, snapVer = g.gridVersion;
      for (let k = 0; k < 30; k++) g.update(DT);
      assert.equal(g.elapsed, snapElapsed);
      assert.equal(g.gridVersion, snapVer);
      assert.deepEqual(g.drainEvents(), []);
      break;
    }
  }
  const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const simMs = Number(simNs) / 1e6;
  checkInvariants(g);
  assert.ok(allEvents.every((e) => Number.isFinite(e.x) && Number.isFinite(e.y)), 'žiadne NaN v eventoch');
  return {
    game: g, simMs, totalMs, counts, maxAlive, maxTerritory, winAt, events: allEvents,
    info: `${label}: sim ${simMs.toFixed(1)} ms (celkovo ${totalMs.toFixed(1)} ms), capture ${counts.capture}, death ${counts.death} (self ${counts.deathBy.self}, trail ${counts.deathBy.trail}, headon ${counts.deathBy.headon}), respawn ${counts.respawn}, maxAlive ${maxAlive}, maxTerr ${maxTerritory}`
  };
}

test('invarianty + výkon: 60 s random simulácia (size 120, 7 botov, 3600× update(1/60)) < 500 ms', () => {
  const r = randomSim('120/7b', { size: 120, botCount: 7, targetPct: 1.5, seed: 12345 }, 3600, 30, 4242);
  assert.equal(r.game.state, 'playing');
  assert.ok(Math.abs(r.game.elapsed - 60) < 1e-6, 'elapsed = 60 s, je ' + r.game.elapsed);
  assert.ok(r.simMs < 500, 'sim < 500 ms, bolo ' + r.simMs.toFixed(1) + ' ms');
  assert.ok(r.counts.death > 10, 'počas hry zomierali hráči');
  assert.ok(r.counts.respawn > 5, 'počas hry sa hráči oživovali');
  assert.ok(r.counts.capture > 0, 'počas hry sa zachytávalo územie');
  return r.info;
});

test('invarianty + výkon: 60 s random simulácia na malej mape (size 40, 2 boti, targetPct 0.4)', () => {
  const r = randomSim('40/2b', { size: 40, botCount: 2, targetPct: 0.4, seed: 777 }, 3600, 10, 9001);
  assert.ok(Math.abs(r.game.elapsed - 60) < 1e-6 || r.game.state === 'roundover');
  assert.ok(r.simMs < 500, 'sim < 500 ms, bolo ' + r.simMs.toFixed(1) + ' ms');
  assert.ok(r.counts.death > 10, 'počas hry zomierali hráči');
  assert.ok(r.counts.respawn > 5, 'počas hry sa hráči oživovali');
  if (r.game.state === 'playing') {
    assert.ok(r.counts.capture > 0, 'počas hry sa zachytávalo územie');
  }
  return r.info;
});

test('invarianty: malá mapa 40 / 2 boti / targetPct 0.4 s častými zmenami smeru všetkých hráčov', () => {
  const r = randomSim('40/2b-all', { size: 40, botCount: 2, targetPct: 0.4, seed: 2024 }, 3600, 5, 555);
  assert.ok(r.simMs < 500, 'sim < 500 ms, bolo ' + r.simMs.toFixed(1) + ' ms');
  return r.info;
});

// ============================================================================
// sumár
// ============================================================================
console.log('\n----------------------------------------');
console.log(`core-selfcheck: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('Zlyhania:');
  for (const f of failures) console.log(' - ' + f.name);
  process.exit(1);
}
