#!/bin/bash
# Builds the runtime staticlib (libnuphos_ios_runtime.a) for the given SDKs.
#
# usage: build-rust.sh [iphoneos] [iphonesimulator]     (default: both)
# Release profile with thin LTO and one codegen unit (#6629): LTO across all crates drops
# code the runtime never reaches, which cuts the app's machine code by about 30%, and
# opt-level stays 3 so CPU-heavy paths (hashing, base64, JSON) keep their speed. Fat LTO
# saves slightly more but its final crate step exceeds the CI job timeout.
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
    --config 'profile.release.lto="thin"' --config profile.release.codegen-units=1 --config profile.release.debug=0)
  lib=$CODEX/codex-rs/target/$target/release/libnuphos_ios_runtime.a
  exports=$(nm -gU "$lib" 2>/dev/null || true)   # nm exits 1 for archive members without symbols
  for s in nr_init nr_command nr_next_event nr_free; do
    grep -q " T _$s\$" <<<"$exports" || die "$lib does not export $s"
  done
  log "$target: $(du -h "$lib" | cut -f1)"
done
