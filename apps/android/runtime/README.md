# Android runtime executables

The programs the phone runtime runs (Codex, Node.js, npm, git, curl, BusyBox, ripgrep, jq,
openab), packaged into the APK's native library directory when the app is built with
`-PnuphosRuntimeExecutables=true`.
The flag is off by default and works only for debug builds: it also turns the phone runtime on in
that build, and a release build with it fails. Release builds never run the phone runtime. No binary is
committed here.

| File | What it is |
|---|---|
| `executables.json` | Every packaged file with its sha256. The app build refuses any other bytes. |
| `upstream.env` | Pinned sources: tarball URLs, sha256s, the NDK and the container images (by digest). |
| `scripts/build-all.sh` | Builds every `"local"` entry of `executables.json` into `.build/out`. |
| `scripts/container/` | The build steps, run in containers so no host path ends up in a binary. |
| `scripts/check_upstream.py` | Lists pins that upstream has moved past. |
| `NOTICE` | Components, licences and where the corresponding source is. |

## Try on-demand delivery in a debug build

To test Play Feature Delivery on an arm64 device, prepare the pinned executables
below and the [phone bundle](phone/README.md#the-bundle). From `apps/android`,
run the following command with `NUPHOS_RUNTIME_LOCAL_DIR` and
`NUPHOS_PHONE_BUNDLE` set to those inputs.

```sh
./gradlew :app:bundleDebug -PnuphosRuntimeExecutables=true -PnuphosRuntimeOnDemand=true
```

The base app keeps the JavaScript bundle. The `phoneruntime` module carries
the verified native executables. Install through a Play test channel to exercise
real delivery. Normal builds keep their existing packaging and release builds
keep the phone runtime off.

In **Computers & runtimes**, choose **Use this phone**. The same section
shows download progress, installation and startup. A download with an unknown
size shows only the bytes received. On a metered connection you can decline
before starting. **Retry** checks for an installed module or a running download
first. Google Play decides whether it can reuse partial data. **Online**
appears only after the runtime connects.

`PhoneDownloadFixtureDeviceTest` exercises these controls with simulated
Play events and a test runtime. It needs no server or signed-in account.
Pass the instrumentation argument `-e capturePhoneDownload true` to save
the component screenshots in the test app's cache.

## Build locally

Needs Docker able to run `linux/arm64` and `linux/amd64` containers, `curl` and `python3`.

```sh
bash scripts/build-all.sh            # or a subset: busybox ripgrep jq npm ndk node
NUPHOS_RUNTIME_LOCAL_DIR=$PWD/.build/out/arm64-v8a ../gradlew -p .. :app:assembleDebug -PnuphosRuntimeExecutables=true
```

Builds are reproducible: the same pins give the same bytes, which is what the sha256s in
`executables.json` record. The one input not pinned is the distro packages the container scripts
install with `apk` and `apt-get`; if one of them changes, the build output stops matching
`executables.json` and the build fails rather than shipping different bytes. CI (`.github/workflows/android-runtime.yml`) rebuilds whenever a pin or a
script changes and checks the result against `executables.json`. Its outputs stay in the Actions
cache and a 7-day artifact.

## Update a component

1. Change the pin in `upstream.env` (version, URL and sha256 of the release tarball).
2. Rebuild that part and put the new sha256 from `.build/out/SHA256SUMS` into `executables.json`.
3. Update `NOTICE` if the version or licence changed.

`scripts/check_upstream.py` lists the pins upstream has moved past, including the NDK (major
releases), the Rust version of the container images and openab's toolchain. Container digests are
refreshed by hand: change the tag and digest together.

## Git and TLS

Git is GPL-2.0-only, so git and git-remote-http do not link OpenSSL. `scripts/container/ndk.sh`
builds Git with `NO_OPENSSL`, and builds a second static libcurl for git-remote-http whose TLS
backend is Mbed TLS (Apache-2.0 OR GPL-2.0-or-later), without libssh2. The `curl` executable keeps
its own libcurl with OpenSSL. Before stripping, `scripts/check_no_openssl.sh` reads the symbol
tables of git and git-remote-http and fails the build if they contain OpenSSL symbols or Mbed TLS's
Apache-2.0-only `drivers/everest` code, or if git-remote-http lacks Mbed TLS. It is also run on the
OpenSSL `curl`, where it must fail, so the check is known to detect OpenSSL.

Mbed TLS reads no default CA location. The runtime sets `GIT_SSL_CAINFO` to the Android system CA
bundle (`phone/phone-lib.ts`); without it, git's certificate verification fails.

## Node.js

`scripts/container/node.sh` builds Node.js from the official source tarball with the NDK, using the
environment Node's `android-configure` sets up, with zlib and OpenSSL from the pins above linked in
statically. Node's own `android-patches/trap-handler.h.patch` no longer applies to Node 24, so
`scripts/container/node-trap-handler.py` makes the equivalent change. node links the NDK's
`libc++_shared.so` dynamically; it is packaged as `libc++_shared_so.so`, which the runtime maps back
to `libc++_shared.so`.

The Node.js build takes 2 to 2.7 hours on the four cores of a standard CI runner (measured uncached),
the rest minutes. CI therefore builds it in a
job of its own whose cache key covers only what node depends on (its scripts and the NDK, zlib,
OpenSSL and Node pins), so changing another component does not rebuild it.

## Before the flag is turned on for a distributed build

One thing is open and must be settled before an APK built with `-PnuphosRuntimeExecutables=true`
is distributed:

- **Licence texts in the APK.** `build-all.sh` collects each component's licence under `licenses/`,
  but the app build packages only the `.so` files, so the APK carries none of the notices or the
  source offer the licences require. They need to be packaged, or shown in the app, first.
