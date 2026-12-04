#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
swiftc BotAvatars/BotAvatars.swift nuphos-ios/Services/BotFaces.swift tests/BotAvatarTests.swift nuphos-ios/Services/Chat/ThreadReference.swift nuphos-ios/Services/ImageAttachment.swift tests/ImageAttachmentTests.swift nuphos-ios/Services/PastedFile.swift tests/PastedFileTests.swift nuphos-ios/Services/Chat/JSONValue.swift nuphos-ios/Services/Chat/RuntimeObservation.swift nuphos-ios/Services/Chat/ConversationUnread.swift nuphos-ios/Services/Chat/ChatModels.swift nuphos-ios/Services/NuphosAPIBase.swift nuphos-ios/Services/Chat/RuntimeTranscript.swift nuphos-ios/Services/Chat/UIStreamReducer.swift nuphos-ios/Services/Chat/ToolRuns.swift nuphos-ios/Services/Chat/ReasoningText.swift Shared/SessionLink.swift nuphos-ios/Services/Chat/AppLink.swift nuphos-ios/Views/Chat/PlanLink.swift tests/AppLinkTests.swift nuphos-ios/Services/Chat/StreamBacklog.swift nuphos-ios/Services/Chat/SSEClient.swift nuphos-ios/Services/Chat/StreamingMarkdown.swift nuphos-ios/Services/Chat/MessagePreview.swift nuphos-ios/Views/Chat/ChatRow.swift nuphos-ios/Models/Channel.swift nuphos-ios/Views/Home/ChatTime.swift tests/ChannelPostTests.swift nuphos-ios/Services/Chat/TransferDownloads.swift nuphos-ios/Services/Chat/TransferFiles.swift tests/TransferFilesTests.swift nuphos-ios/Views/Home/ComposerAction.swift nuphos-ios/Views/Home/ComposerReturn.swift tests/ComposerReturnTests.swift nuphos-ios/Views/Home/SessionMention.swift nuphos-ios/Models/AgentConversation.swift nuphos-ios/Services/ConversationNesting.swift nuphos-ios/Services/Chat/BotQuestions.swift nuphos-ios/Services/Chat/AnsweredQuestion.swift tests/BotQuestionsTests.swift nuphos-ios/Models/CredentialCatalog.swift nuphos-ios/Models/AgentRuntime.swift nuphos-ios/Models/SelectorBox.swift nuphos-ios/Models/NewRuntime.swift tests/NewRuntimeTests.swift nuphos-ios/Models/NuphosUser.swift nuphos-ios/Models/Team.swift nuphos-ios/Services/LaunchCache.swift tests/LaunchCacheTests.swift nuphos-ios/Services/Chat/ComposerDrafts.swift tests/ChatRowTests.swift tests/ComposerDraftsTests.swift tests/CredentialScopeTests.swift tests/ComposerActionTests.swift tests/SessionLinkTests.swift tests/SessionMentionTests.swift tests/SidebarFavoritesTests.swift tests/ConversationNestingTests.swift tests/TaskFollowsBotTests.swift tests/ResourceStripTests.swift tests/StreamBacklogTests.swift tests/SSEClientTests.swift tests/StreamingMarkdownTests.swift tests/MessagePreviewTests.swift nuphos-ios/Services/Chat/MarkdownImages.swift tests/MarkdownImagesTests.swift nuphos-ios/Services/Chat/BareURL.swift tests/BareURLTests.swift tests/LocalAgentTests.swift nuphos-ios/Services/SignInSessions.swift tests/SignInSessionsTests.swift Shared/TurnActivityAttributes.swift tests/LiveActivityCardTests.swift tests/RuntimeObservationTests.swift nuphos-ios/Services/Chat/ResumeFallback.swift tests/ResumeFallbackTests.swift nuphos-ios/Services/Chat/DockDestination.swift tests/DockDestinationTests.swift -o "$test_dir/runtime-tests"
desktop=nuphos-ios/Services/Desktop
swiftc "$desktop/ZlibStream.swift" "$desktop/RFBFramebuffer.swift" "$desktop/RFBClient.swift" "$desktop/RFBKeysym.swift" "$desktop/H264Stream.swift" tests/DesktopTests.swift -o "$test_dir/desktop-tests"
"$test_dir/desktop-tests"
"$test_dir/runtime-tests"
bash tests/analytics.sh
bash tests/social-login.sh
bash tests/auth-session.sh

swiftc ShareSupport/SharedShareSession.swift tests/ShareSessionLeaseTests.swift -o "$test_dir/share-lease-tests"
"$test_dir/share-lease-tests"
swiftc -D DEBUG -parse-as-library nuphos-ios/Services/NuphosAPIBase.swift nuphos-ios/Services/PreviewIsolation.swift nuphos-ios/Services/PreviewTransport.swift nuphos-ios/Services/Chat/SSEClient.swift tests/PreviewIsolationTests.swift -o "$test_dir/preview-isolation-tests"
"$test_dir/preview-isolation-tests"
swiftc nuphos-ios/Views/Home/HomeColumns.swift tests/HomeColumnsTests.swift -o "$test_dir/home-columns-tests"
"$test_dir/home-columns-tests"
swiftc nuphos-ios/Views/Home/HistoryTime.swift tests/HistoryTimeTests.swift -o "$test_dir/history-time-tests"
"$test_dir/history-time-tests"
swiftc nuphos-ios/Views/Home/NewBox.swift tests/NewBoxTests.swift -o "$test_dir/new-box-tests"
"$test_dir/new-box-tests"
swiftc nuphos-ios/Services/PushTarget.swift tests/PushTargetTests.swift -o "$test_dir/push-target-tests"
"$test_dir/push-target-tests"
swiftc nuphos-ios/Models/Connector.swift nuphos-ios/Services/Chat/JSONValue.swift tests/ConnectorCategoryTests.swift -o "$test_dir/connector-category-tests"
swiftc nuphos-ios/Models/Connector.swift nuphos-ios/Services/Chat/JSONValue.swift nuphos-ios/Models/OnboardingConnectors.swift tests/OnboardingConnectorsTests.swift -o "$test_dir/onboarding-connectors-tests"
"$test_dir/onboarding-connectors-tests" Shared/Localizable.xcstrings
"$test_dir/connector-category-tests"
swiftc BotAvatars/BotAvatars.swift nuphos-ios/Models/SelectorBox.swift nuphos-ios/Models/AgentRuntime.swift nuphos-ios/Views/Home/FreeComputerClaim.swift tests/FreeComputerClaimTests.swift -o "$test_dir/free-computer-claim-tests"
swiftc nuphos-ios/Models/Team.swift nuphos-ios/Views/Home/MobileOnboardingGate.swift tests/MobileOnboardingGateTests.swift -o "$test_dir/mobile-onboarding-gate-tests"
"$test_dir/mobile-onboarding-gate-tests"
"$test_dir/free-computer-claim-tests"
swiftc tests/StringCatalogTests.swift -o "$test_dir/string-catalog-tests"
"$test_dir/string-catalog-tests" Shared/Localizable.xcstrings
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
  nuphos-ios/Services/NuphosAPIBase.swift \
  nuphos-ios/Services/Chat/ToolRuns.swift \
  Shared/SessionLink.swift \
  nuphos-ios/Models/Channel.swift \
  nuphos-ios/Views/Home/ChatTime.swift \
  nuphos-ios/Services/Chat/TransferDownloads.swift \
  nuphos-ios/Services/Chat/MarkdownImages.swift \
  nuphos-ios/Models/AgentConversation.swift \
  nuphos-ios/Services/ConversationNesting.swift \
  nuphos-ios/Services/Chat/BotQuestions.swift \
  nuphos-ios/Models/CredentialCatalog.swift \
  nuphos-ios/Models/AgentRuntime.swift \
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
for chat_test in BotShareSuggestionTests CancelledLoadTests ChannelOpenTests ChannelPushTests ChannelWakeTests ExpiredFilesTests HeldFilesTests QueueHoldTests StaleLinksTests UploadProgressTests; do
  swiftc -target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
    -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor \
    "${chat_sources[@]}" "tests/$chat_test.swift" -o "$test_dir/$chat_test"
  "$test_dir/$chat_test"
done

swiftc BotAvatars/BotWidgetSnapshot.swift tests/BotWidgetSnapshotTests.swift -o "$test_dir/bot-widget-snapshot-tests"
"$test_dir/bot-widget-snapshot-tests"
swiftc BotAvatars/BotAvatars.swift tests/HostedBotAvatarTests.swift -o "$test_dir/hosted-bot-avatar-tests"
"$test_dir/hosted-bot-avatar-tests"

# The store and the session it keeps (#3525), a kept chat the list shows changed (#5791), the runtimes it reloads, a chat moved between them (#4214), a run over that the conversation still names (#5248), the archived read Retry repeats (#5470), and a model picked during a reply that outlives the app (#5613), with what they name. Analytics and AuthSession are stand-ins in the tests.
for store_test in ChannelListCatchUpTests ChatReopenTests RuntimeReloadTests RuntimeMoveTests EndedRunTests RuntimePollTests ArchivedRetryTests PendingModelTests; do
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
  nuphos-ios/Models/SelectorBox.swift \
  nuphos-ios/Views/Chat/ChatRow.swift \
  nuphos-ios/Views/Chat/ShareSessionSheet.swift \
  nuphos-ios/Views/Components/AvatarView.swift \
  nuphos-ios/Views/Home/HomePage.swift \
  nuphos-ios/Views/Home/NewBox.swift \
  "tests/$store_test.swift" -o "$test_dir/$store_test"
"$test_dir/$store_test"
done
