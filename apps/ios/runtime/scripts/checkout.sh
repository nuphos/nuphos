#!/bin/bash
# Recreates the patched codex checkout (with mxc inside it) under $WORK from the pins in
# upstream.env and the patch series in patches/codex and patches/mxc, and copies this crate
# into it as the codex-rs/nuphos-ios-runtime workspace member.
#
# usage: checkout.sh [--force]
#   Without --force it refuses to touch a checkout that has uncommitted changes.
set -euo pipefail
source "$(dirname "$0")/common.sh"
force=${1:-}
GIT_ID=(-c user.name="Nuphos iOS runtime" -c user.email=noreply@nuphos.invalid)

prepare() { # <dir> <repo> <rev>
  local dir=$1 repo=$2 rev=$3
  if [ ! -d "$dir/.git" ]; then
    log "cloning $repo"
    git clone --filter=blob:none -q "$repo" "$dir"
  elif [ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]; then
    [ "$force" = --force ] || die "$dir has local changes; pass --force to discard them"
  fi
  git -C "$dir" am --abort >/dev/null 2>&1 || true
  git -C "$dir" cat-file -e "$rev^{commit}" 2>/dev/null || git -C "$dir" fetch -q origin "$rev"
  git -C "$dir" checkout -q --force --detach "$rev"
}

prepare "$CODEX" "$CODEX_REPO" "$CODEX_REV"
git -C "$CODEX" clean -qfdx -e target -e mxc
git "${GIT_ID[@]}" -C "$CODEX" am -q "$PATCHES"/codex/*.patch
log "codex $(echo "$CODEX_REV" | cut -c1-10) + $(ls "$PATCHES"/codex/*.patch | wc -l | tr -d ' ') patches"

prepare "$MXC" "$MXC_REPO" "$MXC_REV"
git -C "$MXC" clean -qfdx
git "${GIT_ID[@]}" -C "$MXC" am -q "$PATCHES"/mxc/*.patch
log "mxc $(echo "$MXC_REV" | cut -c1-10) + $(ls "$PATCHES"/mxc/*.patch | wc -l | tr -d ' ') patches"
# Keep the nested mxc checkout and the copied crate out of codex's status.
printf 'mxc/\ncodex-rs/nuphos-ios-runtime/\n' >> "$CODEX/.git/info/exclude"

bash "$(dirname "$0")/sync-crate.sh"
