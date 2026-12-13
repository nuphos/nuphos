#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/WatchIcon.xcassets/AppIcon.appiconset
# The separate Debug bundle must not intercept production links or share app credentials.
python3 - <<'PY'
import json, plistlib, shutil
from pathlib import Path
source = Path('../nuphos-ios')
info = plistlib.loads((source / 'Info.plist').read_bytes())
for key in ['CFBundleURLTypes', 'NuphosSharedKeychainGroup', 'NSSupportsLiveActivities']:
    info.pop(key, None)
Path('build/DevelopmentInfo.plist').write_bytes(plistlib.dumps(info))
catalog = Path('build/WatchIcon.xcassets')
metadata = dict(author='xcode', version=1)
(catalog / 'Contents.json').write_text(json.dumps(dict(info=metadata)))
icon = catalog / 'AppIcon.appiconset'
shutil.copyfile(source / 'Assets.xcassets/AppIcon.appiconset/icon-1024.png', icon / 'icon.png')
image = dict(filename='icon.png', idiom='universal', platform='watchos', size='1024x1024')
(icon / 'Contents.json').write_text(json.dumps(dict(images=[image], info=metadata)))
PY
xcodegen generate --spec project.yml
lock=project.xcworkspace/xcshareddata/swiftpm
mkdir -p "NuphosWatchDev.xcodeproj/$lock"
cp "../nuphos-ios.xcodeproj/$lock/Package.resolved" "NuphosWatchDev.xcodeproj/$lock/"
