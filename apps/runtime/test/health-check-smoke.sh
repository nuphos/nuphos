#!/bin/bash
# Checks the health check of a built runtime image, on a machine with Docker:
#   bash test/health-check-smoke.sh <image>
set -euo pipefail

image=$1
fixtures=$(cd "$(dirname "$0")/fixtures" && pwd)
container=
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT

# expect <status> <what runs> <docker run arguments…>
expect() {
  local want=$1 what=$2 status=starting
  shift 2
  container=$(docker run -d --health-interval=1s "$@")
  for _ in $(seq 60); do
    status=$(docker inspect -f '{{.State.Health.Status}}' "$container")
    [ "$status" = starting ] || break
    sleep 1
  done
  if [ "$status" != "$want" ]; then
    printf 'FAIL: %s: expected %s, got %s\n' "$what" "$want" "$status" >&2
    docker logs "$container" >&2
    exit 1
  fi
  printf 'ok: %s: %s\n' "$what" "$status"
  docker rm -f "$container" >/dev/null
}

expect healthy 'a joined container without agents' \
  -v "$fixtures/idle-host:/idle-host:ro" -e NUPHOS_LOCAL_RUNTIME_DIR=/idle-host \
  -e NUPHOS_JOIN_TOKEN=unused "$image"
expect unhealthy 'neither the agent host nor openab' --entrypoint sleep "$image" 300
