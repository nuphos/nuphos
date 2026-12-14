#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
for suite in DirectChat Projection Live; do
  xcrun swiftc -j 2 Wire/*.swift Phone/{DirectChat,DirectService,GroupThumbnail,Inbox,WatchConversationClient,CompanionRouter,CompanionMenu}.swift Checks/GroupPhotoStub.swift \
    "Checks/${suite}Checks.swift" -o "build/${suite}Checks"
  "build/${suite}Checks"
done
