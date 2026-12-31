#!/usr/bin/env bash
# Keeps a pull request out of main until the iOS UI run its approval started (ios-ui.yml) has
# passed on its current head. A green group also merges the groups ahead of it, so this checks
# every pull request between <base> (main) and <head> (the merge group), not only the last.
set -euo pipefail
base=$1 head=$2
here=$(dirname "$0")
paths=$(sed -nE "s/^ *paths='(.+)'$/\1/p" "$here/../.github/workflows/ios-ui.yml")
commits=$(git rev-list --reverse "$base..$head")
[ -n "$paths" ] || { echo "::error::ios-ui.yml no longer names the paths it watches."; exit 1; }
[ -n "$commits" ] || { echo "::error::No commit between $base and $head."; exit 1; }

check() {
  local pr=$1 sha run runs jobs status
  sha=$(gh pr view "$pr" --json headRefOid --jq .headRefOid) || return 1
  # An approval decides within seconds whether the suite runs.
  for _ in $(seq 30); do
    runs=$(gh api "repos/$GH_REPO/actions/workflows/ios-ui.yml/runs?head_sha=$sha&event=pull_request_review&per_page=100" --jq '.workflow_runs[].id') || return 1
    jobs=$(for run in $runs; do
      gh api "repos/$GH_REPO/actions/runs/$run/jobs" --jq "if .jobs == [] then {run: $run} else .jobs[] | {run: $run, name, status, conclusion} end" || exit 1
    done) || return 1
    status=0
    node "$here/ios-ui-merge-gate.mjs" <<< "$jobs" || status=$?
    [ "$status" = 2 ] || return "$status"
    sleep 10
  done
  echo "The approval's iOS UI run did not decide in 5 minutes."
  return 1
}

failed=0
for commit in $commits; do
  # The queue squashes each pull request into one commit, titled "<title> (#<number>)".
  title=$(git show -s --format=%s "$commit")
  pr=$(sed -nE 's/^.*\(#([0-9]+)\)$/\1/p' <<< "$title")
  [ -n "$pr" ] || { echo "::error::$commit names no pull request."; exit 1; }
  # A fork's approval run can wait for a maintainer and list no jobs, so a pull request that
  # changes none of the files the suite watches passes here.
  files=$(git diff-tree --no-commit-id --name-only --no-renames -r "$commit")
  if ! grep -qE "$paths" <<< "$files"; then echo "No iOS UI change in #$pr."; continue; fi
  echo "#$pr:"
  check "$pr" || { echo "::error::#$pr did not pass the iOS UI tests."; failed=1; }
done
exit "$failed"
