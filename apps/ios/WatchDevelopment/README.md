# Apple Watch companion

The regular `nuphos-ios` scheme builds and embeds the watch app for iPhone. No second iPhone app or separate watch sign-in is required. The companion requires watchOS 11 or later. It uses the iPhone's current session and needs the paired phone for requests.

## Try it

1. Install a build containing the companion. If automatic installation is off, open the Watch app on the paired iPhone, locate Nuphos under Available Apps and tap Install.
2. In Nuphos on the iPhone, sign in and open Account → Apple Watch. Enable sync for the current team. On the watch, open Nuphos and choose a conversation. The picker stays on the watch.
3. To stop sharing, tap Stop Syncing on iPhone. Switching teams or accounts clears the selection. Sync is in memory. After the iPhone app is terminated, reopen it and enable sync again. The watch does not continuously sync in the background.

## Build and verify

From `apps/ios`, select an iPhone simulator in `SIMULATOR_ID`. Use a paired watch simulator to exercise WatchConnectivity. A build creates the embedded app but does not prove automatic installation on a physical watch.

```sh
xcodebuild -project nuphos-ios.xcodeproj -scheme nuphos-ios -configuration Debug \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -derivedDataPath build/Companion \
  -jobs 2 -parallel-testing-enabled NO -only-testing:nuphos-iosUITests/WatchSettingsUITests test
python3 WatchDevelopment/verify-bundle.py build/Companion/Build/Products/Debug-iphonesimulator/nuphos-ios.app
bash WatchDevelopment/check.sh
bash WatchDevelopment/check-panel.sh
```

The settings test uses the simulator preview transport. The panel test uses XcodeGen to run the picker, choices and draft controls in a 162 × 197 point panel. For side-by-side testing only, `bash WatchDevelopment/generate.sh` still creates a separate Debug project for Nuphos Dev. It has isolated login state, no shared keychain and no push registration.

## Distribution prerequisite

The iOS release job also needs a matching App Store profile named `Nuphos Watch App Store` for `ai.nuphos.ios.watchkitapp`, supplied as `APPLE_WATCH_APPSTORE_PROFILE_BASE64` in the protected `ios-release` environment. Configure it before shipping a watch-enabled build. The workflow checks the embedded bundle before export. An existing build submitted by number does not need a new archive.

## Sync sections and link state

Settings has a Show on watch group with Inbox, Bots and Group chats toggles. At least one stays on. A turned-off section is not loaded and its page is removed from the watch. The settings screen also reports the link state: unsupported, checking, not paired, Nuphos not installed, unreachable and ready. When the app is not installed, the button opens the Watch app install page through `itms-watch://`.

## Server support

Sync uses the signed-in iPhone server, including self-hosted HTTPS installations. No separate server setup is needed on the watch. If the active server differs from the one bound to the session, or the address is insecure, the settings screen keeps sync off. Select the correct HTTPS server and sign in there again. The client refuses redirects and never falls back to a different host. Simulator previews remain pinned to their isolated test origin.

## Interaction

1. Sign in on iPhone. Open Account → Apple Watch and enable syncing. The phone never shows a Bot picker. The choice is held in memory. Changing the iPhone account clears the selection.
2. Turn the Digital Crown or swipe vertically. Each conversation has its own page. Swipe left or right to switch between the Bots and Groups pages. With group chats off there is only the Bots page. Scrolling never opens a chat. The watch remembers the vertical position of each page within this session.
3. Tap a portrait or a group name to open one conversation at a time. Check the destination and draft after using native watchOS text entry. Only the final button submits a message. Members of a group can see text sent with the group button. Leaving a conversation discards the draft.
4. Only Bot direct chats offer eligible single- and multi-select preference questions. Return to the phone for requests for permission, attachments, other question formats and uncertain delivery. Group chats carry text and sender display names only.
5. Stop sharing from the same settings page. A new account, team, login or process requires enabling sync again.

The phone lists owned groups and explicit memberships in the selected team, without opening conversations while paging. Group access has a build-time ceiling in GroupPolicy. The off mode refuses directory calls. Read mode never grants posting. Send mode still requires current membership, an unchanged group name, write access and a confirmed group draft. Archived, externally linked and unidentified groups stay out. A native group can have no creation source so the backend can report its origin as unknown. This is accepted only with a clear link flag, no external binding and the same membership checks. Showing the other page revokes the handles of the page before it, so the watch reloads it when the page settles.

The Inbox page lists pending questions for the selected team. Every kind is answerable on the watch except secrets and connections, which stay unsupported with the reason shown, as do plans that are not ready. Attached files are noted but cannot be opened. A desktop step shows a single button to confirm once it is done. Double Tap runs the primary button of a question. It is wired through `.handGestureShortcut(.primaryAction)` and the simulator cannot trigger it, so it needs checking on hardware.

The picker displays the original transparent artwork. Groups show their picture, using the same rules as Desktop. A member shows the uploaded picture when there is one. The phone fetches the image over HTTPS, shrinks it to 64 px and at most 4500 bytes as JPEG, and sends it through the proxy on request. The watch itself never fetches anything. Bot portraits stay bundled. Turning the Crown or swiping scales and fades the page with the scroll gesture. The dot highlight eases for 160 ms. Reduce Motion omits both effects. Idle pages stay still. The simulator tests use the same picker and bundled artwork, including a single page, two-line names, returning to a later page and a roster longer than seven items.

The phone scopes every request and rechecks the destination and version of a question immediately before a write. Only an opaque handle, rendered content and the minimum display metadata cross WatchConnectivity. A server-side edit can still race the final check and write. If delivery is uncertain, refresh the conversation first. If the message is missing, confirm the unchanged draft again to retry with the same ID. A confirmed receipt is reused only for identical input. There is no automatic retry, background send queue or automated approval. The watch text is currently in Traditional Chinese. Pairing, real dictation, delivery and wrist behavior must be verified separately on a signed development build. The simulator checks do not need a signing identity.
