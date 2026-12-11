# Phone runtime

The Android app can run Codex on the phone itself, so the phone shows up in Nuphos as a computer. `phone.ts` is the process the app starts for that. It:

- reuses the desktop runtime's tunnel client and openab config (`apps/desktop/electron/main/local-runtime`), so the backend sees the same tunnel protocol as from a desktop;
- runs Codex behind openab, with loopback proxies that give the musl Codex binary Android's DNS and CA bundle;
- links the bundled tools (node, rg, git, curl and busybox) into a PATH directory and writes an `AGENTS.md` that describes the phone to the agent;
- talks to the app over stdin and stdout (one JSON object per line). When it cannot reach Nuphos to register, it reports `{"unreachable":true}` before it stops, so the app retries instead of treating the phone as unable to run it.

`phone-lib.ts` holds the parts that do not need Android, and `test/` covers them.

```sh
bun install
bun run build   # dist/phone.cjs, which the app ships in its runtime bundle
bun run test
```

## The bundle

`bundle.mjs` assembles `bundle.zip`, which the app unpacks on the phone:

- `phone.cjs`, built from `phone.ts`;
- `rt/`, the Codex part of the desktop Local runtime for `linux-arm64` (`apps/desktop/local-runtime/prepare.mjs`, without openab, which the app ships as an executable): `adapters/codex`, its sign-in wrapper `codex-login.mjs` and a `manifest.json` that lists only Codex, with the small patches in `bundle-patches.mjs`. The other adapters, their sign-in wrappers and the desktop's jobs stay out;
- `tools/`, the licences and sources of the executables (`../executables.json`), BusyBox's applet list, and under `licenses/npm/` the licence of every npm package in the Codex adapter.

```sh
bun run bundle -- --executables-out ../.build/out --out dist/bundle.zip
```

`--executables-out` is the output of `../scripts/build-all.sh` (or the `android-runtime-*` artifacts of the Android runtime workflow, which runs this script and keeps the zip as a short-lived artifact). Every entry in the zip is mode 0644: the JavaScript runs through the bundled `node` and the executables ship as native libraries, so nothing in it needs the executable bit. Each patch fails the build when the code it patches has moved, so a desktop change cannot silently drop one.

To package it, build the app with `-PnuphosRuntimeExecutables=true` and `NUPHOS_PHONE_BUNDLE` set to the zip; it lands in the APK's assets as `phone/bundle.zip`. The app unpacks it and starts `phone.cjs` with the bundled `node` (`PhoneRuntimeBundle` in `apps/android/app/src/main/java/ai/nuphos/android/phone`), only in a debug build made with that flag.

## Where this code comes from

The phone runtime was first developed outside this repository, and only part of that source survived. This directory recreates it:

- Most of `phone.ts` (proxies, the code-mode host, process cleanup, the tunnel) is the surviving source.
- The crash log is **re-derived**: it was rewritten as TypeScript from the shipped `phone.cjs` bundle, which has no source map.

Built from this code against the desktop sources that bundle used, the result matches it module by module. The only differences are comments, import names, and these intentional ones:

- The Codex gateway uses the bundle's `rt/` directory as its root, like the desktop's gateways, so the runtime's sign-in sheet finds `codex-login.mjs`.
- The app's own Codex sign-in commands (`login`, `key`, `cancel` and `logout`) are removed. Codex is signed in through the runtime's sign-in sheet, the same one a desktop uses.
- Codex's sign-in state is checked again when `auth.json` appears or disappears, so a sign-in from the sign-in sheet shows up without a restart.
- The other agent CLIs (a gateway for each one, the glibc and musl loaders, their status and an open CONNECT proxy for them) and the extra tools (jq, ssh, openssl) are left out, because no build ships those programs yet. They come back with the change that ships them.
- The runtime reports `unreachable` when registration fails, takes the client header from the start message, and caps the crash log.
- The no-op `error` listeners that keep a lost network from ending the runtime are added where `phone.ts` opens each WebSocket, not inside the shared tunnel client.
