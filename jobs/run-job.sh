#!/bin/bash
# Runs one lifeos job headlessly with the Claude Code CLI, so no app has to be open.
# Usage: run-job.sh <job-id> ["extra instruction for this run only"]
# Called by the LaunchAgents in jobs/launchd/. Safe to run by hand for testing.
set -uo pipefail

JOB="${1:?usage: run-job.sh <job-id>}"
LIFEOS="${LIFEOS:-$HOME/lifeos}"   # override only to test a worktree copy
JOB_DIR="$LIFEOS/jobs/$JOB"
LOG_DIR="$HOME/.local/state/lifeos/logs/$JOB"
OUT="$LOG_DIR/$(date +%Y-%m-%d_%H%M).md"
# Optional jobs/<id>/precheck: a cheap script that exits non-zero when there's nothing to do,
# so frequent schedules don't start a Claude session for nothing.
if [[ -x "$JOB_DIR/precheck" ]] && ! "$JOB_DIR/precheck"; then exit 0; fi
mkdir -p "$LOG_DIR"

notify() {
  # Notification text is passed as an argument so quotes in job output can't break the script.
  osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' \
    "lifeos: $JOB" "$1" >/dev/null 2>&1 || true
}

# Per-job lists, one entry per line (# comments allowed):
#   allowed-tools  the job's intended scope; given to the agent as guidance, not enforced. Since
#                  an org-managed setting allowManagedPermissionRulesOnly (if your company sets it) ignores every
#                  allow rule that isn't in managed settings (--allowedTools, --settings, settings.json).
#   denied-tools   optional; hard stops, added to jobs/denied-tools.common (deny rules still apply)
#   add-dirs       optional; extra directories the job may read and edit outside ~/lifeos
read_list() {
  local file="$1"; LIST=()
  [[ -f "$file" ]] || return 0
  while IFS= read -r line; do
    line="${line//\{LIFEOS\}/$LIFEOS}"   # {LIFEOS} in a list file is the vault path
    [[ -z "${line// }" || "$line" == \#* ]] || LIST+=("${line/#\~/$HOME}")
  done < "$file"
}
# Auto mode: a safety classifier approves routine calls, and the deny lists are the hard limits.
# Tell the agent its scope, so it stays on task instead of improvising with other tools.
read_list "$JOB_DIR/allowed-tools"; SCOPE=$(printf '  %s\n' "${LIST[@]+"${LIST[@]}"}")
RULES="You are running unattended. Stay within the tools this job is meant to use:
$SCOPE
Prefer one simple command per Bash call, and use Read, Glob and Grep to read files and list folders. \
Some actions are hard-blocked (pushing, writing to Jira or Confluence, sending anything, editing your own rules). \
If a call is denied, don't look for another route to do the same thing; report it."
ARGS=(--permission-mode auto --output-format text --append-system-prompt "$RULES")
read_list "$JOB_DIR/add-dirs"; for d in "${LIST[@]+"${LIST[@]}"}"; do mkdir -p "$d"; ARGS+=(--add-dir "$d"); done
read_list "$LIFEOS/jobs/denied-tools.common"; DENY=("${LIST[@]+"${LIST[@]}"}")
read_list "$JOB_DIR/denied-tools";            DENY+=("${LIST[@]+"${LIST[@]}"}")
[[ ${#DENY[@]} -gt 0 ]] && ARGS+=(--disallowedTools "${DENY[@]}")   # last: the flag is variadic

cd "$LIFEOS" || exit 1
claude -p "Read and follow $JOB_DIR/SKILL.md exactly.${2:+ For this run only: $2}" "${ARGS[@]}" < /dev/null > "$OUT" 2> "${OUT%.md}.stderr.log"
STATUS=$?
echo "$STATUS" > "${OUT%.md}.exit"   # read by the Atlas console to tell a failed run from a running one

if [[ $STATUS -ne 0 ]]; then
  notify "Run failed (exit $STATUS). See ${OUT%.md}.stderr.log"
elif [[ "$(tr -d '[:space:]' < "$OUT")" != "[SILENT]" ]] \
  && ! curl -s -m 1 -o /dev/null http://127.0.0.1:4748/api/notes/list \
  && ! { [[ "$JOB" == heartbeat || "$JOB" == copilot ]] && launchctl print "gui/$(id -u)/com.lifeos.imessage" >/dev/null 2>&1; }; then
  # (heartbeat and copilot reports are spoken by the speaker job while the iMessage bridge runs, so no banner)
  # When Atlas is running it shows the report and sends the notification itself; only ping here when it isn't.
  notify "$(head -c 200 "$OUT")"
fi
# Optional jobs/<id>/postrun: runs after the agent, outside its sandbox (e.g. the heartbeat's job re-runs).
[[ -x "$JOB_DIR/postrun" ]] && "$JOB_DIR/postrun"
exit $STATUS
