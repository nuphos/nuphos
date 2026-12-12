#!/bin/bash
# Full build from a clean work directory: toolchain, patched checkout, dependencies,
# staticlibs and packaging.
#
# usage: build-all.sh [iphoneos] [iphonesimulator]     (default: both)
set -euo pipefail
S=$(dirname "$0")
bash "$S/setup-toolchain.sh"
bash "$S/checkout.sh" --force
bash "$S/build-openssl.sh"
bash "$S/build-libssh2.sh"
bash "$S/build-dash.sh"
bash "$S/build-jq.sh"
bash "$S/build-curl.sh"
bash "$S/build-git.sh"
bash "$S/build-ripgrep.sh"
bash "$S/fetch-ios-system.sh"
bash "$S/build-rust.sh" "$@"
bash "$S/package.sh"
