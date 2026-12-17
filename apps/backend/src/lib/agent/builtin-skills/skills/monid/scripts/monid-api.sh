#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 3 || $# -gt 4 ]]; then
  printf 'usage: monid-api.sh TEAM_ID GET|POST /usage|/v1/... [JSON_OR_@FILE]\n' >&2
  exit 2
fi

team_id=$1
method=$2
resource=$3
body=${4-}

if [[ -n "${MONID_KEY_FILE:-}" ]]; then
  if [[ ! -r "$MONID_KEY_FILE" ]]; then
    printf 'MONID_KEY_FILE is not readable: %s\n' "$MONID_KEY_FILE" >&2
    exit 2
  fi
  case "$resource" in
    /v1/*) ;;
    *)
      printf 'With MONID_KEY_FILE, Monid path must start with /v1/ (not /usage)\n' >&2
      exit 2
      ;;
  esac
  case "$method" in
    GET|POST) ;;
    *)
      printf 'Monid method must be GET or POST\n' >&2
      exit 2
      ;;
  esac
  base=${MONID_UPSTREAM_URL:-https://api.monid.ai}
  base=${base%/}
  key=$(tr -d '\r\n' < "$MONID_KEY_FILE")
  if [[ -z "$key" ]]; then
    printf 'MONID_KEY_FILE is empty\n' >&2
    exit 2
  fi
  header_file=$(mktemp)
  trap 'rm -f "$header_file"' EXIT
  chmod 600 "$header_file"
  printf 'Authorization: Bearer %s\n' "$key" > "$header_file"
  args=(
    -sS
    --fail-with-body
    -X "$method"
    -H 'Accept: application/json'
    -H "@$header_file"
  )
  if [[ -n "$body" ]]; then
    args+=(-H 'Content-Type: application/json' --data-binary "$body")
  fi
  curl "${args[@]}" "${base}${resource}"
  exit $?
fi

case "$resource" in
  /usage) path="/teams/$team_id/monid/usage" ;;
  /v1/*) path="/teams/$team_id/monid/proxy$resource" ;;
  *) printf 'Monid path must be /usage or start with /v1/\n' >&2; exit 2 ;;
esac

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
request="$script_dir/../../_runtime/scripts/nuphos-api.sh"
args=("$method" "$path")
[[ -z "$body" ]] || args+=("$body")
exec bash "$request" "${args[@]}"
