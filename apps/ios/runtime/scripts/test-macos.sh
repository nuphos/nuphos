#!/bin/bash
# Runs the host-side tests of the patched codex crates on macOS: the in-process shell backend of
# codex-exec-server, the JavaScriptCore backend of codex-code-mode-runtime, the code-mode host's
# launch secret, and this crate's own unit tests.
set -euo pipefail
source "$(dirname "$0")/common.sh"
bash "$(dirname "$0")/sync-crate.sh"
cd "$CODEX/codex-rs"
cargo test --locked -p codex-exec-server --lib in_process_shell
cargo test --locked -p codex-code-mode-runtime --features jsc,futures/async-await
cargo test --locked -p codex-code-mode-host --lib parse_listen_url
cargo test --locked -p codex-code-mode-host --test grpc listen_secret
# The Codex app-server that `codex::start` runs needs more than the default stack in a debug build.
RUST_MIN_STACK=67108864 cargo test --locked -p nuphos-ios-runtime --lib
