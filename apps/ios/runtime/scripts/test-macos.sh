#!/bin/bash
# Runs the host-side tests of the patched codex crates on macOS: the in-process shell backend of
# codex-exec-server and the JavaScriptCore backend of codex-code-mode-runtime.
set -euo pipefail
source "$(dirname "$0")/common.sh"
bash "$(dirname "$0")/sync-crate.sh"
cd "$CODEX/codex-rs"
cargo test -p codex-exec-server --lib in_process_shell
cargo test -p codex-code-mode-runtime --features jsc,futures/async-await
