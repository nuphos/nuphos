#!/usr/bin/env bash
# Tags and releases the Android version a merged release PR bumped.
#
#   bash scripts/android-auto-release.sh
#
# Runs on every push to main (see android-auto-release.yml). It does nothing
# unless apps/android/package.json holds a version whose tag android-vX.Y.Z does
# not exist yet, and that version was bumped by a `chore(release): ... android
# X.Y.Z` commit that agrees with the file. Then it tags the first commit from the
# bump onward that release-provenance accepts (signed by GitHub, with its own
# successful merge_group run, which the bump commit itself may lack when the
# merge queue merged it behind a later group) and dispatches android-release.yml
# from main with that tag. That workflow still verifies provenance and still
# stops at the android-release Environment before signing.
#
# Env: GH_TOKEN (contents: write, actions: write), GITHUB_REPOSITORY, GITHUB_SHA,
# DRY_RUN (true: report what would happen, change nothing). Needs a full clone
# with origin/main.
set -euo pipefail

repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}"
head="$(git rev-parse --verify "${GITHUB_SHA:?GITHUB_SHA is not set}^{commit}")"
dry_run="${DRY_RUN:-false}"
file=apps/android/package.json

fail() { echo "::error::$*"; exit 1; }
skip() { echo "::notice::$*"; exit 0; }

version_at() { git show "$1:$file" | jq -er .version; }

version="$(version_at "$head")" || fail "cannot read the version from $file at $head"
# Same shape android-release.yml accepts: the version code is X*10000+Y*100+Z.
[[ "$version" =~ ^([1-9][0-9]*)\.([0-9]|[1-9][0-9])\.([0-9]|[1-9][0-9])$ ]] \
  || fail "$file version '$version' must be X.Y.Z with Y and Z below 100"
tag="android-v$version"

# Anything but a clean 404 is an error: treating it as "no tag" could re-release.
if err="$(gh api "repos/$repo/git/ref/tags/$tag" 2>&1 >/dev/null)"; then
  skip "$tag already exists; nothing to release."
elif [[ "$err" != *"Not Found"* && "$err" != *"HTTP 404"* ]]; then
  fail "cannot check whether $tag exists: $err"
fi

# The commit that last changed the file must be the release bump of this version.
bump="$(git log -1 --format=%H "$head" -- "$file")"
[[ -n "$bump" ]] || fail "no commit changes $file before $head"
subject="$(git log -1 --format=%s "$bump")"
before="$(version_at "$bump^" 2>/dev/null || true)"
[[ "$before" != "$version" ]] || skip "$bump touched $file without changing the version; not a release bump."
release_title='^chore\(release\): (.*[, ])?android ([0-9]+\.[0-9]+\.[0-9]+)([, ]|$)'
if [[ ! "$subject" =~ $release_title ]]; then
  skip "Android $version came from '$subject', not a 'chore(release): ... android $version' commit; not releasing."
fi
declared="${BASH_REMATCH[2]}"
[[ "$declared" == "$version" ]] \
  || fail "Release commit $bump says android $declared but $file says $version; fix the version or the title, then tag by hand."

# Quiet version of the checks in verify-release-provenance.sh, to pick a commit.
qualifies() {
  local c="$1" signer queued
  [[ "$(version_at "$c")" == "$version" ]] || return 1
  git merge-base --is-ancestor "$c" origin/main || return 1
  signer="$(gh api "repos/$repo/commits/$c" --jq 'select(.commit.verification.verified) | .committer.login')"
  [[ "$signer" == web-flow ]] || return 1
  queued="$(gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$c&event=merge_group&status=success" \
    --jq '[.workflow_runs[] | select(.head_branch | startswith("gh-readonly-queue/main/"))] | length')"
  [[ "$queued" -gt 0 ]]
}

target=""
for c in "$bump" $(git rev-list --reverse --first-parent "$bump..$head"); do
  if qualifies "$c"; then target="$c"; break; fi
done
if [[ -z "$target" ]]; then
  echo "::warning::No commit from $bump to $head has passed the merge queue on its own yet; $tag is not created. The next push to main retries."
  exit 0
fi

# The authoritative gate: the same script android-release.yml runs.
bash scripts/verify-release-provenance.sh "$target"

if [[ "$dry_run" == true ]]; then
  echo "Dry run: would create $tag at $target and dispatch android-release.yml from main."
  exit 0
fi

if ! out="$(gh api "repos/$repo/git/refs" -f ref="refs/tags/$tag" -f sha="$target" 2>&1)"; then
  # A concurrent run may have created it first; then it owns the dispatch.
  [[ "$out" == *"Reference already exists"* ]] && skip "$tag was created by another run."
  fail "cannot create $tag at $target: $out"
fi
echo "Created $tag at $target."

# A dispatch made with GITHUB_TOKEN does start a run, unlike a tag push.
gh workflow run android-release.yml -R "$repo" --ref main -f tag="$tag" \
  || fail "$tag exists but dispatching android-release.yml failed; dispatch it by hand: gh workflow run android-release.yml --ref main -f tag=$tag"
echo "Dispatched android-release.yml for $tag."
