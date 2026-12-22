#!/bin/bash
# Installs will-bot on a Mac, or repairs and updates an existing install:
#   curl -fsSL https://raw.githubusercontent.com/Will-Khuu/willbot/release/install.sh | bash
# It only downloads the current release. scripts/installed.sh, inside that
# release, does the rest.
set -euo pipefail

# Everything is in a function so a download cut off halfway runs nothing.
main() {
  local repo="Will-Khuu/willbot"
  local api="${WILLBOT_API:-https://api.github.com}"
  local archive="${WILLBOT_ARCHIVE:-https://codeload.github.com}"

  [ "$(uname -s)" = "Darwin" ] || { echo "This installer is for Macs." >&2; exit 1; }
  [ "$(id -u)" != 0 ] || { echo "Run this without sudo." >&2; exit 1; }
  if [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 13 ]; then
    echo "will-bot needs macOS 13 or later." >&2
    exit 1
  fi

  echo "Downloading will-bot..."
  local sha
  sha="$(curl -fsSL -H "Accept: application/vnd.github.sha" "$api/repos/$repo/commits/release")" || {
    echo "Could not reach GitHub. Check your internet connection and try again." >&2
    exit 1
  }
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "GitHub sent an unexpected answer. Try again in a few minutes." >&2; exit 1; }
  # macOS clears its temporary folder by itself.
  local tmp
  tmp="$(mktemp -d)"
  curl -fsSL "$archive/$repo/tar.gz/$sha" | tar -xz -C "$tmp" --strip-components 1
  bash "$tmp/scripts/installed.sh" setup
}

main
