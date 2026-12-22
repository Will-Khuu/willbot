#!/bin/bash
# Sends GitHub's main to everyone. Installed will-bots follow the `release`
# branch and pick it up within about an hour. Run it with: npm run release
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "$*" >&2; exit 1; }
version_at() { git show "$1:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version'; }

git fetch --quiet origin
commit="$(git rev-parse origin/main)"
version="$(version_at "$commit")"
if git rev-parse --verify --quiet origin/release >/dev/null; then
  [ "$version" != "$(version_at origin/release)" ] || fail "$version is already released. Raise the version in package.json, add its notes to CHANGELOG.md, and merge that to main."
fi
echo "Releasing $version: $(git log -1 --format=%s "$commit")"

# Checked in a separate copy: a build in this folder would replace the files
# of a will-bot running from it.
copy="$(mktemp -d)/willbot"
git worktree add --quiet --detach "$copy" "$commit"
trap 'git worktree remove --force "${copy:?}"' EXIT
(
  cd "$copy"
  npm ci --no-audit --no-fund --loglevel=error
  # Also fails when CHANGELOG.md has no notes for this version.
  npm test
  npm run typecheck
  npm run build
)

git push origin "$commit:refs/heads/release"
echo "Released $version. Everyone's will-bot updates within about an hour."
