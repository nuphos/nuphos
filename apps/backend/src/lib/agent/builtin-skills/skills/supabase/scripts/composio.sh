#!/usr/bin/env bash
set -euo pipefail
if [ "$#" -ne 3 ] || ! [[ "$1" =~ ^[a-fA-F0-9]{24}$ && "$2" =~ ^[a-fA-F0-9]{24}$ && "$3" =~ ^SUPABASE_[A-Z0-9_]+$ ]]; then
  echo 'Usage: composio.sh <teamId> <bindingId> <SUPABASE_TOOL> < arguments.json' >&2
  exit 2
fi
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$script_dir/../../_runtime/scripts/nuphos-token.sh"
auth_token="$(nuphos_token)"
base="${NUPHOS_BACKEND_URL:-${NUPHOS_API_URL:?NUPHOS_BACKEND_URL is not set}}"
body=$(python3 -c 'import json, sys; print(json.dumps({"tool": sys.argv[1], "arguments": json.load(sys.stdin)}))' "$3")
# Server resolves the selected binding, account and authorizing member. No raw secrets.
printf 'Authorization: Bearer %s\n' "$auth_token" | curl -sS --fail-with-body --max-time 60 \
  -H @- \
  -H 'Content-Type: application/json' --data-binary "$body" \
  "${base%/}/teams/$1/supabase-integrations/$2/execute"
printf '\n'
