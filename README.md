# Paper Box – hra ako Paper.io 2 pre Xiaomi Mi Box (Android TV)

Jediný súbor **`index.html`** – celá hra (mapa, súperi, umelá inteligencia botov, grafika, zvuk aj ovládanie)
je v ňom. Nič sa neinštaluje, nepotrebuje internet (stačí ho raz dostať do TV) a funguje v akomkoľvek
prehliadači na TV boxe – vrátane diaľkového ovládača.

Si červený papierik na obrovskej mape (120 × 120 buniek, mapa sa otáča dookola ako na toruse).
Vyjdi zo svojho územia, obkľúč kúsok mapy svojou stopou a vráť sa domov – všetko vnútri je tvoje.
Proti tebe hrá až 9 farebných botov, ktorí robia to isté. Kto prvý dosiahne cieľové percento mapy, vyhráva kolo!

## Ovládanie

| Tlačidlo | Akcia |
|---|---|
| **↑ ↓ ← →** / W A S D / krížik na gamepade | zmena smeru (otočiť sa o 180° sa nedá) |
| **OK** / Enter / Space / klik / ťuknutie / A na gamepade | štart · pauza · pokračovať · ďalšie kolo |
| **P** / Esc / Start na gamepade | pauza / pokračovať |
| **R** | reštart kola (v pauze) |
| **M** | zvuk zapnúť / vypnúť |
| v menu: **↑ ↓** výber, **OK** potvrdenie, **← →** prepnutie zvuku | |
| dotyk / myš: potiahnutie prstom = smer, ťuknutie = OK | |

Hra sa sama pozastaví, keď TV box stratí fokus (napr. keď sa vrátiš na plochu).

## Pravidlá

- **Na svojom území si v bezpečí.** Keď z neho vyjdeš, ťahá sa za tebou farebná stopa.
- **Vráť sa na svoje územie** a stopa sa uzavrie – všetko, čo si obkľúčil (neutrálne bunky), je tvoje.
  Územie súpera vnútri slučky mu zostáva.
- **Vlastná stopa ťa zabije.** Keď prejdeš po cudzej stope, zomrie jej majiteľ (a príde o celé územie).
- **Čelný stret** dvoch hlavičiek = obaja zomierajú.
- **Smrť ťa pripraví o celé územie** – po chvíli sa ožiješ na novom voľnom mieste.
- **Cieľ kola:** 70 % mapy. Kto ho dosiahne prvý, vyhráva kolo – ty postúpiš do ďalšieho, ťažšieho kola.
  Ak kolo vyhrá bot, čaká ťa odveta v tom istom kole. Každé ďalšie kolo je ťažšie
  (viac botov, rýchlejší boti, vyšší cieľ – až 9 botov a 80 %).

## Čo hra obsahuje

- paper.io 2 štýl v „papierovej“ estetike: svetlý papierový podklad, sýte farebné územia, výrazné stopy,
  roztomilé papierové postavičky s očami, častice, prstence, plávajúce čísla a otras kamery
- **7–9 botov** s vlastnou AI: vychádzajú z územia, obchádzajú slučky, vracajú sa najkratšou cestou domov,
  vyhýbajú sa vlastnej stope a v 2. kole sú agresívnejší (vyhľadávajú tvoje stopy)
- **finále od 3. kola:** najsilnejší bot prepne na opatrnú taktiku, rýchlo zaplavuje mapu a snaží sa kolo vyhrať,
  ostatní boti ho nechávajú rásť – musíš ho predbehnúť alebo mu prejsť po stope (má krátku, ale existuje)
- **kameru**, ktorá plynule sleduje hráča, celú mapu ako **minimapu** a **rebríček** všetkých hráčov
- HUD: kolo, tvoje územie v %, progress bar k cieľu, minimapa, rebríček, panel smrti s odpočtom oživenia
- **kolo s obtiažnosťou**: čím vyššie kolo, tým viac a rýchlejších botov a vyšší cieľ
- **rekord** (najvyššie dosiahnuté % územia) uložený v `localStorage`
- **procedurálne zvuky a hudba** cez WebAudio (bez súborov) – zachytenie, zabitie, smrť, oživenie, fanfára, jemná hudba
- slovenské menu, pomocník a overlaye; škálovanie na 720p / 1080p / 4K aj iné pomery strán
- plynulá simulácia nezávislá od FPS (podkroky), ovládanie klávesnicou, diaľkovým ovládačom (TV Bro), gamepadom, myšou aj dotykom

## Ako hru dostať do Mi Boxu

Na Mi Boxe (Android TV / Google TV) nie je predinštalovaný prehliadač. Nainštaluj si z Play Store
**TV Bro** (bezplatný, ovláda sa diaľkovým) alebo Puffin TV Browser. Potom si vyber spôsob:

### A) Cez Wi-Fi z počítača (najrýchlejšie na vyskúšanie)

1. Na Macu otvor Terminál a spusti v tomto priečinku:
   ```bash
   cd "paper-box"
   python3 -m http.server 8080
   ```
   (alebo dvojklikni na `spusti-server.command`)
2. Zisti IP počítača: `ipconfig getifaddr en0` (napr. `192.168.1.25`).
3. Na Mi Boxe v TV Bro otvor `http://192.168.1.25:8080`.
4. Mac musí byť zapnutý a na rovnakej Wi-Fi, kým hráš. Ak macOS vyskočí s otázkou ohľadom firewallu, povoľ Python.
5. Na TV Bro odporúčam zapnúť fullscreen (tlačidlo v prehliadači) – hra sa prispôsobí obrazovke.

Tento spôsob je zároveň najlepší na úpravy: zmeníš `index.html`, na boxe dáš refresh a máš novú verziu.

### B) Cez USB kľúč

1. Skopíruj `index.html` na USB kľúč.
2. Pripoj ho do Mi Boxu, z Play Store nainštaluj napr. **X-plore** (správca súborov).
3. V X-plore nájdi `index.html` na USB a otvor ho v prehliadači (TV Bro).
   (Alebo priamo v TV Bro napíš `file:///storage/...` cestu k súboru.)

### C) Cez internet (bez počítača) – odporúčané

Hra je už nahratá online na **https://janek-univ.github.io/paper-box/** (GitHub Pages, zdarma, HTTPS).
Stačí túto adresu otvoriť v TV Bro na Mi Boxe a pridať si ju do záložiek – funguje vždy, aj keď je Mac vypnutý.
Zdrojový kód je na https://github.com/janek-univ/paper-box (vetva `main`), nasadená hra vo vetve `gh-pages`.

Iné možnosti bez počítača: **Netlify Drop** (app.netlify.com/drop – pretiahneš priečinok `dist/` alebo `paper-box-web.zip`),
**Cloudflare Pages** (Upload assets) alebo GitHub Pages v inom repozitári.

### D) Natívna aplikácia (APK) – voliteľné

Ak chceš klasickú appku s ikonkou v Android TV launchere (spustenie z diaľkového ako každú inú aplikáciu),
dá sa zabaliť do APK. Na tomto Macu zatiaľ nie je JDK ani Android SDK – treba doinštalovať
(`brew install openjdk android-commandlinetools` + `sdkmanager`), čo je ~1–2 GB.
Potom sa APK do boxu dostane cez USB, cez apku **Send Files to TV** / **Downloader**, alebo cez
`adb connect <IP-mi-boxu>:5555` a `adb install paperbox.apk` (v Mi Boxe treba zapnúť Vývojárske možnosti).

## Štruktúra

```
paper-box/
├── index.html              # celá hra v jednom súbore (výsledok buildu)
├── spusti-server.command   # dvojklikom spustí lokálny server na Macu
├── README.md
├── DESIGN.md               # technický kontrakt modulov (pre vývoj)
├── build.mjs               # zlepí src/*.js + src/template.html do index.html
├── src/
│   ├── template.html       # HTML kostra + CSS (menu, pomocník, pauza, koniec kola)
│   ├── config.js           # konštanty, farby, mená botov, RNG, pomocné funkcie
│   ├── core.js             # simulácia: mapa, pohyb, stopy, zaberanie územia, smrť, kolá
│   ├── ai.js               # umelá inteligencia botov
│   ├── audio.js            # procedurálne zvuky a hudba (WebAudio)
│   ├── input.js            # klávesnica, diaľkový ovládač, gamepad, myš, dotyk
│   ├── render.js           # vykreslenie sveta + HUD (canvas 2D)
│   └── main.js             # stavový automat, hlavná slučka
└── tests/                  # testy (core, AI, zvuk, vstup, render, e2e)
```

## Vývoj

```bash
cd paper-box
node build.mjs                                   # vytvorí index.html zo src/
node tests/core.test.mjs                         # pravidlá simulácie
node tests/ai.test.mjs                           # boti
node tests/sound.test.mjs && node tests/input.test.mjs
NODE_PATH=$(npm root -g) node tests/render-shot.mjs   # screenshoty vzhľadu (Playwright) → tests/shots/
NODE_PATH=$(npm root -g) node tests/e2e.mjs           # celý prechod hrou v prehliadači (45 kontrol)
NODE_PATH=$(npm root -g) node tests/play.mjs 40       # 40 s odohraná skúška (FPS, stabilita, štatistiky)
E2E_W=1920 E2E_H=1080 E2E_PREFIX=e2e1080- NODE_PATH=$(npm root -g) node tests/e2e.mjs   # to isté na 1080p
```

Hra nemá žiadne závislosti; na vývoj testov stačí Node 22 a voliteľne Playwright (headless Chromium).
