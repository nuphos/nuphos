#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
# Suites that build against the app alone run in the nuphos-iosTests target (xcodebuild test).
bash tests/analytics.sh
bash tests/social-login.sh
bash tests/auth-session.sh

swiftc nuphos-ios/Models/Connector.swift nuphos-ios/Services/Chat/JSONValue.swift nuphos-ios/Models/OnboardingConnectors.swift tests/OnboardingConnectorsTests.swift -o "$test_dir/onboarding-connectors-tests"
"$test_dir/onboarding-connectors-tests" Shared/Localizable.xcstrings
swiftc -parse-as-library ShareSupport/ShareSendGate.swift tests/ShareSendGateTests.swift -o "$test_dir/share-send-gate-tests"
"$test_dir/share-send-gate-tests"
# The role words, row for row and word for word Desktop's (#6839).
swiftc nuphos-ios/Models/TeamRoleCapabilities.swift tests/TeamRoleCapabilitiesTests.swift -o "$test_dir/team-role-capabilities-tests"
"$test_dir/team-role-capabilities-tests" ../desktop/src Shared/Localizable.xcstrings
swiftc tests/StringCatalogTests.swift -o "$test_dir/string-catalog-tests"
"$test_dir/string-catalog-tests" Shared/Localizable.xcstrings
"$test_dir/string-catalog-tests" WatchDevelopment/Watch/Localizable.xcstrings
"$test_dir/string-catalog-tests" nuphos-ios/InfoPlist.xcstrings
# A chat's real read builds against UIKit: as Mac Catalyst, it runs here without a simulator.
macos_sdk=$(xcrun --sdk macosx --show-sdk-path)
chat_sources=(
  BotAvatars/BotAvatars.swift \
  nuphos-ios/Services/Chat/ThreadReference.swift \
  nuphos-ios/Services/ImageAttachment.swift \
  nuphos-ios/Services/PastedFile.swift \
  nuphos-ios/Services/Chat/JSONValue.swift \
  nuphos-ios/Services/Chat/RuntimeObservation.swift \
  nuphos-ios/Services/Chat/ConversationUnread.swift \
  nuphos-ios/Services/Chat/ChatModels.swift \
  nuphos-ios/Services/Chat/MessageReactions.swift \
  nuphos-ios/Services/NuphosAPIBase.swift \
  nuphos-ios/Services/Chat/ToolRuns.swift \
  Shared/SessionLink.swift \
  nuphos-ios/Models/Channel.swift \
  nuphos-ios/Models/EntityRef.swift \
  nuphos-ios/Views/Home/ChatTime.swift \
  nuphos-ios/Services/Chat/TransferDownloads.swift \
  nuphos-ios/Services/Chat/MarkdownImages.swift \
  nuphos-ios/Services/Chat/Visualize.swift \
  nuphos-ios/Models/AgentConversation.swift \
  nuphos-ios/Services/ConversationNesting.swift \
  nuphos-ios/Services/Chat/BotQuestions.swift \
  nuphos-ios/Models/CredentialCatalog.swift \
  nuphos-ios/Models/Connector.swift \
  nuphos-ios/Models/OnboardingConnectors.swift \
  nuphos-ios/Models/AgentRuntime.swift \
  nuphos-ios/Models/SelectorBox.swift \
  nuphos-ios/Models/NuphosUser.swift \
  nuphos-ios/Models/Team.swift \
  nuphos-ios/Services/SignInSessions.swift \
  nuphos-ios/Services/NuphosAPI.swift \
  nuphos-ios/Services/WorkspaceAPI.swift \
  nuphos-ios/Services/Chat/OpenQuestions.swift \
  nuphos-ios/Services/BotFaces.swift \
  nuphos-ios/Services/Chat/AgentChatAPI.swift \
  nuphos-ios/Models/SessionAccess.swift \
  nuphos-ios/Services/LaunchCache.swift \
  nuphos-ios/Views/Home/ComposerAttachment.swift \
  nuphos-ios/Views/Chat/VideoFrame.swift \
  nuphos-ios/Services/Chat/TransferFiles.swift \
  nuphos-ios/Services/AccountAPI.swift \
  nuphos-ios/Models/TeamMember.swift \
  nuphos-ios/Models/TeamRoster.swift \
  nuphos-ios/Services/NuphosAPI+Members.swift \
  nuphos-ios/Services/StepUp.swift \
  nuphos-ios/Views/Home/LucideIcon.swift \
  Shared/Theme.swift \
  nuphos-ios/Services/Passkeys.swift \
  nuphos-ios/Services/Chat/SSEClient.swift \
  ShareSupport/SubmissionAdmission.swift \
  ShareSupport/SharedShareSession.swift \
  nuphos-ios/Services/BotShareSuggestions.swift \
  nuphos-ios/Services/Chat/ChannelSession.swift)
# A Bot the share sheet suggests, and a chat the share extension posts to (#5732).
for chat_test in BotShareSuggestionTests CancelledLoadTests ChannelOpenTests ChannelPosterTests ChannelPushTests ChannelWakeTests ExpiredFilesTests HeldFilesTests QueueHoldTests StaleLinksTests TeamInvitationTests UploadProgressTests; do
  swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
    -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
    "${chat_sources[@]}" "tests/$chat_test.swift" -o "$test_dir/$chat_test"
  "$test_dir/$chat_test"
done

swiftc BotAvatars/BotWidgetSnapshot.swift tests/BotWidgetSnapshotTests.swift -o "$test_dir/bot-widget-snapshot-tests"
"$test_dir/bot-widget-snapshot-tests"
# The widget lists the Bots itself, so a force-quit app cannot leave it stale (#6057).
swiftc BotAvatars/BotWidgetSnapshot.swift NuphosWidgets/BotWidgetFeed.swift ShareSupport/SharedShareSession.swift tests/BotWidgetFeedTests.swift -o "$test_dir/bot-widget-feed-tests"
"$test_dir/bot-widget-feed-tests"
# Its rows decide a Bot, its chat and a question as AgentConversation does.
swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
  "${chat_sources[@]}" BotAvatars/BotWidgetSnapshot.swift NuphosWidgets/BotWidgetFeed.swift tests/BotWidgetFeedParityTests.swift -o "$test_dir/bot-widget-feed-parity-tests"
"$test_dir/bot-widget-feed-parity-tests"
# Managing a team: each change's route and body, the 204 answers, and the refusal codes (#6502).
swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
  "${chat_sources[@]}" tests/TeamMembersTests.swift -o "$test_dir/team-members-tests"
"$test_dir/team-members-tests"

# The share sheet suggesting only the listed Bots (#5840), the store and the session it keeps (#3525), a kept chat the list shows changed (#5791), the runtimes it reloads, a chat moved between them (#4214), a run over that the conversation still names (#5248), the archived read Retry repeats (#5470), a model picked during a reply that outlives the app (#5613), the pins a cold start shows before the favorites are read, a pinned Bot whose Task's only question is snoozed (#6646), a queued message taken back that a read in flight must not bring back, and a team that removed this account, which the store leaves (#6813), with what they name. Analytics and AuthSession are stand-ins in the tests.
for store_test in BotShareListingTests ChannelListCatchUpTests ChatReopenTests RuntimeReloadTests RuntimeMoveTests EndedRunTests RuntimePollTests ArchivedRetryTests PendingModelTests LaunchPinsTests PinStateSnoozeTests QueueTakeBackTests RemovedTeamTests; do
swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
  "${chat_sources[@]}" \
  BotAvatars/BotWidgetSnapshot.swift \
  nuphos-ios/Services/AgentStore.swift \
  nuphos-ios/Services/Chat/ChatSession.swift \
  nuphos-ios/Services/Chat/UIStreamReducer.swift \
  nuphos-ios/Services/Chat/RuntimeTranscript.swift \
  nuphos-ios/Services/Chat/ResumeFallback.swift \
  nuphos-ios/Services/Chat/StreamBacklog.swift \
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
