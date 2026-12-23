// Paper Box – screenshoty + benchmark renderera cez Playwright (headless Chromium).
// Spustenie:  NODE_PATH=$(npm root -g) node tests/render-shot.mjs
// Voliteľne:  node tests/render-shot.mjs --only=big   (len vybraná scéna)
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shotsDir = path.join(__dirname, 'shots');
fs.mkdirSync(shotsDir, { recursive: true });

const previewUrl = pathToFileURL(path.join(__dirname, 'render-preview.html')).href;
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.split('=')[1] : null;
const allScenes = ['start', 'trails', 'big', 'dead', 'win'];
const scenes = only ? allScenes.filter((s) => s === only) : allScenes;
const viewports = [
  { width: 1280, height: 720, tag: '1280x720' },
  { width: 1920, height: 1080, tag: '1920x1080' }
];

const report = { shots: [], errors: [], bench: null, noHud: null, firstFrame: null, live: null };

function fail(msg) {
  report.errors.push(msg);
  console.error('CHYBA: ' + msg);
}

const browser = await chromium.launch({ headless: true });

for (const vp of viewports) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 1
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e)));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push('console: ' + m.text());
  });

  for (const scene of scenes) {
    pageErrors.length = 0;
    await page.goto(previewUrl + '?scene=' + encodeURIComponent(scene) + '&manual=1', { waitUntil: 'load' });
    await page.waitForFunction('window.PBPreview && window.PBPreview.ready === true', null, { timeout: 15000 });
    const info = await page.evaluate(() => {
      const p = window.PBPreview;
      const cv = document.getElementById('c');
      return {
        scene: p.scene, kind: p.kind, time: p.time,
        canvas: [cv.width, cv.height],
        players: p.game.players.length,
        pct: p.game.players[0].territory / (p.game.N * p.game.N),
        alive: p.game.players[0].alive
      };
    });
    const file = path.join(shotsDir, scene + '-' + vp.tag + '.png');
    await page.screenshot({ path: file });
    report.shots.push({ file: path.relative(path.join(__dirname, '..'), file), scene, viewport: vp.tag, info });
    console.log('shot ' + path.relative(path.join(__dirname, '..'), file) +
      '  [' + info.kind + '] time=' + info.time.toFixed(2) + ' players=' + info.players +
      ' pct=' + (info.pct * 100).toFixed(1) + '% alive=' + info.alive);
    if (pageErrors.length) fail(scene + '@' + vp.tag + ': ' + pageErrors.join(' ; '));
  }

  // benchmark + prvý frame len raz (na 1920x1080)
  if (vp.width === 1920 && !only) {
    report.bench = {};
    for (const scene of ['big', 'trails']) {
      await page.goto(previewUrl + '?scene=' + scene + '&manual=1', { waitUntil: 'load' });
      await page.waitForFunction('window.PBPreview && window.PBPreview.ready === true', null, { timeout: 15000 });
      const b = await page.evaluate(() => window.PBPreview.bench(180, true));
      report.bench[scene] = b;
      console.log('bench[' + scene + '] hud=' + b.hud + ' avg=' + b.avg + 'ms p50=' + b.p50 + 'ms p95=' + b.p95 + 'ms max=' + b.max + 'ms rawAvg=' + b.rawAvg + 'ms flush=' + b.flushMs + 'ms (gridVersion unchanged: ' + b.gridUnchanged + ')');
    }

    // live scéna s reálnym core (ak existuje)
    await page.goto(previewUrl + '?scene=live&manual=1', { waitUntil: 'load' });
    await page.waitForFunction('window.PBPreview && window.PBPreview.ready === true', null, { timeout: 15000 });
    const live = await page.evaluate(() => {
      const p = window.PBPreview;
      return { kind: p.kind, players: p.game.players.length, at: p.time };
    });
    report.live = live;
    if (live.kind === 'live') {
      await page.screenshot({ path: path.join(shotsDir, 'live-1920x1080.png') });
      console.log('live: reálny core OK (players=' + live.players + ')');
    } else {
      console.log('live: PB.Core zatiaľ nie je – preset preskočený (fallback start)');
    }

    // prvý frame s dt=0 + nemennosť game
    await page.goto(previewUrl + '?scene=start&manual=1', { waitUntil: 'load' });
    await page.waitForFunction('window.PBPreview && window.PBPreview.ready === true', null, { timeout: 15000 });
    report.firstFrame = await page.evaluate(() => window.PBPreview.testFirstFrame());
    console.log('firstFrame: ' + JSON.stringify(report.firstFrame));
    if (!report.firstFrame.ok) fail('testFirstFrame zlyhal: ' + JSON.stringify(report.firstFrame));
  }

  await context.close();
}

await browser.close();

fs.writeFileSync(path.join(shotsDir, 'report.json'), JSON.stringify(report, null, 2));
console.log('report: tests/shots/report.json');
if (report.errors.length) {
  console.error('ZLYHANIA: ' + report.errors.length);
  process.exit(1);
}
console.log('hotovo.');
