#!/bin/sh
# In $RUST_ALPINE_IMAGE (linux/arm64): static musl ripgrep with 16 KB ELF alignment -> /work/out/arm64-v8a/librg.so
set -eu
. /runtime/upstream.env
apk add --no-cache musl-dev make >/dev/null
src=/work/build/ripgrep-$RIPGREP_VERSION
rm -rf "$src"; mkdir -p /work/build /work/out/arm64-v8a /work/out/licenses/ripgrep
tar -xzf "/work/downloads/ripgrep-$RIPGREP_VERSION.tar.gz" -C /work/build
cd "$src"
RUSTFLAGS="-C target-feature=+crt-static -C link-arg=-Wl,-z,max-page-size=16384 -C strip=symbols" \
  cargo build --release --locked -j "$JOBS" --target aarch64-unknown-linux-musl
cp target/aarch64-unknown-linux-musl/release/rg /work/out/arm64-v8a/librg.so
cp COPYING LICENSE-MIT UNLICENSE /work/out/licenses/ripgrep/
