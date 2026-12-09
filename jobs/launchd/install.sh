#!/bin/bash
# Generates and (re)loads a LaunchAgent for each scheduled lifeos job, so jobs run with no app open.
# Edit SCHEDULE, then re-run this script. Remove a line to unschedule that job.
# launchd runs a missed time once when the Mac wakes; you must be logged in (screen can be locked).
set -euo pipefail

# job-id  days (weekdays | daily)  hours (comma-separated)  minutes (comma-separated)
SCHEDULE="
inbox-process        weekdays  8,10,12,14,16,18     30
screenpipe-ingest    daily     8,10,12,14,16,18,20  0
actions-extract      weekdays  19                   0
worklog              daily     8,9,10,11,12,13,14,15,16,17,18,19,20,21,22  45
comms-ingest         weekdays  9,11,13,15,17,19     15
superwhisper-ingest  daily     8,9,10,11,12,13,14,15,16,17,18,19,20,21  35
calendar-sync        weekdays  7,9,11,13,15,17,19   25
copilot              weekdays  8,9,10,11,12,13,14,15,16,17,18  5,15,25,35,45,55
speaker              weekdays  8,9,10,11,12,13,14,15,16,17,18,19  0,15,30,45
"

AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/.local/state/lifeos/logs"
mkdir -p "$LOGS"

plist() {  # job days hours minutes
  local slots="" d h m
  for h in ${3//,/ }; do
    for m in ${4//,/ }; do
      if [[ "$2" == daily ]]; then
        slots+="<dict><key>Hour</key><integer>$h</integer><key>Minute</key><integer>$m</integer></dict>"
      else
        for d in 1 2 3 4 5; do
          slots+="<dict><key>Weekday</key><integer>$d</integer><key>Hour</key><integer>$h</integer><key>Minute</key><integer>$m</integer></dict>"
        done
      fi
    done
  done
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.lifeos.$1</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$HOME/lifeos/jobs/run-job.sh</string><string>$1</string></array>
  <key>StartCalendarInterval</key><array>$slots</array>
  <key>WorkingDirectory</key><string>$HOME/lifeos</string>
  <key>StandardOutPath</key><string>$LOGS/launchd.log</string>
  <key>StandardErrorPath</key><string>$LOGS/launchd.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
PLIST
}

# Unload every existing lifeos agent first so removed jobs don't linger.
# The heartbeat has its own on/off switch (make start/stop in ~/lifeos), so leave it alone.
for f in "$AGENTS"/com.lifeos.*.plist; do
  [[ -e "$f" ]] || continue
  [[ "$(basename "$f")" == com.lifeos.heartbeat.plist ]] && continue
  launchctl bootout "gui/$(id -u)/$(basename "$f" .plist)" 2>/dev/null || true
  rm "$f"
done

echo "$SCHEDULE" | while read -r job days hour minute; do
  [[ -n "$job" ]] || continue
  [[ "$days" == weekdays || "$days" == daily ]] || { echo "bad days '$days' for $job" >&2; exit 1; }
  f="$AGENTS/com.lifeos.$job.plist"
  plist "$job" "$days" "$hour" "$minute" > "$f"
  plutil -lint -s "$f"
  launchctl bootstrap "gui/$(id -u)" "$f"
  echo "scheduled $job $days at :$minute past $hour"
done
