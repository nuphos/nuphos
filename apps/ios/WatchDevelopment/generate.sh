#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
# The separate Debug bundle must not intercept production links or share app credentials.
python3 - <<'PY'
import plistlib
from pathlib import Path
source = Path('../nuphos-ios')
info = plistlib.loads((source / 'Info.plist').read_bytes())
for key in ['CFBundleURLTypes', 'NuphosSharedKeychainGroup', 'NSSupportsLiveActivities']:
    info.pop(key, None)
Path('build/DevelopmentInfo.plist').write_bytes(plistlib.dumps(info))
PY
xcodegen generate --spec project.yml
lock=project.xcworkspace/xcshareddata/swiftpm
mkdir -p "NuphosWatchDev.xcodeproj/$lock"
cp "../nuphos-ios.xcodeproj/$lock/Package.resolved" "NuphosWatchDev.xcodeproj/$lock/"
