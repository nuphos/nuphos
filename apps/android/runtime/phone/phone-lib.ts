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
  ['jq', 'libjq.so'],
  ['ssh', 'libssh.so'],
  ['scp', 'libscp.so'],
  ['sftp', 'libsftp.so'],
  ['ssh-keygen', 'libsshkeygen.so'],
  ['ssh-keyscan', 'libsshkeyscan.so'],
  ['openssl', 'libopensslcli.so'],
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

/** Another agent CLI. `login` is its credentials file under HOME; '' means no sign-in. */
export type Extra = {
  provider: string
  cli: string
  argv?: string[]
  version: string
  login: string
}

/** Where the other agent CLIs live: glibc and musl builds run through their own loader. */
export function extraCatalog(bin: string, clis: string): Extra[] {
  const c = (p: string) => path.join(clis, p)
  const glibc = glibcLoader(bin, clis)
  const musl = (file: string) => [
    path.join(bin, 'libldmusl.so'),
    '--library-path',
    path.join(clis, 'musl'),
    file,
  ]
  return [
    {
      provider: 'claude-code',
      cli: c('claude'),
      argv: musl(c('claude')),
      version: '2.1.336',
      login: '.credentials.json',
    },
    {
      provider: 'grok',
      cli: path.join(bin, 'libgrok.so'),
      version: '1.0.100',
      login: '.grok/auth.json',
    },
    {
      provider: 'antigravity',
      cli: path.join(bin, 'libagy.so'),
      version: '1.5.24',
      login: '.gemini/oauth_creds.json',
    },
    {
      provider: 'opencode',
      cli: c('opencode'),
      argv: musl(c('opencode')),
      version: '1.19.6',
      login: '',
    },
    {
      provider: 'dsh',
      cli: c('dsh/bin'),
      argv: [...glibc, c('glibc/node'), c('dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')],
      version: '0.2.2-rc.5',
      login: '.dsh/.credentials.yaml',
    },
    {
      provider: 'pi',
      cli: c('pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js'),
      version: '1.8.0',
      login: '.pi/agent/auth.json',
    },
    {
      provider: 'cursor',
      cli: c('cursor/bin'),
      argv: [...glibc, c('glibc/node'), c('cursor/dist-package/index.js')],
      version: '2026.12.02-8b70b6c',
      login: '.config/cursor/auth.json',
    },
    {
      provider: 'codebuddy',
      cli: c('codebuddy/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy'),
      version: '2.189.0',
      login: '.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info',
    },
  ]
}

/** The glibc loader, which also preloads the handler for syscalls Android's seccomp blocks. */
export function glibcLoader(bin: string, clis: string): string[] {
  return [
    path.join(bin, 'libldglibc.so'),
    '--library-path',
    path.join(clis, 'glibc'),
    '--preload',
    path.join(bin, 'libsigsys.so'),
  ]
}

/** The CLIs this install has: the program and the bundle's adapter both have to be there. */
export function installedExtras(catalog: Extra[], rt: string): Extra[] {
  return catalog.filter(
    (e) =>
      fs.existsSync((e.argv ?? [e.cli]).at(-1)!) &&
      fs.existsSync(path.join(rt, 'adapters', e.provider)),
  )
}

export type RunningExtra = { extra: Extra; port: number; authKey: string; home: string }

export function extraSignedIn(r: RunningExtra): boolean {
  return r.extra.login === '' || credentialsPresent(path.join(r.home, r.extra.login))
}

/** The agents section of the tunnel status: Codex, then every running extra CLI. */
export function agentsStatus(
  codex: { authenticated: boolean; apiKey: boolean; version: string },
  running: Iterable<RunningExtra>,
): Record<string, unknown> {
  const agents: Record<string, unknown> = {
    codex: {
      cli: { installed: true, loggedIn: codex.authenticated, apiKey: codex.apiKey },
      version: codex.version,
    },
  }
  for (const r of running) {
    agents[r.extra.provider] = {
      cli: { installed: true, loggedIn: extraSignedIn(r) },
      version: r.extra.version,
    }
  }
  return agents
}

/**
 * What the open CONNECT proxy for the extra CLIs answers: any host on port 443 with the key.
 * Clients that send credentials only after a challenge get a 407 first.
 */
export function openProxyDecision(
  url: string | undefined,
  authorization: string | undefined,
  expected: string,
): { status: 407 | 403 } | { host: string } {
  const target = /^([a-zA-Z0-9.-]+):443$/.exec(url ?? '')
  if (!authorization && target) return { status: 407 }
  if (authorization !== expected || !target) return { status: 403 }
  return { host: target[1] }
}
