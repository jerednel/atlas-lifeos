#!/bin/bash
# Read-only Screenpipe REST call for unattended jobs (org policy blocks the Screenpipe MCP in the Claude CLI).
# Usage: sp-get.sh '/search?q=project&start_time=...&limit=20' <output-file>
# GET only, so a job allowed to run this can read Screenpipe but never change it.
# The token is fetched at call time and never written to a file.
set -euo pipefail
API_PATH="${1:?usage: sp-get.sh <path-with-query> <output-file>}"
OUT="${2:?usage: sp-get.sh <path-with-query> <output-file>}"
[[ "$API_PATH" == /* ]] || { echo "path must start with /" >&2; exit 2; }

SP="$HOME/.screenpipe/cli/$(sed -E 's/.*"version":"([^"]+)".*/\1/' "$HOME/.screenpipe/cli/receipt.json")/screenpipe"
T="$("$SP" auth token)"
mkdir -p "$(dirname "$OUT")"
curl -sS --fail-with-body --max-time 120 -H "Authorization: Bearer $T" "http://localhost:3030$API_PATH" -o "$OUT"
echo "wrote $(wc -c < "$OUT" | tr -d ' ') bytes to $OUT"
