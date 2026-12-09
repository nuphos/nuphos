# Android runtime executables

The programs the phone runtime runs (Codex, Node.js, git, curl, BusyBox, ripgrep, openab), packaged
into the APK's native library directory when the app is built with `-PnuphosRuntimeExecutables=true`.
The flag is off by default. No binary is committed here.

| File | What it is |
|---|---|
| `executables.json` | Every packaged file with its sha256. The app build refuses any other bytes. |
| `upstream.env` | Pinned sources: tarball URLs, sha256s, the NDK and the container images. |
| `scripts/build-all.sh` | Builds every `"local"` entry of `executables.json` into `.build/out`. |
| `scripts/container/` | The build steps, run in containers so no host path ends up in a binary. |
| `scripts/check_upstream.py` | Lists pins that upstream has moved past. |
| `NOTICE` | Components, licences and where the corresponding source is. |

## Build locally

Needs Docker able to run `linux/arm64` and `linux/amd64` containers, `curl` and `python3`.

```sh
bash scripts/build-all.sh            # or a subset: busybox ripgrep ndk node
NUPHOS_RUNTIME_LOCAL_DIR=$PWD/.build/out/arm64-v8a ../gradlew -p .. :app:assembleDebug -PnuphosRuntimeExecutables=true
```

Builds are reproducible: the same pins give the same bytes, which is what the sha256s in
`executables.json` record. CI (`.github/workflows/android-runtime.yml`) rebuilds whenever a pin or a
script changes and checks the result against `executables.json`. Its outputs stay in the Actions
cache and a 7-day artifact.

## Update a component

1. Change the pin in `upstream.env` (version, URL and sha256 of the release tarball).
2. Rebuild that part and put the new sha256 from `.build/out/SHA256SUMS` into `executables.json`.
3. Update `NOTICE` if the version or licence changed.

## Node.js

`scripts/container/node.sh` builds Node.js from the official source tarball with the NDK, using the
environment Node's `android-configure` sets up, with zlib and OpenSSL from the pins above linked in
statically. Node's own `android-patches/trap-handler.h.patch` no longer applies to Node 24, so
`scripts/container/node-trap-handler.py` makes the equivalent change. node links the NDK's
`libc++_shared.so` dynamically; it is packaged as `libc++_shared_so.so`, which the runtime maps back
to `libc++_shared.so`.

The Node.js build takes about 1.5 hours on four cores, the rest minutes. CI therefore builds it in a
job of its own whose cache key covers only what node depends on (its scripts and the NDK, zlib,
OpenSSL and Node pins), so changing another component does not rebuild it.
