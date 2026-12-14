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
