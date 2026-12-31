#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
# Suites that build against the app alone run in the nuphos-iosTests target (xcodebuild test).
bash tests/analytics.sh
bash tests/social-login.sh
bash tests/auth-session.sh

python3 tests/carplay-profile.py

swiftc nuphos-ios/Models/Connector.swift nuphos-ios/Services/Chat/JSONValue.swift nuphos-ios/Models/OnboardingConnectors.swift tests/OnboardingConnectorsTests.swift -o "$test_dir/onboarding-connectors-tests"
"$test_dir/onboarding-connectors-tests" Shared/Localizable.xcstrings
swiftc -parse-as-library ShareSupport/ShareSendGate.swift tests/ShareSendGateTests.swift -o "$test_dir/share-send-gate-tests"
"$test_dir/share-send-gate-tests"
# The [Image #N] references a message makes to its attachments (#8043).
swiftc -parse-as-library nuphos-ios/Services/Chat/MarkdownFence.swift nuphos-ios/Services/Chat/AttachmentRefs.swift tests/AttachmentRefsTests.swift -o "$test_dir/attachment-refs-tests"
"$test_dir/attachment-refs-tests"
# A chat message's tables, which leave the bubble.
swiftc -parse-as-library nuphos-ios/Services/Chat/MarkdownFence.swift nuphos-ios/Services/Chat/MarkdownTables.swift tests/MarkdownTablesTests.swift -o "$test_dir/markdown-tables-tests"
"$test_dir/markdown-tables-tests"
# Read aloud's speakable text and its language (#6007).
swiftc nuphos-ios/Services/ReadAloudText.swift tests/ReadAloudTextTests.swift -o "$test_dir/read-aloud-text-tests"
"$test_dir/read-aloud-text-tests"
# Its slow system calls, off the main thread and in order.
swiftc -parse-as-library nuphos-ios/Services/ReadAloudWork.swift tests/ReadAloudWorkTests.swift -o "$test_dir/read-aloud-work-tests"
"$test_dir/read-aloud-work-tests"
swiftc tests/StringCatalogTests.swift -o "$test_dir/string-catalog-tests"
"$test_dir/string-catalog-tests" Shared/Localizable.xcstrings
"$test_dir/string-catalog-tests" WatchDevelopment/Watch/Localizable.xcstrings
"$test_dir/string-catalog-tests" nuphos-ios/InfoPlist.xcstrings
# A chat's real read builds against UIKit: as Mac Catalyst, it runs here without a simulator.
macos_sdk=$(xcrun --sdk macosx --show-sdk-path)
source tests/chat-sources.sh
bash WatchDevelopment/check.sh --inbox-only
# A Bot the share sheet suggests, and a chat the share extension posts to (#5732).
for chat_test in BotShareSuggestionTests CancelledLoadTests ChannelOpenTests ChannelPosterTests ChannelPushTests ChannelWakeTests ExpiredFilesTests HeldFilesTests LocalFilesTests QueueHoldTests SentCopiesTests StaleLinksTests TeamChangesTests TeamInvitationTests UploadProgressTests; do
  swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
    -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
    "${chat_sources[@]}" "tests/$chat_test.swift" -o "$test_dir/$chat_test"
  "$test_dir/$chat_test"
done

swiftc BotAvatars/BotWidgetSnapshot.swift BotAvatars/SingleTilde.swift tests/BotWidgetSnapshotTests.swift -o "$test_dir/bot-widget-snapshot-tests"
"$test_dir/bot-widget-snapshot-tests"
# The widget lists the Bots itself, so a force-quit app cannot leave it stale (#6057).
swiftc BotAvatars/BotWidgetSnapshot.swift BotAvatars/SingleTilde.swift NuphosWidgets/BotWidgetFeed.swift ShareSupport/SharedShareSession.swift tests/BotWidgetFeedTests.swift -o "$test_dir/bot-widget-feed-tests"
"$test_dir/bot-widget-feed-tests"
# Its rows decide a Bot, its chat and a question as AgentConversation does.
swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
  "${chat_sources[@]}" BotAvatars/BotWidgetSnapshot.swift BotAvatars/SingleTilde.swift NuphosWidgets/BotWidgetFeed.swift tests/BotWidgetFeedParityTests.swift -o "$test_dir/bot-widget-feed-parity-tests"
"$test_dir/bot-widget-feed-parity-tests"
# Managing a team: each change's route and body, the 204 answers, and the refusal codes (#6502).
swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
  "${chat_sources[@]}" tests/TeamMembersTests.swift -o "$test_dir/team-members-tests"
"$test_dir/team-members-tests"

# The share sheet suggesting only the listed Bots (#5840), the store and the session it keeps (#3525), a kept chat the list shows changed (#5791), the runtimes it reloads, a chat moved between them (#4214), a run over that the conversation still names (#5248), the archived read Retry repeats (#5470), a model picked during a reply that outlives the app (#5613), the pins a cold start shows before the favorites are read, a pinned Bot whose Task's only question is snoozed (#6646), a queued message taken back that a read in flight must not bring back, a team that removed this account, which the store leaves (#6813), and what a running command prints (#8609), with what they name. Analytics and AuthSession are stand-ins in the tests.
for store_test in BotShareListingTests GroupChatBotRowTests ChannelListCatchUpTests ChatReopenTests CancelledChatLoadTests RuntimeReloadTests RuntimeMoveTests EndedRunTests RuntimePollTests ArchivedRetryTests PendingModelTests LaunchPinsTests PinStateSnoozeTests QueueTakeBackTests RemovedTeamTests LiveToolOutputTests; do
swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
  "${chat_sources[@]}" \
  BotAvatars/BotWidgetSnapshot.swift BotAvatars/SingleTilde.swift \
  nuphos-ios/Services/AgentStore.swift \
  nuphos-ios/Services/Chat/ChatSession.swift \
  nuphos-ios/Services/Chat/UIStreamReducer.swift \
  nuphos-ios/Services/Chat/RuntimeTranscript.swift \
  nuphos-ios/Services/Chat/ResumeFallback.swift \
  nuphos-ios/Services/Chat/StreamBacklog.swift \
  nuphos-ios/Services/Chat/LiveToolOutput.swift \
  nuphos-ios/Services/Chat/DockDestination.swift \
  nuphos-ios/Services/Chat/BrowserTabs.swift \
  nuphos-ios/Services/Chat/AnsweredQuestion.swift \
  nuphos-ios/Services/Desktop/*.swift \
  nuphos-ios/Services/Terminal/TerminalSession.swift \
  nuphos-ios/Views/Chat/ChatRow.swift \
  nuphos-ios/Views/Chat/ShareSessionSheet.swift \
  nuphos-ios/Views/Components/AvatarView.swift \
  nuphos-ios/Views/Home/HomePage.swift \
  nuphos-ios/Views/Home/NewBox.swift \
  "tests/$store_test.swift" -o "$test_dir/$store_test"
"$test_dir/$store_test"
done
