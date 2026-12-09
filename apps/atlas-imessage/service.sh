#!/bin/bash
# Starts, stops and reports on the iMessage bridge LaunchAgent (use it through the Makefile).
# Its own LaunchAgent, like the heartbeat, so it runs with the Atlas app closed and stopping it
# never touches the other jobs. KeepAlive restarts it if it crashes.
set -euo pipefail

LABEL="com.lifeos.imessage"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
APP="$HOME/lifeos/apps/atlas-imessage"
LOGS="$HOME/.local/state/lifeos/logs/imessage"
# launchd needs the real node binary; this is also the path that must have Full Disk Access.
NODE="$(realpath "$(command -v node)")"

write_plist() {
  mkdir -p "$LOGS" "$(dirname "$PLIST")"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$APP/bridge.mjs</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>WorkingDirectory</key><string>$HOME/lifeos</string>
  <key>StandardOutPath</key><string>$LOGS/bridge.log</string>
  <key>StandardErrorPath</key><string>$LOGS/bridge.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$HOME/.local/bin:$(dirname "$NODE"):/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string><key>NODE_USE_SYSTEM_CA</key><string>1</string></dict>
</dict>
</plist>
PLIST
  plutil -lint -s "$PLIST"
}

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

case "${1:-}" in
  start)
    if loaded; then echo "imessage bridge already running (make imessage-restart to reload)"; exit 0; fi
    write_plist
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "imessage bridge started (node: $NODE)"
    ;;
  stop)
    loaded && launchctl bootout "$DOMAIN/$LABEL" || true
    rm -f "$PLIST"
    echo "imessage bridge stopped"
    ;;
  status)
    if loaded; then
      echo "imessage bridge: on"
      launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|last exit code|pid) =' || true
    else
      echo "imessage bridge: off"
    fi
    tail -n 5 "$LOGS/bridge.log" 2>/dev/null || echo "no log yet"
    ;;
  logs) tail -n 40 "$LOGS/bridge.log" ;;
  *) echo "usage: service.sh start|stop|status|logs" >&2; exit 2 ;;
esac
