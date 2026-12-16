#!/bin/bash
# Brings the string catalogs in line with the strings a build found in the source: new ones are
# added, ones no longer used are removed. The app, the share extension and the widgets share
# Shared/Localizable.xcstrings; the Apple Watch app has its own in WatchDevelopment/Watch.
#   bash tests/sync-strings.sh <DerivedData>
set -euo pipefail
cd "$(dirname "$0")/.."
sync() {
  local catalog=$1 target=$2
  find "${3:?usage: sync-strings.sh <DerivedData>}" -path "*/$target.build/*" "${@:4}" -name '*.stringsdata' \
    -exec printf -- '--stringsdata\0%s\0' {} + |
    xargs -0 xcrun xcstringstool sync "$catalog"
}
# The watch app builds inside the app's intermediates folder; its strings belong to its own catalog.
sync Shared/Localizable.xcstrings nuphos-ios "$1" ! -path '*/NuphosWatch.build/*'
sync WatchDevelopment/Watch/Localizable.xcstrings NuphosWatch "$1"
