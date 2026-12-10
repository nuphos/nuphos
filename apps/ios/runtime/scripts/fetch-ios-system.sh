#!/bin/bash
# Downloads the ios_system release command frameworks listed in IOS_SYSTEM_COMMANDS and checks
# each against the SHA-256 pinned in upstream.env (IOS_SYSTEM_SHA256_<name>). Idempotent.
# v3.0.6 is the newest release with binary assets (v3.0.7 has none). TeX (GPL) is not fetched.
set -euo pipefail
source "$(dirname "$0")/common.sh"
D=$IOS_SYSTEM_OUT; mkdir -p "$D"
if [ "$(cat "$D/TAG" 2>/dev/null)" != "$IOS_SYSTEM_TAG" ]; then rm -rf "$D"; mkdir -p "$D"; fi
for name in $IOS_SYSTEM_COMMANDS; do
  [ -d "$D/$name.xcframework" ] && continue
  pin="IOS_SYSTEM_SHA256_$name"
  sum=${!pin:-}
  [ -n "$sum" ] || die "no pinned digest for $name ($pin in upstream.env)"
  curl -fsSL --retry 3 -o "$D/$name.zip" \
    "https://github.com/holzschu/ios_system/releases/download/$IOS_SYSTEM_TAG/$name.xcframework.zip"
  echo "$sum  $D/$name.zip" | shasum -a 256 -c --quiet - || die "checksum mismatch: $name"
  (cd "$D" && unzip -q -o "$name.zip" && rm "$name.zip")
  log "fetched $name"
done
echo "$IOS_SYSTEM_TAG" > "$D/TAG"
