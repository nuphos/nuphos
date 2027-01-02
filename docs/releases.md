# Releases

Desktop, Backend and iOS have independent versions in their `apps/*/package.json`
files. Release workflows publish software for download, self-hosting or
TestFlight; they do not deploy the hosted service.

## Release a component

1. Merge a version-only PR after the required CI checks pass. Use a Patch for
   fixes and other changes, or a Minor when adding features. Major versions need
   an explicit maintainer decision and an `X.0.0` baseline.
2. Tag that reviewed commit on `main`: `vX.Y.Z` for Desktop, `backend-vX.Y.Z`
   for Backend, `cli-vX.Y.Z` for the CLI or `ios-vX.Y.Z` for iOS. The version
   must exactly match the component's package version. Pushing the tag does not
   start anything.
3. Dispatch the release from `main` with the tag as input, for example
   `gh workflow run release-backend.yml --ref main -f tag=backend-vX.Y.Z`. Its
   first job checks that the tagged commit is one the merge queue put on `main`
   (reachable from `main`, signed by GitHub, and the head of a successful
   `merge_group` run); every later job builds that commit. A tag on any other
   commit fails before anything builds.

Releases are dispatched from `main` rather than triggered by tag pushes because
a tag push runs the workflow file of the tagged commit, which could leave out the
check. A dispatch from any other branch runs that branch's file, so each release
Environment must allow deployments from the `main` branch only. To retry,
re-run the failed jobs of the run (`gh run rerun <run-id> --failed`) or dispatch
again with the same tag. Forks skip publication. Do not move an existing release
tag; publish a new version when the source changes. Maintainers must restrict creation and deletion of
`v*`, `cli-v*`, `backend-v*` and `ios-v*` tags with repository rulesets.

## Desktop

`release-desktop.yml` builds macOS (arm64 and x64), Windows (x64 and arm64),
and Linux AppImages (x64 and arm64), including the pinned local runtime.
macOS builds must be signed and notarized. Windows and Linux builds are unsigned.
Artifacts and update manifests use the S3 publish destination already defined in
`apps/desktop/package.json`. The two macOS archs build in parallel, and
`latest-mac.yml`, which lists both, is published only after every platform build
succeeds. A GitHub Release links to the downloads only after
all platform builds succeed. A failed platform can leave other platforms already
published; retry the same tag to finish it.

Before the first release, a repository administrator must configure the
`desktop-release` GitHub Environment:

- Allow deployments from the `main` branch only and disable administrator
  bypass. CLI builds reuse this environment for Developer ID signing.
- Store `MAC_CERTS` (base64 Developer ID certificate), `MAC_CERTS_PASSWORD`,
  `APPLE_API_KEY_BASE64` (base64 App Store Connect `.p8` key), `APPLE_API_KEY_ID`,
  `APPLE_API_ISSUER`, and `APPLE_TEAM_ID` as Environment secrets.
- Store `AWS_RELEASE_ROLE_ARN` as an Environment secret. Configure the role to
  trust GitHub Actions OIDC only for this repository and `desktop-release`, with
  audience `sts.amazonaws.com`. Match the repository's actual subject format,
  including immutable owner and repository IDs when enabled. Scope permissions
  to uploading release objects and reading the macOS update manifest in the
  configured distribution prefix. The workflow obtains short-lived credentials;
  do not configure long-lived AWS keys or production deployment credentials.

Do not store secret values in the workflow, documentation, repository variables,
or repository-level secrets. The notarization key is written to a private
runner-temporary file and removed after packaging. External pull requests never
run this release workflow. The macOS update manifest carries Darwin 21 as its
minimum system version, matching macOS 12 in the package configuration.

## Self-hosted Backend image

`release-backend.yml` publishes the existing `apps/backend/Dockerfile` for
`linux/amd64` and `linux/arm64` as:

```text
ghcr.io/nuphos/backend:vX.Y.Z
```

The workflow uses the repository's built-in `GITHUB_TOKEN` with `packages: write`;
no cloud credentials are needed. After the image is published successfully, a
GitHub Release records the image reference and digest with automatically generated
release notes. Backend releases do not replace the Desktop latest release. The Dockerfile copies only application source,
locked production dependencies and scripts, not deployment configuration.

Configure the `backend-release` Environment with deployments from the `main`
branch only and no administrator bypass.
The image signature names `release-backend.yml@refs/heads/main` and carries the
release commit as its `commit` annotation; verify both before deploying.
GitHub packages are private by default on first publication: an administrator
must set this package's visibility to **public** and verify an anonymous pull
before advertising it for self-hosting. There is no floating `latest` tag; pin a
version (or the published digest) in your deployment.

Building this image does not modify the Compose development stack or any hosted
production deployment. Production deployment configuration and credentials are
managed independently.

## iOS

`release-ios.yml` archives the app with the version in `apps/ios/package.json`,
uploads it to TestFlight, and adds it to the **External Beta** group, which
submits it for Beta App Review. The build number is the run's UTC minute
(`YYYYMMDDHHMM`), so it keeps increasing past builds uploaded before this
workflow existed. If the build is not processed after 30 minutes, the run fails
and prints Apple's state for the upload. Once the build is processed, run the
workflow again with `build` set to its number and the same `review` and
`internal` settings.

To try a build on real devices before external testers get it, dispatch with
`internal=true` and `review=false`. The build goes to the internal
**Runtime Internal** group only, with no Beta App Review, no App Store
submission and no GitHub Release. To send that same build out later, dispatch
again with `build` set to its number and `internal` off.

To see where the newest builds stand, run `ios-testflight-status.yml` from
`main`. It is read-only and lists each build's processing and Beta App Review
state in the run summary, and the newest uploads with the errors Apple gave.

Once the build is processed, the workflow also submits the version for App
Store review, released automatically after approval, and publishes an
`iOS vX.Y.Z` GitHub Release. Both use `apps/ios/whats-new.txt` as the release
notes, so update it in the version-only PR. The new App Store version copies the
remaining metadata from the live version.

Configure the `ios-release` Environment with deployments from the `main` branch
only and no administrator bypass. Store these as Environment secrets:

- `APPLE_API_KEY_BASE64` (base64 App Store Connect `.p8` key), `APPLE_API_KEY_ID`
  and `APPLE_API_ISSUER`.
- `APPLE_DIST_CERT_P12_BASE64` and `APPLE_DIST_CERT_PASSWORD`, the Apple
  Distribution identity, created once and reused so builds never request new
  certificates.
- `APPLE_APPSTORE_PROFILE_BASE64`, the App Store provisioning profile for
  `ai.nuphos.ios`. Its name must match `PROVISIONING_PROFILE_SPECIFIER` in the
  project and `ExportOptions.plist`. Enable App Groups with `group.ai.nuphos.ios`
  on that App ID before generating the profile; the app's entitlements declare
  it. If it lacks Push Notifications, the build ships without push
  and the run warns.
- `APPLE_WIDGETS_APPSTORE_PROFILE_BASE64`, the App Store provisioning profile
  for the widget extension (the Live Activity and the Home Screen and Lock
  Screen widgets), `ai.nuphos.ios.widgets`, named the same way. The widgets
  read the app's data from the `group.ai.nuphos.ios` App Group, so enable App
  Groups with that group on the `ai.nuphos.ios.widgets` App ID before
  generating the profile. Unlike push, the run does not work around a profile
  without it: the archive fails.
- `APPLE_NOTIFICATIONS_APPSTORE_PROFILE_BASE64`, the App Store provisioning
  profile for the notification service extension,
  `ai.nuphos.ios.notifications`, named the same way. Enable App Groups with
  `group.ai.nuphos.ios` on that App ID before generating the profile; the
  extension's entitlements declare it. The workflow installs this profile
  without checking that the secret is set.
- `APPLE_SHARE_APPSTORE_PROFILE_BASE64`, the App Store provisioning profile for
  the Share Extension, `ai.nuphos.ios.share`, named the same way. Enable App
  Groups with `group.ai.nuphos.ios` on that App ID before generating the
  profile; the extension's entitlements declare it. The workflow installs this
  profile only when the secret is set, so a build from before the Share
  Extension existed still releases without it.
