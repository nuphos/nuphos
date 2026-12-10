// Pure pieces of the phone runtime (phone.ts), kept apart so they can be tested on any machine.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The app's own uid. Node built for Android has no process.getuid, so this falls back to the
 * uid that os.userInfo() reads from the kernel.
 */
export function currentUid(
  proc: { getuid?: () => number } = process,
  userInfo: () => { uid: number } = os.userInfo,
): number {
  return proc.getuid?.() ?? userInfo().uid
}

/**
 * Tools shipped as lib<name>.so in the APK's native library directory, each linked into tools/
 * under its plain name. Android only executes files from that directory.
 */
export const TOOL_LIBRARIES: readonly (readonly [string, string])[] = [
  ['node', 'libnodeexec.so'],
  ['rg', 'librg.so'],
  ['git', 'libgit.so'],
  ['busybox', 'libbusybox.so'],
  ['curl', 'libcurlcli.so'],
  ['git-remote-http', 'libgitremotehttp.so'],
  ['git-remote-https', 'libgitremotehttp.so'],
]

/** git and curl trust Android's CA bundle; git offers only Basic auth to the loopback proxy. */
export function tlsEnv(certFile: string | undefined): Record<string, string> {
  if (!certFile) return { GIT_HTTP_PROXY_AUTHMETHOD: 'basic' }
  return { GIT_SSL_CAINFO: certFile, CURL_CA_BUNDLE: certFile, GIT_HTTP_PROXY_AUTHMETHOD: 'basic' }
}

/**
 * The Codex gateway's bundle. The sign-in wrappers (codex-login.mjs and the others) live in the
 * bundle's rt/ directory, as for the other gateways, so the desktop config finds
 * `<root>/codex-login.mjs` and gives openab a login command.
 */
export function codexBundle<A>(asset: string, bin: string, adapter: A) {
  return {
    root: path.join(asset, 'rt'),
    openab: path.join(bin, 'libopenab.so'),
    adapters: { codex: adapter },
  }
}

/** An agent's adapter in the bundled desktop runtime (rt/), as its manifest.json lists it. */
export function runtimeAdapter(rt: string, provider: string) {
  const manifest = JSON.parse(fs.readFileSync(path.join(rt, 'manifest.json'), 'utf8'))
  const listed = manifest.adapters?.[provider]
  if (!listed) throw new Error(`The bundled runtime has no ${provider} adapter`)
  const dir = path.join(rt, 'adapters', provider)
  return {
    entry: path.join(dir, listed.entry),
    bridge: path.join(dir, 'mcp-http-bridge.mjs'),
    version: String(listed.version),
  }
}

/** A credentials file counts once it holds more than an empty JSON object. */
export function credentialsPresent(file: string): boolean {
  try {
    return fs.statSync(file).size > 2
  } catch {
    return false
  }
}

/**
 * Watches Codex's auth.json. A sign-in from the runtime's sign-in sheet (codex-login.mjs) or a
 * sign-out elsewhere changes it behind this process, so the caller re-checks `codex login status`
 * when the file appears or disappears. Only a change counts, so a file that Codex rejects does
 * not trigger a check every time.
 */
export function codexAuthWatcher(home: string) {
  const file = path.join(home, 'auth.json')
  let last = credentialsPresent(file)
  return (): boolean => {
    const now = credentialsPresent(file)
    if (now === last) return false
    last = now
    return true
  }
}

/** The agents section of the tunnel status. The phone runs only Codex. */
export function agentsStatus(codex: {
  authenticated: boolean
  apiKey: boolean
  version: string
}): Record<string, unknown> {
  return {
    codex: {
      cli: { installed: true, loggedIn: codex.authenticated, apiKey: codex.apiKey },
      version: codex.version,
    },
  }
}

/**
 * The x-atlas-client header for the runtime's requests: the one the app's own requests send
 * (nuphos-android/<version>), passed in the start message, so the backend logs the app's version.
 */
export function clientHeader(value: unknown): string {
  return typeof value === 'string' && /^nuphos-android\/[\w.+-]+$/.test(value)
    ? value
    : 'nuphos-android/unknown'
}
