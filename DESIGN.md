# Paper Box – technický kontrakt (DESIGN.md)

Hra podobná **Paper.io 2** pre Android TV box (Xiaomi Mi Box / Google TV), hrateľná cez diaľkový ovládač
v prehliadači TV Bro. Výsledok je **jeden súbor `paper-box/index.html`** (HTML + CSS + JS, žiadne závislosti,
žiadna sieť). Zdrojové moduly sú v `src/` a `node build.mjs` ich zlepí do `index.html`.

> Tento dokument je **záväzná špecifikácia**. Každý agent implementuje iba svoje súbory a riadi sa týmito
> rozhraniami. Ak je niečo nejasné, drž sa literalného znenia a radšej sa opýtaj hlavného agenta.

## 1. Súbory a vlastníctvo

| Súbor | Vlastník | Obsah |
|---|---|---|
| `src/config.js` | main | `PB.CONFIG`, `PB.rng`, `PB.util`, `PB.FONT` (hotové, nemeň) |
| `src/core.js` | CORE agent | simulácia (herné pravidlá), žiadne DOM/AI závislosti |
| `src/ai.js` | AI agent | rozhodovanie botov |
| `src/audio.js` | SOUND agent | procedurálny zvuk + hudba (WebAudio) |
| `src/input.js` | SOUND agent | klávesnica, diaľkový ovládač, gamepad, dotyk/myš |
| `src/render.js` | RENDER agent | celé vykreslenie na canvas (svet + HUD) |
| `src/template.html` | main | HTML kostra + CSS (overlay menu, pomocník) |
| `src/main.js` | main | stavový automat, hlavná slučka, prepájanie modulov |
| `build.mjs` | main | zlepí `config → core → ai → audio → input → render → main` do `index.html` |
| `tests/core.test.mjs` | TESTER agent | nezávislé testy `core.js` podľa tejto špecifikácie |
| `tests/core-selfcheck.mjs` | CORE agent | vlastné rýchle smoketesty |
| `tests/ai.test.mjs` | AI agent | testy AI (mock + integrácia s reálnym core) |
| `tests/sound.test.mjs`, `tests/input.test.mjs` | SOUND agent | testy zvuku a vstupu |
| `tests/render-preview.html`, `tests/render-shot.mjs`, `tests/shots/` | RENDER agent | náhľad + screenshoty na ladenie vzhľadu |

**Kódové pravidlá (dôležité kvôli starším WebView na TV):**
- Každý `src/*.js` je samostatná IIFE: `(function (root) { 'use strict'; var PB = root.PB = root.PB || {}; ... })(typeof window !== 'undefined' ? window : globalThis);`
- **Žiadne** `import`/`export`, žiadne externé knižnice, žiadne `fetch`, žiadne obrázky/zvukové súbory.
- **ES2017-safe syntax** (staršie Android WebView): žiadne `?.`, `??`, `||=`, `Object.hasOwn`, `Array.at`, class fields, top-level await, `{...spread}` v objektových literáloch. Používaj `var/let/const`, arrow funkcie, template literals, deštruktúrovanie, `for...of`, `Object.assign`.
- Slovenské texty v UI s diakritikou; kód a komentáre môžu byť po slovensky.
- Bez `console.log` v produkčných moduloch (výnimka: `console.warn` pri zlyhaní zvuku).
- Node testy: `node tests/<subor>.test.mjs` (importuj `../src/config.js` atď. – sú to skripty bez exportov, po importe použi `globalThis.PB`).
- Playwright (už nainštalovaný): `NODE_PATH=$(npm root -g) node tests/<skript>.mjs` → `require('playwright').chromium.launch()` (headless, funguje). Screenshoty ukladaj do `paper-box/tests/shots/` a daj sa na ne pozrieť nástrojom na čítanie obrázkov.

## 2. Pravidlá hry (simulácia)

Mapa je **toruse** (opakuje sa dookola v oboch osiach) s `N × N` bunkami, `N = game.N` (predvolene 120).
Bunka `(cx, cy)` má index `cell = cy * N + cx`. Susedia bunky sú 4 (hore, dole, vľavo, vpravo), s wraparoundom.

Hráči: `game.players[0]` je vždy **človek** (id 1), ostatní sú boti (id 2..`1+botCount`).
Súradnice hráča `x, y` sú v bunkách (float, `0..N`, bod `(0,0)` je ľavý horný roh bunky `(0,0)`).
Bunka hráča je `(floor(x) mod N, floor(y) mod N)`. Pohyb je plynulý v 4 smeroch, zmena smeru je okamžitá (len kolmo).

### 2.1. Územie a stopa
- `grid[cell]` = id vlastníka bunky, `0` = neutrálne územie. Na začiatku kola má každý hráč štvorcovú „štartovaciu plochu“ (blob) `w × h` buniek, `player.x/y` je stred blobu (stred bunky).
- Keď hráč stojí na **vlastnom** území, nemá stopu (`trail.length === 0`).
- Keď z vlastného územia vstúpi na bunku, ktorá nie je jeho (neutrálna alebo súperova), **začne stopu**: bunka sa zapíše do `player.trail` (poradie vstupu) a `player.trailStartX/Y` = presná pozícia (continuous) v momente vstupu na prvú bunku stopy.
- Kým má hráč stopu, každá ďalšia novovstúpená bunka (iná ako jeho vlastné územie) sa pripíše na koniec `player.trail`. Stopa sa teda ťahá aj cez územie súpera (tie bunky sú v stope, kým sa stopa neuzavrie).
- **Uzavretie stopy:** keď hráč so stopou vstúpi na **vlastnú** bunku, stopa sa uzavrie:
  1. Všetky bunky stopy sa stanú jeho územím.
  2. Na toruse sa nájdu komponenty (4-susedia, wraparound) buniek, ktoré **nie sú** jeho (`grid[cell] !== playerId`).
  3. Komponent s **najväčším počtom buniek** je „vonkajšok“ (pri zhode vyhráva komponent s najmenším minimálnym indexom bunky). Všetky **ostatné** komponenty sú uzavreté: každá bunka v nich, ktorá je neutrálna (`grid === 0`), sa stane jeho územím. Bunky súperov v uzavretých komponentoch zostávajú súperom.
  4. `gained` = počet buniek, ktoré hráč týmto získal (bunky stopy + obsadené neutrálne bunky). Stopa sa vyprázdni.
  5. Ak `player.territory / (N*N) >= targetPct` → hra končí výhrou tohto hráča (viď 2.4).
- Poznámka: ak stopa obopína celú mapu (neobvyklé), komplement je jeden komponent → nič sa nezíska (`gained = trail.length`, len bunky stopy). Presne to vyplýva z bodu 3.

### 2.2. Smrť
- **Vlastná stopa:** ak hráč vstúpi na bunku, ktorá je v jeho vlastnej stope → zomiera (`cause: 'self'`, `by: 0`).
- **Cudzia stopa:** ak hráč vstúpi na bunku, ktorá patrí do stopy iného hráča `q` → **zomiera `q`** (`cause: 'trail'`, `by: playerId`); vstupujúci hráč pokračuje (a bunku si pripíše do svojej stopy, ak nie je jeho územím). `killer.kills++`.
- **Čelný stret:** ak dvaja živí hráči v tom istom podkroku skončia v tej istej bunke, alebo si vymenili bunky (`A.old === B.new && B.old === A.new && A.new !== B.new`), obaja zomierajú (`cause: 'headon'`, `by: 0`). Ak by hráč už bol mŕtvy z tohto stretu, jeho vstup do bunky sa už nespracúva.
- **Smrť hráča `p`:** zmaže sa celá jeho stopa (jeho bunky `trailOwner` → 0, `trail` → prázdne) a **celé jeho územie** (všetky bunky `grid === p.id` → 0, `p.territory = 0`); `p.alive = false`, `p.deaths++`, `p.respawnTimer =` čas oživenia (človek `respawnHuman`, bot náhodne v `[respawnBotMin, respawnBotMax]` z RNG). `p.dirQueue` sa vyprázdni. Emitne sa `death` event.
- **Oživenie:** keď `respawnTimer` klesne na ≤ 0, hráč dostane novú štartovaciu plochu (blob) na voľnom mieste (viď 2.3), `alive = true`, `trail` prázdna, smer náhodný, `trailStart` reset, `curCell` = bunka pod ním. Emitne sa `respawn` event.
  Ak sa voľné miesto nenašlo, `respawnTimer = 0.2` a skúsi sa o ďalší podkrok.

### 2.3. Štart / štartovacia plocha (blob)
- Veľkosti: človek `humanBlob` (5), boti náhodne `botBlobMin..botBlobMax` (4..6) celých buniek (RNG).
- Blob `w × h` s ľavým horným rohom `(tx, ty)` zaberá bunky `tx..tx+w-1`, `ty..ty+h-1` a **nesmie sa otáčať cez okraj**: `SPAWN_MARGIN <= tx`, `tx + w <= N - SPAWN_MARGIN`, to isté pre `ty`.
- Pri vytváraní / oživovaní hráča sa hľadá voľné miesto: všetky bunky blobu sú neutrálne (`grid === 0`), `trailOwner === 0`, a všetky bunky v okolí blobu do vzdialenosti 2 bunky (štvorec zväčšený o 2, v rámci mapy) sú tiež neutrálne a bez stopy; zároveň torusová vzdialenosť stredu blobu od pozície každého iného živého hráča je ≥ `minDist` (`minDistHuman = SPAWN_MIN_DIST_HUMAN * N` pre človeka, `minDistBot = SPAWN_MIN_DIST_BOT * N` pre botov).
  Skúša sa až 400 náhodných kandidátov (RNG). Ak sa nenašiel, skúša sa iba podmienka neutrality blobu + okolia bez požiadavky na vzdialenosť (ďalších 400). Ak stále nič, vráti sa `null` (hráč sa neoživí teraz).
- Na začiatku kola sa hráči umiestňujú v poradí: človek, potom boti 1..botCount. `p.x = tx + w/2`, `p.y = ty + h/2`. Všetky bunky blobu dostanú `grid = p.id`, `p.territory = w*h`.

### 2.4. Kolo, výhra, koniec
- `game.state`: `'playing'` alebo `'roundover'`. `game.winnerId` (0 ak nikto).
- Keď niekto dosiahne `territory / (N*N) >= targetPct` (s toleranciou 1e-9), nastaví sa `state = 'roundover'`, `winnerId`, emitne `roundwin` a simulácia sa **okamžite zastaví** (ďalšie podkroky sa už nerobia; ďalšie `game.update()` nič nerobí).
- `game.update(dt)` v stave `'roundover'` je no-op.

### 2.5. Jeden krok simulácie `game.update(dt)`
- Ak `state !== 'playing'` alebo `dt <= 0` → nič. `dt` sa orezáva na max 0.25 s.
- `game.elapsed += dt`.
- Krok sa rozdelí na `n = ceil(maxRýchlosť * dt / MAX_SUBSTEP_MOVE)` podkrokov s `h = dt / n` (maxRýchlosť = max `speed` živých hráčov; ak nikto nežije, `n = 1`).
- V každom podkroku `h`:
  1. **Pohyb:** pre každého živého hráča v poradí id: ak `dirQueue` nie je prázdne, `dir = dirQueue.shift()`; `x = wrap(x + dx*speed*h, N)`, `y = wrap(y + dy*speed*h, N)`.
  2. **Čelný stret:** `oldCell` = bunka pred pohybom (`player.curCell`), `newCell` = bunka po pohybe. Podľa 2.2 sa zabijú dvojice (same newCell alebo výmena buniek). Mŕtvi sa už nižšie nespracúvajú.
  3. **Vstup do bunky:** pre každého stále živého hráča v poradí id: ak `newCell !== curCell`, spracuj vstup (2.1/2.2) a nastav `curCell = newCell`. Hráč, ktorý zomrel počas tejto fázy (napr. ho zabil iný hráč vstupom na jeho stopu), sa už nespracúva. Ak sa počas fázy vyhlási výhra (`roundover`), fáza aj všetky ďalšie podkroky končia.
  4. **Časovače oživenia:** pre mŕtvych hráčov `respawnTimer -= h`; ak ≤ 0, pokus o oživenie (2.2/2.3). (Oživený hráč sa v tomto podkroku už nepohne.)
- Poradie v rámci id je deterministické; rovnaký `seed` + rovnaké volania `setDirection` = rovnaký priebeh.

### 2.6. `setDirection`
`game.setDirection(playerOrId, dir)`:
- Ignoruj ak `state !== 'playing'`, hráč neexistuje / nie je živý, alebo `dir` nie je `'up'|'down'|'left'|'right'`.
- `ref` = posledný prvok `player.dirQueue` (ak existuje), inak `player.dir`. Ak `dir === ref` alebo `dir` je **protismer** `ref` → ignoruj (otáčať sa o 180° nedá).
- Inak pridaj `dir` do `dirQueue` (max dĺžka 2; ak je plná, ignore).

## 3. Dátové rozhranie (čo vidí AI, render, main, testy)

### 3.1. `game` (vytvára `PB.Core.createGame(options)`, vracia `game`)
```
game.N              // veľkosť mapy v bunkách (int)
game.options        // zlúčené aktuálne nastavenia (vid nižšie)
game.round          // číslo kola (int, default 1)
game.state          // 'playing' | 'roundover'
game.winnerId       // 0 alebo id víťaza
game.elapsed        // sekundy od začiatku kola
game.players        // [human, bot1, bot2, ...]  (players[i].id === i + 1)
game.grid           // Uint8Array(N*N), hodnoty 0..players.length
game.trailOwner     // Uint8Array(N*N), 0 = žiadna stopa, inak id hráča, ktorému bunka patrí do stopy
game.gridVersion    // int, zvýši sa o 1 pri KAŽDEJ zmene gridu (zachytenie, smrť, štart/oživenie)
game.update(dt)
game.setDirection(playerOrId, dir)
game.drainEvents()  // vráti pole eventov nahromadených od posledného volania a vyprázdni frontu
game.reset(overrides) // pozri nižšie; vráti game
```
**`options` (defaulty z `PB.CONFIG`, `roundOptions(round)` dopĺňa `botCount`, `targetPct`, `botSpeed`):**
`seed` (12345), `round` (1), `size` (`GRID` 120), `botCount` (7), `targetPct` (0.70), `botSpeed` (8.0), `humanSpeed` (9.2),
`humanBlob` (5), `botBlobMin` (4), `botBlobMax` (6), `respawnHuman` (1.5), `respawnBotMin` (2.2), `respawnBotMax` (5.0),
`spawnMinDistHuman` (0.24), `spawnMinDistBot` (0.14), `spawnMargin` (3).
- `createGame(options)`: `round = options.round || 1`; zvyšné defaulty = `roundOptions(round)` + `CONFIG`; zlúč s `options`; `reset()`.
- `reset(overrides)`: zlúč `overrides` do `options`. Ak sa zmenilo `round` a `overrides` neobsahuje ani `botCount`, ani `targetPct`, ani `botSpeed`, aplikuj `roundOptions(round)`. Potom vytvor nový `grid`, `trailOwner`, nové objekty `players` (id 1 = človek `name:'Ty'`, `color: CONFIG.COLORS.HUMAN`, `isBot:false`; boti `name: CONFIG.BOT_NAMES[i]`, `color: CONFIG.COLORS.BOTS[i]`, `isBot:true`, `speed: botSpeed`), `state='playing'`, `winnerId=0`, `elapsed=0`, `gridVersion++`, vyprázdni event frontu, `rng = PB.rng(seed)`, umiestni hráčov (2.3). Pri každom `reset` sa RNG inicializuje na `seed` (rovnaké nastavenia = rovnaké rozloženie).
- `size` musí byť aspoň 20 (inak ho orež na 20); `botCount` 0..MAX_BOTS.

### 3.2. `player`
```
id, name, color, isBot, speed,
x, y,                 // float bunky 0..N
dir,                  // 'up'|'down'|'left'|'right'
dirQueue,             // pole čakajúcich smerov (0..2)
alive,                // bool
respawnTimer,         // sekundy (0 keď žije)
territory,            // počet buniek, ktoré hráč vlastní (vždy = počet grid[cell] === id)
trail,                // pole indexov buniek stopy v poradí vstupu (prázdne, ak nestojí na cudzom)
trailStartX, trailStartY, // presná pozícia začiatku stopy (platné keď trail.length > 0)
curCell,              // index bunky pod hráčom
kills, deaths,        // štatistiky od začiatku kola (smrť -> ++deaths, kill -> ++kills)
```
(Interné polia navyše sú dovolené, napr. `trailMap`.)

### 3.3. Eventy (fronta `game.drainEvents()`)
```
{ type: 'capture',  playerId, gained, pct, x, y }      // uzavretie stopy; pct = territory/(N*N) po zachytení; x,y = pozícia hráča (bunky)
{ type: 'death',    playerId, by, cause, x, y, lost }  // by = id vraha alebo 0; cause = 'trail'|'self'|'headon'; x,y = stred bunky smrti; lost = počet stratených buniek územia
{ type: 'respawn',  playerId, x, y }                   // x,y = nová pozícia hráča
{ type: 'roundwin', playerId, pct }
```
Eventy sa pridávajú v okamihu vzniku (poradie ako nastali). `capture` sa emituje pri každom uzavretí stopy (aj keď `gained` je len bunky stopy).

## 4. Moduly

### 4.1. `src/core.js` – `PB.Core`
`PB.Core.createGame(options)` podľa bodu 3. Nič iné sa od modulu nevyžaduje (môže mať interné helpery).
Core **nesmie** volať AI, render, zvuk ani nič z DOM.

### 4.2. `src/ai.js` – `PB.AI`
```
PB.AI.reset()            // zabudni pamäť botov (main volá pri reset/menu)
PB.AI.update(game, dt)   // main volá každý frame PRED game.update(dt), len v stave 'playing'
PB.AI.think(game, player) // (voliteľné, ale odporúčané) jedno rozhodnutie pre jedného bota – použiteľné v testoch
```
- Bot riadi sám seba výhradne cez `game.setDirection(player, dir)` (rovnaké pravidlo žiadnych 180° obrátok!) a čítanie verejného stavu (3.1–3.2). Pamäť botov drž v `WeakMap` kľúčovanej objektom `player` (po smrti/oživení sa pamäť resetuje).
- Cieľ: boti sa správajú ako slušní hráči Paper.io – **vychádzajú z územia, opisujú slučky (obdĺžniky / tvary), vracajú sa domov a zaberajú územie**; vyhýbajú sa vlastnej stope; keď je stopa dlhá / nebezpečná, vracajú sa najkratšou cestou (BFS cez bunky, vyhýbajúc sa vlastnej stope) na vlastné územie; pri väčších kolách agresívnejšie (napr. prejsť cez stopu súpera v dosahu, dlhšie slučky). Nikdy nestoja na mieste (vždy majú nejaký smer).
- Obtiažnosť podľa `game.options.round` (napr. dĺžka slučiek, presnosť návratu, agresivita).
- Deterministickosť nie je podmienkou (Math.random je OK), ale nesmieš sa spoliehať na `PB.CONFIG.BOT_SPEED_*` pre rýchlosť – rýchlosť rieši core.
- Výkon: `update` musí byť lacný (BFS max párkrát za sekundu na bota, žiadne alokácie veľkých polí každý frame).
- Testy `tests/ai.test.mjs` (musia prejsť s reálnym core):
  - 60 s simulácie (3600 frameov, `dt=1/60`, `size:120`, `botCount:7`, `seed` pevný): bez výnimiek, čas < 2 s.
  - Boti naozaj zaberajú územie: aspoň raz počas 60 s majú boti spolu ≥ 10 % mapy a aspoň 5 z 8 hráčov (botov) niekedy dosiahlo ≥ 60 buniek územia.
  - Nie sú samovražední: počet `death` eventov s `cause === 'self'` medzi botmi za 60 s < 12 (z toho prvých 10 s po štarte < 2).
  - Žiadny bot nestojí na mieste: každý živý bot sa za 2 s posunie aspoň o 5 buniek (okrem práve oživených).
  - Boti vracajú územie: aspoň raz za 60 s sa niektorému botovi uzavrie stopa s `gained >= 20`.

### 4.3. `src/audio.js` – `PB.Sound`
Procedurálny zvuk cez WebAudio (žiadne súbory). Všetko musí byť bezpečné (ak `AudioContext` neexistuje / je pozastavený, funkcie potichu nič nerobia a nehádžu výnimky).
```
PB.Sound.unlock()                  // vytvorí/prebudí AudioContext (volá main pri prvom stlačení OK)
PB.Sound.isEnabled()               // bool (perzistované v localStorage kľúč 'paperbox_sound', default true)
PB.Sound.setEnabled(on)            // zapne/vypne všetko (efekty aj hudbu)
PB.Sound.toggle()                  // vráti nový stav
PB.Sound.sfx(name, param)          // prehrá efekt; pozri zoznam
PB.Sound.music(on)                 // zapne/vypne jemnú procedurálnu hudbu (loop) počas hry
PB.Sound.handleEvent(ev, humanId)  // namapuje core event na sfx (vid nižšie)
```
**Názvy sfx:** `uiMove`, `uiSelect`, `uiBack`, `start` (štart kola), `pause`, `resume`,
`capture` (`param` = 0..1, čím väčší záber, tým bohatší akord – aspoň 3 úrovne), `enemyCapture` (ticho, vzdialené),
`kill` (hráč zabil bota), `death` (hráč zomrel), `enemyDeath` (ticho), `respawn` (hráč ožil), `win` (fanfára ~2 s), `lose` (krátka zostupná melódia), `tick` (krátky tik).
**`handleEvent`:** `capture` → ak `playerId === humanId` tak `sfx('capture', clamp(gained/150, 0.1, 1))`, inak `enemyCapture`;
`death` → ak `playerId === humanId` tak `death`; ak `by === humanId` (a `playerId !== humanId`) tak `kill`; inak ak `playerId !== humanId` tak `enemyDeath`;
`respawn` → ak `playerId === humanId` tak `respawn`; `roundwin` → `sfx(playerId === humanId ? 'win' : 'lose')` a `music(false)`.
**Hudba:** jemný loop (bas + arpeggio, ~100–110 BPM, nízka hlasitosť), štartuje `music(true)`, zastaví `music(false)` alebo `setEnabled(false)`; pri `setEnabled(true)` a ak bola hudba žiadaná, obnoví sa. Použi lookahead scheduler (setInterval 100 ms, plánovanie ~0.3 s dopredu).
Zvuk nech je príjemný, nie pískľavý: krátke obálky (attack ~5 ms, žiadne klikance), master gain ~0.5, efekty tiché (~0.1–0.25), hudba ešte tichšie. Pokús sa o „veselý paperový“ charakter (pluck/marimba-like sine+triangle, šumové whoosh).

### 4.4. `src/input.js` – `PB.Input`
```
var input = PB.Input.create({ onDir, onConfirm, onPause, onMute, onRestart });
input.destroy();  // odoberie všetky listenery a zastaví polling gamepadu
```
- `onDir(dir)` – `'up'|'down'|'left'|'right'`. Klávesnica: šípky + WASD; **auto-repeat klávesnice je povolený** (každý keydown). Gamepad: D-pad (tlačidlá 12–15) a ľavý stick (osi 0/1, deadzone 0.55) – emitovať len pri **zmene** smeru (edge-triggered, žiadny umelý repeat); keď sa palička vráti do stredu, resetovať stav.
- `onConfirm()` – Enter, NumpadEnter, Space, keyCody 13/23/66/160 (DPAD_CENTER/OK na TV), len keď `!event.repeat`; gamepad tlačidlo 0 (A) edge; klik myšou; tap na dotykovej obrazovke.
- `onPause()` – Escape, KeyP, keyCody 27/80/179 (MediaPlayPause), `!repeat`; gamepad 9 (Start) a 8 (Select/Back) edge.
- `onMute()` – KeyM (keyCode 77), `!repeat`.
- `onRestart()` – KeyR (keyCode 82), `!repeat`.
- Dotyk: swipe (vzdialenosť > 24 CSS px, prevláda horizontálna/vertikálna os) → `onDir`, ťuknutie (pohyb < 10 px) → `onConfirm`. Myš: `click` → `onConfirm`.
- Používaj `event.code`/`event.key` s fallbackom na `event.keyCode` (staré WebView). Ignoruj udalosti s Ctrl/Meta/Alt. Pre spracované klávesy volaj `preventDefault()` (aby šípky/space nescrollovali a TV prehliadač nereagoval). `keydown`/`keyup` na `window`, touch na `window` s `{ passive: false }`.
- Gamepad polluj `setInterval` ~16 ms cez `navigator.getGamepads` (bezpečne, ak chýba → preskoč). Žiadne výnimky z handlerov inputu.

### 4.5. `src/render.js` – `PB.Render`
```
var renderer = PB.Render.create(canvas);
renderer.resize();                 // canvas.width/height = CSS veľkosť * min(devicePixelRatio, 2); main volá pri štarte a resize okna
renderer.reset();                  // vyčistí častice, popupy, kameru (snap na hráča), cache
renderer.event(ev);                // spracuje core event (častice, plávajúce čísla, otras, prstence)
renderer.draw(game, dt, opts);     // vykreslí celý frame; opts = { hud: true|false } (default true); dt v sekundách (0..0.05)
```
- Všetko sa kreslí na canvas 2D v CSS pixeloch (ctx.setTransform(dpr,0,0,dpr,0,0)), súradnice viewportu `w × h`.
- **Kamera:** sleduje `game.players[0]` (človeka) s plynulým dobiehaním (exponenciálne, nezávislé od FPS; pri wraparounde používaj `PB.util.wrapDelta`). Keď je človek mŕtvy, kamera zostane na poslednej pozícii. Pri oživení človeka (prechod `!bol alive → alive` v `draw`) alebo po `reset()` kamera **skočí** na hráča. Vertikálne vidno `VIEW_H = 42` buniek (štvorec bunky = `h / 42` px, na 16:9 je vidno ~74,7 × 42 buniek). Na 1080p je bunka ~25,7 px.
- **Vzhľad (paper.io 2 štýl, „paper“ estetika):** svetlý papierový podklad (#f4f1ea) s veľmi jemnou mriežkou buniek (bodky/čiary), farebné územia (farba hráča, vzdušné, prípadne jemný vnútorný vzor a tmavší okraj), stopy ako výrazné zaoblené línie v farbe hráča (so svetlejším jadrom / žiarou a bodkou na konci), hráči ako roztomilé papierové postavičky (zaoblený štvorec/„papierik“ s očami a smerom, jemný tieň, „pop“ animácia pri oživení). Torus: všetko sa kreslí s wraparoundom (9 posunutých kópií alebo výpočet viditeľného rozsahu s mod N), aby pri prechode cez okraj mapy nič neblikalo.
- **Výkon:** územie udržiavaj v cache (offscreen canvas `N*CELL` px, prekresli iba keď sa zmení `game.gridVersion`), minimapu tiež (z `game.grid`). Cieľ: `draw` pri 1920×1080 < 6 ms priemerne v headless Chrome. Žiadne vytváranie gradientov/objektov vnútri per-cell slučky každý frame (gradienty cache-uj alebo používaj ploché farby).
- **HUD** (keď `opts.hud !== false`; všetko škáluj podľa `u = h / 720`, ukotvi k rohom; font `PB.FONT`, dobrá čitateľnosť aj z 3 m na TV – veľké tučné čísla, tmavé polopriesvitné zaoblené panely, biely text):
  - **Vľavo hore:** „KOLO 3“ malé; pod tým veľké `42,5 %` (podiel územia človeka, `PB.util.pctText`), label „TVOJE ÚZEMIE“; pod tým progress bar k cieľu: „CIEĽ 74 %“ s vyznačenou cieľovou métou a aktuálnym postupom (farba hráča).
  - **Vpravo hore:** minimapa (celá mapa `N×N`, farebné územia, bodka hráča; ~ 150*u px), pod ňou **rebríček** všetkých hráčov zoradený podľa `territory` (farebný štítok, meno, `%`; riadok človeka zvýraznený, prvý hráč malá korunka/„1.“).
  - **Dole v stredu:** jemný hint „ŠÍPKY = SMER   OK / P = PAUZA   M = ZVUK“ (zobraz iba prvých ~25 s od `game.elapsed` v kole, jemne sa vysvieť a zmizni).
  - **Keď je človek mŕtvy:** v strede obrazovky panel „UMREL SI!“ + „Ožiješ o 1,2 s“ (odpočet z `player.respawnTimer`, `pctText`/1 desatinné miesto s čiarkou) + dôvod („Vlastná stopa“, „Zrazil ťa {meno}“, „Čelný stret“ – meno podľa `by`). Ak `respawnTimer <= 0` text „Oživujem…“.
  - **Udalosti (`renderer.event(ev)`):** `capture` → prstenec/vlna + plávajúce „+12,4 %“ (pri človeku veľké a výrazné, pri botoch malé); `death` → výbuch častíc v farbe hráča, otras kamery (pri smrti človeka silnejší), krátky farebný záblesk; `respawn` → „pop“ prstenec a iskry; `roundwin` → konfety v okolí víťaza. Častice sú interné, aktualizuj ich v `draw` podľa `dt`.
  - **Torus v HUD:** minimapa je vždy celá; rebríček číta `player.territory / (N*N)`.
- Render nesmie meniť `game` (iba čítať). Nevyžaduje žiadne iné moduly okrem `config.js` (`PB.CONFIG`, `PB.util`, `PB.FONT`).
- Na ladenie použi `tests/render-preview.html` (načíta `../src/config.js`, `../src/core.js` ak existuje – inak vlastný mock stav – a `../src/render.js`) a `tests/render-shot.mjs` (Playwright screenshoty 1280×720 a 1920×1080 rôznych situácií: štart, stopy, veľké územia, smrť, koniec kola). Screenshoty si sám prezri a iteruj na vzhľade.

### 4.6. `src/main.js` + `src/template.html` (main agent)
Stavový automat `menu | help | playing | paused | roundover`, DOM overlaye, hlavná slučka:
```
 každý frame: dt = clamp(..., 0, 0.05)
 if (state === 'playing'): PB.AI.update(game, dt); game.update(dt); pre každý event z game.drainEvents():
     renderer.event(ev); PB.Sound.handleEvent(ev, 1); ak roundwin → naplánuj koniec kola
 renderer.draw(game, dt, { hud: state !== 'menu' && state !== 'help' })
```
Klávesy: `OK` = štart / pauza / pokračovať / ďalšie kolo; `P/Esc` = pauza/pokračovať; `M` = zvuk; `R` (v pauze) = reštart kola; v menu hore/dole výber, OK potvrdiť, vľavo/vpravo prepnúť zvuk. Automatická pauza pri strate fokusu (`blur`, `visibilitychange`). Rekord (`paperbox_best`) = najvyššie dosiahnuté % človeka v kole + číslo kola, v localStorage.

## 5. Ako testovať
```bash
cd paper-box
node tests/core.test.mjs            # nezávislé testy simulácie (node:test)
node tests/core-selfcheck.mjs
node tests/ai.test.mjs
node tests/sound.test.mjs
node tests/input.test.mjs
NODE_PATH=$(npm root -g) node tests/render-shot.mjs
node build.mjs                      # vytvorí index.html
```
Playwright skripty: `const { chromium } = require('playwright');` (v `.mjs` použi `createRequire` alebo `import { createRequire } from 'node:module'`).
Headless test hudby: spúšťaj chromium s `args: ['--autoplay-policy=no-user-gesture-required']` ak treba.

## 6. Čo odovzdať
- Iba svoje súbory (tabuľka v sekcii 1). Iné súbory nemeň (najmä nie `src/config.js`, cudzie moduly, `DESIGN.md`).
- Na konci správy: čo je hotové, ako si to overil (presné príkazy + výsledok), aké sú známe obmedzenia / otvorené veci pre integráciu.
- Ak narazíš na rozpor v špecifikácii, implementuj podľa `DESIGN.md` a napíš to v správe.
