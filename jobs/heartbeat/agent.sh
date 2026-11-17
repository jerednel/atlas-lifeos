#!/bin/bash
# Starts, stops and reports on the heartbeat LaunchAgent. Use it through the Makefile (make start|stop|restart|status).
# Kept separate from jobs/launchd/install.sh so stopping the heartbeat never touches the other jobs.
set -euo pipefail

LABEL="com.lifeos.heartbeat"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
LOGS="$HOME/.local/state/lifeos/logs"

# Weekdays, every 30 minutes from 8:00 to 18:00 local time.
slots() {
  local d h m
  for d in 1 2 3 4 5; do
    for h in $(seq 8 18); do
      for m in 0 30; do
        [[ $h -eq 18 && $m -eq 30 ]] && continue
        printf '<dict><key>Weekday</key><integer>%s</integer><key>Hour</key><integer>%s</integer><key>Minute</key><integer>%s</integer></dict>' "$d" "$h" "$m"
      done
    done
  done
}

write_plist() {
  mkdir -p "$LOGS" "$(dirname "$PLIST")"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$HOME/lifeos/jobs/run-job.sh</string><string>heartbeat</string></array>
  <key>StartCalendarInterval</key><array>$(slots)</array>
  <key>WorkingDirectory</key><string>$HOME/lifeos</string>
  <key>StandardOutPath</key><string>$LOGS/launchd.log</string>
  <key>StandardErrorPath</key><string>$LOGS/launchd.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST
  plutil -lint -s "$PLIST"
}

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

case "${1:-}" in
  start)
    if loaded; then echo "heartbeat already running (make restart to reload)"; exit 0; fi
    write_plist
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "heartbeat started: weekdays every 30 min, 8:00-18:00"
    ;;
  stop)
    loaded && launchctl bootout "$DOMAIN/$LABEL" || true
    rm -f "$PLIST"
    echo "heartbeat stopped"
    ;;
  status)
    if loaded; then
      echo "heartbeat: on (scheduled; state below is whether a tick is running right now)"
      launchctl print "$DOMAIN/$LABEL" | grep -E '^\s*(state|last exit code|runs) =' || true
    else
      echo "heartbeat: off"
    fi
    last=$(ls -t "$LOGS/heartbeat/"*.md 2>/dev/null | head -1 || true)
    [[ -n "$last" ]] && { echo "last tick: $(basename "$last" .md)"; head -c 400 "$last"; echo; } || echo "no ticks yet"
    ;;
  *) echo "usage: agent.sh start|stop|status" >&2; exit 2 ;;
esac
