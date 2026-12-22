#!/bin/bash
# Manages a will-bot installed by install.sh. Each version is a complete copy in
# releases/<commit>, and `current` points at the one that runs. An update builds
# the new copy beside it, switches when no employee is working, and switches
# back if the new one doesn't start.
set -euo pipefail

REPO="Will-Khuu/willbot"
NODE_VERSION="v24.22.0"
NODE_SHA_ARM64="6a9724d9b50a5f22b4816cded441b5a8d9ddae546191a5e5b7efa5a5e2ee26d5"
NODE_SHA_X64="495e3f273c645f3c4677d438304cdfc701729ea5dec5728f5c8e76a2dece4b91"

# The overrides let a test copy run beside a real will-bot.
export WILLBOT_HOME="${WILLBOT_HOME:-${HOME:?}/.will-bot}"
export WILLBOT_LABEL="${WILLBOT_LABEL:-com.willbot.app}"
export WILLBOT_PORT="${WILLBOT_PORT:-3000}"
export WILLBOT_API="${WILLBOT_API:-https://api.github.com}"
export WILLBOT_ARCHIVE="${WILLBOT_ARCHIVE:-https://codeload.github.com}"

CURRENT="$WILLBOT_HOME/current"
RELEASES="$WILLBOT_HOME/releases"
BAD="$WILLBOT_HOME/bad-release"
LOCK="$WILLBOT_HOME/lock"
URL="http://127.0.0.1:$WILLBOT_PORT"
AGENTS="$HOME/Library/LaunchAgents"
UPDATER="$WILLBOT_LABEL.updater"
UPDATER_PLIST="$AGENTS/$UPDATER.plist"
UPDATE_LOG="$HOME/Library/Logs/$UPDATER.log"
DOMAIN="gui/$(id -u)"

case "$(uname -m)" in
  arm64) ARCH="arm64" NODE_SHA="$NODE_SHA_ARM64" ;;
  *) ARCH="x64" NODE_SHA="$NODE_SHA_X64" ;;
esac

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
fail() { echo "$*" >&2; exit 1; }

# One setup or update at a time. A lock left by a process that died is taken over.
lock() {
  mkdir -p "$WILLBOT_HOME"
  if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK")" 2>/dev/null; then
    fail "will-bot is already being installed or updated."
  fi
  echo $$ > "$LOCK"
  trap 'rm -f "${LOCK:?}"' EXIT
}

latest_release() {
  local sha
  sha="$(curl -fsSL --max-time 30 -H "Accept: application/vnd.github.sha" "$WILLBOT_API/repos/$REPO/commits/release")" || return 1
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && echo "$sha"
}

running_release() { basename "$(readlink "$CURRENT" 2>/dev/null || true)"; }

# will-bot's own copy of Node, so it works whatever is or isn't on the Mac.
ensure_node() {
  local dir="$WILLBOT_HOME/node/$NODE_VERSION" tmp
  [ -x "$dir/bin/node" ] && return
  mkdir -p "$WILLBOT_HOME/node"
  tmp="$(mktemp -d "$WILLBOT_HOME/node/download.XXXXXX")"
  curl -fsSL -o "$tmp/node.tar.gz" "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-darwin-$ARCH.tar.gz"
  echo "$NODE_SHA  $tmp/node.tar.gz" | shasum -a 256 -c - >/dev/null || fail "The Node download is damaged. Try again."
  mkdir "$tmp/node"
  tar -xzf "$tmp/node.tar.gz" -C "$tmp/node" --strip-components 1
  mv "$tmp/node" "$dir"
  rm -rf "${tmp:?}"
}

# Builds releases/<commit>. The folder gets its final name only when it is
# complete, so an interrupted build is never mistaken for a finished one.
prepare() {
  local sha="$1" dir="$RELEASES/$1" partial="$RELEASES/$1.partial"
  [ -d "$dir" ] && return
  rm -rf "${partial:?}"
  mkdir -p "$partial"
  curl -fsSL "$WILLBOT_ARCHIVE/$REPO/tar.gz/$sha" | tar -xz -C "$partial" --strip-components 1
  # The new release's own script builds it, so a release can change how it is built.
  bash "$partial/scripts/installed.sh" build "$partial"
  mv "$partial" "$dir"
}

build() {
  ensure_node
  local node="$WILLBOT_HOME/node/$NODE_VERSION"
  cd "$1"
  export PATH="$node/bin:$PATH"
  unset NODE_ENV NODE_OPTIONS
  npm ci --no-audit --no-fund --loglevel=error
  npm run build
  # Not vital: without it notifications still show, but clicking one doesn't open will-bot.
  scripts/notifier/build.sh || echo "Could not build the notification helper."
  ln -s "$node" .node
}

# Replaces the link in one step, so `current` never points at nothing.
point_current_at() {
  ln -sfh "releases/$1" "$WILLBOT_HOME/current.new"
  mv -fh "$WILLBOT_HOME/current.new" "$CURRENT"
}

service() { WILLBOT_ROOT="$CURRENT" /bin/zsh "$CURRENT/scripts/background.sh" "$1"; }

# Up means this release answers, not the old one still shutting down.
wait_until_up() {
  local i
  for i in {1..60}; do
    curl -fs --max-time 5 "$URL/api/version" 2>/dev/null | grep -q "\"release\":\"$1\"" && return
    sleep 1
  done
  return 1
}

# A will-bot that doesn't answer has no work to interrupt.
is_busy() { curl -fs --max-time 10 "$URL/api/version" 2>/dev/null | grep -q '"busy":true'; }

# Keeps the running release and the one before it.
prune() {
  local dir name
  for dir in "$RELEASES"/*; do
    name="$(basename "$dir")"
    [ "$name" = "$1" ] || [ "$name" = "$2" ] || rm -rf "${dir:?}"
  done
}

update() {
  lock
  local latest running i
  running="$(running_release)"
  latest="$(latest_release)" || { log "Could not check for updates."; return; }
  [ "$latest" = "$running" ] && return
  [ "$latest" = "$(cat "$BAD" 2>/dev/null)" ] && return

  log "Preparing $latest"
  # Its own process, because bash ignores `set -e` in a function called from `if`.
  if ! bash "$0" prepare "$latest"; then
    log "Could not prepare $latest. Still running $running; will try again."
    return
  fi

  # Give up before the next hourly check, which finds the prepared release and waits again.
  for i in {1..220}; do
    is_busy || break
    [ "$i" = 1 ] && log "Waiting for employees to finish."
    [ "$i" = 220 ] && { log "Employees are still working. Will try again."; return; }
    sleep 15
  done

  point_current_at "$latest"
  if service start && wait_until_up "$latest"; then
    prune "$latest" "$running"
    log "Updated to $latest"
    return
  fi

  log "$latest did not start. Going back to $running."
  echo "$latest" > "$BAD"
  point_current_at "$running"
  if service start && wait_until_up "$running"; then
    log "Running $running again."
  else
    log "$running did not start either. See: $WILLBOT_HOME/will-bot logs"
  fi
}

# Claude Code comes with will-bot. It keeps the sign-in in the Mac's keychain.
sign_in() {
  local claude="$CURRENT/node_modules/@anthropic-ai/claude-agent-sdk-darwin-$ARCH/claude"
  unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
  "$claude" auth status >/dev/null 2>&1 && return
  echo
  echo "Sign in to Claude with your company account. Your browser will open."
  # The script itself arrives on stdin, so read the keyboard directly.
  "$claude" auth login < /dev/tty || true
  "$claude" auth status >/dev/null 2>&1 || fail "Not signed in to Claude yet. Paste the install line again to finish."
}

# Employees use git, and Apple's stand-in for it only opens an install window.
developer_tools() {
  xcode-select -p >/dev/null 2>&1 && return
  echo "Your Mac needs Apple's developer tools. Click Install in the window that opens."
  echo "This continues by itself when they are installed, which can take 10 minutes or more."
  xcode-select --install >/dev/null 2>&1 || true
  until xcode-select -p >/dev/null 2>&1; do sleep 5; done
}

start_updater() {
  cat > "$UPDATER_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$UPDATER</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$CURRENT/scripts/installed.sh</string>
    <string>update</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>WILLBOT_HOME</key><string>$WILLBOT_HOME</string>
    <key>WILLBOT_LABEL</key><string>$WILLBOT_LABEL</string>
    <key>WILLBOT_PORT</key><string>$WILLBOT_PORT</string>
    <key>WILLBOT_API</key><string>$WILLBOT_API</string>
    <key>WILLBOT_ARCHIVE</key><string>$WILLBOT_ARCHIVE</string>
  </dict>
  <key>StartInterval</key><integer>3600</integer>
  <key>StandardOutPath</key><string>$UPDATE_LOG</string>
  <key>StandardErrorPath</key><string>$UPDATE_LOG</string>
</dict>
</plist>
PLIST
  launchctl bootout "$DOMAIN/$UPDATER" 2>/dev/null || true
  local i
  for i in {1..10}; do
    launchctl bootstrap "$DOMAIN" "$UPDATER_PLIST" 2>/dev/null && return
    sleep 1
  done
  fail "Could not turn on automatic updates. Paste the install line again."
}

# `will-bot update` and the rest, with this install's settings.
write_command() {
  cat > "$WILLBOT_HOME/will-bot" <<COMMAND
#!/bin/bash
export WILLBOT_HOME="$WILLBOT_HOME" WILLBOT_LABEL="$WILLBOT_LABEL" WILLBOT_PORT="$WILLBOT_PORT"
export WILLBOT_API="$WILLBOT_API" WILLBOT_ARCHIVE="$WILLBOT_ARCHIVE"
exec /bin/bash "$CURRENT/scripts/installed.sh" "\$@"
COMMAND
  chmod +x "$WILLBOT_HOME/will-bot"
}

setup() {
  local plist="$AGENTS/$WILLBOT_LABEL.plist" latest
  if [ -f "$plist" ] && ! grep -qF "$CURRENT" "$plist"; then
    fail "This Mac already runs will-bot from a code folder. Remove that first with: npm run background -- uninstall"
  fi
  lock
  developer_tools
  latest="$(latest_release)" || fail "Could not reach GitHub. Check your internet connection and try again."
  echo "Setting up will-bot. This takes a few minutes."
  mkdir -p "$HOME/Library/Logs" "$AGENTS"
  bash "$0" prepare "$latest" >> "$UPDATE_LOG" 2>&1 || fail "Setup failed. Send William this file: $UPDATE_LOG"
  # Installing again is also how someone retries a release that failed before.
  : > "$BAD"
  point_current_at "$latest"
  sign_in
  service start
  wait_until_up "$latest" || fail "will-bot did not start. Send William this file: $HOME/Library/Logs/$WILLBOT_LABEL.log"
  start_updater
  write_command
  echo
  echo "will-bot is ready: $URL"
  echo "It starts when you log in and updates itself."
  open "$URL"
}

uninstall() {
  local data
  data="$(service status | sed -n 's/^data = //p')"
  launchctl bootout "$DOMAIN/$UPDATER" 2>/dev/null || true
  rm -f "${UPDATER_PLIST:?}"
  service uninstall
  rm -rf "${WILLBOT_HOME:?}/releases" "${WILLBOT_HOME:?}/node"
  rm -f "${CURRENT:?}" "${BAD:?}" "${LOCK:?}" "${WILLBOT_HOME:?}/will-bot"
  rmdir "$WILLBOT_HOME" 2>/dev/null || true
  echo "Your chats and employees' files are still in $data"
}

case "${1:-}" in
  setup | update | uninstall) "$1" ;;
  prepare | build) "$1" "$2" ;;
  status) service status; echo "release = $(running_release)" ;;
  logs) service logs; echo "--- updates"; tail -n 20 "$UPDATE_LOG" ;;
  *) echo "Usage: will-bot update | status | logs | uninstall" >&2; exit 2 ;;
esac
