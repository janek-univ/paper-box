#!/usr/bin/env node
// Paper Box – zlepí src/*.js + src/template.html do jedného index.html
// Použitie: node build.mjs   (z priečinka paper-box)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = dirname(fileURLToPath(import.meta.url));
const ORDER = ['config.js', 'core.js', 'ai.js', 'audio.js', 'input.js', 'render.js', 'main.js'];
const MARK = '/*__BUNDLE__*/';

let bundle = '';
for (const name of ORDER) {
  const p = join(dir, 'src', name);
  if (!existsSync(p)) {
    console.error('CHYBA: chýba ' + p);
    process.exit(1);
  }
  const code = readFileSync(p, 'utf8').replace(/<\/script/gi, '<\\/script');
  bundle += '\n/* ===================== ' + name + ' ===================== */\n' + code + '\n';
}

const tplPath = join(dir, 'src', 'template.html');
const tpl = readFileSync(tplPath, 'utf8');
if (!tpl.includes(MARK)) {
  console.error('CHYBA: template.html neobsahuje ' + MARK);
  process.exit(1);
}
const html = tpl.replace(MARK, () => bundle.trim());
const out = join(dir, 'index.html');
writeFileSync(out, html, 'utf8');
console.log('OK: ' + out + ' (' + (html.length / 1024).toFixed(1) + ' kB)');
