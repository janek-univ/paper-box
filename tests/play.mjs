#!/usr/bin/env node
// Paper Box – „odohraná“ skúška: človek sa hýbe po mape cez reálne klávesy (šípky), boti hrajú.
// overí stabilitu, FPS, zachytávanie, smrť/oživenie a spraví screenshoty zo skutočnej hry.
// Spustenie: NODE_PATH=$(npm root -g) node tests/play.mjs [sekundy]
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const shots = join(here, 'shots');
mkdirSync(shots, { recursive: true });
const url = pathToFileURL(join(here, '..', 'index.html')).href;
const SECONDS = parseFloat(process.argv[2] || '45');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });

try {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.PB && PB.debug && PB.debug.state() === 'menu');
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => PB.debug.state() === 'playing');

  // vzorkovanie FPS v reálnom čase
  await page.evaluate(() => {
    window.__fps = { frames: 0, t0: performance.now(), samples: [], last: performance.now() };
    (function tick() {
      const f = window.__fps; const now = performance.now();
      f.frames++;
      if (now - f.last >= 1000) { f.samples.push(Math.round(f.frames * 1000 / (now - f.last))); f.frames = 0; f.last = now; }
      requestAnimationFrame(tick);
    })();
  });

  const keys = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'];
  let deaths = 0, captures = 0, maxPct = 0, shotsTaken = 0;
  const t0 = Date.now();
  let n = 0;
  while ((Date.now() - t0) / 1000 < SECONDS) {
    // náhodná zmena smeru reálnymi klávesmi; častejšie počas prvých sekúnd, nech to žije
    const key = keys[Math.floor(Math.random() * 4)];
    await page.keyboard.press(key);
    await sleep(260 + Math.random() * 340);
    n++;
    if (n % 12 === 0) {
      const s = await page.evaluate(() => {
        const g = PB.debug.game, p = g.players[0];
        return { alive: p.alive, deaths: p.deaths, kills: p.kills, territory: p.territory, N: g.N, state: g.state, round: g.round, elapsed: g.elapsed };
      });
      deaths = s.deaths; captures = Math.round(s.territory > 0 ? s.territory : 0);
      maxPct = Math.max(maxPct, s.territory / (s.N * s.N));
      if (s.state !== 'playing') break;
    }
    if (n === 14 || n === 40) {
      shotsTaken++;
      await page.screenshot({ path: join(shots, 'play-' + shotsTaken + '.png') });
    }
  }
  const fin = await page.evaluate(() => {
    const g = PB.debug.game, f = window.__fps;
    const ps = g.players.map((p) => ({ name: p.name, pct: +(p.territory / (g.N * g.N) * 100).toFixed(1), kills: p.kills, deaths: p.deaths, alive: p.alive }));
    return { elapsed: +g.elapsed.toFixed(1), state: g.state, round: g.round, players: ps, samples: f.samples, best: (() => { try { return localStorage.getItem('paperbox_best'); } catch (e) { return null; } })() };
  });
  const minFps = Math.min.apply(null, fin.samples.concat([999]));
  const avgFps = fin.samples.reduce((a, b) => a + b, 0) / Math.max(1, fin.samples.length);
  console.log('odohrané: ' + fin.elapsed + ' s, stav=' + fin.state + ', kolo=' + fin.round + ', stlačení=' + n);
  console.log('FPS: avg ' + avgFps.toFixed(1) + ', min ' + minFps + ' (vzorky: ' + fin.samples.join(' ') + ')');
  console.log('hráči: ' + fin.players.map((p) => p.name + ' ' + p.pct + '% (' + p.kills + 'K/' + p.deaths + 'D)').join(', '));
  console.log('chyby stránky: ' + errors.length + (errors.length ? ' -> ' + errors.join(' | ') : ''));
  const humanLeft = fin.state === 'playing';
  const ok = errors.length === 0 && (fin.state === 'roundover' || (fin.elapsed > SECONDS * 0.5 && fin.players.some((p) => p.pct > 0.5)));
  console.log(ok ? 'PLAY TEST: OK' : 'PLAY TEST: SKONTROLOVAŤ');
  if (!ok) process.exitCode = 1;
} catch (e) {
  console.error('PLAY TEST ZLYHAL: ' + (e && e.stack || e));
  process.exitCode = 1;
} finally {
  await browser.close();
}
