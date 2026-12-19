#!/usr/bin/env bash
# Publish the viewer to this repo's GitHub Pages (branch gh-pages) under v<major>/:
# physical-analysis.js, physical-analysis.mjs, their source maps, the type declarations and the JSON Schemas.
# Other majors on gh-pages are kept. gh-pages stays one commit, pushed with a lease; if the push is refused, rerun.
#
#   tools/publish_pages.sh
set -euo pipefail
cd "$(dirname "$0")/.."
(cd viewer && npm ci --no-audit --no-fund && npx tsc --noEmit && node --test test/*.test.ts && node tools/schema.ts --check && node tools/build.ts)
MAJOR=$(node -p 'require("./viewer/package.json").version.split(".")[0]')
URL="$(git remote get-url origin)"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
git -C "$T" init -q
OLD=""
if git -C "$T" fetch -q "$URL" gh-pages 2>/dev/null; then
  OLD=$(git -C "$T" rev-parse FETCH_HEAD)
  git -C "$T" checkout -q FETCH_HEAD
fi
D="$T/v$MAJOR"
rm -rf "$D"; mkdir -p "$D"
cp viewer/dist/physical-analysis.js viewer/dist/physical-analysis.js.map viewer/dist/physical-analysis.mjs viewer/dist/physical-analysis.mjs.map "$D/"
cp -R viewer/dist/types "$D/types"; cp -R viewer/schema "$D/schema"; cp README.md "$D/README.md"
touch "$T/.nojekyll"
git -C "$T" checkout -q --orphan publish
git -C "$T" add -A
git -C "$T" -c user.name="$(git config user.name)" -c user.email="$(git config user.email)" \
  commit -qm "viewer v$MAJOR at $(git rev-parse --short HEAD)"
if [ -n "$OLD" ]; then
  git -C "$T" push -q --force-with-lease="refs/heads/gh-pages:$OLD" "$URL" publish:refs/heads/gh-pages
else
  git -C "$T" push -q "$URL" publish:refs/heads/gh-pages
fi
echo "pushed v$MAJOR to gh-pages"
