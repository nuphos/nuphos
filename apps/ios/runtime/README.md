# Nuphos iOS runtime

A Nuphos computer runtime that runs inside the iOS app process, so an iPhone can be a
Nuphos computer the way a desktop is (#6335). iOS does not allow spawning processes, so
everything a desktop runtime would start as a child process runs in-process here:

- **Agent**: Codex, linked as a Rust library and driven over the Agent Client Protocol
  (ACP) in memory.
- **Shell**: `dash` on top of `ios_system`, with the command sets (`ls`, `grep`, `sed`,
  `awk`, `tar`, …), `jq`, `curl`, `git` (libgit2's `lg2`) and `rg` (ripgrep) as dynamic frameworks that
  run as functions on a command thread.
  `git push` over HTTPS to github.com uses the GitHub account the person selected for the
  conversation: lg2 asks the runtime (`src/git_credential.rs`), which fetches the token from
  Nuphos and keeps it in memory. No token goes into git config, the remote URL or the shell.
  The conversation is picked by the command's `CODEX_THREAD_ID`, which the shell can set, so
  this is not a boundary between conversations on one device.
  The command table lists only commands that ship: ios_system's network commands (`ssh`,
  `scp`, `nc`, `ping`, …), `bc`/`dc` and `open` are left out, so the shell reports
  them as not found. `scripts/check-commands.sh` fails the packaging step when the table names a command
  whose framework or entry point is not in the bundle.
- **Code mode**: JavaScriptCore instead of V8.
- **Connection**: the same runtime tunnel to Nuphos as the desktop runtime.

The app talks to the runtime through four C functions (`include/nuphosrt.h`): `nr_init`,
`nr_command` (JSON in), `nr_next_event` (JSON out) and `nr_free`.

This directory only builds the runtime. Nothing in the app uses it yet, and the feature
stays off until the app side lands.

## Layout

| Path | What |
| --- | --- |
| `Cargo.toml`, `src/` | The `nuphos-ios-runtime` crate. It builds as a member of the codex workspace. |
| `include/nuphosrt.h` | The C API. |
| `upstream.env` | Every pinned upstream revision, version and checksum. |
| `patches/` | Patch series on top of the pinned upstreams (see below). |
| `scripts/` | Build scripts. Output goes to `.build/` (ignored). |
| `NOTICE` | Third-party licences in the built runtime. |

## Patches

We keep the upstreams pinned and maintain our changes as patches here; they are not
being sent upstream.

| Directory | Applied to | With |
| --- | --- | --- |
| `patches/codex/` | openai/codex at `CODEX_REV` | `git am` |
| `patches/mxc/` | microsoft/mxc at `MXC_REV` | `git am` |
| `patches/dash_iOS/` | holzschu/dash_iOS at `DASH_REV` | `git apply` |
| `patches/ios_system/` | the ios_system source dash_iOS's build unpacks | its build script |
| `patches/curl/` | the curl release tarball | `patch -p1` |
| `patches/ripgrep/` | the ripgrep release tag's source archive | `patch -p1` |
| `patches/lg2/` | holzschu/libgit2 `examples/` at `LG2_REV` | `patch -p1` |
| `patches/ios-stdio.h` | force-included into curl, libgit2 and lg2 | `-include` |

To change a codex patch, edit the checkout under `.build/codex`, commit there, and
regenerate the series with
`git format-patch --zero-commit --no-signature -o patches/codex <CODEX_REV>..HEAD`.

## Building

Needs macOS with Xcode, `cmake`, `jq` and Homebrew's `ncurses`
(`brew install cmake ncurses`). The work directory must not contain spaces; set
`NUPHOS_IOS_RUNTIME_WORK` to put it elsewhere. A clean build needs about 25 GB of disk.

```sh
bash apps/ios/runtime/scripts/build-all.sh                    # device and simulator
bash apps/ios/runtime/scripts/build-all.sh iphonesimulator    # simulator only
bash apps/ios/runtime/scripts/test-macos.sh                   # host tests of the patched crates
```

`scripts/package.sh` (run by `build-all.sh`) writes to `.build/out/`:

- `NuphosRuntime.xcframework`: the staticlib with the header and a module map.
- `bundle-<sdk>/Frameworks/` and `bundle-<sdk>/commandDictionary.plist`: the shell's
  frameworks and command table, to copy into the app bundle.
- `nuphos-runtime.xcconfig`: links the runtime into the app target only.

After editing `src/`, rerun `scripts/build-rust.sh` and `scripts/package.sh`.

`scripts/build-app.sh` builds the app with the runtime linked in, copies the shell into the
app bundle and signs it again. The app's project is not changed, so a normal build stays
without the runtime:

```sh
bash apps/ios/runtime/scripts/build-app.sh simulator
bash apps/ios/runtime/scripts/build-app.sh device DEVELOPMENT_TEAM=<team id>
```
