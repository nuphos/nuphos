// Pure pieces of the phone runtime (phone.ts), kept apart so they can be tested on any machine.
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'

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
  ['jq', 'libjq.so'],
  ['npm', 'libnpm.so'],
  ['git', 'libgit.so'],
  ['busybox', 'libbusybox.so'],
  ['curl', 'libcurlcli.so'],
  ['git-remote-http', 'libgitremotehttp.so'],
  ['git-remote-https', 'libgitremotehttp.so'],
]

/**
 * npm's settings for the agent's commands. The `npm` command (libnpm.so) runs `npmDir`/bin/npm-cli.js.
 * The cache is disposable, so it goes under TMPDIR; global installs go to `prefix`. Registry TLS uses
 * Android's CA bundle, as git and curl do. Install scripts do not run: they would need package
 * executables, which Android does not run from app data, and native builds have no compiler.
 */
export function npmEnv(npmDir: string, prefix: string, tmp: string, certFile: string | undefined) {
  return {
    NUPHOS_NPM_DIR: npmDir,
    npm_config_prefix: prefix,
    npm_config_cache: tmp + '/npm',
    ...(certFile ? { npm_config_cafile: certFile } : {}),
    npm_config_ignore_scripts: 'true',
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
  }
}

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
 * The phone's status report. Codex is built into the phone runtime and is its only agent, so the
 * phone lists it in its inventory whether it is signed in or not: the backend lists a host's
 * never-signed-in agent only when the host names it there (#6501), and Codex signs in from that row.
 */
export function runtimeStatus(codex: { authenticated: boolean; apiKey: boolean; version: string }): {
  agents: Record<string, unknown>
  agentInventory: ['codex']
} {
  return { agents: agentsStatus(codex), agentInventory: ['codex'] }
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

/** How long the gateway gets to bind and report its port. A cold start on a phone is slow. */
export const GATEWAY_REPORT_TIMEOUT_MS = 15_000
const GATEWAY_REPORT_LINE = /^openab-listen 127\.0\.0\.1:(\d{1,5})\n$/
const GATEWAY_REPORT_MAX = 64

/**
 * Waits for the gateway to report the port it bound. openab is started with
 * GATEWAY_LISTEN=127.0.0.1:0 and OPENAB_LISTEN_REPORT_FD pointing at `report`, a pipe only it
 * holds; it writes `openab-listen 127.0.0.1:<port>` once the listener is bound and closes the pipe.
 * Anything else ends the start: the child exiting first, no report in time, or a malformed report.
 * There is no fallback to picking a port up front, which would leave a gap before the bind.
 */
export function waitForGatewayPort(
  child: { once(event: 'exit', fn: () => void): unknown; off(event: 'exit', fn: () => void): unknown },
  report: NodeJS.ReadableStream & { destroy(): void },
  timeoutMs = GATEWAY_REPORT_TIMEOUT_MS,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let text = ''
    let settled = false
    const finish = (error: Error | undefined, port?: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off('exit', exited)
      report.removeListener('data', data)
      report.removeListener('end', ended)
      report.removeListener('error', ended)
      report.destroy()
      if (error) reject(error)
      else resolve(port!)
    }
    const exited = () => finish(Error('Gateway stopped before it was ready'))
    const malformed = () => finish(Error('Gateway reported an unexpected address'))
    const data = (chunk: Buffer | string) => {
      text += String(chunk)
      if (text.length > GATEWAY_REPORT_MAX) return malformed()
      const newline = text.indexOf('\n')
      if (newline < 0) return
      if (newline !== text.length - 1) return malformed()
      const match = GATEWAY_REPORT_LINE.exec(text)
      const port = match ? Number(match[1]) : 0
      if (port < 1 || port > 65535) return malformed()
      finish(undefined, port)
    }
    // The pipe closes when the gateway reports (after the line) or exits; a close without a
    // complete line means it never reported.
    const ended = () => (text ? malformed() : exited())
    const timer = setTimeout(() => finish(Error('Gateway did not report its port in time')), timeoutMs)
    child.once('exit', exited)
    report.on('data', data)
    report.on('end', ended)
    report.on('error', ended)
  })
}

/**
 * Starts the gateway and resolves with the loopback port it is listening on. `spawnGateway`
 * configures the gateway with the port it is given and starts it with the report pipe on fd 3.
 * The port is 0, so the gateway binds a free port itself, and it is only used once the gateway
 * has reported it (waitForGatewayPort).
 */
export async function startGateway<C extends ChildProcess>(
  spawnGateway: (port: number) => C,
  timeoutMs = GATEWAY_REPORT_TIMEOUT_MS,
): Promise<{ gateway: C; port: number }> {
  const gateway = spawnGateway(0)
  const port = await waitForGatewayPort(gateway, gateway.stdio[3] as Readable, timeoutMs)
  return { gateway, port }
}
