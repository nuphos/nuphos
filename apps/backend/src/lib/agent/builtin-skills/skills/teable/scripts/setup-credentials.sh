#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: setup-credentials.sh <teamId> <bindingId>" >&2
  exit 2
fi

team_id="$1"
binding_id="$2"
base="${NUPHOS_BACKEND_URL:-${NUPHOS_API_URL:-https://api.nuphos.ai}}"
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
path="/teams/${team_enc}/teable-accounts/${binding_enc}/credentials"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

curl -fsSL \
  --connect-timeout 10 \
  --max-time 30 \
  --retry 3 \
  --retry-delay 1 \
  --retry-connrefused \
  -H @<(printf 'Authorization: Bearer %s\n' "${auth_token}") \
  -H "Accept: application/json" \
  "${base}${path}" > "$tmp"

mkdir -p "$HOME/.teable"
chmod 700 "$HOME/.teable"

# 600 before writing, so the key never exists under a permissive umask.
touch "$HOME/.teable/nuphos.env"
chmod 600 "$HOME/.teable/nuphos.env"

python3 - "$tmp" "$HOME/.teable/nuphos.env" <<'PY'
import json, shlex, sys
src, dst = sys.argv[1], sys.argv[2]
data = json.load(open(src))

# Validate before opening `dst` for writing: open(dst, "w") truncates, so a
# malformed-but-successful response would wipe working credentials on the way
# to failing.
base_url = (data.get("baseUrl") or "").strip()
token = (data.get("token") or "").strip()
if not base_url or not token:
    raise SystemExit("Credentials response missing baseUrl/token; re-bind the Teable account.")

with open(dst, "w") as f:
    f.write("unset TEABLE_BASE_URL TEABLE_TOKEN\n")
    f.write(f"export TEABLE_BASE_URL={shlex.quote(base_url)}\n")
    f.write(f"export TEABLE_TOKEN={shlex.quote(token)}\n")
    f.write(f"export TEABLE_BINDING_ID={shlex.quote(str(data.get('bindingId', '')))}\n")
PY

chmod 600 "$HOME/.teable/nuphos.env"
echo "Wrote Teable credentials to ~/.teable/nuphos.env"
