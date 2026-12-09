# Shared settings for the Android runtime build scripts. Source it; do not run it.
#
# Downloads, build trees and outputs go under $WORK (default apps/android/runtime/.build, ignored by
# git). Set NUPHOS_ANDROID_RUNTIME_WORK to keep them elsewhere. Builds run in containers that see
# $WORK as /work, so no host path ends up in a binary.

RT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck source=../upstream.env
source "$RT/upstream.env"
# openab is built from the repository's own copy.
OPENAB_SRC=$(cd "$RT/../../runtime/openab" && pwd)
WORK=${NUPHOS_ANDROID_RUNTIME_WORK:-$RT/.build}
DOWNLOADS=$WORK/downloads
OUT=$WORK/out
JOBS=${JOBS:-2}

mkdir -p "$DOWNLOADS" "$OUT"
log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

sha256_of() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# fetch <url> <sha256> [name]: downloads once into $DOWNLOADS and checks the pin. Prints the path.
fetch() {
  local url=$1 sha=$2 f=$DOWNLOADS/${3:-$(basename "$1")}
  if [ ! -f "$f" ] || [ "$(sha256_of "$f")" != "$sha" ]; then
    curl -fsSL --retry 3 -o "$f.part" "$url"
    [ "$(sha256_of "$f.part")" = "$sha" ] || { rm -f "$f.part"; die "checksum mismatch: $url"; }
    mv "$f.part" "$f"
  fi
  echo "$f"
}

# in_container <image> <platform> <script> [env ...]: runs scripts/container/<script> with the
# runtime directory read-only at /runtime, the openab source read-only at /openab and $WORK at /work.
in_container() {
  local image=$1 platform=$2 script=$3; shift 3
  local envs=() e
  for e in "$@"; do envs+=(-e "$e"); done
  docker run --rm --platform "$platform" ${envs[@]+"${envs[@]}"} \
    -e JOBS="$JOBS" -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
    -v "$RT:/runtime:ro" -v "$OPENAB_SRC:/openab:ro" -v "$WORK:/work" \
    "$image" sh "/runtime/scripts/container/$script"
}
