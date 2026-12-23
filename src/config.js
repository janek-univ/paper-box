/* Paper Box – konfigurácia a pomocné funkcie (zdieľané všetkými modulmi) */
(function (root) {
  'use strict';
  var PB = root.PB = root.PB || {};

  PB.CONFIG = {
    GRID: 120,                    // počet buniek na stranu mapy (120 x 120)
    HUMAN_ID: 1,                  // id hráča (človek má vždy id 1)
    BOT_COUNT: 7,                 // počet botov v 1. kole
    MAX_BOTS: 9,                  // maximálny počet botov
    HUMAN_BLOB: 5,                // 5x5 buniek na štarte
    BOT_BLOB_MIN: 4,
    BOT_BLOB_MAX: 6,
    HUMAN_SPEED: 9.2,             // bunky za sekundu
    BOT_SPEED_BASE: 8.0,
    BOT_SPEED_PER_ROUND: 0.22,
    BOT_SPEED_MAX: 9.4,
    TARGET_PCT: 0.70,             // cieľ: podiel mapy potrebný na výhru v kole
    TARGET_PCT_PER_ROUND: 0.02,
    TARGET_PCT_MAX: 0.80,
    RESPAWN_HUMAN: 1.5,           // sekundy čakania na oživenie
    RESPAWN_BOT_MIN: 2.2,
    RESPAWN_BOT_MAX: 5.0,
    SPAWN_MARGIN: 3,              // odstup štartovacej plochy od okraja mapy (bunky)
    SPAWN_MIN_DIST_HUMAN: 0.24,   // min. vzdialenosť štartu od iných hráčov (podiel z GRID)
    SPAWN_MIN_DIST_BOT: 0.14,
    MAX_SUBSTEP_MOVE: 0.2,        // max. pohyb hráča v jednom podkroku simulácie (bunky)
    COLORS: {
      HUMAN: '#ff2e63',
      BOTS: ['#2563eb', '#16a34a', '#f59e0b', '#8b5cf6', '#0891b2',
             '#ea580c', '#c026d3', '#65a30d', '#475569']
    },
    BOT_NAMES: ['Blesk', 'Líška', 'Pixel', 'Kubo', 'Mika', 'Rex', 'Nika', 'Bobo', 'Zorka', 'Dami']
  };

  // Parametre kola podľa čísla kola (obtiažnosť rastie)
  PB.CONFIG.roundOptions = function (round) {
    var c = PB.CONFIG;
    round = Math.max(1, Math.floor(round || 1));
    return {
      round: round,
      botCount: Math.min(c.BOT_COUNT + (round - 1), c.MAX_BOTS),
      targetPct: Math.min(c.TARGET_PCT + (round - 1) * c.TARGET_PCT_PER_ROUND, c.TARGET_PCT_MAX),
      botSpeed: Math.min(c.BOT_SPEED_BASE + (round - 1) * c.BOT_SPEED_PER_ROUND, c.BOT_SPEED_MAX)
    };
  };

  PB.FONT = '"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

  // Deterministický generátor náhodných čísel (mulberry32) -> vracia [0, 1)
  PB.rng = function (seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  PB.util = {
    clamp: function (v, a, b) { return v < a ? a : (v > b ? b : v); },
    lerp: function (a, b, t) { return a + (b - a) * t; },
    wrap: function (v, n) { v = v % n; return v < 0 ? v + n : v; },
    // najkratší rozdiel na toruse (vráti v rozsahu [-n/2, n/2))
    wrapDelta: function (d, n) { return ((d + n / 2) % n + n) % n - n / 2; },
    // vzdialenosť dvoch bodov na toruse
    wrapDist: function (ax, ay, bx, by, n) {
      var dx = PB.util.wrapDelta(ax - bx, n), dy = PB.util.wrapDelta(ay - by, n);
      return Math.sqrt(dx * dx + dy * dy);
    },
    dirs: {
      up: { x: 0, y: -1 },
      down: { x: 0, y: 1 },
      left: { x: -1, y: 0 },
      right: { x: 1, y: 0 }
    },
    isDir: function (d) { return d === 'up' || d === 'down' || d === 'left' || d === 'right'; },
    // '72,4 %' – slovenské desatinné číslo
    pctText: function (frac) { return (frac * 100).toFixed(1).replace('.', ',') + ' %'; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
