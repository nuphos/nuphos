#!/bin/sh
# In $ALPINE_IMAGE (linux/arm64): npm from the pinned Node.js source tarball -> /work/out/npm, and the
# static musl `npm` launcher (npm-launcher.c) with 16 KB ELF alignment -> /work/out/arm64-v8a/libnpm.so
set -eu
. /runtime/upstream.env
apk add --no-cache build-base xz >/dev/null
rm -rf /work/out/npm /work/build/npm; mkdir -p /work/build/npm /work/out/arm64-v8a /work/out/licenses/npm-cli
tar -xJf "/work/downloads/node-v$NODE_VERSION.tar.xz" -C /work/build/npm --strip-components=3 "node-v$NODE_VERSION/deps/npm"
cd /work/build/npm
# The phone needs npm's code and the licences of its dependencies, not its docs, tests or Windows launchers.
rm -rf docs man test tap-snapshots bin/*.cmd bin/*.ps1
cp LICENSE /work/out/licenses/npm-cli/LICENSE
cp -R /work/build/npm /work/out/npm
cc -static -O2 -Wall -Werror -Wl,-z,max-page-size=16384 -s -o /work/out/arm64-v8a/libnpm.so /runtime/scripts/container/npm-launcher.c
