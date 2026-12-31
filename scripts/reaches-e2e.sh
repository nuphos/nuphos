#!/usr/bin/env bash
# Prints whether <commit> changes, from its first parent, anything the Desktop e2e run starts: the
# backend, the Desktop app and OpenAB. ci.yml runs e2e on an approved pull request only then, and
# e2e-merge-gate.sh asks for that run only then.
set -euo pipefail
commit=$1
paths=(apps/desktop apps/backend apps/runtime/openab scripts/e2e package.json bun.lock
  .github/workflows/ci.yml .github/workflows/e2e.yml)
files=$(git diff --no-renames --name-only "$commit^" "$commit" -- "${paths[@]}")
if [ -z "$files" ]; then echo false; exit; fi
only=$(bash "$(dirname "$0")/version-only.sh" "$commit^" "$commit")
if [ "$only" = true ]; then echo false; else echo true; fi
