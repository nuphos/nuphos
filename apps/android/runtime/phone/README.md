# Phone runtime

The Android app can run Codex on the phone itself, so the phone shows up in Nuphos as a computer. `phone.ts` is the process the app starts for that. It:

- reuses the desktop runtime's tunnel client and openab config (`apps/desktop/electron/main/local-runtime`), so the backend sees the same tunnel protocol as from a desktop;
- runs Codex behind openab, with loopback proxies that give the musl Codex binary Android's DNS and CA bundle;
- starts a gateway for each other agent CLI that the build bundles (Claude Code, Grok, Antigravity, OpenCode, DeepSeek Harness, Pi, Cursor, CodeBuddy), through the glibc or musl loader that the build ships;
- links the bundled tools (node, rg, git, curl, ssh and others) into a PATH directory and writes an `AGENTS.md` that describes the phone to the agent;
- talks to the app over stdin and stdout (one JSON object per line).

`phone-lib.ts` holds the parts that do not need Android, and `test/` covers them.

```sh
bun install
bun run build   # dist/phone.cjs, which the app ships in its runtime bundle
bun run test
```

Packaging the bundle into the APK, and the app code that starts it, are not here yet.

## Where this code comes from

The phone runtime was first developed outside this repository, and only part of that source survived. This directory recreates it:

- Most of `phone.ts` (proxies, the code-mode host, process cleanup, the tunnel) is the surviving source.
- The other agent CLIs (`extraCatalog`, `installedExtras`, the gateway for each one and its status), the extra tools, the open proxy for the other CLIs and the crash log are **re-derived**. They were rewritten as TypeScript from the shipped `phone.cjs` bundle, which has no source map.

Built from this code against the desktop sources that bundle used, the result matches it module by module. The only differences are comments, import names, and these intentional ones:

- The Codex gateway uses the bundle's `rt/` directory as its root, like the other gateways, so the runtime's sign-in sheet finds `codex-login.mjs`.
- The app's own Codex sign-in commands (`login`, `key`, `cancel` and `logout`) are removed. Codex is signed in through the runtime's sign-in sheet, the same one a desktop uses.
- Codex's sign-in state is checked again when `auth.json` appears or disappears, so a sign-in from the sign-in sheet shows up without a restart.
- The no-op `error` listeners that keep a lost network from ending the runtime are added where `phone.ts` opens each WebSocket, not inside the shared tunnel client.
