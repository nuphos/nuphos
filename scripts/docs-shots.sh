#!/usr/bin/env bash
# Takes the screenshots of one image set (docs/screenshots.md), the Playwright tests in
# scripts/shots/<set>.ts and <set>-*.ts, from the real Desktop app on a loopback backend seeded
# with a made-up team, in each locale and theme, as AVIF. Run inside
# `nix develop path:scripts/shots`.
#   scripts/docs-shots.sh [set] [out] [-- playwright arguments]
# <set> defaults to docs. <out> defaults to the set's `out`, else target/docs-shots/<set>. Images
# in <out> that this run does not take stay, unless the set sets `clean`.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
set=docs
out=""
if [[ $# -gt 0 && "$1" != -- ]]; then set="$1" && shift; fi
if [[ $# -gt 0 && "$1" != -- ]]; then out="$1" && shift; fi
if [[ "${1:-}" == -- ]]; then shift; fi
# The seed and the app both take this as the time now, so dates are the same on every run.
export DOCS_SHOTS_NOW="${DOCS_SHOTS_NOW:-2026-11-02T09:00:00Z}"
work="$(mktemp -d)"
# A failed run keeps its logs and PNGs for a look.
trap 'status=$?; if [ "$status" = 0 ]; then rm -rf "$work"; else echo "Kept $work" >&2; fi' EXIT

settings="$(bun "$root/scripts/shots/sets.ts" "$set")"
kept="$(jq -r '.out // ""' <<<"$settings")"
file="$(jq -r .file <<<"$settings")"
budget=$(($(jq -r .budget <<<"$settings") * 1024))
if [[ -z "$out" && -n "$kept" ]]; then
  # Require a Mintlify config in <out> before writing into the repo's docs folder.
  if [[ ! -f "$root/$kept/docs.json" && ! -f "$root/$kept/mint.json" ]]; then
    echo "error: $kept/ has no docs.json or mint.json yet; pass [out], say /tmp/shots" >&2
    exit 1
  fi
  out="$root/$kept"
fi
out="${out:-$root/target/docs-shots/$set}"
mkdir -p "$out"
out="$(realpath "$out")"

(
  cd "$root"
  # The app's database, logs and profile, kept with the run rather than in /tmp.
  run=()
  if [[ "$(uname -s)" == Linux && -z "${DISPLAY:-}" ]] && command -v xvfb-run >/dev/null 2>&1; then
    # Without -dpi 96, Xvfb defaults to 100 DPI and nixpkgs' Electron scales shots by 1.046875.
    run=(xvfb-run -a -s '-screen 0 1600x1000x24 -dpi 96')
  fi
  E2E_ARTIFACTS="$work/run" DOCS_SHOTS_OUT="$work/png" "${run[@]}" ./node_modules/.bin/playwright test \
    -c scripts/shots/playwright.config.ts --project "$set/*" \
    --output="$root/target/docs-shots-results" "$@"
)

# Encode into $work/avif first, so a failed run leaves <out> as it was.
mkdir -p "$work/avif"
over=()
while IFS= read -r png; do
  IFS=/ read -r locale theme id <<<"${png#"$work/png/$set/"}"
  id="${id%.png}"
  name="${file//\{locale\}/$locale}"
  # {docs} is the locale's docs folder: empty for English, "<locale>/" for a translation.
  docs="$locale/"
  [[ "$locale" == en ]] && docs=""
  name="${name//\{docs\}/$docs}"
  name="${name//\{theme\}/$theme}"
  name="${name//\{id\}/$id}"
  avif="$work/avif/$name"
  mkdir -p "$(dirname "$avif")"
  # Lower the quality in steps until the file fits the budget, down to 40.
  for quality in 70 65 60 55 50 45 40; do
    avifenc --jobs 2 --speed 4 --qcolor "$quality" --yuv 444 "$png" "$avif" >/dev/null
    size=$(wc -c <"$avif" | tr -d ' ')
    if ((size <= budget)); then break; fi
  done
  if ((size > budget)); then over+=("$name ($size bytes)"); fi
done < <(find "$work/png" -name '*.png' | sort)

if ((${#over[@]} > 0)); then
  echo "error: over the budget of $budget bytes:" >&2
  printf '  %s\n' "${over[@]}" >&2
  exit 1
fi

# `clean` empties each folder the run writes into, so images whose shot is gone go too. A run
# limited by Playwright arguments takes only some of them, so it keeps the others.
if [[ "$(jq -r .clean <<<"$settings")" == true && $# -eq 0 ]]; then
  (cd "$work/avif" && find . -name '*.avif' -exec dirname {} \; | sort -u) | while IFS= read -r dir; do
    rm -rf "${out:?}/$dir"
  done
fi
cp -R "$work/avif/." "$out/"
echo "$(find "$work/avif" -name '*.avif' | wc -l | tr -d ' ') images in $out"
