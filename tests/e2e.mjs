#!/usr/bin/env node
// Paper Box – end-to-end test hotovej hry (index.html) v headless Chromiu (Playwright).
// Spustenie:  NODE_PATH=$(npm root -g) node tests/e2e.mjs
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, '..');
const shots = join(here, 'shots');
mkdirSync(shots, { recursive: true });
const url = pathToFileURL(join(rootDir, 'index.html')).href;

const results = [];
function check(cond, msg) {
  results.push({ ok: !!cond, msg });
  console.log((cond ? '  OK   ' : '  FAIL ') + msg);
  if (!cond) process.exitCode = 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const VW = parseInt(process.env.E2E_W || '1280', 10);
const VH = parseInt(process.env.E2E_H || '720', 10);
const PFX = process.env.E2E_PREFIX || 'e2e-';
const DPR = parseFloat(process.env.E2E_DPR || '1');
console.log('viewport ' + VW + 'x' + VH + ' dpr ' + DPR);
const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: DPR });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });

const state = () => page.evaluate(() => PB.debug.state());
const shot = (name) => page.screenshot({ path: join(shots, PFX + name.replace(/^e2e-/, '')) });
const waitState = (s, timeout = 5000) =>
  page.waitForFunction((want) => window.PB && PB.debug && PB.debug.state() === want, s, { timeout, polling: 'raf' });

try {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.PB && PB.debug && PB.debug.state() === 'menu', null, { timeout: 8000 });
  await sleep(500);

  // ---------- 1. menu ----------
  check((await state()) === 'menu', 'po načítaní je stav menu');
  check(await page.locator('#scr-menu:not(.off)').count() === 1, 'menu obrazovka je viditeľná');
  const items = await page.locator('#menu-main li').allTextContents();
  check(items.length === 3, 'menu má 3 položky (' + items.join(' | ') + ')');
  check(items[0].includes('Hrať') && items[1].includes('Ako hrať') && items[2].includes('Zvuk'), 'texty menu sú správne');
  const sel0 = await page.locator('#menu-main li.sel').textContent();
  check(sel0.includes('Hrať'), 'vybratá je prvá položka (Hrať)');
  await shot('e2e-01-menu.png');

  await page.keyboard.press('ArrowDown');
  await sleep(80);
  check((await page.locator('#menu-main li.sel').textContent()).includes('Ako hrať'), 'ArrowDown presunie výber na Ako hrať');
  await page.keyboard.press('ArrowUp');
  await sleep(80);
  check((await page.locator('#menu-main li.sel').textContent()).includes('Hrať'), 'ArrowUp presunie výber späť na Hrať');

  // ---------- 2. štart hry ----------
  await page.keyboard.press('Enter');
  await waitState('playing');
  check((await state()) === 'playing', 'Enter v menu spustí hru');
  check(await page.locator('#scr-menu.off').count() === 1, 'menu sa skrylo');
  await sleep(700);
  await shot('e2e-02-playing.png');

  const info = await page.evaluate(() => {
    const g = PB.debug.game;
    return { N: g.N, players: g.players.length, humanAlive: g.players[0].alive, bots: g.players.filter(p => p.isBot).length };
  });
  check(info.N === 120 && info.bots === 7 && info.players === 8, 'hra beží: 120x120, 7 botov + človek');
  check(info.humanAlive, 'človek je na začiatku živý');

  // FPS
  const fps = await page.evaluate(() => new Promise((res) => {
    let n = 0; const t0 = performance.now();
    function tick() { n++; if (performance.now() - t0 < 1200) requestAnimationFrame(tick); else res(n / ((performance.now() - t0) / 1000)); }
    requestAnimationFrame(tick);
  }));
  console.log('  info FPS (headless): ' + fps.toFixed(1));
  check(fps > 25, 'snímková frekvencia > 25 FPS (' + fps.toFixed(1) + ')');

  // canvas nie je prázdny (menu prekryté, kreslí sa svet + HUD)
  const nonBlank = await page.evaluate(() => {
    const c = document.getElementById('game');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4 * 997) seen.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
    return seen.size;
  });
  check(nonBlank > 12, 'canvas je vykreslený (rozmanité farby: ' + nonBlank + ')');

  // ---------- 3. ovládanie smeru klávesnicou ----------
  // (človek sa v hre stále hýbe a môže práve zomrieť na stopu bota – preto skúšku v prípade smrti zopakujeme)
  const keyFor = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  let dirOk = false, oppOk = false, d0 = '?', d1 = '?', d2 = '?', wantKey = '?', wantDir = '?', opp = '?';
  for (let attempt = 0; attempt < 6 && !(dirOk && oppOk); attempt++) {
    await page.waitForFunction(() => {
      const p = PB.debug.game.players[0];
      return PB.debug.state() === 'playing' && p.alive && p.dirQueue.length === 0;
    }, null, { timeout: 15000, polling: 'raf' });
    await sleep(50);
    const a0 = await page.evaluate(() => ({ dir: PB.debug.game.players[0].dir, alive: PB.debug.game.players[0].alive }));
    if (!a0.alive) continue;
    d0 = a0.dir;
    wantDir = (d0 === 'left' || d0 === 'right') ? 'up' : 'right';
    wantKey = keyFor[wantDir];
    await page.keyboard.press(wantKey);
    await sleep(170);
    const a1 = await page.evaluate(() => ({ dir: PB.debug.game.players[0].dir, alive: PB.debug.game.players[0].alive }));
    if (!a1.alive) continue; // zomrel počas skúšky → nový pokus
    d1 = a1.dir;
    dirOk = d1 === wantDir;
    if (!dirOk) continue;
    opp = { up: 'down', down: 'up', left: 'right', right: 'left' }[d1];
    await sleep(180);
    await page.keyboard.press(keyFor[opp]);
    await sleep(220);
    const a2 = await page.evaluate(() => ({ dir: PB.debug.game.players[0].dir, alive: PB.debug.game.players[0].alive, queue: PB.debug.game.players[0].dirQueue.length }));
    if (!a2.alive) { dirOk = false; continue; }
    d2 = a2.dir;
    oppOk = d2 === wantDir && a2.queue === 0;
  }
  check(dirOk, 'kláves ' + wantKey + ' zmení smer na ' + wantDir + ' (bol ' + d0 + ', teraz ' + d1 + ')');
  check(oppOk, 'protismer (' + opp + ') sa ignoruje (stále ' + d2 + ')');

  // ---------- 4. pauza / pokračovanie / reštart / auto-pauza ----------
  await page.keyboard.press('p');
  await waitState('paused');
  check(await page.locator('#scr-pause:not(.off)').count() === 1, 'P zobrazí pauzu');
  const el1 = await page.evaluate(() => PB.debug.game.elapsed);
  await sleep(350);
  const el2 = await page.evaluate(() => PB.debug.game.elapsed);
  check(el1 === el2, 'v pauze sa simulácia nepohne (elapsed ' + el1.toFixed(2) + ' = ' + el2.toFixed(2) + ')');
  await shot('e2e-03-pause.png');
  await page.keyboard.press('p');
  await waitState('playing');
  check(true, 'P v pauze pokračuje v hre');

  await page.keyboard.press('Escape');
  await waitState('paused');
  check(true, 'Esc pozastaví hru');
  await page.keyboard.press('r');
  await waitState('playing');
  await sleep(120);
  const el3 = await page.evaluate(() => PB.debug.game.elapsed);
  check(el3 < el1 && el3 < 0.6, 'R v pauze reštartuje kolo (elapsed ' + el3.toFixed(2) + ')');

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await waitState('paused');
  check(true, 'strata fokusu (blur) automaticky pozastaví hru');
  await page.keyboard.press('Enter');
  await waitState('playing');
  check(true, 'Enter v pauze pokračuje v hre');

  // ---------- 5. zvuk ----------
  const s0 = await page.evaluate(() => PB.debug.sound.isEnabled());
  await page.keyboard.press('m');
  await sleep(120);
  const s1 = await page.evaluate(() => PB.debug.sound.isEnabled());
  check(s0 !== s1, 'M prepne zvuk (' + s0 + ' -> ' + s1 + ')');
  check((await page.locator('#toast').textContent()).includes('Zvuk:'), 'toast hlási zmenu zvuku');
  const ls = await page.evaluate(() => { try { return localStorage.getItem('paperbox_sound'); } catch (e) { return 'ERR'; } });
  check(ls === (s1 ? '1' : '0'), 'voľba zvuku je v localStorage (' + ls + ')');
  await page.keyboard.press('m');
  await sleep(120);
  check((await page.evaluate(() => PB.debug.sound.isEnabled())) === s0, 'druhé M vráti zvuk späť');

  // ---------- 6. pomocník a návrat do menu ----------
  await page.keyboard.press('p');
  await waitState('paused');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await sleep(120);
  check((await page.locator('#menu-pause li.sel').textContent()).includes('Hlavné menu'), 'šípky v pauze vyberú Hlavné menu');
  await page.keyboard.press('Enter');
  await waitState('menu');
  check(true, 'Hlavné menu v pauze vráti do menu');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => PB.debug.state() === 'help', null, { timeout: 3000 });
  check(await page.locator('#scr-help:not(.off)').count() === 1, 'Ako hrať otvorí pomocníka');
  await sleep(450);
  await shot('e2e-04-help.png');
  await page.keyboard.press('Escape');
  await waitState('menu');
  check(true, 'Esc v pomocníkovi vráti do menu');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await waitState('playing');
  check(true, 'z menu sa dá znova spustiť hra');

  // ---------- 7. skutočné vyhratie kola (malá mapa, bez botov) a jeho overlay ----------
  await page.evaluate(() => {
    const g = PB.debug.game;
    g.reset({ size: 26, botCount: 0, targetPct: 0.05, seed: 7 });
    PB.debug.renderer.reset();
  });
  await sleep(250);
  const start = await page.evaluate(() => {
    const p = PB.debug.game.players[0];
    return { cx: Math.floor(p.x), cy: Math.floor(p.y), t: p.territory, alive: p.alive };
  });
  check(start.alive && start.t === 25, 'malá mapa: človek štartuje s 5x5 blobom (territory ' + start.t + ')');
  const setDir = (d) => page.evaluate((dd) => PB.debug.game.setDirection(PB.debug.game.players[0], dd), d);
  const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 6000, polling: 'raf' });

  await setDir('up');
  await until((c) => Math.floor(PB.debug.game.players[0].y) <= c.cy - 3, start);
  await setDir('right');
  await until((c) => Math.floor(PB.debug.game.players[0].x) >= c.cx + 3, start);
  await setDir('down');
  await until((c) => Math.floor(PB.debug.game.players[0].y) >= c.cy, start);
  await setDir('left');
  await until(() => PB.debug.state() === 'roundover');
  const after = await page.evaluate(() => {
    const g = PB.debug.game, p = g.players[0];
    return { state: g.state, winnerId: g.winnerId, pct: p.territory / (g.N * g.N), alive: p.alive, trail: p.trail.length };
  });
  check(after.state === 'roundover' && after.winnerId === 1, 'uzavretie slučky na malej mape vyhrá kolo (winnerId ' + after.winnerId + ')');
  check(after.pct >= 0.05 && after.trail === 0, 'zachytené územie >= cieľ a stopa je prázdna (' + (after.pct * 100).toFixed(2) + ' %)');
  await sleep(1500);
  check(await page.locator('#scr-roundover:not(.off)').count() === 1, 'po výhre sa zobrazí overlay konca kola');
  check((await page.locator('#ro-title').textContent()).includes('VÍŤAZSTVO'), 'titul overlaye je VÍŤAZSTVO!');
  check(!(await page.locator('#ro-record').getAttribute('class')).includes('off'), 'ukáže sa odznak NOVÝ REKORD');
  await shot('e2e-05-roundover.png');

  const saved = await page.evaluate(() => { try { return localStorage.getItem('paperbox_best'); } catch (e) { return null; } });
  let savedOk = false;
  try { const o = JSON.parse(saved); savedOk = o && o.pct >= 0.05 && o.round === 1; } catch (e) {}
  check(savedOk, 'rekord je uložený v localStorage (' + saved + ')');

  // OK -> ďalšie kolo
  await page.keyboard.press('Enter');
  await waitState('playing');
  const r2 = await page.evaluate(() => ({ round: PB.debug.game.round, state: PB.debug.game.state }));
  check(r2.round === 2 && r2.state === 'playing', 'OK po konci kola spustí kolo 2');

  // ---------- 8. prehra kola (vyhrá bot) -> odveta v tom istom kole ----------
  await page.keyboard.press('p');
  await waitState('paused');
  await sleep(150);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await sleep(150);
  await page.keyboard.press('Enter');
  await waitState('menu');
  await page.keyboard.press('Enter');
  await waitState('playing');
  await page.evaluate(() => {
    const g = PB.debug.game;
    g.reset({ round: 3, size: 34, botCount: 1, targetPct: 0.05, seed: 5 });
    PB.debug.renderer.reset();
  });
  await page.waitForFunction(() => PB.debug.state() === 'roundover', null, { timeout: 30000, polling: 'raf' });
  const lost = await page.evaluate(() => ({ winner: PB.debug.game.winnerId, round: PB.debug.game.round }));
  check(lost.winner === 2 && lost.round === 3, 'kolo môže vyhrať aj bot (winnerId ' + lost.winner + ', kolo ' + lost.round + ')');
  await sleep(1500);
  check(await page.locator('#scr-roundover:not(.off)').count() === 1, 'po výhre bota sa zobrazí overlay');
  const roTitle = await page.locator('#ro-title').textContent();
  check(roTitle.includes('VYHRAL'), 'titul overlaye hlási výhru bota (' + roTitle + ')');
  const roItem = await page.locator('#menu-roundover li').textContent();
  check(roItem.includes('Skús to znova') && roItem.includes('3'), 'po prehre ponúkne odvetu v tom istom kole (' + roItem.trim() + ')');
  await shot('e2e-06-lose.png');
  await page.keyboard.press('Enter');
  await waitState('playing');
  const r3 = await page.evaluate(() => ({ round: PB.debug.game.round, state: PB.debug.game.state }));
  check(r3.round === 3 && r3.state === 'playing', 'odveta beží znova v kole 3');
  // do skúšok ovládania kurzorom nasadnime čisté kolo 1 (bez closer bota, ktorý by mohol rýchlo vyhrať)
  await page.evaluate(() => {
    const g = PB.debug.game;
    g.reset({ round: 1, size: 120, botCount: 7, targetPct: 0.70, botSpeed: 8.0, seed: 11 });
    PB.AI.reset();
    PB.debug.renderer.reset();
  });
  await sleep(150);

  // ---------- 9. ovládanie myšou / virtuálnym kurzorom (TV Bro: bodka + OK = klik) ----------
  async function center(sel) {
    const b = await page.locator(sel).boundingBox();
    if (!b) throw new Error('nemám boundingBox pre ' + sel);
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
  async function clickAt(x, y, wait = 130) { await page.mouse.click(x, y); await sleep(wait); }
  async function clickSel(sel, wait = 150) { const c = await center(sel); await clickAt(c.x, c.y, wait); }

  // pauza tlačidlom na obrazovke, pokračovanie klikom na položku menu
  check(await page.locator('#pad:not(.off)').count() === 1, 'počas hry je vidno ovládací panel (D-pad + PAUZA)');
  await clickSel('#pad [data-pad="pause"]');
  await waitState('paused');
  check(await page.locator('#pad.off').count() === 1, 'klik na PAUZA tlačidlo pozastaví hru (panel sa skryje)');
  await clickSel('#menu-pause li:nth-child(1)');
  await waitState('playing');
  check(true, 'klik na „Pokračovať“ v pauze obnoví hru');

  // klik na šípku na obrazovke
  const keyDir = { up: 0, down: 0, left: 0, right: 0 };
  let padOk = false, dPad0 = '?', tPad = '?';
  for (let attempt = 0; attempt < 6 && !padOk; attempt++) {
    await page.waitForFunction(() => { const p = PB.debug.game.players[0]; return p.alive && p.dirQueue.length === 0 && PB.debug.state() === 'playing'; }, null, { timeout: 15000, polling: 'raf' });
    await sleep(40);
    const cur = await page.evaluate(() => PB.debug.game.players[0].dir);
    dPad0 = cur; tPad = (cur === 'left' || cur === 'right') ? 'up' : 'right';
    await clickSel('#pad [data-pad="' + tPad + '"]', 170);
    const a = await page.evaluate(() => ({ dir: PB.debug.game.players[0].dir, alive: PB.debug.game.players[0].alive }));
    if (a.alive) padOk = a.dir === tPad;
  }
  check(padOk, 'klik na šípku „' + tPad + '“ na obrazovke zmení smer (predtým ' + dPad0 + ')');

  // klik na stranu obrazovky = smer
  const zonePoint = (dir) => {
    const w = page.viewportSize().width, h = page.viewportSize().height;
    if (dir === 'up') return { x: w / 2, y: h * 0.18 };
    if (dir === 'down') return { x: w / 2, y: h * 0.84 };
    if (dir === 'left') return { x: w * 0.18, y: h / 2 };
    return { x: w * 0.82, y: h / 2 };
  };
  let zoneOk = false, dZone0 = '?', tZone = '?';
  for (let attempt = 0; attempt < 6 && !zoneOk; attempt++) {
    await page.waitForFunction(() => { const p = PB.debug.game.players[0]; return p.alive && p.dirQueue.length === 0 && PB.debug.state() === 'playing'; }, null, { timeout: 15000, polling: 'raf' });
    await sleep(40);
    const cur = await page.evaluate(() => PB.debug.game.players[0].dir);
    dZone0 = cur; tZone = (cur === 'left' || cur === 'right') ? 'up' : 'right';
    const pt = zonePoint(tZone);
    await clickAt(pt.x, pt.y, 170);
    const a = await page.evaluate(() => ({ dir: PB.debug.game.players[0].dir, alive: PB.debug.game.players[0].alive }));
    if (a.alive) zoneOk = a.dir === tZone;
  }
  check(zoneOk, 'klik na stranu obrazovky („' + tZone + '“) zmení smer (predtým ' + dZone0 + ')');

  // menu sa dá ovládať klikaním: pauza -> Hlavné menu -> Ako hrať -> späť -> Hrať
  await clickSel('#pad [data-pad="pause"]');
  await waitState('paused');
  await clickSel('#menu-pause li:nth-child(3)');
  await waitState('menu');
  check(true, 'klik na „Hlavné menu“ v pauze vráti do menu');
  await clickSel('#menu-main li:nth-child(2)');
  await page.waitForFunction(() => PB.debug.state() === 'help', null, { timeout: 3000 });
  check(true, 'klik na „Ako hrať“ otvorí pomocníka');
  await sleep(400);
  await clickAt(VW / 2, VH * 0.86);
  await waitState('menu');
  check(true, 'klik kdekoľvek v pomocníkovi vráti do menu');
  await clickSel('#menu-main li:nth-child(1)');
  await waitState('playing');
  check(true, 'klik na „Hrať“ spustí hru');
  check(await page.locator('#pad:not(.off)').count() === 1, 'ovládací panel je znova vidno');

  // ---------- 10. dotykový režim (TV Bro „finger“ – syntetické dotykové udalosti) ----------
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: true });
    const tp = await ctx.newPage();
    const terr = [];
    tp.on('pageerror', (e) => terr.push('pageerror: ' + e.message));
    await tp.goto(url, { waitUntil: 'load' });
    await tp.waitForFunction(() => window.PB && PB.debug && PB.debug.state() === 'menu', null, { timeout: 8000 });
    await sleep(300);
    const tcenter = async (sel) => { const b = await tp.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    let c = await tcenter('#menu-main li:nth-child(1)');
    await tp.touchscreen.tap(c.x, c.y);
    await tp.waitForFunction(() => PB.debug.state() === 'playing', null, { timeout: 5000 });
    check(true, 'dotyk: ťuknutie na „Hrať“ spustí hru');
    let tOk = false;
    for (let attempt = 0; attempt < 6 && !tOk; attempt++) {
      await tp.waitForFunction(() => { const p = PB.debug.game.players[0]; return p.alive && p.dirQueue.length === 0 && PB.debug.state() === 'playing'; }, null, { timeout: 15000, polling: 'raf' });
      await sleep(40);
      const cur = await tp.evaluate(() => PB.debug.game.players[0].dir);
      const target = (cur === 'left' || cur === 'right') ? 'up' : 'right';
      c = await tcenter('#pad [data-pad="' + target + '"]');
      await tp.touchscreen.tap(c.x, c.y);
      await sleep(180);
      const a = await tp.evaluate(() => ({ dir: PB.debug.game.players[0].dir, alive: PB.debug.game.players[0].alive }));
      if (a.alive) tOk = a.dir === target;
    }
    check(tOk, 'dotyk: ťuknutie na šípku na obrazovke zmení smer');
    // dotyk: pauza tlačidlom a návrat klikom na položku
    c = await tcenter('#pad [data-pad="pause"]');
    await tp.touchscreen.tap(c.x, c.y);
    await tp.waitForFunction(() => PB.debug.state() === 'paused', null, { timeout: 4000 });
    check(true, 'dotyk: ťuknutie na PAUZA pozastaví hru');
    c = await tcenter('#menu-pause li:nth-child(1)');
    await tp.touchscreen.tap(c.x, c.y);
    await tp.waitForFunction(() => PB.debug.state() === 'playing', null, { timeout: 4000 });
    check(true, 'dotyk: ťuknutie na „Pokračovať“ obnoví hru');
    check(terr.length === 0, 'dotyk: žiadne chyby v stránke (' + terr.length + ')' + (terr.length ? ': ' + terr.join(' | ') : ''));
    await ctx.close();
  }

  check(errors.length === 0, 'žiadne chyby v stránke (' + errors.length + ')' + (errors.length ? ': ' + errors.join(' | ') : ''));

  const failed = results.filter((r) => !r.ok);
  console.log('\nE2E: ' + (results.length - failed.length) + '/' + results.length + ' prešlo' + (failed.length ? ' – ZLYHANIA: ' + failed.map((f) => f.msg).join('; ') : ''));
} catch (e) {
  console.error('\nE2E ZLYHALO: ' + (e && e.stack || e));
  if (errors.length) console.error('chyby stránky: ' + errors.join(' | '));
  process.exitCode = 1;
  try { await shot('e2e-fail.png'); } catch (e2) {}
} finally {
  await browser.close();
}
