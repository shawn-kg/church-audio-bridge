#!/bin/bash
# Install (or remove) the bridge as a login item on the church Mac mini.
#
#   ./scripts/install-macos.sh            install and start it now
#   ./scripts/install-macos.sh uninstall  stop it and remove the login item
#
# It runs as the logged-in user, starts at login, and restarts itself if it stops.
# Settings, keys and history live outside this folder, in
# ~/Library/Application Support/church-audio-bridge, so replacing the app can't lose them.
set -euo pipefail

LABEL="org.church.audio-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$HOME/Library/Application Support/church-audio-bridge"

# Stop the running bridge, and wait until it has really gone (launchctl returns before it has).
stop_bridge() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  for _ in $(seq 1 100); do
    launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || return 0
    sleep 0.2
  done
  echo "The running bridge didn't stop. Restart the Mac mini, then run this again."
  exit 1
}

if [ "${1:-}" = "uninstall" ]; then
  stop_bridge
  rm -f "$PLIST"
  echo "Removed the audio bridge login item. Its data folder ($DATA) was left in place."
  exit 0
fi

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  echo "Node.js isn't installed. Install the LTS version from https://nodejs.org, then run this again."
  exit 1
fi
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$MAJOR" -lt 20 ]; then
  echo "Node.js $MAJOR is too old; version 20 or newer is needed."
  exit 1
fi

stop_bridge
mkdir -p "$(dirname "$DATA")" "$HOME/Library/LaunchAgents"
# Data kept inside the app folder (by hand, or before December 2026) moves to its own place once.
if [ -f "$DIR/data/config.json" ]; then
  if [ ! -e "$DATA" ]; then
    mv "$DIR/data" "$DATA"
    echo "Moved the settings and history to $DATA"
  else
    echo "Note: $DIR/data also holds settings. They are not used; the bridge uses $DATA"
  fi
fi
mkdir -p "$DATA"
chmod 700 "$DATA"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$DIR/src/main.js</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BRIDGE_DATA</key><string>$DATA</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DATA/bridge.log</string>
  <key>StandardErrorPath</key><string>$DATA/bridge.log</string>
</dict>
</plist>
PLIST

launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "The audio bridge is installed and running."
echo "Open http://localhost:8787 to finish setup. Its settings, history and log are in $DATA"
