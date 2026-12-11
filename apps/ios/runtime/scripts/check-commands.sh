#!/bin/bash
# Checks that every command in a bundle's command table can run: its framework is in the bundle
# and exports the entry point. A command whose framework is missing would otherwise be listed
# (and reported by `which`) but fail only when the agent runs it.
# Usage: check-commands.sh <bundle-dir>   (the bundle-<sdk> directory package.sh writes)
set -euo pipefail
B=${1:?usage: check-commands.sh <bundle-dir>}
P=$B/commandDictionary.plist; FW=$B/Frameworks
[ -f "$P" ] && [ -d "$FW" ] || { echo "check-commands: $B is not a bundle" >&2; exit 1; }
bad=0; n=0
while IFS=$'\t' read -r name path entry; do
  n=$((n + 1))
  case $path in MAIN | SELF) continue ;; esac
  fw=${path%%/*}
  if [ ! -d "$FW/$fw" ]; then
    echo "check-commands: $name: $fw is not in the bundle" >&2; bad=$((bad + 1)); continue
  fi
  nm -gU "$FW/$path" 2>/dev/null | grep -cE " _${entry}\$" >/dev/null \
    || { echo "check-commands: $name: $path does not export $entry" >&2; bad=$((bad + 1)); }
done < <(plutil -convert json -o - "$P" | python3 -I -c '
import json, sys
for k, v in sorted(json.load(sys.stdin).items()):
    print(f"{k}\t{v[0]}\t{v[1]}")')
[ "$bad" = 0 ] || { echo "check-commands: $bad of $n commands cannot run" >&2; exit 1; }
echo "check-commands: all $n commands resolve"
