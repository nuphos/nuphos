# Watch conversation experiment

Development-only companion for [#6914](https://github.com/nuphos/nuphos/issues/6914). Run the scripts from `apps/ios/WatchDevelopment` on a Mac with Xcode and XcodeGen. The generated project has only a Debug configuration and compiles the actual iOS app sources with `NUPHOS_WATCH_DEV`. The regular project does not include the watch target. This is a separate local app, with its own bundle identifiers, no production keychain group or app-group entitlements, no system URL registration and no push registration on sign-in.

```sh
bash generate.sh
bash check.sh
xcodebuild -project NuphosWatchDev.xcodeproj -scheme NuphosDev -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -onlyUsePackageVersionsFromResolvedFile \
  -jobs 2 CODE_SIGNING_ALLOWED=NO build
```

Use a dedicated iPhone simulator in `SIMULATOR_ID` for the two interaction runs. The first uses the native iOS preview transport with a reserved invalid origin. The second runs the same SwiftUI controls in a 162 × 197 point panel. Only these tests include example data.

```sh
xcodebuild -project NuphosWatchDev.xcodeproj -scheme NuphosDev -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -onlyUsePackageVersionsFromResolvedFile \
  -jobs 2 -parallel-testing-enabled NO -only-testing:WatchSettingsUITests test
bash check-panel.sh
```

## Server support

Sync uses the signed-in iPhone server, including self-hosted HTTPS installations. No separate server setup is needed on the watch. If the active server differs from the one bound to the session, or the address is insecure, the settings screen keeps sync off. Select the correct HTTPS server and sign in there again. The client refuses redirects and never falls back to a different host. Simulator previews remain pinned to their isolated test origin.

## Interaction

1. Sign in on iPhone. Open Account → Apple Watch and enable syncing. The phone never shows a Bot picker. The choice is held in memory. The standalone prototype and the shipping app keep their own sessions.
2. Turn the Digital Crown or swipe vertically. Each conversation has its own page. Tap the double-arrow page at the end to switch between Bots and group chats. Scrolling never opens a chat. The watch remembers the two page positions within this session.
3. Tap a portrait or a group name to open one conversation at a time. Check the destination and draft after using native watchOS text entry. Only the final button submits a message. Members of a group can see text sent with the group button. Leaving a conversation discards the draft.
4. Only Bot direct chats offer eligible single- and multi-select preference questions. Return to the phone for requests for permission, attachments, other question formats and uncertain delivery. Group chats carry text and sender display names only.
5. Stop sharing from the same settings page. A new account, team, login or process requires enabling sync again.

The phone lists owned groups and explicit memberships in the selected team, without opening conversations while paging. Group access has a build-time ceiling in GroupPolicy. The off mode refuses directory calls. Read mode never grants posting. Send mode still requires current membership, an unchanged group name, write access and a confirmed group draft. Archived, externally linked and unidentified groups stay out. A native group can have no creation source so the backend can report its origin as unknown. This is accepted only with a clear link flag, no external binding and the same membership checks. A section switch revokes all previous handles.

The picker displays the original transparent artwork. The phone omits avatar tints and custom image URLs. Turning the Crown or swiping scales and fades the page with the scroll gesture. The dot highlight eases for 160 ms. Reduce Motion omits both effects. Idle pages stay still. The simulator tests use the same picker and bundled artwork, including a single page, two-line names, returning to a later page and a roster longer than seven items.

The phone scopes every request and rechecks the destination and version of a question immediately before a write. Only an opaque handle, rendered content and the minimum display metadata cross WatchConnectivity. A server-side edit can still race the final check and write. If delivery is uncertain, refresh the conversation first. If the message is missing, confirm the unchanged draft again to retry with the same ID. A confirmed receipt is reused only for identical input. There is no automatic retry, background send queue or automated approval. The watch text is currently in Traditional Chinese. Pairing, real dictation, delivery and wrist behavior must be verified separately on a signed development build. The project does not request signing credentials, create provisioning profiles or enroll devices.
