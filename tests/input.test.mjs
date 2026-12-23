/* Testy PB.Input – Playwright (klávesnica, myš, dotyk, gamepad mock, destroy) */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '../src');

function loadPlaywright() {
  try {
    return require('playwright');
  } catch (e) {
    try {
      const groot = execSync('npm root -g', { encoding: 'utf8' }).trim();
      return require(path.join(groot, 'playwright'));
    } catch (e2) {
      return null;
    }
  }
}

const pw = loadPlaywright();
if (!pw || !pw.chromium) {
  console.error('input.test.mjs: Playwright nie je dostupný (skús NODE_PATH=$(npm root -g) node tests/input.test.mjs)');
  process.exit(1);
}

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
}
function eq(a, b, msg) {
  assert.deepEqual(a, b, msg);
}
function step(name) {
  passed++;
  console.log('  ok ' + passed + ' – ' + name);
}
function sleep(ms) {
  return new Promise(res => setTimeout(res, ms));
}

const browser = await pw.chromium.launch({ headless: true });
let exitCode = 0;

try {
  const context = await browser.newContext({
    viewport: { width: 800, height: 600 },
    hasTouch: true
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));

  await page.setContent(
    '<!doctype html><html><head><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;touch-action:none}#app{width:100vw;height:100vh}</style></head>' +
    '<body><div id="app">Paper Box input test</div></body></html>'
  );
  await page.addScriptTag({ path: path.join(srcDir, 'input.js') });

  // Pomocníci a mock handlery v stránke
  await page.evaluate(() => {
    window.__ev = [];
    window.__intervals = { created: [], cleared: [] };
    var origSet = window.setInterval.bind(window);
    var origClear = window.clearInterval.bind(window);
    window.setInterval = function (fn, ms) {
      var id = origSet(fn, ms);
      window.__intervals.created.push(id);
      return id;
    };
    window.clearInterval = function (id) {
      window.__intervals.cleared.push(id);
      try { origClear(id); } catch (e) {}
    };

    window.__press = function (init) {
      var ev = new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true,
        code: init.code || '', key: init.key || '',
        repeat: !!init.repeat,
        ctrlKey: !!init.ctrlKey, metaKey: !!init.metaKey, altKey: !!init.altKey
      });
      if (init.keyCode !== undefined) {
        Object.defineProperty(ev, 'keyCode', { get: function () { return init.keyCode; } });
        Object.defineProperty(ev, 'which', { get: function () { return init.keyCode; } });
      }
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };

    window.__touch = function (type, x, y) {
      var t = { identifier: 1, clientX: x, clientY: y, pageX: x, pageY: y, target: window };
      var ev = new Event(type, { bubbles: true, cancelable: true });
      var list = [t];
      Object.defineProperty(ev, 'changedTouches', { value: list });
      Object.defineProperty(ev, 'touches', {
        value: (type === 'touchend' || type === 'touchcancel') ? [] : list
      });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };

    window.__pads = [null, null, null, null];
    window.__setNavPads = function (fn) {
      Object.defineProperty(navigator, 'getGamepads', {
        value: fn, configurable: true, writable: true
      });
    };
    window.__setNavPads(function () { return window.__pads; });
    window.__mkPad = function (spec) {
      var buttons = [];
      for (var i = 0; i < 17; i++) buttons.push({ pressed: false, value: 0 });
      var pressed = spec.buttons || [];
      for (var j = 0; j < pressed.length; j++) {
        if (typeof pressed[j] === 'number') buttons[pressed[j]] = { pressed: true, value: 1 };
      }
      return {
        connected: true, index: 0, id: 'Fake Pad', mapping: 'standard',
        buttons: buttons, axes: spec.axes || [0, 0, 0, 0]
      };
    };
    window.__setPad = function (spec) {
      if (!spec) { window.__pads = [null, null, null, null]; return; }
      window.__pads = [null, window.__mkPad(spec), null, null];
    };

    window.__input = PB.Input.create({
      onDir: function (d) { window.__ev.push('dir:' + d); },
      onConfirm: function () { window.__ev.push('confirm'); },
      onPause: function () { window.__ev.push('pause'); },
      onMute: function () { window.__ev.push('mute'); },
      onRestart: function () { window.__ev.push('restart'); }
    });
  });

  async function take() {
    return page.evaluate(() => {
      const a = window.__ev.slice();
      window.__ev.length = 0;
      return a;
    });
  }

  async function expectKeys(label, action, expected) {
    await take();
    await action();
    const got = await take();
    eq(got, expected, label);
  }

  async function synth(init) {
    return page.evaluate(i => {
      window.__ev.length = 0;
      const prevented = window.__press(i);
      return { prevented, events: window.__ev.slice() };
    }, init);
  }

  async function touchSeq(points) {
    await take();
    const prevented = [];
    for (const p of points) {
      prevented.push(await page.evaluate(a => window.__touch(a.type, a.x, a.y), p));
    }
    const events = await take();
    return { events, prevented };
  }

  async function pad(spec, waitMs) {
    await page.evaluate(s => window.__setPad(s), spec);
    await sleep(waitMs === undefined ? 80 : waitMs);
  }

  async function expectPad(label, spec, expected, waitMs) {
    await take();
    await pad(spec, waitMs);
    const got = await take();
    eq(got, expected, label);
  }

  // ================= klávesnica (reálne udalosti Playwright) =================
  console.log('Test 1: klávesnica');
  await expectKeys('ArrowUp', () => page.keyboard.press('ArrowUp'), ['dir:up']);
  await expectKeys('ArrowDown', () => page.keyboard.press('ArrowDown'), ['dir:down']);
  await expectKeys('ArrowLeft', () => page.keyboard.press('ArrowLeft'), ['dir:left']);
  await expectKeys('ArrowRight', () => page.keyboard.press('ArrowRight'), ['dir:right']);
  await expectKeys('WASD', async () => {
    for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) await page.keyboard.press(k);
  }, ['dir:up', 'dir:left', 'dir:down', 'dir:right']);
  await expectKeys('Enter', () => page.keyboard.press('Enter'), ['confirm']);
  await expectKeys('NumpadEnter', () => page.keyboard.press('NumpadEnter'), ['confirm']);
  await expectKeys('Space', () => page.keyboard.press('Space'), ['confirm']);
  await expectKeys('KeyP', () => page.keyboard.press('KeyP'), ['pause']);
  await expectKeys('Escape', () => page.keyboard.press('Escape'), ['pause']);
  await expectKeys('KeyM', () => page.keyboard.press('KeyM'), ['mute']);
  await expectKeys('KeyR', () => page.keyboard.press('KeyR'), ['restart']);
  await expectKeys('nepoužitá klávesa Q', () => page.keyboard.press('KeyQ'), []);
  await expectKeys('B (keyCode 66) nesmie byť confirm', () => page.keyboard.press('KeyB'), []);
  await expectKeys('Shift+A je stále smer vľavo', () => page.keyboard.press('Shift+KeyA'), ['dir:left']);
  step('šípky, WASD, Enter/NumpadEnter/Space, P/Esc, M, R');

  // Modifikátory: Ctrl/Meta/Alt sa ignorujú
  await take();
  await page.keyboard.down('Control');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.keyboard.press('KeyM');
  await page.keyboard.up('Control');
  eq(await take(), [], 'Ctrl+klávesy sa ignorujú');
  await page.keyboard.down('Alt');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('KeyP');
  await page.keyboard.up('Alt');
  eq(await take(), [], 'Alt+klávesy sa ignorujú');
  step('Ctrl/Alt (a Meta v syntetickom teste) sa ignorujú');

  // ================= syntetické klávesy: repeat, preventDefault, keyCode fallback =================
  console.log('Test 2: repeat, preventDefault, keyCode fallback');
  const repeatDir = await synth({ code: 'ArrowRight', key: 'ArrowRight', repeat: true });
  eq(repeatDir.events, ['dir:right'], 'repeat šípky = auto-repeat smeru');
  eq(repeatDir.prevented, true, 'repeat šípky preventDefault');

  const repeatEnter = await synth({ code: 'Enter', key: 'Enter', repeat: true });
  eq(repeatEnter.events, [], 'repeat Enter je ignorovaný');
  eq(repeatEnter.prevented, true, 'repeat Enter preventDefault');

  for (const init of [
    { code: 'KeyP', key: 'p', repeat: true },
    { code: 'KeyM', key: 'm', repeat: true },
    { code: 'KeyR', key: 'r', repeat: true }
  ]) {
    const r = await synth(init);
    eq(r.events, [], 'repeat ' + init.code + ' je ignorovaný');
    eq(r.prevented, true, 'repeat ' + init.code + ' preventDefault');
  }

  // Ctrl/Meta/Alt synteticky: žiadny event ani preventDefault
  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
    const init = { code: 'ArrowUp', key: 'ArrowUp' };
    init[mod] = true;
    const r = await synth(init);
    eq(r.events, [], mod + ' + šípka sa ignoruje');
    eq(r.prevented, false, mod + ' + šípka sa nemá spracovať');
    const init2 = { code: 'Enter', key: 'Enter' };
    init2[mod] = true;
    const r2 = await synth(init2);
    eq(r2.events, [], mod + ' + Enter sa ignoruje');
    eq(r2.prevented, false, mod + ' + Enter sa nemá spracovať');
  }

  // keyCode fallback (staré WebView / TV diaľkové ovládače)
  const legacyCases = [
    [{ keyCode: 38 }, ['dir:up']],
    [{ keyCode: 87 }, ['dir:up']],
    [{ keyCode: 40 }, ['dir:down']],
    [{ keyCode: 83 }, ['dir:down']],
    [{ keyCode: 37 }, ['dir:left']],
    [{ keyCode: 65 }, ['dir:left']],
    [{ keyCode: 39 }, ['dir:right']],
    [{ keyCode: 68 }, ['dir:right']],
    [{ keyCode: 13 }, ['confirm']],
    [{ keyCode: 23 }, ['confirm']],
    [{ keyCode: 66 }, ['confirm']],
    [{ keyCode: 160 }, ['confirm']],
    [{ key: 'Unidentified', keyCode: 23 }, ['confirm']],
    [{ key: 'Unidentified', keyCode: 66 }, ['confirm']],
    [{ keyCode: 27 }, ['pause']],
    [{ keyCode: 80 }, ['pause']],
    [{ keyCode: 179 }, ['pause']],
    [{ keyCode: 77 }, ['mute']],
    [{ keyCode: 82 }, ['restart']]
  ];
  for (const c of legacyCases) {
    const r = await synth(c[0]);
    eq(r.events, c[1], 'legacy ' + JSON.stringify(c[0]));
    eq(r.prevented, true, 'legacy preventDefault ' + JSON.stringify(c[0]));
  }

  // fallback podľa event.key bez code/keyCode
  const keyCases = [
    [{ key: 'ArrowLeft' }, ['dir:left']],
    [{ key: 'ArrowDown' }, ['dir:down']],
    [{ key: 'w' }, ['dir:up']],
    [{ key: ' ' }, ['confirm']],
    [{ key: 'Spacebar' }, ['confirm']],
    [{ key: 'Escape' }, ['pause']],
    [{ key: 'p' }, ['pause']],
    [{ key: 'm' }, ['mute']],
    [{ key: 'r' }, ['restart']]
  ];
  for (const c of keyCases) {
    const r = await synth(c[0]);
    eq(r.events, c[1], 'key ' + JSON.stringify(c[0]));
  }

  // keyCode 66 nesmie chytiť bežné 'b' (code KeyB / key b)
  const keyB = await synth({ code: 'KeyB', key: 'b', keyCode: 66 });
  eq(keyB.events, [], 'KeyB s keyCode 66 nie je confirm');
  eq(keyB.prevented, false, 'KeyB sa nemá preventDefault');

  const unknown = await synth({ code: 'KeyQ', key: 'q', keyCode: 81 });
  eq(unknown.events, [], 'neznáma klávesa nič nerobí');
  eq(unknown.prevented, false, 'neznáma klávesa bez preventDefault');

  const preventSamples = [
    { code: 'ArrowUp', key: 'ArrowUp' },
    { code: 'Enter', key: 'Enter' },
    { code: 'Space', key: ' ' },
    { code: 'Escape', key: 'Escape' },
    { code: 'KeyP', key: 'p' },
    { code: 'KeyM', key: 'm' },
    { code: 'KeyR', key: 'r' },
    { code: 'KeyW', key: 'w' }
  ];
  for (const init of preventSamples) {
    const r = await synth(init);
    eq(r.prevented, true, 'preventDefault pre ' + init.code);
  }
  step('repeat, preventDefault, key/keyCode fallback, KeyB guard');

  // ================= myš =================
  console.log('Test 3: myš');
  await expectKeys('klik myšou → confirm', () => page.mouse.click(200, 200), ['confirm']);
  await take();
  await page.evaluate(() => {
    window.__ev.length = 0;
    window.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 2 }));
    window.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 }));
    window.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
    window.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, altKey: true }));
  });
  eq(await take(), [], 'pravé/stredné tlačidlo a Ctrl/Alt+klik sa ignorujú');
  step('klik myšou → confirm, modifikátory a iné tlačidlá ignorované');

  // ================= dotyk (syntetické TouchEventy) =================
  console.log('Test 4: dotyk – tap/swipe');
  let g = await touchSeq([
    { type: 'touchstart', x: 300, y: 300 },
    { type: 'touchend', x: 304, y: 302 }
  ]);
  eq(g.events, ['confirm'], 'tap → confirm');
  ok(g.prevented.every(Boolean), 'touch preventDefault');

  g = await touchSeq([
    { type: 'touchstart', x: 300, y: 300 },
    { type: 'touchmove', x: 302, y: 301 },
    { type: 'touchend', x: 303, y: 304 }
  ]);
  eq(g.events, ['confirm'], 'tap s malým pohybom → confirm');

  g = await touchSeq([
    { type: 'touchstart', x: 300, y: 300 },
    { type: 'touchend', x: 315, y: 300 }
  ]);
  eq(g.events, [], 'pohyb 15 px (medzi 10 a 24) nič nerobí');

  g = await touchSeq([
    { type: 'touchstart', x: 100, y: 100 },
    { type: 'touchend', x: 124, y: 100 }
  ]);
  eq(g.events, [], 'presne 24 px ešte nie je swipe');

  g = await touchSeq([
    { type: 'touchstart', x: 100, y: 100 },
    { type: 'touchend', x: 125, y: 100 }
  ]);
  eq(g.events, ['dir:right'], '25 px → swipe right');

  g = await touchSeq([
    { type: 'touchstart', x: 400, y: 300 },
    { type: 'touchend', x: 360, y: 305 }
  ]);
  eq(g.events, ['dir:left'], 'swipe vľavo na konci → dir:left, žiadny confirm');

  g = await touchSeq([
    { type: 'touchstart', x: 400, y: 300 },
    { type: 'touchend', x: 360, y: 320 }
  ]);
  eq(g.events, ['dir:left'], 'horizontálna os prevláda');

  g = await touchSeq([
    { type: 'touchstart', x: 300, y: 400 },
    { type: 'touchmove', x: 302, y: 370 },
    { type: 'touchmove', x: 302, y: 340 },
    { type: 'touchend', x: 302, y: 340 }
  ]);
  eq(g.events, ['dir:up'], 'swipe nahor počas pohybu → jediný dir:up');

  g = await touchSeq([
    { type: 'touchstart', x: 300, y: 200 },
    { type: 'touchmove', x: 308, y: 260 },
    { type: 'touchend', x: 308, y: 260 }
  ]);
  eq(g.events, ['dir:down'], 'swipe nadol → dir:down');

  g = await touchSeq([
    { type: 'touchstart', x: 100, y: 100 },
    { type: 'touchmove', x: 140, y: 108 },
    { type: 'touchend', x: 140, y: 108 }
  ]);
  eq(g.events, ['dir:right'], 'swipe vpravo → dir:right');

  g = await touchSeq([
    { type: 'touchstart', x: 300, y: 300 },
    { type: 'touchcancel', x: 300, y: 300 }
  ]);
  eq(g.events, [], 'touchcancel nič nespustí');

  g = await touchSeq([
    { type: 'touchstart', x: 300, y: 300 },
    { type: 'touchend', x: 301, y: 301 }
  ]);
  eq(g.events, ['confirm'], 'po swipe/cancel funguje ďalší tap');

  // reálny tap cez Playwright touchscreen (hasTouch context)
  await take();
  await page.touchscreen.tap(250, 250);
  await sleep(30);
  eq(await take(), ['confirm'], 'reálny touchscreen tap → práve jeden confirm');
  step('tap, swipe (všetky smery, hranice 10/24 px), cancel, reálny tap');

  // ================= gamepad (mock navigator.getGamepads) =================
  console.log('Test 5: gamepad – D-pad, stick, tlačidlá, edge-triggered');
  await pad(null, 60);
  await take();

  await expectPad('D-pad hore (12)', { buttons: [12] }, ['dir:up']);
  await sleep(90);
  eq(await take(), [], 'držanie D-padu neopakuje');
  await expectPad('pustenie D-padu', null, []);
  await expectPad('D-pad hore znova (reset po pustení)', { buttons: [12] }, ['dir:up']);
  await expectPad('D-pad dole (13)', { buttons: [13] }, ['dir:down']);
  await expectPad('D-pad vľavo (14)', { buttons: [14] }, ['dir:left']);
  await expectPad('D-pad vpravo (15)', { buttons: [15] }, ['dir:right']);
  await expectPad('zmena smeru 15→14', { buttons: [14] }, ['dir:left']);
  await expectPad('zmena smeru 14→15', { buttons: [15] }, ['dir:right']);
  await expectPad('pustenie D-padu', null, []);
  step('D-pad 12–15: edge-triggered, zmena smeru, reset po pustení');

  await expectPad('stick vpravo (0.9)', { axes: [0.9, 0, 0, 0] }, ['dir:right']);
  await sleep(90);
  eq(await take(), [], 'držanie sticku neopakuje');
  await expectPad('stick v mŕtvej zóne (0.4) → reset', { axes: [0.4, 0, 0, 0] }, []);
  await expectPad('stick vpravo znova', { axes: [0.9, 0, 0, 0] }, ['dir:right']);
  await expectPad('stick hore (-0.8)', { axes: [0, -0.8, 0, 0] }, ['dir:up']);
  await expectPad('stick dole (0.8)', { axes: [0, 0.8, 0, 0] }, ['dir:down']);
  await expectPad('stick vľavo (-0.8)', { axes: [-0.8, 0, 0, 0] }, ['dir:left']);
  await expectPad('diagonála – prevláda X', { axes: [0.9, 0.3, 0, 0] }, ['dir:right']);
  await expectPad('diagonála – prevláda Y', { axes: [0.1, -0.9, 0, 0] }, ['dir:up']);
  await expectPad('stick v strede → reset', { axes: [0, 0, 0, 0] }, []);
  await expectPad('stick 0.55 (hranica deadzone)', { axes: [0.55, 0, 0, 0] }, []);
  await expectPad('stick 0.56 → smer', { axes: [0.56, 0, 0, 0] }, ['dir:right']);
  await expectPad('stick stred', { axes: [0, 0, 0, 0] }, []);
  step('ľavý stick: deadzone 0.55, dominantná os, reset v strede');

  await expectPad('A (0) → confirm', { buttons: [0] }, ['confirm']);
  await sleep(90);
  eq(await take(), [], 'držanie A neopakuje');
  await expectPad('pustenie A', { buttons: [] }, []);
  await expectPad('A znova → confirm', { buttons: [0] }, ['confirm']);
  await expectPad('Start (9) → pause', { buttons: [9] }, ['pause']);
  await sleep(90);
  eq(await take(), [], 'držanie Start neopakuje');
  await expectPad('Back (8) → pause', { buttons: [8] }, ['pause']);
  await sleep(90);
  eq(await take(), [], 'držanie Back neopakuje');
  await expectPad('pustenie 9/8', null, []);
  await expectPad('9+8 súčasne → pause raz', { buttons: [9, 8] }, ['pause']);
  await expectPad('pustenie', null, []);
  await expectPad('kombinácia A+12 naraz', { buttons: [0, 12] }, ['dir:up', 'confirm']);
  await expectPad('pustenie', null, []);
  step('A (0) confirm, Start (9) a Back (8) pause – edge-triggered');

  await expectPad('pripojenie s 12 stlačeným', { buttons: [12] }, ['dir:up']);
  await expectPad('odpojenie gamepadu', null, []);
  await expectPad('opätovné pripojenie s 12 → nový edge', { buttons: [12] }, ['dir:up']);
  await expectPad('pustenie', null, []);
  step('odpojenie/pripojenie gamepadu resetuje stav');

  // chybajúce / zlyhávajúce getGamepads
  await page.evaluate(() => window.__setNavPads(function () { throw new Error('getGamepads zlyhalo'); }));
  await sleep(80);
  eq(await take(), [], 'getGamepads throwing: žiadne eventy');
  await page.evaluate(() => window.__setNavPads(undefined));
  await sleep(80);
  eq(await take(), [], 'getGamepads undefined: žiadne eventy');
  await page.evaluate(() => window.__setNavPads(function () { return window.__pads; }));
  await sleep(60);
  step('getGamepads throwing/undefined je bezpečné');

  // ================= destroy =================
  console.log('Test 6: destroy');
  const timerInfo1 = await page.evaluate(() => {
    window.__input.destroy();
    window.__input.destroy(); // idempotentné
    return {
      created: window.__intervals.created.slice(),
      cleared: window.__intervals.cleared.slice()
    };
  });
  eq(timerInfo1.created.length, 1, 'jeden poll interval vytvorený');
  eq(timerInfo1.cleared.length, 1, 'destroy vyčistil interval');
  eq(timerInfo1.cleared[0], timerInfo1.created[0], 'vyčistený je správny interval');

  await take();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.keyboard.press('KeyP');
  await page.keyboard.press('KeyM');
  await page.keyboard.press('KeyR');
  await page.mouse.click(150, 150);
  await page.evaluate(() => {
    window.__touch('touchstart', 300, 300);
    window.__touch('touchend', 300, 300);
    window.__setPad({ buttons: [12, 0, 9, 8] });
  });
  await sleep(90);
  eq(await take(), [], 'po destroy žiadne eventy (klávesy, myš, dotyk, gamepad)');
  step('destroy() odstráni listenery a zastaví gamepad polling');

  // ================= odolné handlery a chýbajúce handlery =================
  console.log('Test 7: výnimky v handleroch a chýbajúce handlery');
  await page.evaluate(() => {
    window.__setPad(null);
    window.__setNavPads(function () { throw new Error('pads boom'); });
    window.__input2 = PB.Input.create({
      onDir: function () { throw new Error('handler dir boom'); },
      onConfirm: function () { throw new Error('handler confirm boom'); },
      onPause: function () { throw new Error('handler pause boom'); },
      onMute: function () { throw new Error('handler mute boom'); },
      onRestart: function () { throw new Error('handler restart boom'); }
    });
  });
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('KeyP');
  await page.keyboard.press('Escape');
  await page.keyboard.press('KeyM');
  await page.keyboard.press('KeyR');
  await page.mouse.click(160, 160);
  await page.evaluate(() => {
    window.__touch('touchstart', 200, 200);
    window.__touch('touchend', 200, 200);
    window.__touch('touchstart', 400, 300);
    window.__touch('touchend', 350, 300);
  });
  await sleep(70);
  // gamepad s handlermi, ktoré hádžu
  await page.evaluate(() => {
    window.__setNavPads(function () { return window.__pads; });
    window.__setPad({ buttons: [0, 9, 12] });
  });
  await sleep(90);
  await page.evaluate(() => {
    window.__setPad({ buttons: [12], axes: [0.9, 0, 0, 0] });
  });
  await sleep(90);
  await page.evaluate(() => {
    window.__input2.destroy();
    window.__setPad(null);
  });
  step('výnimky z handlerov ani getGamepads neuniknú (žiadny pageerror)');

  await page.evaluate(() => {
    window.__input3 = PB.Input.create();
    window.__setNavPads(undefined);
  });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('KeyM');
  await page.mouse.click(170, 170);
  await page.evaluate(() => {
    window.__touch('touchstart', 200, 200);
    window.__touch('touchend', 200, 200);
  });
  await sleep(80);
  await page.evaluate(() => {
    window.__input3.destroy();
  });
  step('PB.Input.create() bez handlerov je bezpečné');

  eq(pageErrors, [], 'žiadne neodchytené chyby stránky: ' + pageErrors.join(' | '));

  const timerInfo2 = await page.evaluate(() => ({
    created: window.__intervals.created.length,
    cleared: window.__intervals.cleared.length
  }));
  eq(timerInfo2.created, 3, 'tri vytvorené poll intervaly (3× create)');
  eq(timerInfo2.cleared, 3, 'všetky tri vyčistené pri destroy');
  step('každý create() má vlastný interval a destroy() ho vždy vyčistí');

  await context.close();
} catch (e) {
  exitCode = 1;
  console.error('\ninput.test.mjs: ZLYHALO');
  console.error(e && e.stack ? e.stack : e);
} finally {
  await browser.close();
}

if (exitCode === 0) {
  console.log('\ninput.test.mjs: OK (' + passed + ' skupín testov prešlo)');
}
process.exit(exitCode);
