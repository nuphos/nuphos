#!/bin/bash
# Downloads the ios_system release command frameworks listed in IOS_SYSTEM_COMMANDS and checks
# each against the sha256 digest GitHub records for the release asset. Idempotent.
# v3.0.6 is the newest release with binary assets (v3.0.7 has none). TeX (GPL) is not fetched.
set -euo pipefail
source "$(dirname "$0")/common.sh"
D=$IOS_SYSTEM_OUT; mkdir -p "$D"
if [ "$(cat "$D/TAG" 2>/dev/null)" != "$IOS_SYSTEM_TAG" ]; then rm -rf "$D"; mkdir -p "$D"; fi
assets=""
for name in $IOS_SYSTEM_COMMANDS; do
  [ -d "$D/$name.xcframework" ] && continue
  if [ -z "$assets" ]; then
    assets=$(curl -fsSL --retry 3 ${GITHUB_TOKEN:+-H "Authorization: Bearer $GITHUB_TOKEN"} \
      "https://api.github.com/repos/holzschu/ios_system/releases/tags/$IOS_SYSTEM_TAG" |
      python3 -I -c 'import json,sys
for a in json.load(sys.stdin)["assets"]: print(a["name"], (a.get("digest") or "").removeprefix("sha256:"), a["browser_download_url"])')
  fi
  read -r _ sum url <<<"$(printf '%s\n' "$assets" | grep "^$name.xcframework.zip ")" || die "$name not in release $IOS_SYSTEM_TAG"
  [ -n "$sum" ] || die "no digest for $name"
  curl -fsSL --retry 3 -o "$D/$name.zip" "$url"
  echo "$sum  $D/$name.zip" | shasum -a 256 -c --quiet - || die "checksum mismatch: $name"
  (cd "$D" && unzip -q -o "$name.zip" && rm "$name.zip")
  log "fetched $name"
done
echo "$IOS_SYSTEM_TAG" > "$D/TAG"
