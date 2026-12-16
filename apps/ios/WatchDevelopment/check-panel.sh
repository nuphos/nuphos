#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
: "${SIMULATOR_ID:?Select an iPhone simulator}"
mkdir -p build/Panel
cp Checks/Panel/{Host.swift,PanelTests.swift,project.yml} build/Panel/
cp Wire/WatchInput.swift build/Panel/Common.swift
cp Wire/LiveWire.swift build/Panel/
cp Watch/WatchTheme.swift build/Panel/Design.swift
cp Watch/BotPicker.swift Watch/InboxViews.swift Watch/Texts.swift Watch/Localizable.xcstrings build/Panel/
cp Phone/WatchLinkStatus.swift build/Panel/
cp -R ../BotAvatars/BotAvatars.xcassets SectionIcons.xcassets build/Panel/
python3 - <<'PY'
from pathlib import Path
source = Path('Watch/Choices.swift').read_text()
Path('build/Panel/Panel.swift').write_text('import SwiftUI\n'+source[source.index('struct ChoicePanel:'):])
PY
cd build/Panel
xcodegen generate
xcodebuild -project Panel.xcodeproj -scheme Panel -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -derivedDataPath "$PWD/Derived" \
  -jobs 2 -parallel-testing-enabled NO ${PANEL_ONLY:-} test
