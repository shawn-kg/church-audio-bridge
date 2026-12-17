#!/bin/bash
# Install (or remove) the bridge as a login item on the church Mac mini.
#
#   ./scripts/install-macos.sh            install and start it now
#   ./scripts/install-macos.sh uninstall  stop it and remove the login item
#
# It runs as the logged-in user, starts at login, and restarts itself if it stops.
set -euo pipefail

LABEL="org.church.audio-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [ "${1:-}" = "uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed the audio bridge login item. Its data folder ($DIR/data) was left in place."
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

mkdir -p "$DIR/data" "$HOME/Library/LaunchAgents"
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
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/data/bridge.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/bridge.log</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "The audio bridge is installed and running."
echo "Open http://localhost:8787 to finish setup. Its log is $DIR/data/bridge.log"
