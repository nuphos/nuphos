#!/bin/bash
# Copies this crate (Cargo.toml and src/) into the codex checkout as codex-rs/nuphos-ios-runtime.
# The build scripts run it before every cargo invocation, so edits here are always picked up.
set -euo pipefail
source "$(dirname "$0")/common.sh"
[ -f "$CODEX/codex-rs/Cargo.toml" ] || die "no codex checkout; run checkout.sh"
dst=$CODEX/codex-rs/nuphos-ios-runtime
mkdir -p "$dst"
rsync -a --delete "$RT/Cargo.toml" "$RT/src" "$dst/"
