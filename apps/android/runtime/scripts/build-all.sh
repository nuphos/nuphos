#!/bin/bash
# Builds every runtime executable that executables.json marks "local" into $WORK/out:
#   arm64-v8a/lib*.so   the files the app packages (pass this directory as NUPHOS_RUNTIME_LOCAL_DIR)
#   licenses/<name>/    the licence texts of each component
#   SHA256SUMS
# Needs docker with linux/arm64 and linux/amd64 (the NDK has only an x86_64 Linux host), curl and python3.
#
# Usage: build-all.sh [part ...]   parts: busybox ripgrep jq npm ndk node (default: all, in that order)
# node takes the longest (about 1.5 h on four cores); the others take minutes.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

part_busybox() {
  fetch "$BUSYBOX_URL" "$BUSYBOX_SHA256" >/dev/null
  in_container "$ALPINE_IMAGE" linux/arm64 busybox.sh
}
part_ripgrep() {
  fetch "$RIPGREP_URL" "$RIPGREP_SHA256" "ripgrep-$RIPGREP_VERSION.tar.gz" >/dev/null
  in_container "$RUST_ALPINE_IMAGE" linux/arm64 ripgrep.sh
}
part_jq() {
  fetch "$JQ_URL" "$JQ_SHA256" >/dev/null
  in_container "$ALPINE_IMAGE" linux/arm64 jq.sh
}
part_npm() {
  fetch "$NODE_URL" "$NODE_SHA256" >/dev/null
  in_container "$ALPINE_IMAGE" linux/arm64 npm.sh
}
part_ndk() {
  fetch "$NDK_URL" "$NDK_SHA256" >/dev/null
  fetch "$ZLIB_URL" "$ZLIB_SHA256" >/dev/null
  fetch "$OPENSSL_URL" "$OPENSSL_SHA256" >/dev/null
  fetch "$NGHTTP2_URL" "$NGHTTP2_SHA256" >/dev/null
  fetch "$LIBSSH2_URL" "$LIBSSH2_SHA256" >/dev/null
  fetch "$CURL_URL" "$CURL_SHA256" >/dev/null
  fetch "$MBEDTLS_URL" "$MBEDTLS_SHA256" >/dev/null
  fetch "$EXPAT_URL" "$EXPAT_SHA256" >/dev/null
  fetch "$GIT_URL" "$GIT_SHA256" >/dev/null
  in_container "$NDK_IMAGE" linux/amd64 ndk.sh
}
part_node() {
  fetch "$NDK_URL" "$NDK_SHA256" >/dev/null
  fetch "$ZLIB_URL" "$ZLIB_SHA256" >/dev/null
  fetch "$OPENSSL_URL" "$OPENSSL_SHA256" >/dev/null
  fetch "$NODE_URL" "$NODE_SHA256" >/dev/null
  in_container "$NDK_IMAGE" linux/amd64 node.sh
}

[ $# -gt 0 ] || set -- busybox ripgrep jq npm ndk node
for part in "$@"; do
  start=$(date +%s)
  log "$part"
  "part_$part"
  log "$part done in $(( $(date +%s) - start ))s"
done

(cd "$OUT/arm64-v8a" && for f in *.so; do printf '%s  %s\n' "$(sha256_of "$f")" "$f"; done) > "$OUT/SHA256SUMS"
# Builds must not carry a path from the machine that made them.
if grep -l -a -F -e "$HOME/" -e "$RT/" "$OUT"/arm64-v8a/*.so || grep -l -a -E '/Users/[A-Za-z0-9._-]+/' "$OUT"/arm64-v8a/*.so; then
  die "a build contains a path from the build machine"
fi
cat "$OUT/SHA256SUMS"
