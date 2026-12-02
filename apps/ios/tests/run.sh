#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT

# Every test binary is built first, a few compiles at a time, and then run in a fixed order, so the
# output reads the same however the compiles interleave. CI runs this beside xcodebuild, hence half the cores.
max_jobs=$(( $(sysctl -n hw.ncpu) / 2 ))
[ "$max_jobs" -ge 2 ] || max_jobs=2
pids=()
# compile <binary> <swiftc arguments...>
compile() {
  local out=$1
  shift
  while [ "$(jobs -rp | wc -l)" -ge "$max_jobs" ]; do sleep 0.2; done
  swiftc "$@" -o "$test_dir/$out" &
  pids+=("$!")
}
# The script's own bash may be macOS's 3.2, which has no `wait -n`: each compile is waited on by its pid.
wait_compiles() {
  for pid in "${pids[@]}"; do wait "$pid"; done
  pids=()
}

compile runtime-tests BotAvatars/BotAvatars.swift nuphos-ios/Services/BotFaces.swift tests/BotAvatarTests.swift nuphos-ios/Services/Chat/ThreadReference.swift nuphos-ios/Services/ImageAttachment.swift tests/ImageAttachmentTests.swift nuphos-ios/Services/PastedFile.swift tests/PastedFileTests.swift nuphos-ios/Services/Chat/JSONValue.swift nuphos-ios/Services/Chat/RuntimeObservation.swift nuphos-ios/Services/Chat/ConversationUnread.swift nuphos-ios/Services/Chat/ChatModels.swift nuphos-ios/Services/NuphosAPIBase.swift nuphos-ios/Services/Chat/RuntimeTranscript.swift nuphos-ios/Services/Chat/UIStreamReducer.swift nuphos-ios/Services/Chat/ToolRuns.swift nuphos-ios/Services/Chat/ReasoningText.swift Shared/SessionLink.swift nuphos-ios/Services/Chat/AppLink.swift nuphos-ios/Views/Chat/PlanLink.swift tests/AppLinkTests.swift nuphos-ios/Services/Chat/StreamBacklog.swift nuphos-ios/Services/Chat/SSEClient.swift nuphos-ios/Services/Chat/StreamingMarkdown.swift nuphos-ios/Services/Chat/MessagePreview.swift nuphos-ios/Views/Chat/ChatRow.swift nuphos-ios/Models/Channel.swift nuphos-ios/Views/Home/ChatTime.swift tests/ChannelPostTests.swift nuphos-ios/Services/Chat/TransferDownloads.swift nuphos-ios/Services/Chat/TransferFiles.swift tests/TransferFilesTests.swift nuphos-ios/Views/Home/ComposerAction.swift nuphos-ios/Views/Home/ComposerReturn.swift tests/ComposerReturnTests.swift nuphos-ios/Views/Home/SessionMention.swift nuphos-ios/Models/AgentConversation.swift nuphos-ios/Services/ConversationNesting.swift nuphos-ios/Services/Chat/BotQuestions.swift nuphos-ios/Services/Chat/AnsweredQuestion.swift tests/BotQuestionsTests.swift nuphos-ios/Models/CredentialCatalog.swift nuphos-ios/Models/AgentRuntime.swift nuphos-ios/Models/SelectorBox.swift nuphos-ios/Models/NewRuntime.swift tests/NewRuntimeTests.swift nuphos-ios/Models/NuphosUser.swift nuphos-ios/Models/Team.swift nuphos-ios/Services/LaunchCache.swift tests/LaunchCacheTests.swift nuphos-ios/Services/Chat/ComposerDrafts.swift tests/ChatRowTests.swift tests/ComposerDraftsTests.swift tests/CredentialScopeTests.swift tests/ComposerActionTests.swift tests/SessionLinkTests.swift tests/SessionMentionTests.swift tests/SidebarFavoritesTests.swift tests/ConversationNestingTests.swift tests/TaskFollowsBotTests.swift tests/ResourceStripTests.swift tests/StreamBacklogTests.swift tests/SSEClientTests.swift tests/StreamingMarkdownTests.swift tests/MessagePreviewTests.swift nuphos-ios/Services/Chat/MarkdownImages.swift tests/MarkdownImagesTests.swift nuphos-ios/Services/Chat/BareURL.swift tests/BareURLTests.swift tests/LocalAgentTests.swift nuphos-ios/Services/SignInSessions.swift tests/SignInSessionsTests.swift Shared/TurnActivityAttributes.swift tests/LiveActivityCardTests.swift tests/RuntimeObservationTests.swift nuphos-ios/Services/Chat/ResumeFallback.swift tests/ResumeFallbackTests.swift nuphos-ios/Services/Chat/DockDestination.swift tests/DockDestinationTests.swift
desktop=nuphos-ios/Services/Desktop
compile desktop-tests "$desktop/ZlibStream.swift" "$desktop/RFBFramebuffer.swift" "$desktop/RFBClient.swift" "$desktop/RFBKeysym.swift" "$desktop/H264Stream.swift" tests/DesktopTests.swift
compile share-lease-tests nuphos-ios/Services/Chat/JSONValue.swift ShareSupport/SharedShareSession.swift tests/ShareSessionLeaseTests.swift
compile preview-isolation-tests -D DEBUG -parse-as-library nuphos-ios/Services/NuphosAPIBase.swift nuphos-ios/Services/PreviewIsolation.swift nuphos-ios/Services/PreviewTransport.swift nuphos-ios/Services/Chat/SSEClient.swift tests/PreviewIsolationTests.swift
compile share-follow-tests NuphosShare/ShareFollowState.swift tests/ShareFollowStateTests.swift
compile home-columns-tests nuphos-ios/Views/Home/HomeColumns.swift tests/HomeColumnsTests.swift
compile history-time-tests nuphos-ios/Views/Home/HistoryTime.swift tests/HistoryTimeTests.swift
compile new-box-tests nuphos-ios/Views/Home/NewBox.swift tests/NewBoxTests.swift
compile push-target-tests nuphos-ios/Services/PushTarget.swift tests/PushTargetTests.swift
compile connector-category-tests nuphos-ios/Models/Connector.swift nuphos-ios/Services/Chat/JSONValue.swift tests/ConnectorCategoryTests.swift
compile free-computer-claim-tests BotAvatars/BotAvatars.swift nuphos-ios/Models/SelectorBox.swift nuphos-ios/Models/AgentRuntime.swift nuphos-ios/Views/Home/FreeComputerClaim.swift tests/FreeComputerClaimTests.swift
compile mobile-onboarding-gate-tests nuphos-ios/Models/Team.swift nuphos-ios/Views/Home/MobileOnboardingGate.swift tests/MobileOnboardingGateTests.swift
compile string-catalog-tests tests/StringCatalogTests.swift
compile hosted-bot-avatar-tests BotAvatars/BotAvatars.swift tests/HostedBotAvatarTests.swift

# A chat's real read builds against UIKit: as Mac Catalyst, it runs here without a simulator.
macos_sdk=$(xcrun --sdk macosx --show-sdk-path)
catalyst=(-target arm64-apple-ios18.0-macabi -sdk "$macos_sdk" -Fsystem "$macos_sdk/System/iOSSupport/System/Library/Frameworks" \
  -I "$macos_sdk/System/iOSSupport/usr/lib/swift" -L "$macos_sdk/System/iOSSupport/usr/lib/swift" -parse-as-library -default-isolation MainActor)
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
  nuphos-ios/Services/AccountAPI.swift \
  nuphos-ios/Models/TeamMember.swift \
  nuphos-ios/Services/StepUp.swift \
  nuphos-ios/Views/Home/LucideIcon.swift \
  nuphos-ios/Views/Theme.swift \
  nuphos-ios/Services/Passkeys.swift \
  nuphos-ios/Services/Chat/SSEClient.swift \
  nuphos-ios/Services/Chat/ChannelSession.swift)
chat_tests=(CancelledLoadTests ChannelPushTests ChannelWakeTests ExpiredFilesTests HeldFilesTests QueueHoldTests StaleLinksTests UploadProgressTests)
# The store and the session it keeps (#3525), the runtimes it reloads, a chat moved between them (#4214), a run over that the conversation still names (#5248), the archived read Retry repeats (#5470), and a model picked during a reply that outlives the app (#5613), with what they name. Analytics and AuthSession are stand-ins (tests/StoreStandIns.swift).
store_tests=(ChatReopenTests RuntimeReloadTests RuntimeMoveTests EndedRunTests RuntimePollTests ArchivedRetryTests PendingModelTests)
# The sources the chat and store tests share are compiled once, as a module each test imports with
# @testable, rather than once per test.
# compile_module <name> <sources...>
compile_module() {
  local name=$1
  shift
  compile "lib$name.a" "${catalyst[@]}" -enable-testing -emit-library -static -emit-module -module-name "$name" \
    -emit-module-path "$test_dir/$name.swiftmodule" "$@"
}
compile_module ChatUnderTest "${chat_sources[@]}"
compile_module StoreUnderTest "${chat_sources[@]}" \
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
  ShareSupport/SubmissionAdmission.swift \
  ShareSupport/SharedShareSession.swift \
  tests/StoreStandIns.swift
wait_compiles
for chat_test in "${chat_tests[@]}"; do
  compile "$chat_test" "${catalyst[@]}" -I "$test_dir" -L "$test_dir" -lChatUnderTest "tests/$chat_test.swift"
done
for store_test in "${store_tests[@]}"; do
  compile "$store_test" "${catalyst[@]}" -I "$test_dir" -L "$test_dir" -lStoreUnderTest "tests/$store_test.swift"
done
wait_compiles

"$test_dir/desktop-tests"
"$test_dir/runtime-tests"
bash tests/analytics.sh
bash tests/social-login.sh
bash tests/auth-session.sh

"$test_dir/share-lease-tests"
"$test_dir/preview-isolation-tests"
"$test_dir/share-follow-tests"
"$test_dir/home-columns-tests"
"$test_dir/history-time-tests"
"$test_dir/new-box-tests"
"$test_dir/push-target-tests"
"$test_dir/connector-category-tests"
"$test_dir/mobile-onboarding-gate-tests"
"$test_dir/free-computer-claim-tests"
"$test_dir/string-catalog-tests" Shared/Localizable.xcstrings
"$test_dir/string-catalog-tests" nuphos-ios/InfoPlist.xcstrings
for chat_test in "${chat_tests[@]}"; do "$test_dir/$chat_test"; done

"$test_dir/hosted-bot-avatar-tests"

for store_test in "${store_tests[@]}"; do "$test_dir/$store_test"; done
