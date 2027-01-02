# Android release artifacts

Android ships like the other apps. The version lives in
`apps/android/package.json` and is bumped in the release PR. Once that PR lands
on `main`, the **Android auto release** workflow tags the commit `android-vX.Y.Z`
and dispatches the **Android release artifacts** workflow from `main` with that
tag. Nobody tags or dispatches by hand, though both steps can still be done by
hand (see [Automatic tag and dispatch](#automatic-tag-and-dispatch)).
Android release artifacts verifies the tag's commit with `release-provenance.yml`, builds and signs an
Android App Bundle (AAB) from it, then uploads it with its R8 mapping file and
releases it to the Play **production** track at full rollout. It touches no
testing track and changes no other platform's version. Once Play accepts the
bundle, it publishes a GitHub Release for the tag, not marked as latest. The
signed AAB also stays downloadable as an artifact.

The release carries `Nuphos-Android-X.Y.Z-CODE.apk` for devices that cannot use
Google Play. It is the universal APK Play generates from the bundle and signs
with the app signing key, so it has the same signature as a Play install and
each can update the other. If the download fails, the workflow warns and
publishes the release without it; download the signed universal APK from Play
Console's App bundle explorer and attach it with `gh release upload`.

## Automatic tag and dispatch

`android-auto-release.yml` runs on every push to `main` (it can also be
dispatched by hand, and then defaults to a dry run). Its logic is in
`scripts/android-auto-release.sh`, with tests in
`scripts/android-auto-release.test.mjs`. It acts only when all of these hold:

- `apps/android/package.json` holds a version `X.Y.Z` (Y and Z below 100) whose
  tag `android-vX.Y.Z` does not exist yet. A push that leaves the version on an
  existing tag does nothing, so reruns and later pushes are safe.
- The commit that last changed the file really changed the version and is titled
  `chore(release): ... android X.Y.Z ...`, with the same `X.Y.Z` as the file. A
  version bump without such a title is ignored with a notice; a title that
  disagrees with the file fails the run, and the tag is then made by hand.
- A commit from that bump onward passes the same checks as
  `release-provenance.yml`: on `main`, signed by GitHub, and the head of a
  successful `merge_group` run. The bump's own commit comes first. When the merge
  queue merged it behind a later group it can lack its own run, so the next
  commits are tried in order. If none qualifies yet the run only warns, and the
  next push to `main` tries again.

It then creates the tag with `GITHUB_TOKEN` and dispatches
`android-release.yml` on `main` with `-f tag=android-vX.Y.Z`. A tag push would
not start a workflow when made with `GITHUB_TOKEN`, and
`release-provenance.yml` forbids one anyway, so the dispatch is explicit. If the
tag was created but the dispatch failed, the run fails and its message gives
the command to dispatch by hand. Rerunning that job does not dispatch again: it
finds the tag and exits successfully, so recover with the manual command. Failed
runs also post to the release failure alert. The `android-release` Environment is untouched: the signing job still
waits on it, so every protection described below still applies.

To try it without changing anything, run **Actions → Android auto release → Run
workflow** on `main` and keep **dry_run** on. It reports which commit it would
tag, or why it would not.

## Administrator setup

Before production signing, a repository administrator must complete this setup
in the official `nuphos/nuphos` repository:

- Protect `main`. Review release source and its checks before starting a run.
- Create the `android-release` Environment. Require an authorized maintainer's
  approval, prevent self-review, disable administrator bypass, and allow only
  protected `main`. Verify these settings actually apply; a workflow reference
  alone does not enable protection.
- Set these **Environment secrets**: `ANDROID_UPLOAD_KEYSTORE_BASE64`,
  `ANDROID_UPLOAD_STORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, and
  `ANDROID_UPLOAD_KEY_PASSWORD`. Use the upload key, never the debug or App
  signing key. Base64 encoding is not encryption.
- Set the **Environment variable** `ANDROID_UPLOAD_CERT_SHA256` to the approved
  upload certificate's SHA-256 fingerprint (64 hex characters, with optional
  colons). Check it against Play Console's upload certificate if already
  registered. For the first submission, approve and record the intended public
  upload certificate before registering it with Play.
- Keep an encrypted recovery copy of the upload key in the team's credential
  store, with two authorized custodians. GitHub Secrets are not the backup.

### Play upload (keyless)

The signing job authenticates to Google Play with Workload Identity Federation;
no JSON key exists. GCP project `nuphos` holds service account
`play-publisher@nuphos.iam.gserviceaccount.com` (no GCP roles) and provider
`github/nuphos-android-release`, which only accepts tokens whose repository ID,
owner ID, ref and environment are `nuphos/nuphos`, `nuphos`, `refs/heads/main`
and `android-release`. The Google Play Android Developer API is enabled there.

In Play Console the service account is invited under **Users and permissions**
with access to `ai.nuphos.android` limited to releasing to production. To
rotate, remove that user and the provider; there is no secret to revoke.

## Firebase and optimization

Release builds enable R8 and resource shrinking and fail when
`app/google-services.json` is absent. Debug and fixture builds may omit Firebase.
Set the repository Actions variable `ANDROID_GOOGLE_SERVICES_JSON` to the complete
reviewed Firebase Android client configuration for project `nuphos-android` and
package `ai.nuphos.android` before running the release workflow. This is Firebase
client configuration, not a service-account credential or signing secret. Never
put private keys or server credentials in this variable. The workflow checks the
project and package without logging the configuration.

The unsigned evidence artifact also includes `mapping.txt` and
`MAPPING_SHA256SUMS.txt`. Retain these from the **same run and attempt** as the
signed AAB and record their hashes with the source commit before Play upload.
An R8 switch or successful bundle validation is not device acceptance: test the
minified Play-installed build, including authentication, streaming, attachments
and background notification delivery/navigation.

## Build and download

1. Merge reviewed Android changes to official `main` after the required checks
   pass. Forks, PR refs, tags and other branches cannot run these jobs.
2. Bump `version` in `apps/android/package.json` in the release PR. After it
   merges, the tag `android-vX.Y.Z` and the dispatch happen automatically (see
   above). To do it by hand instead, push the tag on the merge commit (or the
   first later commit with its own successful merge queue run), then run
   **Actions → Android release artifacts → Run workflow** on `main` with that
   tag. The tag must match the file. The version code is derived from the
   version as `X * 10000 + Y * 100 + Z` (1.17.0 is 11700), so Y and Z stay below
   100 and every release has a higher code than the last; it is above every code
   Play received before this scheme (the last was 31).
3. The build job runs Python and JVM tests, release lint and `bundleRelease`.
   Pinned bundletool validates the bundle and checks its actual package
   `ai.nuphos.android`, requested versions, minSdk 29 and targetSdk 36. The
   unsigned evidence artifact is available even if signing has not started.
4. Review the exact source commit and build result before approving the
   `android-release` Environment job. Signing uses only the immutable unsigned
   artifact ID from the same successful run. It performs no source checkout.
5. Download `android-signed-<run_id>-<attempt>` from that run within 14 days.
   It contains `Nuphos-Android-<version_name>-<version_code>.aab`,
   `SHA256SUMS.txt` and `metadata.json`. The metadata records the source commit,
   run and attempt, actual package/versions/SDK values, unsigned and signed
   SHA-256 checksums, and upload-certificate fingerprint.
6. Confirm the checksum (`sha256sum --check SHA256SUMS.txt` on Linux, or
   `shasum -a 256 --check SHA256SUMS.txt` on macOS). Inspect the JAR signature
   with JDK `jarsigner -verify -verbose -certs <bundle.aab>` and compare the
   certificate with the approved upload certificate. The workflow also reads
   every payload entry using JDK verification and rejects unsigned entries,
   duplicate entries, altered payloads and unexpected signers. A generic
   `jar verified` message alone does not prove all entries were signed.
7. After signing, the same job uploads the AAB and `mapping.txt` to the Play
   production track as release `<version_name> (<version_code>)` with status
   `completed` (full rollout) and commits the edit. Play may still hold the
   release for review; halting or staged rollout stays manual in Play Console.

## Failure and retry

Missing configuration, invalid versions, failed tests/lint, bundle discrepancies,
wrong passwords and mismatched certificates stop the workflow. Signing failures
remove temporary key material and produce no signed artifact; no debug-signing
fallback exists. Secret command output is not printed. Check the four secret
names, keystore alias and approved public fingerprint in the protected
Environment; never paste key contents or passwords into a workflow log or issue.

Retry the **entire workflow** for a fresh build/sign pair. A signing-only rerun
fails the run-attempt provenance check. If Play has already received the version
code, the upload step fails; bump the version and release under a new tag. After an upload-key reset,
update CI only when the replacement certificate is approved and registered.

## Local verification

Gradle preserves the existing local version defaults. Override them explicitly:

```sh
./gradlew --no-daemon -PnuphosVersionCode=2 -PnuphosVersionName=1.0.1 \
  :app:testDebugUnitTest :app:lintRelease :app:bundleRelease
python3 -m unittest discover -s scripts -p 'test_*.py'
```

Signing tests generate disposable test keys in temporary directories. They run
on Java 21 and test the exact signing script from the workflow, including failure
and cleanup paths. They do not use production secrets or prove GitHub's
Environment approval settings. An unsigned local AAB is not a Play upload
candidate.

References: [Android signing](https://developer.android.com/studio/publish/app-signing),
[bundletool](https://developer.android.com/tools/bundletool),
[JDK jarsigner](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jarsigner.html),
[GitHub Environment protection](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).
