#!/bin/bash
# Starts, stops and reports on the Reminders sync LaunchAgent (use it through the Makefile).
# Runs sync.mjs now and then every 5 minutes. Its own LaunchAgent, so it never touches the other jobs.
set -euo pipefail

LABEL="com.lifeos.reminders"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
APP="$HOME/lifeos/apps/atlas-reminders"
LOGS="$HOME/.local/state/lifeos/logs/reminders"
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
  <array><string>$NODE</string><string>$APP/sync.mjs</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>300</integer>
  <key>WorkingDirectory</key><string>$HOME/lifeos</string>
  <key>StandardOutPath</key><string>$LOGS/sync.log</string>
  <key>StandardErrorPath</key><string>$LOGS/sync.log</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST
  plutil -lint -s "$PLIST"
}

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

case "${1:-}" in
  start)
    if loaded; then echo "reminders sync already running (make reminders-restart to reload)"; exit 0; fi
    write_plist
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "reminders sync started (every 5 min)"
    ;;
  stop)
    loaded && launchctl bootout "$DOMAIN/$LABEL" || true
    rm -f "$PLIST"
    echo "reminders sync stopped"
    ;;
  status)
    if loaded; then echo "reminders sync: on"; launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|last exit code|runs) =' || true; else echo "reminders sync: off"; fi
    tail -n 4 "$LOGS/sync.log" 2>/dev/null || echo "no log yet"
    ;;
  logs) tail -n 40 "$LOGS/sync.log" ;;
  *) echo "usage: service.sh start|stop|status|logs" >&2; exit 2 ;;
esac
