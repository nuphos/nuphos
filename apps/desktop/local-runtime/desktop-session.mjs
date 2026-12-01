#!/usr/bin/env node
// One desktop per Linux computer (#5547). Claude Code runs this as every
// session's `nuphos-desktop` MCP server (see box-desktop-mcp.mjs), relaying to
// the computer-use MCP (open-computer-use: through the Box's proxy, else on PATH). Agents start
// every MCP server with the session, so the desktop waits for the first tool
// call: until then the server runs without a display, which is enough to list
// its tools. That call records the session as one using the computer's desktop,
// brings up Xvnc + XFCE on DISPLAY if nobody has yet, and restarts the server
// there. Every session shares that screen and its browser profile, so a page one
// agent opened, or a sign-in a person did there, is there for all of them. When
// the agent ends the session its record goes; `reap` (run by the host) tears the
// desktop down once no session uses it. Display :1 is instabox's own and is never touched.
//
//   desktop-session.mjs serve            env: NUPHOS_SESSION_ID, NUPHOS_DESKTOP_POOL
//   desktop-session.mjs reap <pool>
//   desktop-session.mjs list <pool>      JSON [{display, sessionId, since}], one per session using it
//   desktop-session.mjs open <pool> <sessionId> <pid>   prints the display
//
// `open` is the desktop opened for a person (by hand, or for a `computer` card).
// Its record names the host's pid and is marked manual: it lasts while someone
// watches (vnc-stream.ts touches it) and `reap` drops it after MANUAL_IDLE_MS
// without a viewer. The session's own `serve` adopts it.

import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  closeSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The desktop runs as the Box's one Unix user, as every session does. Its X server takes only clients
// with its cookie and its RFB is served only on a 0600 socket, both in the
// display's own 0700 dir, with no network listener. Nuphos hands it to a
// person through the backend's desktop stream (computer-desktop.ts in the backend).
// Before #5547 each session took its own display from OLD_FIRST up, one per CPU; this
// one is far above them, so a session still on its old display keeps it until it ends.
// desktop-pool.ts keeps the same number.
export const DISPLAY = 1000
const OLD_FIRST = 2
const GEOMETRY = '1280x800'
export const MANUAL_IDLE_MS = 10 * 60_000
// The tools that only look at the desktop; every other one waits while a person holds it.
const LOOK_TOOLS = new Set(['list_apps', 'get_app_state'])
// A person's hold lapses this long after the desktop stream last renewed it (vnc-stream.ts);
// desktop-pool.ts reads the same hold for the session's browser.
const HUMAN_HOLD_MS = 30_000
export const HELD =
  'A person has taken over this desktop. Do not retry now: end your turn, and continue when you are told they handed it back.'

/** Whether a person holds the display whose XDG_RUNTIME_DIR is `xdg`, per the control file the desktop stream renews. */
export function humanHolds(xdg, now = Date.now()) {
  let control = ''

  try {
    control = readFileSync(path.join(xdg, 'instabox-control'), 'utf8')
  } catch {
    return false
  }
  const [owner, , since] = control.trim().split(' ')

  return owner === 'human' && now - Number(since) * 1000 < HUMAN_HOLD_MS
}

/** The record that `sessionId` uses the desktop; desktop-pool.ts and vnc-stream.ts read the same name. */
export const sessionFile = (pool, sessionId) =>
  path.join(pool, `${encodeURIComponent(sessionId)}.session`)
export const xdgDir = (pool, display) => path.join(pool, `${String(display)}.xdg`)
/** The display's RFB socket, the only way to its screen besides X (vnc-stream.ts). */
export const vncSocket = (pool, display) => path.join(xdgDir(pool, display), 'vnc')

/** The display's X cookie, which every X client of the display presents. */
export const xauthority = (pool, display) => path.join(xdgDir(pool, display), 'Xauthority')

/** A fresh cookie for any display number, as one Xauthority entry (FamilyWild). */
export function writeXauthority(file) {
  const field = (data) => {
    const length = Buffer.alloc(2)

    length.writeUInt16BE(data.length)

    return [length, data]
  }
  const family = Buffer.alloc(2)

  family.writeUInt16BE(0xffff)
  writeFileSync(
    file,
    Buffer.concat([
      family,
      ...field(Buffer.alloc(0)),
      ...field(Buffer.alloc(0)),
      ...field(Buffer.from('MIT-MAGIC-COOKIE-1')),
      ...field(randomBytes(16)),
    ]),
    { mode: 0o600 },
  )
}

/** Xvnc for `display`: X only with its cookie, RFB on its own socket (mode 0600 by default), no TCP listener at all. */
export const xvncArgs = (pool, display) => [
  `:${String(display)}`,
  '-auth',
  xauthority(pool, display),
  '-geometry',
  GEOMETRY,
  '-depth',
  '24',
  '-rfbport',
  '-1',
  '-rfbunixpath',
  vncSocket(pool, display),
  '-SecurityTypes',
  'None',
  '-AlwaysShared',
  '-desktop',
  `nuphos-${String(display)}`,
  '-nolisten',
  'tcp',
  '-FrameRate',
  '10',
]

export function alive(pid) {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

export function readSession(pool, sessionId) {
  try {
    return JSON.parse(readFileSync(sessionFile(pool, sessionId), 'utf8'))
  } catch {
    return null
  }
}

/** The records of the sessions using the desktop, with when each was last touched. */
function sessions(pool) {
  if (!existsSync(pool)) return []

  return readdirSync(pool)
    .filter((name) => name.endsWith('.session'))
    .flatMap((name) => {
      try {
        const file = path.join(pool, name)

        return [
          { file, mtimeMs: statSync(file).mtimeMs, ...JSON.parse(readFileSync(file, 'utf8')) },
        ]
      } catch {
        return []
      }
    })
}

/** One entry per session using the desktop, while its owner lives. */
export function listDesktops(pool) {
  return sessions(pool)
    .filter((entry) => entry.sessionId && alive(entry.pid))
    .map(({ sessionId, since }) => ({ display: DISPLAY, sessionId, since }))
}

/**
 * Records that `sessionId` uses the desktop. The agent's own server takes over a
 * record opened by hand or left by a run that died; opening by hand leaves the
 * agent's alone.
 */
export function join(pool, sessionId, pid = process.pid, manual = false) {
  mkdirSync(pool, { recursive: true, mode: 0o700 })
  const held = readSession(pool, sessionId)

  if (held && alive(held.pid) && !(held.manual && !manual)) return
  writeFileSync(
    sessionFile(pool, sessionId),
    JSON.stringify({ sessionId, pid, since: new Date().toISOString(), ...(manual && { manual }) }),
    { mode: 0o600 },
  )
}

/** Drops `sessionId`'s record if `pid` still owns it; the desktop stays for the others. */
export function leave(pool, sessionId, pid = process.pid) {
  if (readSession(pool, sessionId)?.pid === pid)
    rmSync(sessionFile(pool, sessionId), { force: true })
}

const kill = (pattern) => spawnSync('pkill', ['-TERM', '-f', pattern], { stdio: 'ignore' })

/** Ends everything on a display; also a per-session one left from before #5547. */
export function teardown(pool, display = DISPLAY) {
  const xdg = xdgDir(pool, display)

  kill(`^Xvnc :${String(display)} `)
  // The session bus, by its address; xfce4-session and its clients end with Xvnc.
  kill(`${xdg}/bus`)
  rmSync(path.join(pool, `${String(display)}.lock`), { force: true })
  rmSync(xdg, { recursive: true, force: true })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Longer than a desktop takes to start; a start lock older than this was left by one that died. */
export const START_LOCK_MS = 60_000

/**
 * Runs `start` with nothing else starting or reaping the desktop at once: two starts
 * would restart Xvnc, and a reap could end the desktop a session just joined.
 */
export async function exclusively(pool, start) {
  const lock = path.join(pool, 'start.lock')

  mkdirSync(pool, { recursive: true, mode: 0o700 })
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx', 0o600))
      break
    } catch {
      try {
        // Two waiters could both find it stale; only between these two calls could the
        // first take it before the second removes it, after a crash during a start.
        if (Date.now() - statSync(lock).mtimeMs > START_LOCK_MS) rmSync(lock, { force: true })
      } catch {
        // Freed meanwhile.
      }
      await sleep(200)
    }
  }
  try {
    return await start()
  } finally {
    rmSync(lock, { force: true })
  }
}

/**
 * Xvnc on `display`, unless it already runs with its own RFB socket. One an older
 * runtime started without that socket is replaced. True when it started one.
 */
export async function startXvnc(pool, display, env) {
  const x = `/tmp/.X11-unix/X${String(display)}`
  const vnc = vncSocket(pool, display)
  const up = () => existsSync(x) && existsSync(vnc)

  if (up()) return false
  kill(`^Xvnc :${String(display)} `)
  for (let i = 0; i < 25 && existsSync(x); i++) await sleep(200)
  for (const stale of [x, vnc, `/tmp/.X${String(display)}-lock`]) rmSync(stale, { force: true })
  writeXauthority(xauthority(pool, display))
  spawn('Xvnc', xvncArgs(pool, display), { env, detached: true, stdio: 'ignore' }).unref()
  for (let i = 0; i < 50 && !up(); i++) await sleep(200)
  if (!up()) throw new Error(`Xvnc :${String(display)} did not start`)

  return true
}

/** Xvnc, a session bus and XFCE on `display`, detached, under `home`; idempotent. */
export async function startDisplay(pool, display = DISPLAY, home = path.join(pool, 'home')) {
  const xdg = xdgDir(pool, display)

  mkdirSync(xdg, { recursive: true, mode: 0o700 })
  chmodSync(xdg, 0o700)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const env = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    USER: process.env.USER ?? os.userInfo().username,
    DISPLAY: `:${String(display)}`,
    XAUTHORITY: xauthority(pool, display),
    XDG_RUNTIME_DIR: xdg,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${xdg}/bus`,
    GDK_BACKEND: 'x11',
    XDG_SESSION_TYPE: 'x11',
    LANG: process.env.LANG ?? 'C.UTF-8',
    // Chromium shows its windows to the computer-use server only with this; XFCE
    // turns the desktop's own accessibility switch back off as it starts.
    ACCESSIBILITY_ENABLED: '1',
  }
  const detached = (command, args) =>
    spawn(command, args, { env, detached: true, stdio: 'ignore' }).unref()

  // A desktop the old Xvnc ran ends with it; wait so a fresh one starts below.
  if (await startXvnc(pool, display, env))
    for (let i = 0; i < 25 && running('xfce4-session', display); i++) await sleep(200)
  if (!existsSync(`${xdg}/bus`)) {
    spawnSync(
      'dbus-daemon',
      ['--session', `--address=${env.DBUS_SESSION_BUS_ADDRESS}`, '--fork', '--nopidfile'],
      { env, stdio: 'ignore' },
    )
  }
  if (!running('xfce4-session', display)) {
    writePanel(env.XDG_CONFIG_HOME)
    detached('env', [`XDG_RUNTIME_DIR=${xdg}`, 'xfce4-session'])
  }
  // The agent's first call comes right after this; it finds the panel only once it runs.
  for (let i = 0; i < 50 && !running('xfce4-panel', display); i++) await sleep(200)
  if (!running('xfce4-panel', display))
    throw new Error(`xfce4-panel on :${String(display)} did not start`)

  return env
}

/** Whether `name` runs on `display`. */
function running(name, display) {
  const out = spawnSync(
    'bash',
    [
      '-c',
      `for p in $(pgrep -x ${name}); do tr '\\0' '\\n' < /proc/$p/environ | grep -qx 'DISPLAY=:${String(display)}' && echo yes; done`,
    ],
    { encoding: 'utf8' },
  )

  return (out.stdout ?? '').includes('yes')
}

// XFCE's default puts its launchers on an auto-hidden bottom dock, and the
// computer-use tools see only the top panel. This one panel carries the Web
// Browser launcher there, so an agent opens a browser with get_app_state and
// click. Written once, before XFCE first starts under that config home.
const PANEL = `<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-panel" version="1.0">
  <property name="configver" type="int" value="2"/>
  <property name="panels" type="array">
    <value type="int" value="1"/>
    <property name="panel-1" type="empty">
      <property name="position" type="string" value="p=6;x=0;y=0"/>
      <property name="length" type="uint" value="100"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="icon-size" type="uint" value="16"/>
      <property name="size" type="uint" value="26"/>
      <property name="plugin-ids" type="array">
        <value type="int" value="1"/>
        <value type="int" value="2"/>
        <value type="int" value="3"/>
        <value type="int" value="4"/>
        <value type="int" value="5"/>
        <value type="int" value="6"/>
      </property>
    </property>
  </property>
  <property name="plugins" type="empty">
    <property name="plugin-1" type="string" value="applicationsmenu"/>
    <property name="plugin-2" type="string" value="launcher">
      <property name="items" type="array">
        <value type="string" value="web-browser.desktop"/>
      </property>
    </property>
    <property name="plugin-3" type="string" value="tasklist"/>
    <property name="plugin-4" type="string" value="separator">
      <property name="expand" type="bool" value="true"/>
    </property>
    <property name="plugin-5" type="string" value="clock"/>
    <property name="plugin-6" type="string" value="actions"/>
  </property>
</channel>
`
const BROWSER = `[Desktop Entry]
Type=Application
Name=Web Browser
Exec=exo-open --launch WebBrowser %u
Icon=org.xfce.webbrowser
`

function writePanel(config) {
  const channel = path.join(config, 'xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml')

  if (existsSync(channel)) return
  mkdirSync(path.dirname(channel), { recursive: true })
  mkdirSync(path.join(config, 'xfce4/panel/launcher-2'), { recursive: true })
  writeFileSync(path.join(config, 'xfce4/panel/launcher-2/web-browser.desktop'), BROWSER)
  writeFileSync(channel, PANEL)
}

const REPLAY_ID = 'nuphos-desktop-replay'

const toolError = (id, text) => ({
  jsonrpc: '2.0',
  id,
  result: { content: [{ type: 'text', text }], isError: true },
})

/** Hands each JSON line of `stream` to `onLine`. */
function lines(stream, onLine) {
  let rest = ''

  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    const parts = (rest + chunk).split('\n')

    rest = parts.pop() ?? ''
    for (const line of parts) {
      let message

      try {
        message = JSON.parse(line)
      } catch {
        continue // Not a JSON-RPC message; MCP stdio carries nothing else.
      }
      onLine(message)
    }
  })
}

/**
 * The MCP traffic between the agent (`send` writes to it) and the computer-use
 * server, which `start(env)` runs: first without a display, then on the one
 * `desktop()` brings up for the first tool call. The server is told the
 * handshake again after the switch.
 */
export function desktopRelay({ send, start, desktop }) {
  const handshake = []
  let server = start(null)
  let ready = null
  let switching = null

  const fromServer = (message) => {
    if (message.id !== REPLAY_ID) send(message)
  }
  const call = async (message) => {
    try {
      ready ??= await (switching ??= desktop().finally(() => {
        switching = null
      }))
    } catch (error) {
      send(toolError(message.id, error instanceof Error ? error.message : String(error)))

      return
    }
    if (server.env !== ready.env) {
      server.kill()
      server = start(ready.env)
      server.onMessage(fromServer)
      for (const line of handshake) server.send(line)
    }
    // Input waits while a person holds the desktop; looking at it does not.
    if (!LOOK_TOOLS.has(message.params?.name) && humanHolds(ready.env.XDG_RUNTIME_DIR ?? '')) {
      send(toolError(message.id, HELD))

      return
    }
    server.send(message)
  }
  let queue = Promise.resolve()

  server.onMessage(fromServer)

  return {
    /** One message from the agent, in order: calls wait for the desktop, the rest go on. */
    receive(message) {
      // A JSON-RPC batch goes as its messages, each checked as above (#5328).
      if (Array.isArray(message)) return Promise.all(message.map((each) => this.receive(each)))
      if (message.method === 'initialize') handshake.push({ ...message, id: REPLAY_ID })
      else if (message.method === 'notifications/initialized') handshake.push(message)
      queue = queue.then(() =>
        message.method === 'tools/call' ? call(message) : server.send(message),
      )

      return queue
    },
    get display() {
      return ready?.display ?? null
    },
    server: () => server,
  }
}

/** A Box's wrapper around the server, which also logs each call for the Box dashboard's activity panel. */
const BOX_PROXY = '/usr/local/bin/instabox-computer-use-proxy'

/** The computer-use server as a child process, on `env`'s display or none: through BOX_PROXY on a Box, else from PATH. */
export function computerUse(env, proxy = BOX_PROXY) {
  const [command, ...args] = existsSync(proxy)
    ? ['python3', '-I', proxy, '--', 'open-computer-use', 'mcp']
    : ['open-computer-use', 'mcp']
  const child = spawn(command, args, {
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: process.env.HOME,
      ...env,
      OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS: '1',
      NO_AT_BRIDGE: '0',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })

  return {
    env,
    child,
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    onMessage: (handle) => lines(child.stdout, handle),
    // EOF, not a signal: the runtime's stop already signals the whole process group (#4727).
    kill: () => {
      child.removeAllListeners('exit')
      child.stdin.end()
    },
  }
}

async function serve() {
  const { NUPHOS_SESSION_ID: sessionId, NUPHOS_DESKTOP_POOL: pool } = process.env

  if (!sessionId || !pool)
    throw new Error('desktop-session: NUPHOS_SESSION_ID and NUPHOS_DESKTOP_POOL are required')
  let relay
  const end = () => {
    relay?.server().kill()
    leave(pool, sessionId)
    process.exit(0)
  }
  const watched = (env) => {
    const server = computerUse(env)

    server.child.on('exit', end)

    return server
  }

  relay = desktopRelay({
    send: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
    start: watched,
    desktop: async () => {
      try {
        const env = await exclusively(pool, () => {
          join(pool, sessionId)

          return startDisplay(pool)
        })

        return { display: DISPLAY, env }
      } catch (error) {
        leave(pool, sessionId)
        throw error
      }
    },
  })
  lines(process.stdin, (message) => {
    void relay.receive(message)
  })
  // The agent closing stdin ends the session's use of the desktop.
  process.stdin.on('end', end)
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, end)
}

/**
 * Drops records whose session is gone or, opened by hand, nobody watched lately. Tears the
 * desktop down once no session uses it, and any display of this pool left from when each
 * session had its own, once that session ends. Holds the start lock, so no
 * session joins between the check and the teardown.
 */
export const reap = (pool, now = Date.now()) => exclusively(pool, () => sweep(pool, now))

function sweep(pool, now) {
  let used = false

  for (const entry of sessions(pool)) {
    const idle = entry.manual && now - entry.mtimeMs > MANUAL_IDLE_MS

    if (entry.sessionId && alive(entry.pid) && !idle) used = true
    else rmSync(entry.file, { force: true })
  }
  // Only displays this pool started: another pool on the same computer (a test, a second
  // host) must never end this one's, nor this one end its.
  const displays = new Set()

  for (const name of existsSync(pool) ? readdirSync(pool) : []) {
    const old = /^(\d+)\.(?:lock|xdg)$/u.exec(name)

    if (old) displays.add(Number(old[1]))
  }
  for (const display of displays)
    if (display === DISPLAY ? !used : display >= OLD_FIRST && !oldHeld(pool, display))
      teardown(pool, display)
}

/** Whether a session from before #5547 still runs on its own `display`; it keeps it until it ends. */
function oldHeld(pool, display) {
  try {
    return alive(JSON.parse(readFileSync(path.join(pool, `${String(display)}.lock`), 'utf8')).pid)
  } catch {
    return false
  }
}

/**
 * The desktop for `sessionId`, held by `pid` (the host) until nobody watches it.
 * If the backend stops waiting, or Xvnc fails after the record is written, it
 * stays manual and unwatched, so `reap` drops it after MANUAL_IDLE_MS.
 */
export async function open(pool, sessionId, pid) {
  await exclusively(pool, () => {
    join(pool, sessionId, pid, true)

    return startDisplay(pool)
  })

  return DISPLAY
}

const [command, argument, ...rest] = process.argv.slice(2)

if (command === 'serve') await serve()
else if (command === 'reap') await reap(argument ?? process.env.NUPHOS_DESKTOP_POOL)
else if (command === 'open')
  process.stdout.write(`${String(await open(argument, rest[0], Number(rest[1])))}\n`)
else if (command === 'list')
  process.stdout.write(
    `${JSON.stringify(listDesktops(argument ?? process.env.NUPHOS_DESKTOP_POOL))}\n`,
  )
else if (command !== undefined) {
  process.stderr.write(
    'usage: desktop-session.mjs serve | reap <pool> | list <pool> | open <pool> <sessionId> <pid>\n',
  )
  process.exit(2)
}
