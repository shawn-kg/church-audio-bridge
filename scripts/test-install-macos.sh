#!/bin/bash
# Installs, updates, uninstalls and moves old data for real, to prove settings survive.
# For CI's throwaway Macs only: it would replace a real installation.
set -euo pipefail

if [ "${CI:-}" != "true" ] || [ "$(uname)" != "Darwin" ]; then
  echo "This test only runs on a CI Mac."
  exit 1
fi

DATA="$HOME/Library/Application Support/church-audio-bridge"
PLIST="$HOME/Library/LaunchAgents/org.church.audio-bridge.plist"
APP="$HOME/church-audio-bridge-test"
URL="http://localhost:8787"
if [ -e "$DATA" ] || [ -e "$PLIST" ] || [ -e "$APP" ]; then echo "A bridge is already installed here."; exit 1; fi

fail() {
  echo "FAILED: $1"
  cat "$DATA/bridge.log" 2>/dev/null || true
  exit 1
}
ok() { echo "ok - $1"; }
# A fresh copy of the app, with nothing left from the last one.
fresh_app() { rm -rf "$APP"; mkdir -p "$APP"; git archive HEAD | tar -x -C "$APP"; }
install_app() { "$APP/scripts/install-macos.sh"; }
wait_up() {
  for _ in $(seq 1 120); do
    if curl -sf "$URL/api/status" >/dev/null; then return 0; fi
    sleep 0.5
  done
  fail "the bridge didn't start"
}
post() { curl -sf -X POST "$URL$1" -H 'Content-Type: application/json' -d "$2"; }
pin_works() { post /api/unlock '{"pin":"4321"}' | grep -q '"unlocked":true'; }

fresh_app
install_app
wait_up
post /api/setup '{"pins":{"team":"4321"}}' >/dev/null || fail "couldn't save the PIN"
pin_works || fail "the PIN doesn't unlock"
[ "$(stat -f %Lp "$DATA/config.json")" = "600" ] || fail "config.json isn't private"
[ ! -e "$APP/data" ] || fail "data was written inside the app folder"
ok "a fresh install keeps its settings outside the app folder"

echo '{"marker":true}' > "$DATA/history/marker.txt"
fresh_app
install_app
wait_up
pin_works || fail "the PIN was lost by an update"
[ -f "$DATA/history/marker.txt" ] || fail "history was lost by an update"
ok "replacing the whole app folder keeps settings and history"

"$APP/scripts/install-macos.sh" uninstall
if curl -sf "$URL/api/status" >/dev/null; then fail "still running after uninstall"; fi
[ ! -e "$PLIST" ] || fail "the login item is still there"
[ -f "$DATA/config.json" ] || fail "uninstall removed the settings"
ok "uninstall stops the bridge and keeps the data"

mv "$DATA" "$APP/data"
install_app
wait_up
pin_works || fail "the PIN was lost moving the old data folder"
[ ! -e "$APP/data" ] || fail "the old data folder is still there"
ok "data from inside an old app folder is moved and used"

"$APP/scripts/install-macos.sh" uninstall
rm -rf "$APP" "$DATA"
