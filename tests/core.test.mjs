// tests/core.test.mjs – nezávislé testy simulácie Paper Box podľa DESIGN.md (sekcie 2 a 3)
// Spustenie: node tests/core.test.mjs   (alebo node --test tests/core.test.mjs)
// Testy používajú iba verejný kontrakt PB.Core.createGame(options) a verejné polia hráčov/hry/eventov.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/config.js';
import '../src/core.js';

const PB = globalThis.PB;
const CONFIG = PB.CONFIG;
const Core = PB.Core;

// Pri speed 5 a dt = 0.025 je n = ceil(5*0.025/0.2) = 1 podkrok, h = 0.025, pohyb 0.125 bunky za update.
// 8 updatov = presne 1 bunka.
const DT = 0.025;
const CELL_UPDATES = 8;

const DIR_NAMES = ['up', 'down', 'left', 'right'];
const DIR_VEC = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const OPP = { up: 'down', down: 'up', left: 'right', right: 'left' };
const CW = { up: 'right', right: 'down', down: 'left', left: 'up' };

// ---------- základné pomocné funkcie ----------
function mod(a, n) { return ((a % n) + n) % n; }
function near(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }
function idx(N, cx, cy) { return mod(cy, N) * N + mod(cx, N); }
function cellXY(N, cell) { const cx = cell % N; return { cx, cy: (cell - cx) / N }; }
// Pozn.: zámerne bez pomocného mod(_, N), aby presné hodnoty tesne pod celým číslom
// (napr. 8.999999999999996 po floating-point pohybe) nezaokrúhlili hore pri +N a %N.
function cellOfPos(N, x, y) {
  let cx = Math.floor(x) % N; if (cx < 0) cx += N;
  let cy = Math.floor(y) % N; if (cy < 0) cy += N;
  return cy * N + cx;
}
function cellCenter(N, cell) { const p = cellXY(N, cell); return { x: p.cx + 0.5, y: p.cy + 0.5 }; }
function neighbors(N, cell) {
  const { cx, cy } = cellXY(N, cell);
  return [idx(N, cx + 1, cy), idx(N, cx - 1, cy), idx(N, cx, cy + 1), idx(N, cx, cy - 1)];
}
function dirBetween(N, from, to) {
  const a = cellXY(N, from), b = cellXY(N, to);
  const dx = mod(b.cx - a.cx, N), dy = mod(b.cy - a.cy, N);
  if (dx === 1 && dy === 0) return 'right';
  if (dx === N - 1 && dy === 0) return 'left';
  if (dy === 1 && dx === 0) return 'down';
  if (dy === N - 1 && dx === 0) return 'up';
  throw new Error(`bunky ${from} a ${to} nie sú susedné`);
}
function perp(dir) { return (dir === 'left' || dir === 'right') ? 'up' : 'right'; }
function countId(grid, id) { let n = 0; for (let i = 0; i < grid.length; i++) if (grid[i] === id) n++; return n; }
function round9(v) { return Math.round(v * 1e9) / 1e9; }

function blobBox(game, id) {
  const N = game.N, g = game.grid;
  let x0 = N, y0 = N, x1 = -1, y1 = -1, count = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (g[y * N + x] === id) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        count++;
      }
    }
  }
  if (count === 0) return null;
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, count };
}
function blobCells(N, box) {
  const out = [];
  for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) out.push(idx(N, x, y));
  return out;
}

// Hra s malou mapou a explicitným seedom (seed je vždy zadaný).
function mk(opts = {}) {
  return Core.createGame(Object.assign({ size: 40, botCount: 0, seed: 24680 }, opts));
}

// ---------- kontrola tvaru eventov a invariantov ----------
function assertEventShape(ev, game) {
  const N = game.N, n = game.players.length;
  assert.ok(ev && typeof ev === 'object', 'event musí byť objekt');
  if (ev.type === 'capture') {
    assert.ok(Number.isInteger(ev.playerId) && ev.playerId >= 1 && ev.playerId <= n);
    assert.ok(Number.isInteger(ev.gained) && ev.gained >= 1, `gained=${ev.gained}`);
    assert.ok(Number.isFinite(ev.pct) && ev.pct >= 0 && ev.pct <= 1, `pct=${ev.pct}`);
    assert.ok(Number.isFinite(ev.x) && ev.x >= 0 && ev.x < N, `x=${ev.x}`);
    assert.ok(Number.isFinite(ev.y) && ev.y >= 0 && ev.y < N, `y=${ev.y}`);
  } else if (ev.type === 'death') {
    assert.ok(Number.isInteger(ev.playerId) && ev.playerId >= 1 && ev.playerId <= n);
    assert.ok(Number.isInteger(ev.by) && ev.by >= 0 && ev.by <= n);
    assert.ok(['trail', 'self', 'headon'].includes(ev.cause), `cause=${ev.cause}`);
    assert.ok(Number.isFinite(ev.x) && ev.x >= 0 && ev.x < N);
    assert.ok(Number.isFinite(ev.y) && ev.y >= 0 && ev.y < N);
    assert.ok(Number.isInteger(ev.lost) && ev.lost >= 0, `lost=${ev.lost}`);
  } else if (ev.type === 'respawn') {
    assert.ok(Number.isInteger(ev.playerId) && ev.playerId >= 1 && ev.playerId <= n);
    assert.ok(Number.isFinite(ev.x) && ev.x >= 0 && ev.x < N);
    assert.ok(Number.isFinite(ev.y) && ev.y >= 0 && ev.y < N);
  } else if (ev.type === 'roundwin') {
    assert.ok(Number.isInteger(ev.playerId) && ev.playerId >= 1 && ev.playerId <= n);
    assert.ok(Number.isFinite(ev.pct) && ev.pct >= 0 && ev.pct <= 1);
  } else {
    assert.fail(`neznámy typ eventu: ${ev.type}`);
  }
}

function assertCoreInvariants(game) {
  const N = game.N, n = game.players.length, total = N * N;
  assert.ok(['playing', 'roundover'].includes(game.state), `state=${game.state}`);
  assert.ok(game.winnerId === 0 || (Number.isInteger(game.winnerId) && game.winnerId >= 1 && game.winnerId <= n));
  assert.ok(Number.isFinite(game.elapsed) && game.elapsed >= 0, `elapsed=${game.elapsed}`);
  assert.equal(game.grid.length, total);
  assert.equal(game.trailOwner.length, total);
  assert.equal(game.players.length, n);

  const gridCounts = new Array(n + 1).fill(0);
  for (let i = 0; i < total; i++) {
    const id = game.grid[i];
    assert.ok(Number.isInteger(id) && id >= 0 && id <= n, `grid[${i}]=${id}`);
    if (id > 0) gridCounts[id]++;
    const o = game.trailOwner[i];
    assert.ok(Number.isInteger(o) && o >= 0 && o <= n, `trailOwner[${i}]=${o}`);
  }

  let totalTerritory = 0;
  const trailOwnerOf = new Map();
  for (let i = 0; i < n; i++) {
    const p = game.players[i];
    assert.equal(p.id, i + 1, 'players[i].id musí byť i + 1');
    assert.ok(Number.isFinite(p.x) && p.x >= 0 && p.x < N, `p${p.id}.x=${p.x}`);
    assert.ok(Number.isFinite(p.y) && p.y >= 0 && p.y < N, `p${p.id}.y=${p.y}`);
    assert.equal(typeof p.alive, 'boolean');
    assert.ok(DIR_NAMES.includes(p.dir), `p${p.id}.dir=${p.dir}`);
    assert.ok(Array.isArray(p.dirQueue) && p.dirQueue.length <= 2, `p${p.id}.dirQueue`);
    assert.ok(Number.isInteger(p.territory) && p.territory >= 0);
    assert.equal(p.territory, gridCounts[p.id], `territory hráča ${p.id} nesedí s gridom`);
    totalTerritory += p.territory;
    assert.ok(Number.isFinite(p.respawnTimer) && p.respawnTimer >= 0, `p${p.id}.respawnTimer=${p.respawnTimer}`);
    assert.ok(Number.isInteger(p.kills) && p.kills >= 0);
    assert.ok(Number.isInteger(p.deaths) && p.deaths >= 0);
    if (p.alive) {
      if (game.state === 'playing') {
        assert.equal(p.curCell, cellOfPos(N, p.x, p.y), `p${p.id}.curCell nesedí s pozíciou`);
      }
    } else {
      assert.equal(p.territory, 0, `mŕtvy hráč ${p.id} má územie`);
      assert.equal(p.trail.length, 0, `mŕtvy hráč ${p.id} má stopu`);
    }
    assert.ok(Array.isArray(p.trail));
    for (const cell of p.trail) {
      assert.ok(Number.isInteger(cell) && cell >= 0 && cell < total, `trail bunka ${cell}`);
      assert.equal(game.trailOwner[cell], p.id, `trailOwner[${cell}] má byť ${p.id}`);
      assert.notEqual(game.grid[cell], p.id, `bunka ${cell} je aj v stope aj vo vlastnom území hráča ${p.id}`);
      assert.ok(!trailOwnerOf.has(cell), `bunka ${cell} je v stopách viacerých hráčov`);
      trailOwnerOf.set(cell, p.id);
    }
    if (p.trail.length > 0) {
      assert.ok(Number.isFinite(p.trailStartX) && p.trailStartX >= 0 && p.trailStartX < N);
      assert.ok(Number.isFinite(p.trailStartY) && p.trailStartY >= 0 && p.trailStartY < N);
    }
  }
  assert.equal(totalTerritory, gridCounts.reduce((a, b) => a + b, 0), 'súčet territory != počet obsadených buniek');
  for (let cell = 0; cell < total; cell++) {
    if (game.trailOwner[cell] !== 0) {
      assert.equal(trailOwnerOf.get(cell), game.trailOwner[cell], `trailOwner[${cell}]=${game.trailOwner[cell]} nie je v žiadnej stope`);
    }
  }
}

// ---------- referenčná implementácia zachytenia podľa DESIGN 2.1 (iba na výpočet očakávaného stavu) ----------
function referenceCapture(N, gridBefore, playerId, trailCells) {
  const total = N * N;
  const g = Uint8Array.from(gridBefore);
  for (const c of trailCells) g[c] = playerId;
  const visited = new Uint8Array(total);
  const comps = [];
  for (let i = 0; i < total; i++) {
    if (visited[i] || g[i] === playerId) continue;
    const stack = [i];
    visited[i] = 1;
    const cells = [];
    let minIdx = i;
    while (stack.length) {
      const c = stack.pop();
      cells.push(c);
      if (c < minIdx) minIdx = c;
      for (const nb of neighbors(N, c)) {
        if (!visited[nb] && g[nb] !== playerId) { visited[nb] = 1; stack.push(nb); }
      }
    }
    comps.push({ cells, minIdx });
  }
  let outside = null;
  for (const c of comps) {
    if (!outside || c.cells.length > outside.cells.length ||
        (c.cells.length === outside.cells.length && c.minIdx < outside.minIdx)) outside = c;
  }
  let gained = trailCells.length;
  for (const c of comps) {
    if (c === outside) continue;
    for (const cell of c.cells) {
      if (g[cell] === 0) { g[cell] = playerId; gained++; }
    }
  }
  return { grid: g, gained };
}

// ---------- plánovanie cesty po bunkách (stav = bunka + smer, rešpektuje pravidlo žiadnych 180° obrátok) ----------
// Vráti pole smerov (každý prvok = jeden krok na susednú bunku) alebo null.
// isGoal(cell, dir) – dir je smer, ktorým hráč do bunky prišiel (stav na konci kroku).
function planMoves(N, startCell, startDir, isGoal, opts = {}) {
  const total = N * N * 4;
  const parent = new Int32Array(total).fill(-2);
  const via = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  const blocked = opts.blocked || null;
  const startKey = startCell * 4 + DIR_NAMES.indexOf(startDir);
  if (isGoal(startCell, startDir)) return [];
  parent[startKey] = -1;
  let qh = 0, qt = 0;
  queue[qt++] = startKey;
  let found = -1;
  while (qh < qt && found === -1) {
    const k = queue[qh++];
    const cell = k >> 2;
    const dir = DIR_NAMES[k & 3];
    const cx = cell % N, cy = (cell - cx) / N;
    for (let ni = 0; ni < 4; ni++) {
      const nd = DIR_NAMES[ni];
      if (nd === OPP[dir]) continue;
      const v = DIR_VEC[nd];
      const nc = mod(cy + v.y, N) * N + mod(cx + v.x, N);
      const goal = isGoal(nc, nd);
      if (!goal && blocked && blocked.has(nc)) continue;
      const nk = nc * 4 + ni;
      if (parent[nk] !== -2) continue;
      parent[nk] = k;
      via[nk] = ni;
      if (goal) { found = nk; break; }
      queue[qt++] = nk;
    }
  }
  if (found === -1) return null;
  const moves = [];
  let k = found;
  while (parent[k] !== -1) { moves.push(DIR_NAMES[via[k]]); k = parent[k]; }
  moves.reverse();
  return moves;
}

// Ako planMoves, ale cesta nesmie opakovane navštíviť bunku mimo vlastného blobu a vlastný blob
// smie byť iba na začiatku (prípadne ako cieľová bunka na konci).
function planSimplePath(N, startCell, startDir, isGoal, baseBlocked, ownBlobCells) {
  const blocked = new Set(baseBlocked || []);
  for (let attempt = 0; attempt < 16; attempt++) {
    const moves = planMoves(N, startCell, startDir, isGoal, { blocked });
    if (!moves) return null;
    const cells = [startCell];
    let c = startCell;
    for (const d of moves) {
      const { cx, cy } = cellXY(N, c);
      const v = DIR_VEC[d];
      c = idx(N, cx + v.x, cy + v.y);
      cells.push(c);
    }
    const seen = new Set([startCell]);
    let left = !ownBlobCells || !ownBlobCells.has(startCell);
    let bad = -1;
    for (let i = 1; i < cells.length; i++) {
      const cell = cells[i];
      const inOwn = ownBlobCells && ownBlobCells.has(cell);
      if (inOwn) {
        if (left && i !== cells.length - 1) { bad = cell; break; }
      } else {
        left = true;
        if (seen.has(cell)) { bad = cell; break; }
      }
      seen.add(cell);
    }
    if (bad === -1) return moves;
    if (blocked.has(bad)) return null;
    blocked.add(bad);
  }
  return null;
}

// Presne `steps` krokov v rámci allowedCells zo stavu (startCell, startDir) do (targetCell, targetDir).
function planExactManeuver(N, startCell, startDir, targetCell, targetDir, steps, allowedCells) {
  const key = (cell, dir) => cell * 4 + DIR_NAMES.indexOf(dir);
  let cur = new Map();
  cur.set(key(startCell, startDir), -1);
  const layers = [cur];
  for (let t = 1; t <= steps; t++) {
    const next = new Map();
    for (const k of cur.keys()) {
      const cell = k >> 2;
      const dir = DIR_NAMES[k & 3];
      const cx = cell % N, cy = (cell - cx) / N;
      for (const nd of DIR_NAMES) {
        if (nd === OPP[dir]) continue;
        const v = DIR_VEC[nd];
        const nc = mod(cy + v.y, N) * N + mod(cx + v.x, N);
        if (!allowedCells.has(nc)) continue;
        const nk = nc * 4 + DIR_NAMES.indexOf(nd);
        if (!next.has(nk)) next.set(nk, k);
      }
    }
    layers.push(next);
    cur = next;
    if (cur.size === 0) return null;
  }
  const goalKey = key(targetCell, targetDir);
  if (!layers[steps].has(goalKey)) return null;
  const moves = [];
  let k = goalKey;
  for (let t = steps; t >= 1; t--) {
    moves.push(DIR_NAMES[k & 3]);
    k = layers[t].get(k);
  }
  moves.reverse();
  return moves;
}

// ---------- vykonávanie krokov ----------
// Posunie všetkých uvedených hráčov o 1 bunku (8 updatov dt=0.025 pri speed 5).
function stepCellSync(game, actors, collector) {
  for (const [player, dir] of actors) game.setDirection(player, dir);
  for (let i = 0; i < CELL_UPDATES; i++) {
    game.update(DT);
    if (collector) {
      const evs = game.drainEvents();
      for (const ev of evs) collector.push(ev);
    }
  }
}

// Slučka 1x1 bunka okolo stredovej bunky blobu (bezpečne zostáva vo vlastnom území).
function loopDirsOf(player) {
  const d1 = perp(player.dir);
  const d2 = CW[d1];
  return [d1, d2, OPP[d1], OPP[d2]];
}
// Bunky, v ktorých sa hráč počas slučky pohybuje (2x2 blok pri strede blobu).
function loopCellsOfBlob(N, box) {
  const cxs = [box.x0 + Math.floor(box.w / 2), box.x0 + Math.floor(box.w / 2) + 1];
  const cys = [box.y0 + Math.floor(box.h / 2), box.y0 + Math.floor(box.h / 2) + 1];
  const out = [];
  for (const x of cxs) for (const y of cys) out.push(idx(N, x, y));
  return out;
}

// ---------- obdĺžnikový výlet (speed 5, dt 0.025 → 1 update = 0.125 bunky, 1 bunka = 8 updatov) ----------
// legs = [[dir, bunky], ...]; hráč začína v strede blobu (bunka) a smer musí byť vľavo/rovno, nikdy 180°.
function runRect(game, legs, opts = {}) {
  const N = game.N;
  const p = game.players[0];
  const res = {
    events: [], captures: [], deaths: [], rwins: [],
    updates: 0, maxTrail: 0, firstTrail: null, gridChangeAt: [],
  };
  let prevGrid = Uint8Array.from(game.grid);
  let prevTrail = p.trail.slice();
  let prevVersion = game.gridVersion;
  let prevPx = p.x, prevPy = p.y;
  outer:
  for (const [dir, cells] of legs) {
    game.setDirection(1, dir);
    for (let u = 0; u < cells * CELL_UPDATES; u++) {
      prevGrid = Uint8Array.from(game.grid);
      prevTrail = p.trail.slice();
      prevVersion = game.gridVersion;
      prevPx = p.x;
      prevPy = p.y;
      game.update(DT);
      res.updates++;
      let changed = false;
      for (let i = 0; i < prevGrid.length; i++) if (prevGrid[i] !== game.grid[i]) { changed = true; break; }
      if (changed) {
        res.gridChangeAt.push({ update: res.updates, before: prevVersion, after: game.gridVersion });
      }
      if (p.trail.length > res.maxTrail) res.maxTrail = p.trail.length;
      if (!res.firstTrail && p.trail.length > 0) {
        res.firstTrail = { x: p.x, y: p.y, px: prevPx, py: prevPy, sx: p.trailStartX, sy: p.trailStartY, len: p.trail.length };
      }
      if (opts.drain !== false) {
        const evs = game.drainEvents();
        for (const ev of evs) {
          res.events.push(ev);
          if (ev.type === 'capture') {
            const entry = { ev, px: p.x, py: p.y, trailLen: prevTrail.length, prevTerritory: countId(prevGrid, ev.playerId) };
            if (opts.reference !== false) entry.ref = referenceCapture(N, prevGrid, ev.playerId, prevTrail);
            res.captures.push(entry);
          }
          if (ev.type === 'death') res.deaths.push(ev);
          if (ev.type === 'roundwin') res.rwins.push(ev);
        }
      }
      if (game.state !== 'playing' || !p.alive) break outer;
    }
  }
  return res;
}

function rectLegsFor(game) {
  const p = game.players[0];
  const vertical = (p.dir === 'left' || p.dir === 'right');
  return {
    vertical,
    legs: vertical
      ? [['up', 6], ['right', 6], ['down', 6], ['left', 6]]
      : [['right', 6], ['up', 6], ['left', 6], ['down', 6]],
  };
}

// Zabitie človeka vlastnou stopou (speed 5, dt 0.025, botCount 0).
// Vráti bunku, v ktorej hráč zomrel (vstúpil na ňu).
function selfKillHuman(game, collector) {
  const N = game.N;
  const p = game.players[0];
  const startCell = cellOfPos(N, p.x, p.y);
  const d1 = perp(p.dir);
  const d2 = CW[d1];
  const legs = [[d1, 4], [d2, 1], [OPP[d1], 1], [OPP[d2], 1]];
  for (const [dir, cells] of legs) {
    for (let i = 0; i < cells; i++) stepCellSync(game, [[p, dir]], collector);
  }
  const v = DIR_VEC[d1];
  return idx(N, cellXY(N, startCell).cx + v.x * 3, cellXY(N, startCell).cy + v.y * 3);
}

function roundEvent(ev) {
  const out = {};
  for (const k of Object.keys(ev)) out[k] = typeof ev[k] === 'number' ? round9(ev[k]) : ev[k];
  return out;
}

function snapshot(game) {
  return {
    N: game.N, round: game.round, state: game.state, winnerId: game.winnerId,
    elapsed: round9(game.elapsed), gridVersion: game.gridVersion,
    grid: Array.from(game.grid), trailOwner: Array.from(game.trailOwner),
    players: game.players.map((p) => ({
      id: p.id, name: p.name, color: p.color, isBot: p.isBot, speed: round9(p.speed),
      x: round9(p.x), y: round9(p.y), dir: p.dir, dirQueue: Array.from(p.dirQueue),
      alive: p.alive, respawnTimer: round9(p.respawnTimer), territory: p.territory,
      trail: Array.from(p.trail),
      trailStart: p.trail.length ? [round9(p.trailStartX), round9(p.trailStartY)] : null,
      curCell: p.curCell, kills: p.kills, deaths: p.deaths,
    })),
  };
}

function assertSpawnBlob(game, p, expectedSize) {
  const N = game.N;
  const box = blobBox(game, p.id);
  assert.ok(box, `hráč ${p.id} nemá žiadne bunky`);
  assert.equal(box.count, box.w * box.h, 'štartovacia plocha musí byť plný obdĺžnik');
  if (expectedSize) {
    assert.equal(box.w, expectedSize);
    assert.equal(box.h, expectedSize);
  }
  const m = game.options.spawnMargin;
  assert.ok(box.x0 >= m, `blob x0=${box.x0} < margin ${m}`);
  assert.ok(box.x0 + box.w <= N - m, `blob presahuje pravý okraj (x0=${box.x0}, w=${box.w}, N=${N})`);
  assert.ok(box.y0 >= m, `blob y0=${box.y0} < margin ${m}`);
  assert.ok(box.y0 + box.h <= N - m, `blob presahuje dolný okraj (y0=${box.y0}, h=${box.h}, N=${N})`);
  assert.ok(near(p.x, box.x0 + box.w / 2, 1e-9), `p.x=${p.x} != stred blobu ${box.x0 + box.w / 2}`);
  assert.ok(near(p.y, box.y0 + box.h / 2, 1e-9), `p.y=${p.y} != stred blobu ${box.y0 + box.h / 2}`);
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      assert.equal(game.grid[y * N + x], p.id, `bunka (${x},${y}) blobu hráča ${p.id}`);
    }
  }
  return box;
}

// =====================================================================================
// 1. createGame – defaulty, štruktúra, štartovacie bloby
// =====================================================================================
test('1. createGame: defaulty, štruktúra hry a hráčov, štartovacie bloby', () => {
  const g = Core.createGame({});
  assert.equal(g.N, CONFIG.GRID);
  assert.equal(g.round, 1);
  assert.equal(g.state, 'playing');
  assert.equal(g.winnerId, 0);
  assert.equal(g.elapsed, 0);
  assert.equal(g.players.length, 1 + CONFIG.BOT_COUNT);
  assert.ok(Number.isInteger(g.gridVersion));

  const o = g.options;
  assert.equal(o.seed, 12345);
  assert.equal(o.round, 1);
  assert.equal(o.size, CONFIG.GRID);
  assert.equal(o.botCount, CONFIG.BOT_COUNT);
  assert.equal(o.targetPct, CONFIG.TARGET_PCT);
  assert.equal(o.botSpeed, CONFIG.BOT_SPEED_BASE);
  assert.equal(o.humanSpeed, CONFIG.HUMAN_SPEED);
  assert.equal(o.humanBlob, CONFIG.HUMAN_BLOB);
  assert.equal(o.botBlobMin, CONFIG.BOT_BLOB_MIN);
  assert.equal(o.botBlobMax, CONFIG.BOT_BLOB_MAX);
  assert.equal(o.respawnHuman, CONFIG.RESPAWN_HUMAN);
  assert.equal(o.respawnBotMin, CONFIG.RESPAWN_BOT_MIN);
  assert.equal(o.respawnBotMax, CONFIG.RESPAWN_BOT_MAX);
  assert.equal(o.spawnMinDistHuman, CONFIG.SPAWN_MIN_DIST_HUMAN);
  assert.equal(o.spawnMinDistBot, CONFIG.SPAWN_MIN_DIST_BOT);
  assert.equal(o.spawnMargin, CONFIG.SPAWN_MARGIN);

  assert.ok(g.grid instanceof Uint8Array);
  assert.ok(g.trailOwner instanceof Uint8Array);
  assert.equal(g.grid.length, g.N * g.N);
  assert.equal(g.trailOwner.length, g.N * g.N);
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0);

  // hráči a ich polia
  const human = g.players[0];
  assert.equal(human.id, 1);
  assert.equal(human.isBot, false);
  assert.equal(human.name, 'Ty');
  assert.equal(human.color, CONFIG.COLORS.HUMAN);
  assert.equal(human.speed, CONFIG.HUMAN_SPEED);
  const seenNames = new Set(), seenColors = new Set();
  for (let i = 0; i < g.players.length; i++) {
    const p = g.players[i];
    assert.equal(p.id, i + 1);
    assert.equal(p.alive, true);
    assert.equal(p.respawnTimer, 0);
    assert.deepEqual(Array.from(p.trail), []);
    assert.equal(p.kills, 0);
    assert.equal(p.deaths, 0);
    assert.ok(Array.isArray(p.dirQueue) && p.dirQueue.length === 0);
    assert.ok(DIR_NAMES.includes(p.dir), `neplatný smer ${p.dir}`);
    if (i > 0) {
      assert.equal(p.isBot, true);
      assert.equal(p.speed, CONFIG.BOT_SPEED_BASE);
      assert.ok(CONFIG.BOT_NAMES.includes(p.name), `meno bota ${p.name} nie je z CONFIG.BOT_NAMES`);
      assert.ok(CONFIG.COLORS.BOTS.includes(p.color), `farba bota ${p.color} nie je z CONFIG.COLORS.BOTS`);
      assert.ok(!seenNames.has(p.name), `duplicitné meno bota ${p.name}`);
      assert.ok(!seenColors.has(p.color), `duplicitná farba bota ${p.color}`);
      seenNames.add(p.name);
      seenColors.add(p.color);
    }
  }

  // štartovacie bloby
  const hbox = assertSpawnBlob(g, human, CONFIG.HUMAN_BLOB);
  assert.equal(hbox.count, CONFIG.HUMAN_BLOB * CONFIG.HUMAN_BLOB);
  assert.equal(human.territory, CONFIG.HUMAN_BLOB * CONFIG.HUMAN_BLOB);
  assert.equal(human.curCell, cellOfPos(g.N, human.x, human.y));
  for (let i = 1; i < g.players.length; i++) {
    const p = g.players[i];
    const bbox = assertSpawnBlob(g, p, 0);
    assert.ok(bbox.w >= CONFIG.BOT_BLOB_MIN && bbox.w <= CONFIG.BOT_BLOB_MAX, `šírka blobu bota ${bbox.w}`);
    assert.ok(bbox.h >= CONFIG.BOT_BLOB_MIN && bbox.h <= CONFIG.BOT_BLOB_MAX, `výška blobu bota ${bbox.h}`);
    assert.equal(p.territory, bbox.w * bbox.h);
    assert.equal(p.curCell, cellOfPos(g.N, p.x, p.y));
  }
  assertCoreInvariants(g);

  // botCount: 0
  const g0 = mk({ seed: 1234, size: 40, botCount: 0 });
  assert.equal(g0.players.length, 1);
  assert.equal(g0.players[0].id, 1);
  assert.equal(g0.options.botCount, 0);
  assert.equal(countId(g0.grid, 1), 25);
  assertCoreInvariants(g0);

  // size sa oreže aspoň na 20
  const gs = mk({ seed: 4321, size: 12, botCount: 0 });
  assert.equal(gs.N, 20);
  assert.equal(gs.grid.length, 400);
  assert.equal(gs.trailOwner.length, 400);
  assertSpawnBlob(gs, gs.players[0], 5);
  assertCoreInvariants(gs);
});

// =====================================================================================
// 2. setDirection
// =====================================================================================
test('2. setDirection: platné/neplatné smery, 180°, fronta max 2, mŕtvy hráč, roundover', () => {
  const g = mk({ seed: 2001, size: 40, botCount: 0, humanSpeed: 4 });
  const p = g.players[0];
  const d0 = p.dir;
  assert.deepEqual(Array.from(p.dirQueue), []);

  // neplatné smery a neexistujúci hráči sa ignorujú
  for (const bad of ['north', 'UP', '', null, undefined, 0, 1, {}, []]) {
    g.setDirection(p, bad);
    g.setDirection(1, bad);
  }
  g.setDirection(99, 'up');
  g.setDirection(0, 'up');
  g.setDirection(-1, 'left');
  g.setDirection(null, 'up');
  g.setDirection(undefined, 'up');
  assert.equal(p.dir, d0);
  assert.deepEqual(Array.from(p.dirQueue), [], 'neplatné smery sa nesmú pridať do fronty');

  // rovnaký smer sa ignoruje (ako objekt aj ako id)
  g.setDirection(p, d0);
  g.setDirection(1, d0);
  assert.deepEqual(Array.from(p.dirQueue), []);
  assert.equal(p.dir, d0);

  // 180° obrátka sa ignoruje
  g.setDirection(p, OPP[d0]);
  g.setDirection(1, OPP[d0]);
  assert.deepEqual(Array.from(p.dirQueue), []);
  assert.equal(p.dir, d0);

  // kolmý smer sa pridá do fronty
  const perp1 = perp(d0);               // kolmý na d0
  const perp2 = OPP[perp1];             // druhý kolmý na d0 (= protismer perp1)
  g.setDirection(p, perp1);             // ako objekt
  assert.deepEqual(Array.from(p.dirQueue), [perp1]);
  // protismer voči poslednému v fronte (ref = perp1) sa ignoruje
  g.setDirection(1, perp2);
  assert.deepEqual(Array.from(p.dirQueue), [perp1]);
  // rovnaký ako posledný v fronte sa ignoruje
  g.setDirection(p, perp1);
  assert.deepEqual(Array.from(p.dirQueue), [perp1]);
  // druhý platný smer (aby bola fronta plná): OPP[d0] je kolmý na perp1
  g.setDirection(1, OPP[d0]);
  assert.deepEqual(Array.from(p.dirQueue), [perp1, OPP[d0]]);
  // fronta je plná (max 2) – ďalší platný smer sa ignoruje
  g.setDirection(p, perp2);
  assert.deepEqual(Array.from(p.dirQueue), [perp1, OPP[d0]]);
  g.setDirection(p, d0);
  assert.deepEqual(Array.from(p.dirQueue), [perp1, OPP[d0]]);

  // fronta sa vyberá v poradí (dt 0.05, speed 4 → 1 podkrok 0.2 bunky na update)
  g.update(0.05);
  assert.equal(p.dir, perp1);
  assert.deepEqual(Array.from(p.dirQueue), [OPP[d0]]);
  g.update(0.05);
  assert.equal(p.dir, OPP[d0]);
  assert.deepEqual(Array.from(p.dirQueue), []);
  assert.equal(p.alive, true);

  // mŕtvy hráč: setDirection sa ignoruje
  const gd = mk({ seed: 2002, size: 40, botCount: 0, humanSpeed: 5, respawnHuman: 0.5 });
  const pd = gd.players[0];
  selfKillHuman(gd);
  assert.equal(pd.alive, false);
  assert.deepEqual(Array.from(pd.dirQueue), [], 'smrť musí vyprázdniť dirQueue');
  const deadDir = pd.dir;
  gd.setDirection(1, perp(deadDir));
  gd.setDirection(pd, CW[deadDir]);
  gd.setDirection(pd, 'up');
  gd.setDirection(pd, 'left');
  gd.setDirection(1, 'right');
  assert.deepEqual(Array.from(pd.dirQueue), [], 'mŕtvemu hráčovi sa nesmie pridať smer');
  assert.equal(pd.dir, deadDir);

  // po roundover: setDirection sa ignoruje
  const gw = mk({ seed: 2003, size: 40, botCount: 0, humanSpeed: 5, targetPct: 0.02 });
  const { legs } = rectLegsFor(gw);
  const res = runRect(gw, legs);
  assert.equal(gw.state, 'roundover');
  const pw = gw.players[0];
  const winDir = pw.dir;
  assert.deepEqual(Array.from(pw.dirQueue), []);
  gw.setDirection(1, perp(winDir));
  gw.setDirection(pw, CW[winDir]);
  gw.setDirection(pw, OPP[winDir]);
  assert.deepEqual(Array.from(pw.dirQueue), [], 'po roundover sa nesmie pridať smer');
  assert.equal(pw.dir, winDir);
});

// =====================================================================================
// 3. Pohyb – rýchlosť, wraparound, zmena smeru
// =====================================================================================
test('3. pohyb: rýchlosť speed, zmena smeru, wraparound cez okraj', () => {
  // rýchlosť 4 bunky/s → po 1 s presne +4 bunky v smere
  const g = mk({ seed: 301, size: 40, botCount: 0, humanSpeed: 4 });
  const p = g.players[0];
  assert.equal(p.speed, 4);
  const x0 = p.x, y0 = p.y;
  const d1 = perp(p.dir);                    // kolmý na počiatočný smer → prijme sa hneď
  g.setDirection(p, d1);
  assert.deepEqual(Array.from(p.dirQueue), [d1]);
  for (let i = 0; i < 20; i++) g.update(0.05);   // 1 s, každý update 1 podkrok 0.2 bunky
  const v1 = DIR_VEC[d1];
  assert.ok(near(p.x, x0 + v1.x * 4, 1e-9), `po 1 s: x=${p.x}, čakané ${x0 + v1.x * 4}`);
  assert.ok(near(p.y, y0 + v1.y * 4, 1e-9), `po 1 s: y=${p.y}, čakané ${y0 + v1.y * 4}`);
  assert.equal(p.dir, d1);
  assert.deepEqual(Array.from(p.dirQueue), []);
  assert.equal(p.trail.length, 2, 'po 4 bunkách z 5x5 blobu má byť stopa dlhá 2 bunky');
  assert.equal(p.alive, true);

  // zmena smeru sa prejaví
  const d2 = CW[d1];
  g.setDirection(1, d2);
  assert.deepEqual(Array.from(p.dirQueue), [d2]);
  for (let i = 0; i < 5; i++) g.update(0.05);    // 1 bunka
  const v2 = DIR_VEC[d2];
  assert.equal(p.dir, d2);
  assert.deepEqual(Array.from(p.dirQueue), []);
  assert.ok(near(p.x, x0 + v1.x * 4 + v2.x * 1, 1e-9), `po zmene smeru: x=${p.x}`);
  assert.ok(near(p.y, y0 + v1.y * 4 + v2.y * 1, 1e-9), `po zmene smeru: y=${p.y}`);
  assert.equal(p.trail.length, 3);
  assert.equal(p.alive, true);

  // wraparound cez okraj: rovný pohyb 40 buniek (10 s po 0.2 bunky) → presne mod 40
  const g2 = mk({ seed: 302, size: 40, botCount: 0, humanSpeed: 4, targetPct: 0.9 });
  const p2 = g2.players[0];
  const x1 = p2.x, y1 = p2.y;
  const horizontal = (p2.dir === 'up' || p2.dir === 'down');
  const dir = horizontal ? 'right' : 'down';    // kolmý na počiatočný smer
  g2.setDirection(1, dir);
  let wrapped = false;
  let prev = horizontal ? p2.x : p2.y;
  for (let i = 0; i < 200; i++) {
    g2.update(0.05);
    assert.equal(p2.alive, true, `hráč zomrel pri rovnom pohybe (krok ${i + 1})`);
    const dist = 0.2 * (i + 1);
    const expX = horizontal ? mod(x1 + dist, 40) : x1;
    const expY = horizontal ? y1 : mod(y1 + dist, 40);
    assert.ok(near(p2.x, expX, 1e-9), `krok ${i + 1}: x=${p2.x}, čakané ${expX}`);
    assert.ok(near(p2.y, expY, 1e-9), `krok ${i + 1}: y=${p2.y}, čakané ${expY}`);
    const cur = horizontal ? p2.x : p2.y;
    if (cur < prev - 1e-9) wrapped = true;
    prev = cur;
  }
  assert.ok(wrapped, 'pohyb nikdy neprešiel cez okraj (39.x → 0.x)');
  assert.ok(near(p2.x, x1, 1e-9) && near(p2.y, y1, 1e-9), 'po 40 bunkách musí byť hráč späť na štarte');
  assert.equal(p2.territory, 60, 'obtočenie okolo mapy zachytí stopu (25 + 35)');
  assertCoreInvariants(g2);
});

// =====================================================================================
// 4. Stopa a zachytenie obdĺžnikom
// =====================================================================================
test('4. stopa a zachytenie obdĺžnikom: gained, grid, territory, trail, trailStart', () => {
  const g = mk({ seed: 777001, size: 40, botCount: 0, humanSpeed: 5 });
  const N = g.N, p = g.players[0];
  const box = blobBox(g, 1);
  const tx = box.x0, ty = box.y0;
  const { vertical, legs } = rectLegsFor(g);
  const res = runRect(g, legs);

  // trailStartX/Y = presná pozícia v momente vstupu na prvú bunku stopy:
  // musí ležať na úseku medzi pozíciou pred podkrokom vstupu a pozíciou po ňom (vrátane hranice bunky).
  assert.ok(res.firstTrail, 'stopa nikdy nezačala');
  assert.equal(res.firstTrail.len, 1);
  const ft = res.firstTrail;
  for (const axis of ['x', 'y']) {
    const a = axis === 'x' ? ft.px : ft.py;
    const b = axis === 'x' ? ft.x : ft.y;
    const s = axis === 'x' ? ft.sx : ft.sy;
    assert.ok(Number.isFinite(s), `trailStart${axis.toUpperCase()} musí byť číslo (${s})`);
    assert.ok(s >= Math.min(a, b) - 1e-9 && s <= Math.max(a, b) + 1e-9,
      `trailStart${axis.toUpperCase()}=${s} musí ležať medzi ${a} (pred) a ${b} (po) – moment vstupu na prvú bunku stopy`);
  }
  assert.equal(res.maxTrail, 19, 'stopa pred uzavretím má mať 19 buniek');
  // presná hrana, kde hráč prekročil z vlastného blobu do prvej bunky stopy
  const expStartX = vertical ? tx + 2.5 : tx + 5.0;
  const expStartY = vertical ? ty : ty + 2.5;
  assert.ok(near(ft.sx, expStartX, 1e-9), `trailStartX=${ft.sx} != presná hrana ${expStartX}`);
  assert.ok(near(ft.sy, expStartY, 1e-9), `trailStartY=${ft.sy} != presná hrana ${expStartY}`);

  // jediný capture event s presnými hodnotami
  assert.deepEqual(res.events.map((e) => e.type), ['capture']);
  assert.equal(res.captures.length, 1);
  const cap = res.captures[0];
  assert.equal(cap.ev.playerId, 1);
  assert.equal(cap.ev.gained, 40);
  assert.equal(cap.trailLen, 19);
  assert.equal(cap.prevTerritory, 25);
  assert.equal(cap.ref.gained, 40);
  assert.ok(near(cap.ev.pct, 65 / 1600, 1e-9), `pct=${cap.ev.pct}`);
  const expX = vertical ? tx + 4.875 : tx + 2.5;
  const expY = vertical ? ty + 2.5 : ty;
  assert.ok(near(cap.ev.x, expX, 1e-9), `event.x=${cap.ev.x} != ${expX}`);
  assert.ok(near(cap.ev.y, expY, 1e-9), `event.y=${cap.ev.y} != ${expY}`);
  assert.ok(near(cap.px, expX, 1e-9), `pozícia hráča pri zachytení x=${cap.px} != ${expX}`);
  assert.ok(near(cap.py, expY, 1e-9), `pozícia hráča pri zachytení y=${cap.py} != ${expY}`);

  // grid presne zodpovedá referenčnému flood-fillu
  assert.deepEqual(Array.from(g.grid), Array.from(cap.ref.grid));
  assert.equal(p.territory, 65);
  assert.equal(countId(g.grid, 1), 65);
  assert.equal(p.trail.length, 0, 'po zachytení musí byť stopa prázdna');
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0, 'trailOwner musí byť vyčistený');
  assert.equal(p.alive, true);

  // konkrétne bunky: vnútro je zachytené, vonkajšok zostal neutrálny
  assert.equal(g.grid[idx(N, tx + 6, ty)], 1, 'vnútorná neutrálna bunka musí byť zachytená');
  assert.equal(g.grid[idx(N, tx + 8, ty + 3)], 0, 'bunka mimo slučky zostáva neutrálna');
  assert.equal(g.grid[idx(N, tx + 1, mod(ty - 3, N))], 0, 'bunka vľavo mimo slučky zostáva neutrálna');
  assertCoreInvariants(g);
});

// =====================================================================================
// 5. Stopa cez územie súpera
// =====================================================================================
test('5. stopa sa ťahá cez územie súpera a uzavrie sa na vlastnom', () => {
  const g = mk({ seed: 505, size: 40, botCount: 1, humanSpeed: 5, botSpeed: 5 });
  const N = g.N;
  const H = g.players[0], B = g.players[1];
  const hbox = blobBox(g, 1), bbox = blobBox(g, 2);
  assert.ok(hbox && bbox);
  const hBlob = new Set(blobCells(N, hbox));
  const bBlob = new Set(blobCells(N, bbox));
  const bInit = B.territory;
  assert.equal(bInit, bbox.w * bbox.h);
  const loopDirs = loopDirsOf(B);
  const events = [];
  let step = 0;

  // 1) cesta na rohovú bunku bota (mimo 2x2 oblasti, kde sa bot točí)
  const target = idx(N, bbox.x0, bbox.y0);
  const blockedOut = new Set();
  for (const c of bBlob) if (c !== target) blockedOut.add(c);
  const startCell = cellOfPos(N, H.x, H.y);
  const movesOut = planSimplePath(N, startCell, H.dir, (cell) => cell === target, blockedOut, hBlob);
  assert.ok(movesOut, 'nenašla sa cesta z blobu človeka k územiu bota');
  for (const d of movesOut) {
    stepCellSync(g, [[H, d], [B, loopDirs[step % 4]]], events);
    step++;
  }
  assert.equal(events.length, 0, 'počas cesty k botovi nesmie vzniknúť event');
  assert.equal(cellOfPos(N, H.x, H.y), target);
  assert.equal(H.alive, true);
  assert.equal(B.alive, true);

  // bunka cudzieho územia je v stope hráča a označená v trailOwner, územie súpera sa nezmenšilo
  assert.equal(H.trail[H.trail.length - 1], target, 'cieľová cudzia bunka musí byť na konci stopy');
  assert.ok(H.trail.includes(target));
  assert.equal(g.trailOwner[target], 1, 'trailOwner[cudzia bunka] musí byť hráč 1');
  assert.equal(g.grid[target], 2, 'grid[cudzia bunka] musí byť stále 2');
  for (const c of H.trail) assert.notEqual(g.grid[c], 1, 'stopa nesmie obsahovať vlastnú bunku');
  assert.equal(B.territory, bInit, 'územie súpera sa počas ťahania stopy nesmie zmenšiť');
  assert.equal(countId(g.grid, 2), bInit);
  assert.equal(B.trail.length, 0);
  assert.equal(H.territory, 25);
  assert.ok(H.trail.length > 0);
  assertCoreInvariants(g);

  // 2) návrat na vlastné územie → uzavretie
  const blockedHome = new Set(H.trail);
  for (const c of bBlob) blockedHome.add(c);
  const curCell = cellOfPos(N, H.x, H.y);
  const movesHome = planSimplePath(N, curCell, H.dir, (cell) => g.grid[cell] === 1, blockedHome, hBlob);
  assert.ok(movesHome, 'nenašla sa cesta z územia bota späť domov');
  let prevGrid = null, prevTrail = null;
  for (let i = 0; i < movesHome.length; i++) {
    if (i === movesHome.length - 1) {
      prevGrid = Uint8Array.from(g.grid);
      prevTrail = H.trail.slice();
    }
    stepCellSync(g, [[H, movesHome[i]], [B, loopDirs[step % 4]]], events);
    step++;
  }
  assert.equal(events.length, 1, `čakal sa 1 capture event, prišlo: ${events.map((e) => e.type)}`);
  const ev = events[0];
  assertEventShape(ev, g);
  assert.equal(ev.type, 'capture');
  assert.equal(ev.playerId, 1);
  assert.ok(prevTrail.length > 0);
  const ref = referenceCapture(N, prevGrid, 1, prevTrail);
  assert.equal(ev.gained, ref.gained, `gained=${ev.gained} != referenčný ${ref.gained}`);
  assert.deepEqual(Array.from(g.grid), Array.from(ref.grid), 'grid po uzavretí musí zodpovedať flood-fillu');
  assert.equal(H.territory, 25 + ref.gained);
  assert.equal(countId(g.grid, 1), H.territory);
  assert.equal(H.trail.length, 0);
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0);
  assert.ok(near(ev.pct, H.territory / (N * N), 1e-9), `pct=${ev.pct}`);
  const ownCell = cellOfPos(N, H.x, H.y);
  assert.equal(g.grid[ownCell], 1);
  assert.equal(cellOfPos(N, ev.x, ev.y), ownCell, 'event.x/y musí ležať v bunke vstupu na vlastné územie');

  // bota sa to nedotklo – jeho bunky, po ktorých stopa nešla, zostávajú botovi;
  // bunka (bunky) bota, cez ktoré stopa šla, sa stali územím hráča 1 (pravidlo 2.1 bod 1: bunky stopy = jeho územie)
  assert.equal(B.alive, true);
  const trailSet = new Set(prevTrail);
  let botCellsOnTrail = 0, botCellsKept = 0;
  for (let i = 0; i < g.grid.length; i++) {
    if (prevGrid[i] === 2 && g.grid[i] === 1) {
      assert.ok(trailSet.has(i), 'bota môže stratiť iba bunky, cez ktoré šla stopa');
      botCellsOnTrail++;
    }
    if (prevGrid[i] === 2 && g.grid[i] === 2) botCellsKept++;
    if (prevGrid[i] === 2) assert.ok(g.grid[i] === 2 || g.grid[i] === 1, 'bunka bota nemôže byť neutrálna');
  }
  assert.ok(botCellsOnTrail >= 1, 'stopa išla aspoň cez jednu bunku územia bota');
  assert.equal(botCellsKept, bInit - botCellsOnTrail);
  assert.equal(B.territory, bInit - botCellsOnTrail, 'bunky bota mimo stopy zostávajú botovi');
  assert.equal(countId(g.grid, 2), B.territory);
  assertCoreInvariants(g);
});

// =====================================================================================
// 6. Uzavretie s cudzím územím vnútri
// =====================================================================================
test('6. uzavretie s cudzím územím vnútri: cudzie bunky zostanú, neutrálne sa zachytia', () => {
  const N = 40;
  let sc = null;
  for (let seed = 1; seed <= 400 && !sc; seed++) {
    const g = mk({ seed, size: N, botCount: 1, humanSpeed: 5, botSpeed: 5 });
    const H = g.players[0], B = g.players[1];
    if (!H.alive || !B.alive) continue;
    const hbox = blobBox(g, 1), bbox = blobBox(g, 2);
    if (!hbox || !bbox || hbox.count !== 25 || hbox.w !== 5 || hbox.h !== 5) continue;
    let bx0L = bbox.x0 - hbox.x0; if (bx0L > N / 2) bx0L -= N; if (bx0L <= -N / 2) bx0L += N;
    let by0L = bbox.y0 - hbox.y0; if (by0L > N / 2) by0L -= N; if (by0L <= -N / 2) by0L += N;
    const u = (bx0L + bbox.w / 2) >= 2.5 ? 1 : -1;
    const v = (by0L + bbox.h / 2) >= 2.5 ? 1 : -1;
    // celý blob bota musí byť striktne vnútri obdĺžnika (nie na jeho hranici)
    if (u > 0 ? bx0L < 3 : bx0L + bbox.w - 1 > 1) continue;
    if (v > 0 ? by0L < 3 : by0L + bbox.h - 1 > 1) continue;
    const colFar = u > 0 ? bx0L + bbox.w + 1 : bx0L - 2;
    const rowFar = v > 0 ? by0L + bbox.h + 1 : by0L - 2;
    if (Math.abs(colFar - 2) > N / 2 - 1) continue;
    if (Math.abs(rowFar - 2) > N / 2 - 1) continue;
    const firstDir = v > 0 ? 'down' : 'up';
    if (firstDir === OPP[H.dir]) continue;    // prvý ťah musí byť prijatý
    sc = { seed, g, H, B, hbox, bbox, u, v, colFar, rowFar };
  }
  assert.ok(sc, 'nenašiel sa vhodný seed pre test 6');
  const { g, H, B, hbox, u, v, colFar, rowFar } = sc;
  const toAbs = (lx, ly) => idx(N, hbox.x0 + lx, hbox.y0 + ly);

  // cesta obdĺžnika: hore/dole popri stĺpci 2, naprieč, späť popri stĺpci colFar a na riadku 2 do vlastného blobu
  const local = [[2, 2]];
  for (let r = 2 + v; v > 0 ? r <= rowFar : r >= rowFar; r += v) local.push([2, r]);
  for (let c = 2 + u; u > 0 ? c <= colFar : c >= colFar; c += u) local.push([c, rowFar]);
  for (let r = rowFar - v; v > 0 ? r >= 2 : r <= 2; r -= v) local.push([colFar, r]);
  const stopCol = u > 0 ? 4 : 0;
  for (let c = colFar - u; u > 0 ? c >= stopCol : c <= stopCol; c -= u) local.push([c, 2]);
  const cells = local.map(([lx, ly]) => toAbs(lx, ly));
  assert.equal(cells[cells.length - 1], toAbs(stopCol, 2), 'posledná bunka trasy musí byť vlastná bunka blobu');
  assert.equal(cells[cells.length - 2], toAbs(stopCol + u, 2), 'predposledná bunka je mimo blobu');

  const loopDirs = loopDirsOf(B);
  const bInit = B.territory;
  assert.equal(bInit, sc.bbox.w * sc.bbox.h);
  const events = [];
  let prevGrid = null, prevTrail = null;
  for (let i = 1; i < cells.length; i++) {
    const dir = dirBetween(N, cells[i - 1], cells[i]);
    if (i === cells.length - 1) {
      prevGrid = Uint8Array.from(g.grid);
      prevTrail = H.trail.slice();
    }
    stepCellSync(g, [[H, dir], [B, loopDirs[(i - 1) % 4]]], events);
  }

  // jeden capture event
  assert.deepEqual(events.map((e) => e.type), ['capture'], `eventy: ${events.map((e) => e.type)}`);
  const ev = events[0];
  assertEventShape(ev, g);
  assert.equal(ev.playerId, 1);
  assert.ok(prevTrail.length > 0);
  const ref = referenceCapture(N, prevGrid, 1, prevTrail);
  assert.equal(ev.gained, ref.gained, `gained=${ev.gained} != referenčný ${ref.gained}`);
  assert.deepEqual(Array.from(g.grid), Array.from(ref.grid), 'grid po uzavretí musí zodpovedať flood-fillu');

  // stopa nešla cez bunky bota (bot bol celý vnútri)
  for (const c of prevTrail) assert.notEqual(prevGrid[c], 2, 'stopa nesmie prechádzať cez bunky bota');
  // všetky bunky bota zostali botovi a neutrálne bunky vnútri sa zachytili
  const bCells = blobCells(N, sc.bbox);
  for (const c of bCells) assert.equal(g.grid[c], 2, 'bunka bota vnútri uzavretého komponentu musí zostať botovi');
  assert.equal(B.territory, bInit, 'územie bota sa nesmie zmeniť');
  assert.equal(countId(g.grid, 2), bInit);
  const trailSet = new Set(prevTrail);
  let neutralCaptured = 0, botInside = 0;
  for (let i = 0; i < g.grid.length; i++) {
    if (prevGrid[i] === 0 && g.grid[i] === 1 && !trailSet.has(i)) neutralCaptured++;
    if (prevGrid[i] === 2 && g.grid[i] === 2) botInside++;
  }
  assert.ok(neutralCaptured > 0, 'musia sa zachytiť neutrálne bunky vnútri komponentu');
  assert.equal(neutralCaptured, ev.gained - prevTrail.length, 'gained = bunky stopy + neutrálne bunky vnútri');
  assert.equal(botInside, bInit, 'cudzie bunky vnútri zostávajú cudzie');
  assert.equal(H.territory, 25 + ev.gained);
  assert.equal(countId(g.grid, 1), H.territory);
  assert.ok(near(ev.pct, H.territory / (N * N), 1e-9));
  assert.equal(cellOfPos(N, ev.x, ev.y), toAbs(stopCol, 2));
  assert.equal(H.trail.length, 0);
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0);
  assert.equal(H.alive, true);
  assert.equal(B.alive, true);
  assertCoreInvariants(g);
});

// =====================================================================================
// 7. Smrť na vlastnú stopu a oživenie
// =====================================================================================
test('7. smrť na vlastnú stopu: alive=false, death, vymazanie územia, oživenie', () => {
  const g = mk({ seed: 7001, size: 40, botCount: 0, humanSpeed: 5, respawnHuman: 0.5 });
  const N = g.N, p = g.players[0];
  const events = [];
  const deathCell = selfKillHuman(g, events);

  // smrť
  assert.equal(p.alive, false);
  assert.equal(p.territory, 0);
  assert.equal(countId(g.grid, 1), 0, 'celé územie musí byť vymazané (0 buniek)');
  assert.equal(p.trail.length, 0);
  assert.deepEqual(Array.from(p.dirQueue), []);
  assert.equal(p.deaths, 1);
  assert.equal(p.kills, 0);
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0, 'trailOwner musí byť vyčistený');
  assert.deepEqual(events.map((e) => e.type), ['death']);
  const ev = events[0];
  assertEventShape(ev, g);
  assert.equal(ev.playerId, 1);
  assert.equal(ev.cause, 'self');
  assert.equal(ev.by, 0);
  assert.equal(ev.lost, 25);
  const dc = cellCenter(N, deathCell);
  assert.ok(near(ev.x, dc.x, 1e-9), `death.x=${ev.x} != stred bunky smrti ${dc.x}`);
  assert.ok(near(ev.y, dc.y, 1e-9), `death.y=${ev.y} != stred bunky smrti ${dc.y}`);
  assert.equal(g.state, 'playing');

  // čakanie na oživenie (respawnHuman = 0.5 s; dt 0.025 → 20 podkrokov)
  for (let i = 0; i < 10; i++) g.update(DT);      // 0.25 s – ešte určite mŕtvy
  assert.equal(p.alive, false, 'po 0.25 s ešte nesmie ožiť (respawnHuman = 0.5)');
  assert.equal(p.territory, 0);
  assert.equal(countId(g.grid, 1), 0);
  const evsMid = g.drainEvents();
  assert.deepEqual(evsMid.map((e) => e.type), [], 'pred oživením nesmie byť žiadny event');

  let guard = 0;
  while (!p.alive && guard < 60) { g.update(DT); guard++; }
  assert.equal(p.alive, true, 'po ~0.5–1.25 s musí hráč ožiť');
  const evsAfter = g.drainEvents();
  assert.deepEqual(evsAfter.map((e) => e.type), ['respawn']);
  const rev = evsAfter[0];
  assertEventShape(rev, g);
  assert.equal(rev.playerId, 1);
  assert.ok(near(rev.x, p.x, 1e-9), 'respawn.x = nová pozícia hráča');
  assert.ok(near(rev.y, p.y, 1e-9), 'respawn.y = nová pozícia hráča');
  assert.equal(p.respawnTimer, 0, 'respawnTimer musí byť 0 keď hráč žije');
  assert.equal(p.deaths, 1, 'deaths sa oživením nemení');
  assert.equal(p.kills, 0);
  assert.equal(p.trail.length, 0);
  assert.equal(p.territory, 25);
  assert.equal(countId(g.grid, 1), 25);
  assertSpawnBlob(g, p, 5);   // nový blob môže byť inde, ale musí byť 5x5 v rámci margí a vystredený
  assert.equal(p.curCell, cellOfPos(N, p.x, p.y));
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0);
  assertCoreInvariants(g);
});

// =====================================================================================
// 8. Zabitie cez cudziu stopu
// =====================================================================================
test('8. zabitie cez cudziu stopu: cause trail, by, kills, stopa vraha, vymazanie územia obete', () => {
  const N = 40;
  let sc = null;
  for (let seed = 1; seed <= 500 && !sc; seed++) {
    const g = mk({ seed, size: N, botCount: 1, humanSpeed: 5, botSpeed: 5 });
    const H = g.players[0], B = g.players[1];
    if (!H.alive || !B.alive) continue;
    const hbox = blobBox(g, 1), bbox = blobBox(g, 2);
    if (!hbox || !bbox || hbox.count !== 25 || hbox.w !== 5 || hbox.h !== 5) continue;
    if (bbox.w !== 5 || bbox.h !== 5 || bbox.count !== 25) continue;   // bot musí začínať v strede bunky
    const hBlob = new Set(blobCells(N, hbox));
    const bBlob = new Set(blobCells(N, bbox));
    const centerH = idx(N, hbox.x0 + 2, hbox.y0 + 2);
    const centerB = idx(N, bbox.x0 + 2, bbox.y0 + 2);
    if (cellOfPos(N, H.x, H.y) !== centerH || cellOfPos(N, B.x, B.y) !== centerB) continue;

    const h0 = idx(N, hbox.x0 + 4, hbox.y0 + 2);        // pravá stredová bunka blobu človeka
    const Tin = idx(N, hbox.x0 + 5, hbox.y0 + 2);       // susedná neutrálna bunka vpravo
    const pred = idx(N, hbox.x0 + 5, hbox.y0 + 3);      // odkiaľ bot prichádza (zdola) smerom 'up'
    if (hBlob.has(Tin) || bBlob.has(Tin) || bBlob.has(pred)) continue;

    // B: cesta do pred tak, aby posledný krok do pred nebol 'down' (inak by 'up' bol 180°)
    const baseBlockedB = new Set([...hBlob, Tin]);
    const movesB0 = planSimplePath(N, centerB, B.dir, (cell, dir) => cell === pred && dir !== 'down', baseBlockedB, bBlob);
    if (!movesB0) continue;
    const movesB = movesB0.concat(['up']);
    const j = movesB.length;
    const pathCellsB = [centerB];
    {
      let c = centerB;
      for (const d of movesB) {
        const { cx, cy } = cellXY(N, c);
        c = idx(N, cx + DIR_VEC[d].x, cy + DIR_VEC[d].y);
        pathCellsB.push(c);
      }
    }
    const pathSetB = new Set(pathCellsB);

    // H: presne s krokov v rámci vlastného blobu z centra do h0 so smerom 'right', s párne a ≥ j+1
    let found = null;
    for (let s = j + 1; s <= j + 13; s++) {
      if (s % 2 !== 0) continue;
      const maneuver = planExactManeuver(N, centerH, H.dir, h0, 'right', s, hBlob);
      if (!maneuver) continue;
      // kontroli pokračovanie bota doprava po T_in počas krokov j..s
      let ok = true;
      const needed = s - j + 1;     // počet krokov 'right' od T_in
      for (let r = 1; r <= needed; r++) {
        const cell = idx(N, hbox.x0 + 5 + r, hbox.y0 + 2);
        if (hBlob.has(cell) || bBlob.has(cell) || pathSetB.has(cell)) { ok = false; break; }
      }
      if (!ok) continue;
      found = { s, maneuver, needed };
      break;
    }
    if (!found) continue;
    sc = { seed, g, H, B, hbox, bbox, centerH, h0, Tin, pred, movesB, j, pathSetB, bBlob, ...found };
  }
  assert.ok(sc, 'nenašiel sa vhodný seed pre test 8');
  const { g, H, B, hbox, h0, Tin, movesB, j, s, maneuver } = sc;

  // dirsH: s krokov manévru v blobu + 'right' do T_in; dirsB: movesB + 'right' (od kroku j)
  const totalSteps = s + 1;
  const dirsH = maneuver.concat(['right']);
  const dirsB = [];
  for (let t = 0; t < totalSteps; t++) dirsB.push(t < j ? movesB[t] : 'right');

  const events = [];
  let beforeKill = null;
  for (let t = 0; t < totalSteps; t++) {
    if (t === totalSteps - 1) {
      beforeKill = {
        grid: Uint8Array.from(g.grid),
        hTrail: H.trail.slice(),
        bTrail: B.trail.slice(),
        bTerritory: B.territory,
        bCells: countId(g.grid, 2),
        tInGrid: g.grid[Tin],
        tInOwner: g.trailOwner[Tin],
        hKills: H.kills,
        hAlive: H.alive,
        bAlive: B.alive,
        hTrailLen: H.trail.length,
        bTrailLen: B.trail.length,
        bDeaths: B.deaths,
        hDeaths: H.deaths,
      };
    }
    stepCellSync(g, [[H, dirsH[t]], [B, dirsB[t]]], events);
  }

  // stav tesne pred zabitím: T_in je v stope bota a je neutrálna
  assert.equal(beforeKill.tInGrid, 0, 'T_in musí byť neutrálna bunka (grid 0)');
  assert.equal(beforeKill.tInOwner, 2, 'T_in musí byť v stope bota (trailOwner 2)');
  assert.ok(beforeKill.bTrail.includes(Tin), 'T_in musí byť v bot.trail');
  assert.equal(beforeKill.bTerritory, 25);
  assert.equal(beforeKill.bCells, 25);
  assert.equal(beforeKill.hKills, 0);
  assert.equal(beforeKill.hDeaths, 0);
  assert.equal(beforeKill.bDeaths, 0);
  assert.equal(beforeKill.hAlive, true);
  assert.equal(beforeKill.bAlive, true);
  assert.equal(beforeKill.hTrailLen, 0);
  assert.ok(beforeKill.bTrailLen > 0);

  // po kroku: jediný death event bota
  assert.deepEqual(events.map((e) => e.type), ['death'], `eventy: ${events.map((e) => e.type)}`);
  const ev = events[0];
  assertEventShape(ev, g);
  assert.equal(ev.playerId, 2);
  assert.equal(ev.by, 1);
  assert.equal(ev.cause, 'trail');
  assert.equal(ev.lost, 25, 'lost = počet stratených buniek územia bota');

  // obeť (bot B): mŕtvy, územie vymazané, stopa zmazaná
  assert.equal(B.alive, false);
  assert.equal(B.deaths, 1);
  assert.equal(B.territory, 0);
  assert.equal(countId(g.grid, 2), 0, 'celé územie bota musí byť vymazané');
  assert.equal(B.trail.length, 0);
  assert.deepEqual(Array.from(B.dirQueue), []);
  assert.ok(B.respawnTimer > 0);
  assert.ok(B.respawnTimer >= g.options.respawnBotMin - 0.06 && B.respawnTimer <= g.options.respawnBotMax + 1e-9,
    `respawnTimer bota=${B.respawnTimer} má byť v [${g.options.respawnBotMin}, ${g.options.respawnBotMax}]`);
  // všetky bunky územia bota sú 0; trailOwner po botovi je 0 okrem bunky T_in, ktorú si prisvojil vrah
  for (let i = 0; i < g.grid.length; i++) assert.notEqual(g.grid[i], 2);
  for (let i = 0; i < g.trailOwner.length; i++) {
    const o = g.trailOwner[i];
    assert.ok(o === 0 || o === 1, `trailOwner[${i}]=${o} (po botovi musí byť 0)`);
  }

  // vrah (človek A): živý, kills + 1, pokračuje, T_in je v jeho stope
  assert.equal(H.alive, true);
  assert.equal(H.kills, 1);
  assert.equal(H.territory, 25, 'zabitie nepridáva územie');
  assert.equal(countId(g.grid, 1), 25);
  assert.equal(H.trail.length, 1, 'stopa vraha začína bunkou T_in');
  assert.equal(H.trail[0], Tin);
  assert.equal(g.trailOwner[Tin], 1, 'T_in musí byť v stope vraha');
  assert.equal(g.grid[Tin], 0, 'T_in zostáva neutrálna (stopa nemení grid)');
  assertCoreInvariants(g);

  // A pokračuje: 2 ďalšie bunky vpravo (bez zmeny smeru)
  const xAtKill = H.x;
  const cont = [];
  for (let k = 0; k < 2; k++) stepCellSync(g, [[H, 'right'], [B, 'right']], cont);
  assert.equal(cont.length, 0, 'po zabití nesmie vzniknúť ďalší event (B neožije)');
  assert.equal(H.alive, true);
  assert.equal(B.alive, false);
  assert.equal(H.kills, 1);
  assert.equal(H.trail.length, 3);
  assert.ok(near(H.x, mod(xAtKill + 2, N), 1e-9), 'A musí pokračovať v pohybe');
  assert.equal(g.trailOwner[Tin], 1);
  const expectedTrailCells = [Tin, idx(N, hbox.x0 + 6, hbox.y0 + 2), idx(N, hbox.x0 + 7, hbox.y0 + 2)];
  assert.deepEqual(Array.from(H.trail), expectedTrailCells);
  for (const c of expectedTrailCells) assert.equal(g.trailOwner[c], 1);
  assert.equal(countId(g.grid, 2), 0);
  assert.equal(H.territory, 25);
  assertCoreInvariants(g);
});

// =====================================================================================
// 9. Čelný stret
// =====================================================================================
test('9. čelný stret: obaja mŕtvi (cause headon, by 0)', () => {
  const N = 40;
  let sc = null;
  const allCells = [];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) allCells.push(y * N + x);

  for (let seed = 1; seed <= 400 && !sc; seed++) {
    const g = mk({ seed, size: N, botCount: 1, humanSpeed: 5, botSpeed: 5 });
    const A = g.players[0], B = g.players[1];
    if (!A.alive || !B.alive) continue;
    const abox = blobBox(g, 1), bbox = blobBox(g, 2);
    if (!abox || !bbox || abox.count !== 25 || abox.w !== 5 || abox.h !== 5) continue;
    if (bbox.w !== 5 || bbox.h !== 5 || bbox.count !== 25) continue;
    const aBlob = new Set(blobCells(N, abox));
    const bBlob = new Set(blobCells(N, bbox));
    const startA = idx(N, abox.x0 + 2, abox.y0 + 2);
    const startB = idx(N, bbox.x0 + 2, bbox.y0 + 2);
    if (cellOfPos(N, A.x, A.y) !== startA || cellOfPos(N, B.x, B.y) !== startB) continue;
    const parityA = (cellXY(N, startA).cx + cellXY(N, startA).cy) % 2;
    const parityB = (cellXY(N, startB).cx + cellXY(N, startB).cy) % 2;
    if (parityA !== parityB) continue;

    // kandidáti na bunku stretu X: bunka vľavo hore od stredu atď. – skúsime všetky bunky
    // (zoraď podľa súčtu vzdialeností od štartov, aby sa našlo rýchlo)
    const aXY = cellXY(N, startA), bXY = cellXY(N, startB);
    const dist = (c) => {
      const p = cellXY(N, c);
      const dxa = Math.min(mod(p.cx - aXY.cx, N), mod(aXY.cx - p.cx, N));
      const dya = Math.min(mod(p.cy - aXY.cy, N), mod(aXY.cy - p.cy, N));
      const dxb = Math.min(mod(p.cx - bXY.cx, N), mod(bXY.cx - p.cx, N));
      const dyb = Math.min(mod(p.cy - bXY.cy, N), mod(bXY.cy - p.cy, N));
      return dxa + dya + dxb + dyb;
    };
    const cands = allCells.slice().sort((c1, c2) => dist(c1) - dist(c2) || c1 - c2).slice(0, 120);
    for (const X of cands) {
      if (aBlob.has(X) || bBlob.has(X)) continue;
      const { cx: Xx, cy: Xy } = cellXY(N, X);
      const stagingA = idx(N, Xx - 1, Xy);
      const stagingB = idx(N, Xx, Xy - 1);
      const preA = idx(N, Xx - 2, Xy);
      const preB = idx(N, Xx, Xy - 2);
      if (aBlob.has(stagingA) || bBlob.has(stagingA) || aBlob.has(stagingB) || bBlob.has(stagingB)) continue;
      if (aBlob.has(preA) || bBlob.has(preA) || aBlob.has(preB) || bBlob.has(preB)) continue;
      // A: prísť do stagingA smerom 'right', potom krok 'right' do X;
      // B: prísť do stagingB smerom 'down', potom krok 'down' do X.
      const blockedA = new Set([...bBlob, X]);
      const blockedB = new Set([...aBlob, X]);
      const movesA0 = planSimplePath(N, startA, A.dir, (cell, dir) => cell === stagingA && dir === 'right', blockedA, aBlob);
      if (!movesA0) continue;
      const movesB0 = planSimplePath(N, startB, B.dir, (cell, dir) => cell === stagingB && dir === 'down', blockedB, bBlob);
      if (!movesB0) continue;
      const LA = movesA0.length + 1, LB = movesB0.length + 1;
      const diff = LA - LB;
      if (diff % 4 !== 0) continue;     // vyrovnáme iba 4-krokovými slučkami v blobu
      // slučka 4 krokov v blobu, ktorá vráti hráča na štartovú bunku s pôvodným smerom
      const loopsFor = (player, k) => {
        const d0 = player.dir, d1 = perp(d0);
        const loop = [d1, OPP[d0], OPP[d1], d0];
        const out = [];
        for (let i = 0; i < k; i++) out.push(...loop);
        return out;
      };
      let dirsA, dirsB;
      if (diff > 0) {
        dirsA = movesA0.concat(['right']);
        dirsB = loopsFor(B, diff / 4).concat(movesB0, ['down']);
      } else if (diff < 0) {
        dirsA = loopsFor(A, (-diff) / 4).concat(movesA0, ['right']);
        dirsB = movesB0.concat(['down']);
      } else {
        dirsA = movesA0.concat(['right']);
        dirsB = movesB0.concat(['down']);
      }
      const L = dirsA.length;
      assert.equal(dirsB.length, L);
      // statická kontrola: cesty sa nesmú prepletať (rovnaké bunky, výmena, križovanie)
      const cellsA = [startA], cellsB = [startB];
      for (const d of dirsA) { const p0 = cellXY(N, cellsA[cellsA.length - 1]); cellsA.push(idx(N, p0.cx + DIR_VEC[d].x, p0.cy + DIR_VEC[d].y)); }
      for (const d of dirsB) { const p0 = cellXY(N, cellsB[cellsB.length - 1]); cellsB.push(idx(N, p0.cx + DIR_VEC[d].x, p0.cy + DIR_VEC[d].y)); }
      let ok = true;
      const setAb = new Set(), setBb = new Set();
      for (let t = 0; t < L - 1; t++) {
        // vstup na bunku, ktorú mal druhý hráč niekedy v stope (mimo jeho blobu by to bola jeho stopa)
        if (setBb.has(cellsA[t]) || setAb.has(cellsB[t])) { ok = false; break; }
        if (cellsA[t] === cellsB[t]) { ok = false; break; }
        // ten istý krok: nesmú skončiť v tej istej bunke ani si vymeniť bunky
        if (t + 1 < L - 1) {
          const a0 = cellsA[t], a1 = cellsA[t + 1], b0 = cellsB[t], b1 = cellsB[t + 1];
          if (a1 === b1 || (a0 === b1 && b0 === a1)) { ok = false; break; }
        }
        // v ďalšom kroku nesmie nikto vojsť do bunky, v ktorej práve stojí ten druhý
        if (cellsA[t + 1] === cellsB[t] || cellsB[t + 1] === cellsA[t]) { ok = false; break; }
        setAb.add(cellsA[t]); setBb.add(cellsB[t]);
      }
      if (ok) {
        // finálny krok: obaja vstupujú do X; X nesmie byť v žiadnej dovtedajšej stope a staré bunky sa nesmú rovnať
        if (setAb.has(X) || setBb.has(X)) ok = false;
        const a0 = cellsA[L - 2], b0 = cellsB[L - 2];
        if (a0 === b0 || a0 === X || b0 === X) ok = false;
      }
      if (!ok) continue;
      if (cellsA[L] !== X || cellsB[L] !== X) continue;
      sc = { seed, g, A, B, X, dirsA, dirsB, L };
      break;
    }
  }
  assert.ok(sc, 'nenašiel sa plán čelného stretu');
  const { g, A, B, X, dirsA, dirsB, L } = sc;
  const N2 = g.N;
  const center = cellCenter(N2, X);
  const beforeA = A.territory, beforeB = B.territory;
  const events = [];
  for (let t = 0; t < L; t++) {
    const isLast = (t === L - 1);
    stepCellSync(g, [[A, dirsA[t]], [B, dirsB[t]]], events);
    if (!isLast) {
      assert.deepEqual(events.map((e) => e.type).filter((ty) => ty === 'death'), [],
        `predčasná smrť v kroku ${t} (seed ${sc.seed})`);
      // vyčisti prípadné capture eventy z medzikrokov
      for (let i = events.length - 1; i >= 0; i--) if (events[i].type !== 'death') events.splice(i, 1);
    }
  }
  const deaths = events.filter((e) => e.type === 'death');
  assert.equal(deaths.length, 2, `čakal sa 2 death eventy, prišlo: ${events.map((e) => e.type + ':' + (e.playerId || ''))}`);
  for (const ev of deaths) {
    assertEventShape(ev, g);
    assert.equal(ev.cause, 'headon');
    assert.equal(ev.by, 0);
    assert.ok(near(ev.x, center.x, 1e-9), `death.x=${ev.x} != stred bunky stretu ${center.x}`);
    assert.ok(near(ev.y, center.y, 1e-9), `death.y=${ev.y} != stred bunky stretu ${center.y}`);
  }
  const ids = deaths.map((e) => e.playerId).sort((a, b) => a - b);
  assert.deepEqual(ids, [1, 2], 'obaja hráči musia byť mŕtvi');
  const dA = deaths.find((e) => e.playerId === 1), dB = deaths.find((e) => e.playerId === 2);
  assert.equal(dA.lost, beforeA);
  assert.equal(dB.lost, beforeB);

  // obaja mŕtvi, územia vymazané, nič nezostalo
  assert.equal(A.alive, false);
  assert.equal(B.alive, false);
  assert.equal(A.deaths, 1);
  assert.equal(B.deaths, 1);
  assert.equal(A.kills, 0);
  assert.equal(B.kills, 0);
  assert.equal(A.territory, 0);
  assert.equal(B.territory, 0);
  assert.equal(A.trail.length, 0);
  assert.equal(B.trail.length, 0);
  assert.equal(countId(g.grid, 1), 0);
  assert.equal(countId(g.grid, 2), 0);
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0);
  assert.equal(g.state, 'playing');
  assertCoreInvariants(g);
});

// =====================================================================================
// 10. Wraparound zachytenie cez okraj mapy
// =====================================================================================
test('10. wraparound zachytenie: obdĺžnik cez okraj y=0 zachytí bunky na oboch stranách', () => {
  const N = 40;
  let g = null, tx = 0, ty = 0;
  for (let seed = 1; seed <= 800; seed++) {
    const cand = mk({ seed, size: N, botCount: 0, humanSpeed: 5 });
    const box = blobBox(cand, 1);
    if (!box || box.w !== 5 || box.h !== 5 || box.count !== 25) continue;
    if (box.y0 === 3 && cand.players[0].dir !== 'down') {
      g = cand; tx = box.x0; ty = box.y0;
      break;
    }
  }
  assert.ok(g, 'nenašiel sa seed s 5x5 blobom pri hornom okraji (y0 = 3)');
  const p = g.players[0];
  const res = runRect(g, [['up', 8], ['right', 6], ['down', 8], ['left', 6]]);
  const cap = res.captures[0];
  assert.deepEqual(res.events.map((e) => e.type), ['capture']);
  assertEventShape(cap.ev, g);
  assert.equal(cap.ev.playerId, 1);
  assert.equal(cap.ev.gained, 54);
  assert.equal(cap.ref.gained, 54);
  assert.equal(res.maxTrail, 23);
  assert.equal(cap.trailLen, 23);
  assert.deepEqual(Array.from(g.grid), Array.from(cap.ref.grid));
  assert.equal(p.territory, 79);
  assert.equal(countId(g.grid, 1), 79);
  assert.ok(near(cap.ev.pct, 79 / 1600, 1e-9), `pct=${cap.ev.pct}`);
  assert.ok(near(cap.ev.x, tx + 4.875, 1e-9), `capture.x=${cap.ev.x} != ${tx + 4.875}`);
  assert.ok(near(cap.ev.y, ty + 2.5, 1e-9), `capture.y=${cap.ev.y} != ${ty + 2.5}`);

  // bunky na oboch stranách okraja y=0 (t.j. riadky 39 a 0) musia byť zachytené
  assert.equal(g.grid[idx(N, tx + 5, 0)], 1, 'bunka (tx+5, 0) musí byť zachytená');
  assert.equal(g.grid[idx(N, tx + 5, N - 1)], 1, 'bunka (tx+5, 39) musí byť zachytená');
  assert.equal(g.grid[idx(N, tx + 2, N - 1)], 1, 'bunka stopy tesne pred okrajom (tx+2, 39)');
  assert.equal(g.grid[idx(N, tx + 7, N - 3)], 1, 'vnútorná bunka za okrajom (tx+7, 37)');
  // bunky mimo slučky zostali neutrálne
  assert.equal(g.grid[idx(N, tx + 8, ty + 3)], 0, 'bunka pod slučkou zostáva neutrálna');
  assert.equal(g.grid[idx(N, tx + 1, N - 2)], 0, 'bunka vľavo od slučky zostáva neutrálna');
  assert.equal(p.trail.length, 0);
  for (let i = 0; i < g.trailOwner.length; i++) assert.equal(g.trailOwner[i], 0);
  assert.equal(p.alive, true);
  assertCoreInvariants(g);
});

// =====================================================================================
// 11. Výhra kola
// =====================================================================================
test('11. výhra kola: roundover, winnerId, roundwin a no-op po ňom', () => {
  const g = mk({ seed: 777011, size: 40, botCount: 0, humanSpeed: 5, targetPct: 0.02 });
  const p = g.players[0];
  const { legs } = rectLegsFor(g);
  const res = runRect(g, legs);
  assert.equal(g.state, 'roundover');
  assert.equal(g.winnerId, 1);
  assert.deepEqual(res.events.map((e) => e.type), ['capture', 'roundwin']);
  const cap = res.events[0], win = res.events[1];
  assertEventShape(win, g);
  assert.equal(cap.gained, 40);
  assert.equal(cap.playerId, 1);
  assert.ok(near(cap.pct, 65 / 1600, 1e-9));
  assert.equal(win.playerId, 1);
  assert.ok(near(win.pct, 65 / 1600, 1e-9), `roundwin.pct=${win.pct}`);
  assert.equal(p.territory, 65);
  assert.equal(p.alive, true);
  assert.equal(g.drainEvents().length, 0);

  // ďalšie update() v stave roundover nesmú nič zmeniť
  const snap = snapshot(g);
  g.update(0.1);
  g.update(0.25);
  g.update(0.016);
  g.update(0.05);
  assert.deepEqual(snapshot(g), snap, 'update() po roundover nesmie zmeniť stav');
  assert.deepEqual(g.drainEvents(), []);

  // ani so setDirection
  g.setDirection(1, perp(p.dir));
  g.setDirection(p, CW[p.dir]);
  g.update(0.25);
  assert.deepEqual(snapshot(g), snap, 'setDirection + update po roundover nesmú zmeniť stav');
  assert.deepEqual(g.drainEvents(), []);
});

// =====================================================================================
// 12. Determinizmus
// =====================================================================================
test('12. determinizmus: rovnaký seed + rovnaké setDirection = rovnaký stav a eventy', () => {
  function scriptedRun(seed) {
    const g = mk({ seed, size: 40, botCount: 0, humanSpeed: 4, respawnHuman: 0.5 });
    const p = g.players[0];
    const events = [];
    const turnFrames = new Set([25, 50, 75, 100, 140, 180, 220, 260]);
    let dir = perp(p.dir);
    g.setDirection(p, dir);
    for (let i = 0; i < 300; i++) {
      if (turnFrames.has(i)) { dir = CW[dir]; g.setDirection(i % 2 ? 1 : p, dir); }
      g.update(0.05);
      for (const ev of g.drainEvents()) events.push(roundEvent(ev));
    }
    return { state: snapshot(g), events };
  }
  const a = scriptedRun(121212);
  const b = scriptedRun(121212);
  assert.deepEqual(a.events, b.events, 'eventy dvoch rovnakých behov musia byť rovnaké');
  assert.deepEqual(a.state, b.state, 'stav dvoch rovnakých behov musí byť rovnaký');
  assert.ok(a.events.some((e) => e.type === 'capture'), 'scenár má obsahovať aspoň jedno zachytenie');
  assert.equal(a.state.players[0].name, 'Ty');
});

// =====================================================================================
// 13. reset()
// =====================================================================================
test('13. reset(): čerstvá mapa, roundOptions, vyčistenie eventov', () => {
  // (a) čerstvá mapa a rovnaké rozloženie ako nová hra s rovnakými nastaveniami
  const baseOpts = { size: 40, botCount: 2, seed: 31337, humanSpeed: 5, botSpeed: 5, targetPct: 0.4, round: 1 };
  const g = Core.createGame(Object.assign({}, baseOpts));
  const freshGrid = Array.from(g.grid);
  const oldHuman = g.players[0];
  const oldPlayers = g.players;
  g.setDirection(1, perp(oldHuman.dir));
  for (let i = 0; i < 60; i++) {
    if (i === 20) g.setDirection(2, 'left');
    g.update(0.05);
  }
  assert.ok(g.elapsed > 0);
  const versionBefore = g.gridVersion;
  const ret = g.reset();
  assert.equal(ret, g, 'reset() musí vrátiť game');
  assert.equal(g.state, 'playing');
  assert.equal(g.winnerId, 0);
  assert.equal(g.elapsed, 0);
  assert.equal(g.round, 1);
  assert.ok(g.gridVersion > versionBefore, 'reset musí zvýšiť gridVersion');
  assert.deepEqual(Array.from(g.grid), freshGrid, 'po resete musí byť rovnaké rozloženie ako na začiatku (rovnaký seed)');
  assert.equal(countId(g.trailOwner, 0), g.trailOwner.length);
  assert.equal(g.players.length, 3);
  assert.notEqual(g.players, oldPlayers, 'reset musí vytvoriť nové pole hráčov');
  assert.notEqual(g.players[0], oldHuman, 'reset musí vytvoriť nové objekty hráčov');
  for (const p of g.players) {
    assert.equal(p.alive, true);
    assert.equal(p.trail.length, 0);
    assert.equal(p.kills, 0);
    assert.equal(p.deaths, 0);
    assert.equal(p.respawnTimer, 0);
    assert.deepEqual(Array.from(p.dirQueue), []);
  }
  assert.equal(g.options.seed, baseOpts.seed);
  assert.equal(g.options.size, 40);
  assert.equal(g.options.botCount, 2);
  assert.equal(g.options.humanSpeed, 5);
  assert.equal(g.options.botSpeed, 5);
  assert.equal(g.options.targetPct, 0.4);
  assert.equal(g.round, 1);
  assertSpawnBlob(g, g.players[0], 5);
  assertCoreInvariants(g);
  assert.deepEqual(g.drainEvents(), [], 'po resete musí byť fronta eventov prázdna');

  // (b) reset({round: 2}) na hre s defaultnými botCount/targetPct/botSpeed → roundOptions(2)
  const g2 = Core.createGame({ size: 60, seed: 555 });
  assert.equal(g2.options.botCount, CONFIG.BOT_COUNT);
  assert.equal(g2.options.targetPct, CONFIG.TARGET_PCT);
  assert.equal(g2.options.botSpeed, CONFIG.BOT_SPEED_BASE);
  g2.setDirection(1, perp(g2.players[0].dir));
  g2.update(0.05);
  assert.ok(g2.elapsed > 0);
  const r2 = g2.reset({ round: 2 });
  assert.equal(r2, g2);
  assert.equal(g2.round, 2);
  assert.equal(g2.options.round, 2);
  assert.equal(g2.options.botCount, 8, 'roundOptions(2).botCount');
  assert.ok(near(g2.options.targetPct, 0.72, 1e-12), `targetPct=${g2.options.targetPct}`);
  assert.ok(near(g2.options.botSpeed, 8.22, 1e-12), `botSpeed=${g2.options.botSpeed}`);
  assert.equal(g2.players.length, 1 + 8);
  assert.equal(g2.players[8].id, 9);
  assert.equal(g2.players[8].isBot, true);
  assert.ok(near(g2.players[8].speed, 8.22, 1e-12));
  assert.ok(near(g2.players[0].speed, CONFIG.HUMAN_SPEED, 1e-12));
  assert.equal(g2.options.size, 60);
  assert.equal(g2.state, 'playing');
  assert.equal(g2.elapsed, 0);
  assert.equal(g2.winnerId, 0);
  // farby a mená botov musia byť definované aj pri 8 botoch
  const names = new Set(), colors = new Set();
  for (let i = 1; i < g2.players.length; i++) {
    const p = g2.players[i];
    assert.ok(CONFIG.BOT_NAMES.includes(p.name), `bot ${i} meno ${p.name}`);
    assert.ok(CONFIG.COLORS.BOTS.includes(p.color), `bot ${i} farba ${p.color}`);
    names.add(p.name); colors.add(p.color);
  }
  assert.equal(names.size, 8);
  assert.equal(colors.size, 8);
  for (const p of g2.players) assert.equal(p.territory, countId(g2.grid, p.id));
  assert.deepEqual(g2.drainEvents(), []);
  assertCoreInvariants(g2);

  // (c) reset({round: 2, botCount: 1}) nechá botCount: 1
  const g3 = Core.createGame({ size: 60, seed: 556 });
  g3.reset({ round: 2, botCount: 1 });
  assert.equal(g3.options.round, 2);
  assert.equal(g3.round, 2);
  assert.equal(g3.options.botCount, 1);
  assert.equal(g3.players.length, 2);
  assert.equal(g3.players[1].id, 2);
  assert.equal(g3.players[1].isBot, true);
  assert.ok(near(g3.players[1].speed, g3.options.botSpeed, 1e-12));
  assert.equal(g3.state, 'playing');
  assert.equal(g3.elapsed, 0);
  assert.equal(g3.drainEvents().length, 0);
  assertCoreInvariants(g3);

  // (d) reset vyčistí aj nedoručené (pending) eventy a stav roundover
  const g4 = mk({ seed: 777013, size: 40, botCount: 0, humanSpeed: 5, targetPct: 0.02 });
  const { legs } = rectLegsFor(g4);
  runRect(g4, legs, { drain: false, reference: false });
  assert.equal(g4.state, 'roundover');
  assert.equal(g4.winnerId, 1);
  g4.reset();
  assert.equal(g4.state, 'playing');
  assert.equal(g4.winnerId, 0);
  assert.equal(g4.elapsed, 0);
  assert.deepEqual(g4.drainEvents(), [], 'reset musí vyčistiť pending eventy');
  assert.equal(countId(g4.grid, 1), 25);
  assert.equal(countId(g4.trailOwner, 0), g4.trailOwner.length);
  assertCoreInvariants(g4);
  // po resete sa dá opäť hrať a eventy chodia
  g4.setDirection(1, perp(g4.players[0].dir));
  g4.update(0.05);
  assert.ok(near(g4.elapsed, 0.05, 1e-12));
});

// =====================================================================================
// 14. Invarianty počas náhodnej hry
// =====================================================================================
test('14. invarianty počas náhodnej hry (20 s, malá mapa, deterministický RNG)', () => {
  const g = mk({ seed: 13579, size: 40, botCount: 3, targetPct: 0.95, humanSpeed: 5, botSpeed: 5 });
  const rng = PB.rng(86420);
  let prevElapsed = -1;
  let eventCount = 0;
  const startTerritory = g.players.reduce((a, p) => a + p.territory, 0);
  assert.ok(startTerritory > 0);

  for (let frame = 0; frame < 1200; frame++) {
    for (const p of g.players) {
      if (p.alive && rng() < 0.12) {
        g.setDirection(p, DIR_NAMES[Math.floor(rng() * 4)]);
      }
    }
    g.update(1 / 60);
    const evs = g.drainEvents();
    for (const ev of evs) { assertEventShape(ev, g); eventCount++; }
    if (frame % 5 === 4) {
      assertCoreInvariants(g);
      assert.ok(g.elapsed > prevElapsed, `elapsed musí rásť (${prevElapsed} → ${g.elapsed})`);
      prevElapsed = g.elapsed;
    }
  }
  assertCoreInvariants(g);
  assert.equal(g.state, 'playing', 'náhodná hra na 40x40 s targetPct 0.95 nesmie skončiť');
  assert.ok(near(g.elapsed, 20, 1e-6), `elapsed=${g.elapsed}`);
  assert.ok(eventCount > 0, 'počas 20 s náhodnej hry majú vznikať eventy (zachytania/smrti)');
  assert.ok(Number.isInteger(g.gridVersion) && g.gridVersion > 0);
  assert.ok(g.players.length === 4);
});

// =====================================================================================
// 15. Eventy v poradí, drainEvents(), gridVersion
// =====================================================================================
test('15. eventy sa doručujú v poradí, drainEvents() ich vyprázdni, gridVersion rastie pri zmene gridu', () => {
  // (a) gridVersion: +1 pri zachytení, bez zmeny gridu sa nemení
  const gA = mk({ seed: 151501, size: 40, botCount: 0, humanSpeed: 5 });
  const pA = gA.players[0];
  const vA0 = gA.gridVersion;
  const { legs } = rectLegsFor(gA);
  const resA = runRect(gA, legs);
  assert.equal(resA.gridChangeAt.length, 1, 'počas obdĺžnika sa grid zmenil práve raz (zachytenie)');
  assert.equal(resA.gridChangeAt[0].before, vA0);
  assert.equal(resA.gridChangeAt[0].after, vA0 + 1, 'gridVersion sa zvýši o 1 pri zachytení');
  assert.equal(gA.gridVersion, vA0 + 1);
  assert.deepEqual(resA.events.map((e) => e.type), ['capture']);
  assert.equal(gA.drainEvents().length, 0);
  gA.update(DT);
  gA.update(DT);
  assert.equal(gA.gridVersion, vA0 + 1, 'bez zmeny gridu sa gridVersion nesmie meniť');
  assert.equal(pA.alive, true);

  // (b) poradie capture → roundwin v jednom update a drainEvents() vyprázdni frontu
  const gB = mk({ seed: 151502, size: 40, botCount: 0, humanSpeed: 5, targetPct: 0.02 });
  const { legs: legsB } = rectLegsFor(gB);
  const resB = runRect(gB, legsB, { drain: false, reference: false });
  assert.equal(gB.state, 'roundover');
  assert.ok(resB.gridChangeAt.length >= 1);
  const evsB = gB.drainEvents();
  assert.deepEqual(evsB.map((e) => e.type), ['capture', 'roundwin'], 'poradie eventov: capture potom roundwin');
  assert.equal(evsB[0].gained, 40);
  assert.equal(evsB[0].playerId, 1);
  assert.equal(evsB[1].playerId, 1);
  assert.ok(near(evsB[0].pct, 65 / 1600, 1e-9));
  assert.ok(near(evsB[1].pct, 65 / 1600, 1e-9));
  assert.deepEqual(gB.drainEvents(), [], 'druhé volanie drainEvents() musí vrátiť prázdne pole');
  gB.update(0.1);
  assert.deepEqual(gB.drainEvents(), []);

  // (c) eventy z viacerých updatov sa hromadia v poradí: smrť → oživenie (bez drainu medzi tým)
  const gC = mk({ seed: 151503, size: 40, botCount: 0, humanSpeed: 5, respawnHuman: 0.3 });
  const pC = gC.players[0];
  const vC0 = gC.gridVersion;
  selfKillHuman(gC, null);           // eventy nedrénujeme
  assert.equal(pC.alive, false);
  const vC1 = gC.gridVersion;
  assert.equal(vC1, vC0 + 1, 'smrť (vymazanie územia) zvýši gridVersion o 1');
  let guard = 0;
  while (!pC.alive && guard < 200) { gC.update(DT); guard++; }
  assert.equal(pC.alive, true, 'hráč musí ožiť do ~0.3 s');
  const vC2 = gC.gridVersion;
  assert.equal(vC2, vC1 + 1, 'oživenie (nový blob) zvýši gridVersion o 1');
  const evsC = gC.drainEvents();
  assert.deepEqual(evsC.map((e) => e.type), ['death', 'respawn'], 'poradie: death potom respawn');
  assert.equal(evsC[0].playerId, 1);
  assert.equal(evsC[0].cause, 'self');
  assert.equal(evsC[0].by, 0);
  assert.equal(evsC[0].lost, 25);
  assert.equal(evsC[1].playerId, 1);
  assert.ok(near(evsC[1].x, pC.x, 1e-9));
  assert.ok(near(evsC[1].y, pC.y, 1e-9));
  assert.deepEqual(gC.drainEvents(), []);
  // ďalší update bez zmeny gridu: verzia rovnaká, žiadne eventy
  gC.update(DT);
  assert.equal(gC.gridVersion, vC2);
  assert.deepEqual(gC.drainEvents(), []);

  // (d) dt <= 0 je no-op
  const snapC = snapshot(gC);
  gC.update(0);
  gC.update(-1);
  gC.update(-0.05);
  assert.deepEqual(snapshot(gC), snapC, 'update s dt <= 0 nesmie nič zmeniť');
  assert.deepEqual(gC.drainEvents(), []);
});
