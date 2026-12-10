#!/bin/bash
# Builds the runtime staticlib (libnuphos_ios_runtime.a) for the given SDKs.
#
# usage: build-rust.sh [iphoneos] [iphonesimulator]     (default: both)
# Release profile without LTO: the app links the staticlib and dead-strips it.
set -euo pipefail
source "$(dirname "$0")/common.sh"
bash "$(dirname "$0")/sync-crate.sh"
sdks=${*:-$SLICES}
for sdk in $sdks; do
  case $sdk in
    iphoneos) target=aarch64-apple-ios;;
    iphonesimulator) target=aarch64-apple-ios-sim;;
    *) die "unknown sdk: $sdk";;
  esac
  log "cargo build: $target"
  (cd "$CODEX/codex-rs" && IPHONEOS_DEPLOYMENT_TARGET=$IOS_MIN cargo build --locked -p nuphos-ios-runtime --release --target "$target" \
    --config profile.release.lto=false --config profile.release.codegen-units=16 --config profile.release.debug=0)
  lib=$CODEX/codex-rs/target/$target/release/libnuphos_ios_runtime.a
  exports=$(nm -gU "$lib" 2>/dev/null || true)   # nm exits 1 for archive members without symbols
  for s in nr_init nr_command nr_next_event nr_free; do
    grep -q " T _$s\$" <<<"$exports" || die "$lib does not export $s"
  done
  log "$target: $(du -h "$lib" | cut -f1)"
done
