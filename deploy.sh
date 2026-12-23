#!/bin/bash
# Paper Box – build + rýchla kontrola + nasadenie na GitHub Pages.
# Použitie:  ./deploy.sh        (preskočí e2e test)   |   ./deploy.sh --full   (spustí aj e2e)
set -e
cd "$(dirname "$0")"

REPO="https://github.com/janek-univ/paper-box.git"
LIVE="https://janek-univ.github.io/paper-box/"

echo "== 1/4 build =="
node build.mjs

echo "== 2/4 testy (core + AI) =="
node --test tests/core.test.mjs 2>&1 | grep -E "^# (pass|fail)"
node tests/ai.test.mjs 2>&1 | grep -E "^# (pass|fail)"

if [ "$1" = "--full" ]; then
  echo "== 2b/4 e2e v prehliadači =="
  NODE_PATH=$(npm root -g) node tests/e2e.mjs 2>&1 | grep -E "E2E:|FAIL"
fi

echo "== 3/4 commit zdrojov na GitHub (main) =="
if [ -n "$(git status --porcelain)" ]; then
  git add -A
  git -c user.name="jamarian123" -c user.email="56197524+jamarian123@users.noreply.github.com" \
      commit -q -m "Paper Box: aktualizacia ($(date '+%Y-%m-%d %H:%M'))"
  git -c credential.helper='!gh auth git-credential' push -q origin main
  echo "   zdroje pushnuté"
else
  echo "   žiadne zmeny v zdrojoch"
fi

echo "== 4/4 nasadenie hry (vetva gh-pages) =="
TMP=$(mktemp -d)
cp index.html "$TMP/index.html"
touch "$TMP/.nojekyll"
(
  cd "$TMP"
  git init -q -b gh-pages
  git add -A
  git -c user.name="jamarian123" -c user.email="56197524+jamarian123@users.noreply.github.com" \
      commit -q -m "Deploy Paper Box ($(date '+%Y-%m-%d %H:%M'))"
  git remote add origin "$REPO"
  git -c credential.helper='!gh auth git-credential' push -q -f origin gh-pages
)
rm -rf "$TMP"
echo "   nasadené"
echo
echo "Live: $LIVE  (GitHub Pages sa aktualizujú ~30–60 s)"
