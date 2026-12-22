#!/bin/bash
# Sends main to everyone. Installed will-bots follow the `release` branch and
# pick it up within about an hour. Run it with: npm run release
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "$*" >&2; exit 1; }
version_at() { git show "$1:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version'; }

[ "$(git branch --show-current)" = main ] || fail "Switch to main first."
git diff --quiet HEAD || fail "Commit or undo your changes first."
git fetch --quiet origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "main differs from GitHub. Pull or push first."

version="$(version_at HEAD)"
if git rev-parse --verify --quiet origin/release >/dev/null; then
  [ "$version" != "$(version_at origin/release)" ] || fail "$version is already released. Raise the version in package.json and add its notes to CHANGELOG.md."
fi

# Also fails when CHANGELOG.md has no notes for this version.
npm test
npm run typecheck
npm run build

git push origin HEAD:refs/heads/release
echo "Released $version. Everyone's will-bot updates within about an hour."
