#!/usr/bin/env bash
# Keeps a pull request out of main until the e2e run its approval started (e2e.yml) has passed on
# its current head. A green group also merges the groups ahead of it, so this checks every pull
# request between <base> (main) and <head> (the merge group), not only the last.
set -euo pipefail
base=$1 head=$2
commits=$(git rev-list --reverse "$base..$head")
[ -n "$commits" ] || { echo "::error::No commit between $base and $head."; exit 1; }
failed=0
for commit in $commits; do
  # The queue squashes each pull request into one commit, titled "<title> (#<number>)".
  title=$(git show -s --format=%s "$commit")
  pr=$(sed -nE 's/^.*\(#([0-9]+)\)$/\1/p' <<< "$title")
  [ -n "$pr" ] || { echo "::error::$commit names no pull request."; exit 1; }
  reaches=$(bash "$(dirname "$0")/reaches-e2e.sh" "$commit")
  if [ "$reaches" = false ]; then echo "#$pr changes nothing e2e covers."; continue; fi
  sha=$(gh pr view "$pr" --json headRefOid --jq .headRefOid)
  # Skipped (a comment, a change request), running, failed and cancelled runs do not count.
  passed=$(gh api "repos/$GH_REPO/actions/workflows/e2e.yml/runs?head_sha=$sha&event=pull_request_review&status=success" --jq .total_count)
  if [ "$passed" -gt 0 ]; then echo "#$pr passed e2e on $sha."; continue; fi
  echo "::error::#$pr has no passed e2e run on its head $sha. Queue it again once its approval's e2e run passes."
  failed=1
done
exit "$failed"
