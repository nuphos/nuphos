#!/bin/bash
# Installs rustup, the pinned Rust toolchain and the iOS targets. Uses an existing rustup when
# one is on PATH (CI); otherwise installs one into $WORK/rust. Idempotent.
set -euo pipefail
source "$(dirname "$0")/common.sh"

if ! command -v rustup >/dev/null 2>&1; then
  log "installing rustup into $CARGO_HOME"
  mkdir -p "$CARGO_HOME/bin" "$RUSTUP_HOME"
  d=$(mktemp -d "$WORK/dl.XXXX")
  base=https://static.rust-lang.org/rustup/dist/aarch64-apple-darwin
  curl -fsSL --retry 3 -o "$d/rustup-init" "$base/rustup-init"
  want=$(curl -fsSL --retry 3 "$base/rustup-init.sha256" | awk '{print $1}')
  got=$(shasum -a 256 "$d/rustup-init" | awk '{print $1}')
  [ "$want" = "$got" ] || die "rustup-init checksum mismatch"
  chmod +x "$d/rustup-init"
  "$d/rustup-init" -y --no-modify-path --profile minimal --default-toolchain none >/dev/null
  rm -rf "$d"
fi

rustup toolchain install "$RUST_VERSION" --profile minimal >/dev/null
for t in $RUST_TARGETS; do rustup target add --toolchain "$RUST_VERSION" "$t" >/dev/null; done
log "toolchain ready: $(rustc +"$RUST_VERSION" --version)"
