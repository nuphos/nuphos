#!/usr/bin/env bash
# Runs one Gmail, Google Drive, Google Calendar, Sheets, Docs or Slides tool through the session owner's Composio
# connection and prints Composio's JSON answer ({successful, data, error}).
set -euo pipefail
if [[ -n "${OPENAB_CREDENTIALS_DIR:-}" ]]; then
  NUPHOS_TOKEN=$(cat "$OPENAB_CREDENTIALS_DIR/NUPHOS_TOKEN" 2>/dev/null || true)
  export NUPHOS_TOKEN
fi

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "Usage: composio.sh <teamId> <GMAIL_…|GOOGLEDRIVE_…|GOOGLECALENDAR_…|GOOGLESHEETS_…|GOOGLEDOCS_…|GOOGLESLIDES_… tool> ['<arguments JSON>']" >&2
  exit 2
fi
if [ -z "${NUPHOS_TOKEN:-}" ]; then
  echo "NUPHOS_TOKEN is not set; this only works inside a Nuphos agent conversation" >&2
  exit 1
fi

base="${NUPHOS_BACKEND_URL:-${NUPHOS_API_URL:?NUPHOS_BACKEND_URL is not set}}"
team_enc="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1")"
# With several connected accounts, GOOGLE_CONNECTION_ID names the one for this call.
body="$(python3 -c 'import json, sys; b = {"tool": sys.argv[1], "arguments": json.loads(sys.argv[2])}; b.update({"connectionId": sys.argv[3]} if sys.argv[3] else {}); print(json.dumps(b))' "$2" "${3:-{\}}" "${GOOGLE_CONNECTION_ID:-}")"

printf 'Authorization: Bearer %s\n' "${NUPHOS_TOKEN}" | curl -sS --fail-with-body --max-time 120 \
  -H @- \
  -H "Content-Type: application/json" \
  -d "$body" \
  "${base%/}/teams/${team_enc}/composio/execute"
echo
