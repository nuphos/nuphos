# Sidebar gesture bridge (macOS)

`sidebar-gestures.mm` observes this app's scroll-wheel phases and provides a midpoint haptic. It uses Node-API rather than Electron/V8 headers.

## Build and packaging

Install Desktop dependencies with `pnpm install --frozen-lockfile`. The `node-api-headers` dev dependency supplies the headers, with its version and integrity pinned in `pnpm-lock.yaml`. The build script resolves that installed package directly; it does not download headers or read a shared temporary cache.

The `native-modules` Vite `buildStart` plugin invokes `scripts/build-native.ts` on macOS, using Xcode's `clang++` through `/usr/bin/xcrun`. It targets macOS 12.0, matching `build.mac.minimumSystemVersion` in `package.json`, and produces one universal arm64/x86_64 binary at `build/native/sidebar-gestures.node`.

- CI: the **Desktop (Nuphos macOS package)** job compiles it during **Build renderer and main bundles**, in the merge queue and on a PR that changes it or a packaging input, before `electron-builder` packages both architectures on that PR. The Linux **Desktop (typecheck, tests, build)** job skips it.
- Releases: the macOS jobs in `release-desktop.yml` compile it during **Build application**, before signing and notarization.
- `package.json` copies `build/native/*.node` into the application's `Resources/native` directory using `extraResources`. Build outputs remain ignored by Git. Concurrent builds compile in unique directories under `build/native` and atomically replace the final binary, so a dev watcher and a manual build do not share a linker output.

The script skips compilation on Linux and Windows. At runtime the main-process loader skips non-macOS hosts; if the binary cannot load on macOS, it logs a warning and the sidebar retains wheel/touch paging with the gesture quiet-timeout fallback, without native release events or haptics.

# Passkey bridge (macOS)

`passkeys.mm` runs the in-app browser's WebAuthn requests through `ASAuthorization`, so pages can use passkeys kept in Apple Passwords. It is built and packaged like the gesture bridge above.

It reports itself as supported only on macOS 14.4 or later **and** when the running app holds Apple's managed `com.apple.developer.web-browser.public-key-credential` entitlement. Without it the browser behaves as before and shows the "waiting for a passkey" notice.

Enabling the entitlement needs all of the following in one change: the entitlement in `build/entitlements.mac.plist` (never in `entitlements.mac.inherit.plist`, which signs the helper binaries), `com.apple.application-identifier` beside it, and a Developer ID provisioning profile that grants both (`build.mac.provisioningProfile`). Without a matching profile macOS refuses to launch the app.
