# Nuphos iOS

SwiftUI client for api.nuphos.ai. Open `nuphos-ios.xcodeproj` in Xcode 26.2 or later.

The build also needs Go, at the version in `../android/rtcview/go.mod`: the app's first build phase binds the
desktop's WebRTC viewer there into `Rtcview.framework` with gomobile (`scripts/bind-rtcview.sh`), as the
Android app does. An older Go downloads that version on the first build (Go's toolchain switching), so that
build needs the network. Without the framework (visionOS) the desktop stays on its WebSocket.

## Apple Watch

The iPhone target embeds the [watchOS companion](WatchDevelopment/README.md). On iPhone, open Account → Apple Watch to enable sync. Choose the conversation on the paired watch.

## CarPlay voice conversations

The iPhone app uses Apple's [voice-based conversational category](https://developer.apple.com/documentation/carplay/voice-based-conversation) on iOS 26.4 and later. A communication profile for Siri messaging does not grant microphone access for this feature. Request the voice capability for the existing iOS App ID and issue a new provisioning profile before enabling it. No separate iOS app, call service or server flag is needed.

The iOS release job runs `python3 scripts/configure-carplay.py <decoded-profile.plist>` in a fresh checkout before archiving. It adds the voice entitlement, CarPlay scene and background audio only to the phone app when that profile includes the grant. With an older profile, the original phone settings stay intact. For development use a disposable checkout and the decoded matching development profile. For a voice-enabled archive pass `NUPHOS_GENERATE_SCENE_MANIFEST=NO` to xcodebuild to retain the custom scene. Keep provisioning files outside the repository. Check `python3 tests/carplay-profile.py` without signing material.

Keep the current distribution profile in the release secret until a matching development build passes the checks below. After Apple approves the voice category, first capture Bots, Recent Calls, empty states, a live call and a notice in both appearances in CarPlay Simulator. Exercise starting a call from a row, ending it, disconnecting and switching teams or signing out mid-call. Then check two-way audio and echo in a parked car. Only after those checks pass, replace the release profile. The next release built with the new profile will enable CarPlay without a separate feature flag.

Before distribution, verify the signed app entitlements and embedded profile, the Watch companion and regular launch without CarPlay. With the car parked, use a test team with voice minutes. Launch from the car first, grant microphone access from the phone, and explicitly select a Bot. Verify two-way speech through lock, switching apps and navigation. Check mute, hang-up, unplugging, and loss of team access. Confirm the phone does not resume capture after disconnection. Reconnect and check recents without redialing. Voice calls consume minutes and may trigger Bot actions.

## Run on a simulator

```sh
xcodebuild -project nuphos-ios.xcodeproj -scheme nuphos-ios -configuration Debug \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
```

## UI tests in CI

The UI tests (`nuphos-iosUITests`) take about three hours serially, so they do not run on every pull request.
`.github/workflows/ios-ui.yml` runs all of them every night on `main`, and on any branch you dispatch it on.
An approved pull request that changes iOS navigation, lists, the toolbar or the UI tests runs only the smoke
suites and the suites whose files it adds or changes, listed in `scripts/ios-ui-pr-tests.mjs`.
A failed test fails the job, and a failed nightly run opens or updates an issue listing the failed tests.
When a change affects iOS screens or the UI tests themselves, run it on the pull request's branch and link the run:

```bash
gh workflow run ios-ui.yml --ref <branch>
```

## Before and after evidence for a UI test

To show that a new UI test fails without a fix and passes with it, check out both
commits side by side as `before` and `after`, copy the new test file into `before`, and run:

```sh
bash after/apps/ios/tests/ui-evidence.sh before after BotsAndTasksListUITests/testBotsKeepWhatWasOpenedByHand \
  -destination "id=$udid" -only-testing:nuphos-iosUITests/BotsAndTasksListUITests
```

It reads each side's result bundle, not the exit code, writes a per-test table to the
job summary and fails unless every test passes after the change and, before it, the new
test fails while at least one other test passes. That other test is the control that
rules out a build or launch failure, so run an existing test alongside the new one.
Skipped tests are shown in the table and allowed. Link that table and the uploaded `ui-evidence/*.xcresult` as
evidence, never only a run's status, and never hide a test command's exit code with `|| true`.

## Transcript regression checks

After installing a Debug simulator build, run:

```sh
bash tests/scroll-simulator.sh booted
```

CI runs it too, after the iOS UI tests (`.github/workflows/ios-ui.yml`).

This opens an offline fixture with long Markdown answers and tests initial
positioning, a new send, streaming growth, unchanged snapshots, and returning
to the latest message. Initial positioning and sending are sampled each display
frame; the test fails on drift rather than checking only the final offset.
It also checks a locally updated asynchronous card: its measured height must
match the allocated cell height, and the following message must sit below it.
Step expansion is sampled for title drift, and new sends must install their
short presentation-only arrival animation without changing the scroll geometry.
Finally, on iPhone, it rotates to landscape and back; on every frame no row may be
animating, since an animated rotation draws rows over each other. iPadOS refuses an
app's request to rotate, so the iPad run skips these two cases.
Relaunch without `-scroll-regression` to return to the signed-in app.

The iOS transcript uses ChatLayout 2.5.2 and self-sizing UIKit cells hosting
SwiftUI rows. The controller owns reading position, applies changed rows only,
and treats `lastSubmittedRowID` as explicit local-send intent. Server updates
preserve the visible row; sends return to the end, above the composer. Dragging takes over from automatic following. Markdown must be populated
before a fresh cell is measured. The existing SwiftUI transcript remains the
fallback on other platforms.

## Translations

The app follows the system language, using the eight languages Desktop ships (`zh-Hant`, `zh-Hans`, `ja`, `ko`, `th`, `id`, `es`, `fr`) with English as the fallback. Write user-facing text as a `Text`/`Button` literal, `LocalizedStringKey` or `String(localized:)`; a plain `String` is never translated.

After adding or changing a string, build the app and sync the catalog, then fill what Desktop already translates:

```sh
xcodebuild -project nuphos-ios.xcodeproj -scheme nuphos-ios -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
bash tests/sync-strings.sh build
node ../../scripts/fill-mobile-locales.mjs ios
```

The Apple Watch app has its own catalog, `WatchDevelopment/Watch/Localizable.xcstrings`, and follows the watch's system language. `tests/sync-strings.sh` syncs both from the same build. Watch text that depends on a wire id (a problem, a hint, an input error) lives in `WatchDevelopment/Watch/Texts.swift`; the few strings the phone builds for the watch (plan summary, attachment and desktop notes) use the phone catalog and follow the phone's language.

Commit both catalogs with the change: CI fails when a catalog does not match the code, and `tests/run.sh` fails when a string is missing any of the languages. Mark text that must stay as written, such as a format or an example value, as not translatable in the catalog.

If you cannot write all eight languages, run the fill script for what Desktop already has, add the rest in English for now, and ask for translations in the pull request; a follow-up commit on the same branch fills them before it merges.

`Shared/Localizable.xcstrings` is shared by the app, the share extension and the widgets, since all three include the `Shared` folder. Legal and consent text, such as the AI consent, account deletion and privacy prompt explanations, is translated only into languages a native speaker has confirmed (#3031), currently zh-Hant and zh-Hans; the other languages show English. Mark it with `comment: "Legal text"` in code (or in the `InfoPlist.xcstrings` entry); `tests/run.sh` fails unless such a string is translated in exactly the languages in its `reviewedLegal` set. To add a reviewed language, translate every legal string and add the language to `reviewedLegal`.

## Run on a device

```sh
xcodebuild -project nuphos-ios.xcodeproj -scheme nuphos-ios -configuration Debug \
  -destination 'generic/platform=iOS' -allowProvisioningUpdates build
xcrun devicectl device install app --device <udid> <DerivedData>/Build/Products/Debug-iphoneos/nuphos-ios.app
xcrun devicectl device process launch --device <udid> ai.nuphos.ios
```

## TestFlight

`.github/workflows/release-ios.yml` archives, signs with the team's App Store
Connect API key (cloud-managed distribution certificate) and uploads to
TestFlight. Dispatch it from `main` with an `ios-vX.Y.Z` tag that matches
`apps/ios/package.json` (see `docs/releases.md`). The build number is the workflow run number;
`MARKETING_VERSION` in the
project only matters for local builds.

Locally, with an API key at `~/.private_keys/AuthKey_<id>.p8`:

```sh
xcodebuild -project nuphos-ios.xcodeproj -scheme nuphos-ios -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/nuphos.xcarchive \
  -allowProvisioningUpdates -authenticationKeyPath ~/.private_keys/AuthKey_<id>.p8 \
  -authenticationKeyID <id> -authenticationKeyIssuerID <issuer> \
  CURRENT_PROJECT_VERSION=<build> archive
xcodebuild -exportArchive -archivePath build/nuphos.xcarchive -exportOptionsPlist ExportOptions.plist \
  -exportPath build/export -allowProvisioningUpdates -authenticationKeyPath ~/.private_keys/AuthKey_<id>.p8 \
  -authenticationKeyID <id> -authenticationKeyIssuerID <issuer>
```

## Product analytics

Release builds using the default Nuphos Cloud endpoint send curated events to
PostHog project 439957, using the same backend user ID as Desktop. Debug builds
(including preview fixtures), signed-out sessions and self-hosted endpoints do
not capture events. PostHog Swift is pinned to 3.89.1. Automatic screen/tap
capture, lifecycle events, feature flag preloading, surveys and replay are disabled;
only explicitly named screens and properties are sent. No prompts, message
text, attachment names/content, access tokens or backend URLs are recorded.

- `app_active`: a verified signed-in user enters the foreground, or their
  session finishes restoring while already in the foreground.
- `$screen`: top-level page or chat screen changes, including a fresh screen
  when returning from the background. Repeated rendering is deduplicated.
- `login` / `logout`: fresh sign-in completion / sign-out (restore is not login).
- `team_switched`, `agent_message_sent`, `agent_message_queued`,
  `agent_chat_started`, `agent_plan_approved`, `agent_plan_rejected`.
- `onboarding_step_viewed`, `onboarding_step_completed`, `onboarding_step_skipped`,
  `onboarding_step_failed`: the steps between sign-in and the first Bot. `step` is
  `ai_consent`, `bots`, `computer`, `tools`, `notifications`, `claim`, `connect_ai`
  or `create_bot`.
  A view counts once per run of the consent page or the tour. Skipping covers Not
  now, Skip, Later, the person's own computer, continuing while the computer
  still starts (`claim`), and leaving after the first Bot failed (`create_bot`).
  Failures add `reason`: `no_computer`, `network`, `unauthorized`
  (401, a fresh sign-in or code is needed, or any 403 on a `NuphosAPI` read),
  `rejected` (any other 4xx), `server_error` (5xx), `invalid_response` or `other`.
- `onboarding_completed`: the first Bot is created.

All events carry `platform` (`ios` on iPhone/iPad) and `client=nuphos-ios`;
the SDK supplies app version/build and OS properties. Team-specific events
carry explicit `team_id`. A send event means dispatch intent, not a completed
agent response. A steering send is recorded only after the server accepts it.

Onboarding events never carry Bot names, faces, picked tools, workspace names or
error text. `ai_consent` is also shown to an existing account when the notice
changes or after it withdraws permission, so start a new-account funnel at `bots`.
Reopening an unfinished claim is a new run that starts at `claim`.
A step can be skipped or fail more than once, so count persons, not events.

For iOS DAU, count unique persons per day for `$screen`, filtered to
`platform=ios`. The existing PostHog DAU insight is
https://us.posthog.com/project/439957/insights/BkJ3h8vU — its unfiltered series
also includes website pageviews and must not be presented as app-only DAU.
For foreground-active users, use `app_active`; compare with screen/action
activity when defining an engagement metric. Existing Desktop events do not
all carry `platform`, so they need their own screen/URL filter until aligned.

`bash tests/run.sh` covers identity switches, foreground deduplication, screen
re-entry, team attribution and Debug/self-hosted isolation without sending any
production events. The simulator build validates the real SDK integration.
After release, verify real `$screen` events with `platform=ios`, user identity,
team ID and the released app version in PostHog before relying on iOS DAU.

Navigation regression: track root screens from `pageContent.onAppear`, not
`NavigationStack.onAppear` (the stack stays mounted while a chat is pushed).
With the offline `tests/fixtures/push-responses.json` simulator fixture, open
chat A, pop to Agent, then open chat B. The actual screen callback sequence
must be `agent → chat → agent → chat`. Returning to the list and foregrounding
must retain the list name.
Wrapper tests cover foreground emission and same-team chat re-entry for both
root names; those tests do not replace checking SwiftUI navigation callbacks.
The Agent callback sequence was checked on iOS 26.3 using temporary local
logging before the Debug telemetry gate, without sending production events.
