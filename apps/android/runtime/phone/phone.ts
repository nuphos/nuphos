// The runtime the Android app starts on the phone. It reuses the desktop runtime's tunnel client and
// openab config, and runs Codex behind openab. stdin is private IPC with the app.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import http2 from 'node:http2'
import { Duplex } from 'node:stream'
import readline from 'node:readline'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import Ws from 'ws'
import { RuntimeTunnelClient } from '../../../desktop/electron/main/local-runtime/tunnel-client.ts'
import type { SocketLike } from '../../../desktop/electron/main/local-runtime/tunnel-streams.ts'
import {
  openabConfigToml,
  openabEnv,
  deriveControlKey,
} from '../../../desktop/electron/main/local-runtime/config.ts'
import {
  TOOL_LIBRARIES,
  agentsStatus,
  clientHeader,
  codexAuthWatcher,
  codexBundle,
  currentUid,
  npmEnv,
  runtimeAdapter,
  startGateway,
  tlsEnv,
} from './phone-lib.ts'

const root = process.cwd()
const bin = process.env.NATIVE_DIR!
const asset = fs.realpathSync(process.env.BUNDLE_DIR!)
const home = path.join(root, 'codex')
const workspace = path.join(root, 'workspace')
const gatewayHome = path.join(root, 'gateway')
const cli = path.join(bin, 'libcodex.so')
const emit = (data: object) => process.stdout.write(JSON.stringify(data) + '\n')
const children = new Set<number>()
let tunnel: RuntimeTunnelClient | undefined
let authenticated = false
let apiKey = false
let connected = false
let starting = false
let stopping = false
let proxyUrl = ''
let h2ProxyUrl = ''
let hostSession: http2.ClientHttp2Session | undefined
const version = '0.173.0'
for (const dir of [home, workspace, gatewayHome])
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

// Bundled command-line tools. Android only executes files from the APK's native library directory,
// so each tool ships as lib<name>.so there and gets a plain-named symlink in tools/, which goes on PATH.
const tools = path.join(root, 'tools')
function prepareTools() {
  fs.rmSync(tools, { recursive: true, force: true })
  fs.mkdirSync(tools, { mode: 0o700 })
  // git runs its own subcommands (gc, maintenance) from GIT_EXEC_PATH and copies hooks from GIT_TEMPLATE_DIR.
  fs.mkdirSync(path.join(tools, '.git-templates'), { mode: 0o700 })
  const link = (name: string, lib: string) => {
    const target = path.join(bin, lib)
    if (fs.existsSync(target)) fs.symlinkSync(target, path.join(tools, name))
  }
  for (const [name, lib] of TOOL_LIBRARIES) link(name, lib)
  // BusyBox applets only fill gaps: Android's own toybox commands keep precedence.
  let applets: string[] = []
  try {
    applets = fs
      .readFileSync(path.join(asset, 'tools/busybox-applets.txt'), 'utf8')
      .split('\n')
      .filter((a) => /^[a-z0-9_.\[-]+$/.test(a))
  } catch {}
  for (const applet of applets) {
    if (
      ['sh', 'ash', 'hush', 'bash'].includes(applet) ||
      fs.existsSync('/system/bin/' + applet) ||
      fs.existsSync(path.join(tools, applet))
    )
      continue
    link(applet, 'libbusybox.so')
  }
}
// Codex reads AGENTS.md from the workspace. Refresh our copy, but leave it alone once someone edits it.
const AGENTS_GUIDE =
  "# This computer: an Android phone\n\nYou are running inside the Nuphos app on an Android phone (aarch64, Linux kernel, Android/bionic userland). It is not a normal Linux distribution.\n\n## Shell\n\n- Commands run with `/system/bin/sh` (Android mksh). There is no bash, dash or zsh. Avoid bash-only syntax: `[[ ]]`, arrays, `source`, `<(...)`, `set -o pipefail`, `{1..10}`.\n- There is no python, perl, ruby, make, gcc or zip. Do not try them.\n- There is no /bin, /usr or writable /tmp. Use `$TMPDIR` for temporary files and stay inside the workspace.\n\n## Available commands\n\n- Android toybox 0.8.13 (`toybox` lists all 210): ls cat cp mv rm mkdir ln chmod touch find xargs grep sed awk sort uniq head tail cut tr wc tee diff patch cmp file od xxd base64 sha256sum md5sum tar gzip bzip2 unzip iconv strings date env ps kill timeout realpath readlink stat du df nc ip ping vi bc seq sleep which getprop.\n- Bundled by Nuphos and on PATH:\n  - `node`: Node.js 24, for any scripting.\n  - `rg`: ripgrep 16.0.0, for searching files.\n  - `jq`: jq 1.8.2, for querying and reshaping JSON.\n  - `npm`: npm 11.21.3, for pure-JavaScript packages: `npm install <package>`, then `require` or `import` it from Node.js. Install scripts do not run, and packages that need a native build fail (there is no compiler). Android does not run a package's own commands from `node_modules/.bin`, so there is no `npx` and `npm run` scripts that call them fail: run the file with `node node_modules/<package>/<file>` instead.\n  - `git`: git 2.56.1 with the HTTPS transport (clone, fetch, pull, ls-remote, push). There is no `ssh`, so SSH remotes do not work: use HTTPS URLs. Each conversation has its own git config, so no author is set: start repos with `git init -b main`, then `git config user.name \"Codex on Android\"` and `git config user.email codex@android.invalid` in the repo (or the identity the user gave you) before the first commit. Public repositories clone over HTTPS without credentials.\n  - `curl`: curl 8.23.0 with OpenSSL 3.6.5, HTTP/2 and SFTP/SCP. Certificates come from Android's trust store (`$SSL_CERT_FILE`).\n  - `busybox`: BusyBox 1.37.0. Its applets fill in commands Android lacks; run `busybox --list` to see them. There is no `wget`: fetch URLs with `curl`.\n\n## How to work here\n\n- Write scripts in Node.js (`node -e '...'` or a `.mjs` file), not in shell or Python.\n- Edit files with apply_patch.\n- Search with `rg`, keep history with `git`, fetch URLs with `curl` and parse JSON with `jq` or `node`.\n- Anything that needs credentials (git push, pull requests, deploys, cloud or SaaS APIs) goes through the Nuphos integration tools you have, not through local CLIs, tokens or config files.\n- If the integration you need is not connected or not selected for this conversation, ask with request_user_decision (category `integration`, the provider in `providers`) so the user gets a Connect card. Never ask the user to paste a token.\n- The runtime only lives while the Nuphos app is open on the phone.\n"
function writeEnvironmentFiles() {
  const guide = path.join(workspace, 'AGENTS.md')
  const stamp = path.join(root, '.agents-md.sha256')
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  let current: string | undefined
  try {
    current = fs.readFileSync(guide, 'utf8')
  } catch {}
  let written: string | undefined
  try {
    written = fs.readFileSync(stamp, 'utf8').trim()
  } catch {}
  if (current === undefined || (written && digest(current) === written)) {
    fs.writeFileSync(guide, AGENTS_GUIDE, { mode: 0o600 })
    fs.writeFileSync(stamp, digest(AGENTS_GUIDE), { mode: 0o600 })
  }
}

// openab, the adapter and Codex start their own process groups and sessions, so killing the
// groups we spawned leaves the rest as PPID 1 orphans. stop() walks /proc instead: it signals every
// descendant of this process, keeps following children of processes it already found (they move to
// PPID 1 when their parent exits first), and escalates to SIGKILL after a short grace period.
// The whole shutdown runs synchronously and ends in process.exit. On Android, returning to the
// event loop while Codex and its HTTP/2 streams are torn down sent this node into a native busy
// loop that grew to gigabytes and never ran another timer, so its children stayed behind.
type Proc = { pid: number; ppid: number; start: string; zombie: boolean }
function procs(): Proc[] {
  const out: Proc[] = []
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = fs.readFileSync('/proc/' + name + '/stat', 'utf8')
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      out.push({
        pid: Number(name),
        ppid: Number(f[1]),
        start: f[19],
        zombie: f[0] === 'Z' || f[0] === 'X',
      })
    } catch {}
  }
  return out
}
// Keys are pids, values their start time, so a recycled pid is never mistaken for a known process.
// Zombies are dropped: they are already dead and only wait for their parent (or init) to reap them.
function expand(known: Map<number, string>): Map<number, string> {
  const all = procs()
  const live = new Map<number, string>()
  for (const p of all) if (known.get(p.pid) === p.start) live.set(p.pid, p.start)
  for (let grew = true; grew;) {
    grew = false
    for (const p of all)
      if (!live.has(p.pid) && live.has(p.ppid)) {
        live.set(p.pid, p.start)
        grew = true
      }
  }
  for (const p of all) if (p.zombie || p.pid === process.pid) live.delete(p.pid)
  return live
}
const self = new Map([[process.pid, procs().find((p) => p.pid === process.pid)?.start ?? '']])
const pause = new Int32Array(new SharedArrayBuffer(4))
const sleepSync = (ms: number) => {
  Atomics.wait(pause, 0, 0, ms)
}
function killTree(roots: Map<number, string>, graceMs: number) {
  let known = expand(roots)
  const signal = (sig: NodeJS.Signals) => {
    for (const pid of known.keys())
      try {
        process.kill(pid, sig)
      } catch {}
  }
  signal('SIGTERM')
  for (let waited = 0; known.size && waited < graceMs; waited += 50) {
    sleepSync(50)
    known = expand(new Map([...known, ...roots]))
    signal('SIGTERM')
  }
  for (let round = 0; known.size && round < 5; round++) {
    signal('SIGKILL')
    sleepSync(50)
    known = expand(new Map([...known, ...roots]))
  }
}
// A runtime that died without stop() (for example after a SIGKILL) leaves its tree reparented to
// init. Only this app's uid is visible here, and none of its own processes has PPID 1, so every
// such process is a leftover runtime child.
function sweepOrphans() {
  const uid = currentUid()
  const orphans = new Map<number, string>()
  for (const p of procs()) {
    if (p.ppid !== 1 || p.pid === process.pid || p.zombie) continue
    try {
      if (fs.statSync('/proc/' + p.pid).uid === uid) orphans.set(p.pid, p.start)
    } catch {}
  }
  if (orphans.size) killTree(orphans, 300)
  return orphans.size
}
function stop() {
  if (stopping) return
  stopping = true
  try {
    tunnel?.stop()
  } catch {}
  killTree(self, 1500)
  process.exit(0)
}
function track(child: ReturnType<typeof spawn>) {
  if (child.pid) children.add(child.pid)
  child.once('exit', () => {
    if (child.pid) children.delete(child.pid)
  })
  return child
}
function state() {
  emit({ state: true, connected, authenticated, apiKey, workspace: 'workspace' })
}
function cliEnv() {
  return {
    ...process.env,
    PATH: '/system/bin:' + tools,
    SHELL: '/system/bin/sh',
    HOME: home,
    CODEX_HOME: home,
    TERM: 'dumb',
    GIT_EXEC_PATH: tools,
    GIT_TEMPLATE_DIR: path.join(tools, '.git-templates'),
    GIT_PAGER: 'cat',
    ...tlsEnv(process.env.SSL_CERT_FILE),
    PAGER: 'cat',
    ...proxyEnv(),
  }
}
function proxyEnv() {
  return { HTTPS_PROXY: proxyUrl, HTTP_PROXY: h2ProxyUrl, NO_PROXY: 'localhost,127.0.0.1' }
}
function status() {
  try {
    const s = execFileSync(cli, ['login', 'status'], {
      env: cliEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4000,
    })
    authenticated = true
    apiKey = /API key/i.test(s) || readApiKeyMode()
  } catch {
    authenticated = false
    apiKey = false
  }
  tunnel?.sendStatus()
  state()
}
function readApiKeyMode() {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')).auth_mode === 'apikey'
  } catch {
    return false
  }
}
async function listen(server: net.Server): Promise<number> {
  return await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port))
  })
}
// The musl binary needs Android's DNS resolver. Node uses bionic getaddrinfo.
// Both listeners require the per-start key in Proxy-Authorization. Codex sends HTTPS through
// HTTPS_PROXY as CONNECT (HTTP/1.1) and plain-http gRPC to the code-mode host through HTTP_PROXY as
// prior-knowledge HTTP/2, so each proxy variable points at the listener that speaks its protocol.
async function startProxy() {
  const key = randomBytes(32).toString('hex')
  const basic = 'Basic ' + Buffer.from('codex:' + key).toString('base64')
  const server = http.createServer((_req, res) => {
    res.writeHead(405)
    res.end()
  })
  server.on('connect', (req, client, head) => {
    client.on('error', () => client.destroy())
    const target = /^([a-zA-Z0-9.-]+):443$/.exec(req.url ?? '')
    const authorized = req.headers['proxy-authorization'] === basic
    if (!authorized || !target || !/(^|\.)(openai\.com|chatgpt\.com)$/i.test(target[1])) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    const upstream = net.connect(443, target[1])
    upstream.on('error', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
  })
  const h2 = http2.createServer()
  h2.on('sessionError', () => {})
  h2.on('stream', (stream, headers) => forwardToHost(stream, headers, basic))
  proxyUrl = 'http://codex:' + key + '@127.0.0.1:' + (await listen(server))
  h2ProxyUrl = 'http://codex:' + key + '@127.0.0.1:' + (await listen(h2))
}
// The code-mode host has no authentication of its own and only listens on stdio or TCP, and Codex
// 0.173 reaches a separate host only through an http(s) URL without credentials. Codex therefore
// targets hostOrigin, which never resolves, so its client sends every call through HTTP_PROXY with
// the key. Only authorized streams for that origin reach the host's stdin; the host opens no port.
const hostName = 'code-mode-host.invalid'
const hostOrigin = 'http://' + hostName
function forwardToHost(
  stream: http2.ServerHttp2Stream,
  headers: http2.IncomingHttpHeaders,
  basic: string,
) {
  stream.on('error', () => {})
  const session = hostSession
  const authority = String(headers[':authority'] ?? '').toLowerCase()
  if (
    headers['proxy-authorization'] !== basic ||
    (authority !== hostName && authority !== hostName + ':80') ||
    !session ||
    session.destroyed
  ) {
    stream.respond(
      { ':status': headers['proxy-authorization'] === basic ? 403 : 407 },
      { endStream: true },
    )
    return
  }
  const out: http2.OutgoingHttpHeaders = {}
  for (const [k, v] of Object.entries(headers))
    if (k !== 'proxy-authorization' && k !== ':authority' && k !== ':scheme') out[k] = v
  const req = session.request(out)
  req.on('error', () => {})
  let trailers: http2.IncomingHttpHeaders | undefined
  req.on('trailers', (t) => {
    trailers = t
  })
  req.on('response', (h, flags) => {
    if (stream.destroyed) return
    const res: http2.OutgoingHttpHeaders = {}
    for (const [k, v] of Object.entries(h)) res[k] = v
    if (flags & http2.constants.NGHTTP2_FLAG_END_STREAM) {
      stream.respond(res, { endStream: true })
      return
    }
    stream.respond(res, { waitForTrailers: true })
    req.pipe(stream)
  })
  stream.on('wantTrailers', () => {
    const t: http2.OutgoingHttpHeaders = {}
    for (const [k, v] of Object.entries(trailers ?? {})) if (!k.startsWith(':')) t[k] = v
    stream.sendTrailers(t)
  })
  stream.pipe(req)
  stream.on('close', () => {
    if (!req.closed) req.close(stream.rstCode || http2.constants.NGHTTP2_CANCEL)
  })
  req.on('close', () => {
    if (!stream.closed) stream.close(req.rstCode || http2.constants.NGHTTP2_NO_ERROR)
  })
}
// Codex model metadata sets tool_mode=code_mode_only, so every tool call (including Nuphos
// channel_post) runs through codex-code-mode-host. Android installs only lib*.so files from the
// APK, so Codex cannot find the host next to libcodex.so. When the bundled host is present we run
// it as a loopback gRPC server and point app-server at it. Otherwise we fall back to a model
// catalog without tool_mode so Codex calls tools directly.
const hostBin = path.join(bin, 'libcodex_code_mode_host.so')
function directToolCatalog(): string {
  let models: any[] | undefined
  for (const file of [
    path.join(home, 'models_cache.json'),
    path.join(asset, 'model-catalog.json'),
  ]) {
    try {
      models = JSON.parse(fs.readFileSync(file, 'utf8')).models
    } catch {}
    if (Array.isArray(models) && models.length) break
  }
  if (!Array.isArray(models) || !models.length) return ''
  for (const m of models) delete m.tool_mode
  const file = path.join(home, 'model-catalog.json')
  fs.writeFileSync(file, JSON.stringify({ models }), { mode: 0o600 })
  return file
}
async function startCodeModeHost(): Promise<string> {
  if (!fs.existsSync(hostBin)) return ''
  const host = track(
    spawn(hostBin, ['--listen', 'grpc+stdio://'], {
      env: { PATH: '/system/bin:' + tools, HOME: home, TMPDIR: process.env.TMPDIR! },
      cwd: workspace,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    }),
  )
  host.on('exit', () => {
    hostSession?.destroy()
    if (!stopping) {
      emit({ notice: 'Code-mode host stopped.' })
      stop()
    }
  })
  const ok = await new Promise<boolean>((resolve) => {
    host.once('error', () => resolve(false))
    const session = http2.connect(hostOrigin, {
      createConnection: () => Duplex.from({ readable: host.stdout!, writable: host.stdin! }) as any,
    })
    session.on('error', () => {})
    const timer = setTimeout(() => {
      session.destroy()
      resolve(false)
    }, 10000)
    // A PING round trip proves the host answered the HTTP/2 handshake on stdio.
    session.ping((err) => {
      clearTimeout(timer)
      if (err) {
        session.destroy()
        resolve(false)
      } else {
        hostSession = session
        resolve(true)
      }
    })
  })
  if (!ok) {
    emit({ notice: 'Code-mode host failed to start.' })
    try {
      process.kill(-host.pid!, 'SIGKILL')
    } catch {}
    return ''
  }
  return hostOrigin
}
function writeCodexConfig(hostUrl: string) {
  const lines = hostUrl
    ? ['[features]', 'code_mode_host = true']
    : (() => {
        const catalog = directToolCatalog()
        return [
          ...(catalog ? ['model_catalog_json = ' + JSON.stringify(catalog)] : []),
          '[features]',
          'code_mode = false',
          'code_mode_only = false',
        ]
      })()
  // Codex filters the environment its commands get (LD_LIBRARY_PATH among others), and openab only forwards
  // some variables, so pin what the bundled node and git need here.
  const shellEnv: Record<string, string> = {
    PATH: '/system/bin:' + tools,
    HOME: home,
    TMPDIR: process.env.TMPDIR!,
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH!,
    SSL_CERT_FILE: process.env.SSL_CERT_FILE!,
    GIT_EXEC_PATH: tools,
    GIT_TEMPLATE_DIR: path.join(tools, '.git-templates'),
    GIT_PAGER: 'cat',
    ...tlsEnv(process.env.SSL_CERT_FILE),
    PAGER: 'cat',
    ...npmEnv(
      path.join(asset, 'npm'),
      path.join(root, 'npm-global'),
      process.env.TMPDIR!,
      process.env.SSL_CERT_FILE,
    ),
  }
  lines.push(
    '[shell_environment_policy]',
    'set = { ' +
      Object.entries(shellEnv)
        .filter(([, v]) => v)
        .map(([k, v]) => k + ' = ' + JSON.stringify(v))
        .join(', ') +
      ' }',
  )
  fs.writeFileSync(path.join(home, 'config.toml'), lines.join('\n') + '\n', { mode: 0o600 })
}
// The proxy URLs carry the per-start key. openab writes [agent.env] into config.toml, so they go in
// secretEnv, which openab inherits by name and never writes to disk.
function withoutProxy(env: NodeJS.ProcessEnv) {
  const out = { ...env }
  delete out.HTTPS_PROXY
  delete out.HTTP_PROXY
  delete out.NO_PROXY
  return out
}
// ws throws an 'error' event that has no listener. The tunnel client learns everything from 'close',
// which follows, so a lost network must not end the runtime here. ws's typed events are narrower
// than the tunnel's SocketLike, which only reads what both share.
function quiet(socket: Ws): SocketLike {
  socket.on('error', () => {})
  return socket as unknown as SocketLike
}
// Registration is the first request to Nuphos. When it cannot get through (no network, a captive portal,
// a backend outage), the runtime says so before it stops, so the app retries with backoff and on the next
// network change instead of treating it as a runtime that cannot start on this phone.
async function register(msg: { base: string; label: string }, headers: Record<string, string>, id: string) {
  let response: Response
  try {
    response = await fetch(msg.base + '/agent/devices', {
      method: 'PUT',
      redirect: 'error',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: id,
        label: msg.label,
        platform: 'android',
        model: msg.label,
        allowLocalExec: false,
      }),
      signal: AbortSignal.timeout(15000),
    })
  } catch (e) {
    emit({ unreachable: true })
    throw e
  }
  if (!response.ok) {
    emit({ unreachable: true })
    throw Error('Registration returned HTTP ' + response.status)
  }
  await response.arrayBuffer()
}
async function start(msg: { base: string; token: string; label: string; client?: unknown }) {
  const swept = sweepOrphans()
  prepareTools()
  writeEnvironmentFiles()
  if (swept) emit({ notice: 'Stopped ' + swept + ' leftover runtime processes.' })
  await startProxy()
  const idFile = path.join(root, 'device-id')
  if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, 'android-' + randomUUID(), { mode: 0o600 })
  const id = fs.readFileSync(idFile, 'utf8')
  const headers = { authorization: 'Bearer ' + msg.token, 'x-atlas-client': clientHeader(msg.client) }
  await register(msg, headers, id)
  const authKey = randomBytes(32).toString('hex')
  const adapter = runtimeAdapter(path.join(asset, 'rt'), 'codex')
  const hostUrl = await startCodeModeHost()
  writeCodexConfig(hostUrl)
  emit({ notice: hostUrl ? 'Code mode host ready.' : 'Codex tools run without code mode.' })
  const launch = {
    provider: 'codex' as const,
    bundle: codexBundle(asset, bin, adapter),
    adapter,
    nodeExecPath: process.execPath,
    cliPath: cli,
    agentHome: home,
    workspace,
    openabHome: gatewayHome,
    // Replaced by the port startGateway configures (0: the gateway binds one and reports it).
    port: 0,
    authKey,
    env: withoutProxy(cliEnv()),
    secretEnv: {
      ...proxyEnv(),
      LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH!,
      TMPDIR: process.env.TMPDIR!,
      SSL_CERT_FILE: process.env.SSL_CERT_FILE!,
      CODEX_CA_CERTIFICATE: process.env.SSL_CERT_FILE!,
      ...(hostUrl ? { CODEX_CODE_MODE_HOST: hostUrl } : {}),
    },
  }
  const cfg = path.join(gatewayHome, 'config.toml')
  // The port is used only once the gateway itself reports it, so no readiness probe is needed.
  const { port } = await startGateway((listenPort) => {
    fs.writeFileSync(cfg, openabConfigToml({ ...launch, port: listenPort }), { mode: 0o600 })
    const env = openabEnv({ ...launch, port: listenPort })
    delete env.OPENAB_RUNTIME_TERMINAL_CWD
    delete env.OPENAB_RUNTIME_TERMINAL_HOME
    env.OPENAB_LISTEN_REPORT_FD = '3'
    const gateway = track(
      spawn(launch.bundle.openab, ['run', '-c', cfg], {
        env,
        cwd: workspace,
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
      }),
    )
    gateway.on('error', () => {
      emit({ notice: 'Gateway failed to start.' })
      stop()
    })
    gateway.on('exit', () => {
      if (!stopping) {
        emit({ notice: 'Gateway stopped.' })
        stop()
      }
    })
    return gateway
  })
  tunnel = new RuntimeTunnelClient({
    connectBackend(reclaim) {
      return quiet(
        new Ws(
          msg.base.replace(/^http/, 'ws') +
            '/agent/devices/' +
            id +
            '/runtime-tunnel' +
            (reclaim ? '?reclaim=1' : ''),
          { headers },
        ),
      )
    },
    connectRuntime(purpose, provider) {
      if (provider && provider !== 'codex') return null
      return quiet(
        new Ws('ws://127.0.0.1:' + port + '/acp', [
          'openab.bearer.' + (purpose === 'control' ? deriveControlKey(authKey) : authKey),
          'acp.v1',
        ]),
      )
    },
    status: () => ({ agents: agentsStatus({ authenticated, apiKey, version }) }),
    onChange(up, _superseded, revoked) {
      connected = up
      state()
      if (revoked) stop()
    },
  })
  status()
  tunnel.start()
  // Sign-ins happen behind this process (the runtime's sign-in sheet), so poll Codex's credential file.
  const codexAuthChanged = codexAuthWatcher(home)
  setInterval(() => {
    if (codexAuthChanged()) status()
  }, 5000).unref()
}
const input = readline.createInterface({ input: process.stdin })
input.on('close', stop)
process.on('SIGTERM', stop)
// The crash log keeps only its most recent part, so an error that repeats cannot fill the app's storage.
const CRASH_LOG_LIMIT = 256 * 1024
function crashed(kind: string, error: any) {
  const file = path.join(process.env.HOME ?? '.', 'phone-crash.log')
  try {
    if (fs.statSync(file).size > CRASH_LOG_LIMIT)
      fs.writeFileSync(file, fs.readFileSync(file).subarray(-CRASH_LOG_LIMIT / 4))
  } catch {}
  try {
    fs.appendFileSync(
      file,
      new Date().toISOString() +
        ' ' +
        kind +
        ' ' +
        String(error?.stack ?? error).slice(0, 2000) +
        '\n',
    )
  } catch {}
}
process.on('uncaughtException', (error) => {
  crashed('uncaughtException', error)
  stop()
})
process.on('unhandledRejection', (error) => crashed('unhandledRejection', error))
input.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.cmd === 'start' && !starting) {
    starting = true
    start(msg).catch((e) => {
      emit({ notice: String(e.message).slice(0, 160) })
      stop()
    })
    return
  }
  if (msg.cmd === 'stop') return stop()
  if (!tunnel || stopping) return
  if (msg.cmd === 'reconnect') return tunnel.reconnectNow()
})
