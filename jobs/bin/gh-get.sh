#!/bin/bash
# Read-only GitHub API call for unattended jobs: forces GET so a job can never post, approve or merge.
# Usage: gh-get.sh repos/<owner>/<repo>/pulls/<n>/reviews [extra gh api read flags like --paginate or --jq]
set -euo pipefail
ENDPOINT="${1:?usage: gh-get.sh <endpoint> [--paginate] [--jq <expr>]}"; shift
for a in "$@"; do
  case "$a" in -X|--method|-f|-F|--field|--raw-field|--input) echo "write flags not allowed: $a" >&2; exit 2;; esac
done
exec gh api --method GET "$ENDPOINT" "$@"
