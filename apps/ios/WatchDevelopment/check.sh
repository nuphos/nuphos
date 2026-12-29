#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build

# Use the real iPhone conversation and question models with an in-memory InboxAPI.
(
  cd ..
  source tests/chat-sources.sh
  sdk=$(xcrun --sdk macosx --show-sdk-path)
  support="$sdk/System/iOSSupport"
  xcrun swiftc -j 2 -target arm64-apple-ios18.0-macabi -sdk "$sdk" -Fsystem "$support/System/Library/Frameworks" \
    -I "$support/usr/lib/swift" -L "$support/usr/lib/swift" -parse-as-library -default-isolation MainActor \
    -D WATCH_INBOX_CHECKS "${chat_sources[@]}" WatchDevelopment/Wire/*.swift WatchDevelopment/Phone/WatchInbox.swift \
    WatchDevelopment/Checks/WatchInboxChecks.swift -o WatchDevelopment/build/WatchInboxChecks
  WatchDevelopment/build/WatchInboxChecks
)
if [[ "${1:-}" == --inbox-only ]]; then exit 0; fi

for suite in DirectChat Projection Live; do
  xcrun swiftc -j 2 Wire/*.swift Phone/{DirectChat,DirectService,Inbox,WatchConversationClient,CompanionRouter,CompanionMenu}.swift \
    Checks/PlainTransport.swift "Checks/${suite}Checks.swift" -o "build/${suite}Checks"
  "build/${suite}Checks"
done
