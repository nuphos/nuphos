#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: setup-credentials.sh <teamId> <bindingId>" >&2
  exit 2
fi

team_id="$1"
binding_id="$2"
base="${NUPHOS_BACKEND_URL:-${NUPHOS_API_URL:?NUPHOS_BACKEND_URL is not set}}"
base="${base%/}"

urlencode() {
  python3 - "$1" <<'PY'
import sys, urllib.parse
print(urllib.parse.quote(sys.argv[1], safe=""))
PY
}

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../../_runtime/scripts/nuphos-token.sh
source "$script_dir/../../_runtime/scripts/nuphos-token.sh"
auth_token="$(nuphos_token)" || exit 1

team_enc="$(urlencode "$team_id")"
binding_enc="$(urlencode "$binding_id")"
path="/teams/${team_enc}/sentry-accounts/${binding_enc}/credentials"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

# Capture the HTTP status rather than -f so a 403 (another member's personal
# connector, or not selected for this session, or your team role is Viewer,
# which cannot use shared connectors) vs 404 (binding deleted) —
# documented in SKILL.md — stay distinguishable, and the backend error body is
# surfaced.
status="$(printf 'Authorization: Bearer %s\n' "${auth_token}" | curl -sSL -o "$tmp" -w '%{http_code}' \
  --connect-timeout 10 \
  --max-time 30 \
  --retry 3 \
  --retry-delay 1 \
  --retry-connrefused \
  -H @- \
  -H "Accept: application/json" \
  "${base}${path}")"

if [ "$status" != "200" ]; then
  echo "Credential fetch failed with HTTP $status:" >&2
  cat "$tmp" >&2
  exit 1
fi

mkdir -p "$HOME/.sentry"
chmod 700 "$HOME/.sentry"

python3 - "$tmp" "$HOME/.sentry/nuphos.env" <<'PY'
import json, shlex, sys
src, dst = sys.argv[1], sys.argv[2]
data = json.load(open(src))
with open(dst, "w") as f:
    token = (data.get("accessToken") or "").strip()
    if not token:
        raise SystemExit("Credentials response missing accessToken; re-bind the Sentry account.")
    api_base = (data.get("apiBaseUrl") or "https://sentry.io/api/0").strip()
    f.write("unset SENTRY_ACCESS_TOKEN\n")
    f.write(f"export SENTRY_ACCESS_TOKEN={shlex.quote(token)}\n")
    f.write(f"export SENTRY_API_BASE_URL={shlex.quote(api_base)}\n")
    f.write(f"export SENTRY_USER_ID={shlex.quote(str(data.get('userId', '')))}\n")
    f.write(f"export SENTRY_USER_NAME={shlex.quote(str(data.get('userName') or ''))}\n")
    f.write(f"export SENTRY_USER_EMAIL={shlex.quote(str(data.get('userEmail') or ''))}\n")
    f.write(f"export SENTRY_BINDING_ID={shlex.quote(str(data.get('bindingId', '')))}\n")
    f.write(f"export SENTRY_SCOPES={shlex.quote(str(data.get('scope') or ''))}\n")
PY

chmod 600 "$HOME/.sentry/nuphos.env"
echo "Wrote Sentry credentials to ~/.sentry/nuphos.env"
