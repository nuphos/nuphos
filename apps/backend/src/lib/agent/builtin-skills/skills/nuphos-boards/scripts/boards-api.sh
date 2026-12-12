#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 4 ]]; then
  printf 'usage: boards-api.sh TEAM_ID METHOD [RESOURCE_PATH|/board-folders[/ID]] [JSON_OR_@FILE]\n' >&2
  exit 2
fi

team_id=$1
method=$2
resource=${3-}
body=${4-}
[[ -z "$resource" || "$resource" == /* ]] || resource="/$resource"

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
request="$script_dir/../../_runtime/scripts/nuphos-api.sh"
case "$resource" in
  /board-folders|/board-folders/*) path="/teams/$team_id$resource" ;;
  *) path="/teams/$team_id/boards$resource" ;;
esac
args=("$method" "$path")
[[ -z "$body" ]] || args+=("$body")
exec bash "$request" "${args[@]}"
