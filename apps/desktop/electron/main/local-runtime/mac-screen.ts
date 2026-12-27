// A Mac's own screen as a conversation's desktop. The bundle's mac-screen-host
// serves it as display 0 on a unix socket in the pool: ScreenCaptureKit and
// VideoToolbox H.264 over RFB with security None, so no Mac account is asked
// for; only the Mac's owner reaches it, through the authenticated relay, and
// the stream also refuses any viewer who is not the account signed in here. The
// host takes connections only from this process, exits a minute
// after its last viewer leaves or as soon as this process does, and opening the
// screen starts it again. It needs Screen Recording and Accessibility for
// Nuphos. There is one screen, and every conversation on this computer shows the
// same one (#5547). Opening it records the session the way a Box's desktop does
// (desktop-session.mjs), and the stream touches that record every minute while
// someone watches; one nobody has watched for IDLE_MS is dropped, and a stream
// whose record went ends (vnc-stream.ts). Unlike a Box, nothing pauses the
// agent's input tools here while the owner has the screen.
//
// A Linux computer on an X11 session hands its own screen over the same way, with
// TigerVNC's x0vncserver as the host (#5321). Wayland is not supported yet.
//
// Windows has no host to bundle, so the app serves its own screen from this process instead
// (windows-screen.ts): there is no socket and nothing to start, and everything else here — the
// record, the owner check, the handover, the idle screen — is the same.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import path from 'node:path'

import { onPath, sessionFile, watchDesktops, withDesktopRequests } from './desktop-pool.ts'
import { RtcHost } from './rtc-host.ts'
import { VncStream } from './vnc-stream.ts'
import { WindowsScreen } from './windows-screen.ts'

import type { ChildProcess } from 'node:child_process'
import type { LocalRuntimeTunnelStatus } from './tunnel-protocol.ts'

const SCREEN = 0
const START_MS = 5_000
/** Three missed touches from vnc-stream.ts: nobody watches. */
const IDLE_MS = 3 * 60_000

export const screenSocket = (pool: string) => path.join(pool, `${String(SCREEN)}.sock`)

/**
 * The Linux host: TigerVNC's x0vncserver on this X11 session's display. Debian and Ubuntu
 * name the server X0tigervnc and put a perl wrapper that forks it into the background
 * at x0vncserver, so the server itself is run where it exists.
 */
const X11_HOSTS = ['X0tigervnc', 'x0vncserver']
const x11Host = (PATH?: string) => X11_HOSTS.find((command) => onPath(command, PATH))

/** Whether this is a Linux computer whose own X11 screen x0vncserver can serve; one with a desktop pool shows that instead (desktop-pool.ts). */
export const linuxScreen = (env = process.env) =>
  Boolean(env.DISPLAY) &&
  !env.WAYLAND_DISPLAY &&
  !env.NUPHOS_DESKTOP_POOL &&
  Boolean(x11Host(env.PATH))

/**
 * Whether this computer has an own screen to hand over: a Mac, a Linux computer on X11, or
 * Windows under the app, which serves its screen itself and so cannot do it from the CLI.
 */
const ownScreen = (platform: string, env: NodeJS.ProcessEnv, versions: NodeJS.ProcessVersions) =>
  platform === 'darwin' ||
  (platform === 'linux' && linuxScreen(env)) ||
  (platform === 'win32' && Boolean(versions.electron))

/**
 * The pool directory for this computer's own screen, or null where there is none
 * to hand over. `changed` runs when the screen changes hands or goes idle.
 */
export function enableMacScreen(
  dataDir: string,
  changed: () => void,
  platform = process.platform,
  env = process.env,
  versions = process.versions,
): string | null {
  if (!ownScreen(platform, env, versions)) return null
  const pool = path.join(dataDir, 'desktops')

  watchDesktops(pool, changed)
  // Drops idle records; the watcher then reports them gone.
  setInterval(() => viewers(pool), 60_000).unref()

  return pool
}

/** The sessions the screen is open for; a record nobody has watched through for IDLE_MS is dropped. */
function viewers(pool: string, now = Date.now()): string[] {
  return readdirSync(pool).flatMap((name) => {
    const file = path.join(pool, name)

    try {
      if (!name.endsWith('.session')) return []
      if (now - statSync(file).mtimeMs <= IDLE_MS)
        return [(JSON.parse(readFileSync(file, 'utf8')) as { sessionId: string }).sessionId]
      rmSync(file, { force: true })
    } catch {
      // Dropped meanwhile.
    }

    return []
  })
}

/** What the tunnel status says: the screen once per session it is open for, that it opens on request, and that it is this computer's own. */
export function macScreenStatus(pool: string, now = Date.now()) {
  return {
    desktops: viewers(pool, now).map((sessionId) => ({ display: SCREEN, sessionId })),
    desktopOpen: true,
    ownScreen: true,
  }
}

function listening(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect(socket)
    const done = (on: boolean) => {
      probe.destroy()
      resolve(on)
    }

    probe.once('connect', () => done(true))
    probe.once('error', () => done(false))
  })
}

let host: ChildProcess | undefined

/** The Mac host's exit code after macOS's Stop Sharing. */
const STOPPED = 3
/** Longer than a viewer still open waits between its own reconnections. */
const STOPPED_MS = 60_000
let stoppedUntil = 0

/**
 * Starts the bundle's host for this screen unless one already listens; rejects with its reason.
 * `ownPermissions`: the host holds Screen Recording and Accessibility itself, not whoever started this process.
 */
export async function startHost(
  pool: string,
  binary: string,
  ownPermissions = false,
): Promise<void> {
  const socket = screenSocket(pool)

  if (await listening(socket)) return
  // Whoever stopped sharing on this Mac must not see it start again because a viewer reconnects:
  // it takes someone opening the screen once those attempts have ended.
  if (Date.now() < stoppedUntil) {
    stoppedUntil = Date.now() + STOPPED_MS
    throw new Error('Screen sharing was stopped on this Mac. Open it again in a minute.')
  }
  host?.kill()
  // x0vncserver serves $DISPLAY on the socket alone, with no VNC password: as with
  // the Mac's host, only this process connects (0600), and it exits a minute
  // after its last viewer leaves.
  const args = X11_HOSTS.includes(path.basename(binary))
    ? [
        '-rfbunixpath',
        socket,
        '-rfbunixmode',
        '0600',
        '-rfbport',
        '-1',
        '-SecurityTypes',
        'None',
        '-MaxDisconnectionTime',
        '60',
      ]
    : ownPermissions
      ? [socket, '--own-permissions']
      : [socket]
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''

  host = child
  child.once('exit', (code) => {
    if (code === STOPPED) stoppedUntil = Date.now() + STOPPED_MS
  })
  const collect = (chunk: Buffer) => {
    output += chunk.toString()
  }

  child.stdout?.on('data', collect)
  child.stderr?.on('data', collect)
  await new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(
      () => finish(new Error('This computer’s screen did not start in time.')),
      START_MS,
    )
    const exited = () =>
      finish(
        new Error(
          output.replace(/^mac-screen-host: /mu, '').trim() ||
            'This computer’s screen could not start.',
        ),
      )
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      child.off('exit', exited)
      if (error) reject(error)
      else resolve()
    }
    const poll = () => {
      if (!settled) void listening(socket).then((on) => (on ? finish() : setTimeout(poll, 100)))
    }

    child.once('exit', exited)
    child.once('error', (error) => finish(error))
    poll()
  })
}

/** Stops the host this process started, when the app quits. */
export function stopHost(): void {
  host?.kill()
  host = undefined
}

process.once('exit', stopHost)

/** Opens the screen for `sessionId` once its host runs. */
export async function openMacScreen(
  pool: string,
  sessionId: string,
  start: () => Promise<void>,
): Promise<number> {
  await start()
  writeFileSync(sessionFile(pool, sessionId), JSON.stringify({ sessionId, since: Date.now() }), {
    mode: 0o600,
  })

  return SCREEN
}

/**
 * The screen host: a Mac's bundled binary, TigerVNC's on Linux, or on Windows the bundled Cua
 * Driver, which the app's own screen takes its viewer's pointer and keys to (windows-screen.ts).
 */
export const screenHost = (
  bundleRoot: string,
  platform = process.platform,
  PATH = process.env.PATH,
) =>
  platform === 'linux'
    ? (x11Host(PATH) ?? 'x0vncserver')
    : path.join(bundleRoot, platform === 'win32' ? 'cua-driver.exe' : 'mac-screen-host')

/** The CLI's screen host: screenHost, a Mac's holding its own permissions, or e2e's stand-in. */
export function cliMacScreenHost(
  bundleRoot: string,
  owner: () => string | null,
  standIn = process.env.NUPHOS_E2E_MAC_SCREEN_HOST,
) {
  return {
    binary: () => standIn || screenHost(bundleRoot),
    handOver: (human: boolean) =>
      console.log(human ? 'A viewer took the screen.' : 'The viewer let go.'),
    owner,
    ownPermissions: true,
  }
}

/** The tunnel's deps that show this Mac's screen: its stream, its open request, and its status. */
export function macScreenDeps(
  pool: string,
  status: () => LocalRuntimeTunnelStatus,
  host: {
    binary: () => string
    /** A viewer took the screen over (true) or handed it back (false): the Mac says so on screen. */
    handOver?: (human: boolean) => void
    /** The account signed in on this Mac: the only viewer its screen admits. */
    owner: () => string | null
    /** The CLI's: the host asks for its own permissions (see startHost). */
    ownPermissions?: boolean
    /** Asks whoever sits at this Mac for what the host needs; macOS shows no prompt the host itself asks for. */
    ask?: () => void
  },
  instances?: (request: unknown) => Promise<unknown>,
  platform = process.platform,
) {
  // Windows serves its screen in this process: there is no host to start, and a viewer's
  // connection is that screen itself.
  const windows = platform === 'win32'
  // A Mac's screen host sends H.264, which the bundle's rtc-host offers over WebRTC as it is.
  const rtcHost = () => path.join(path.dirname(host.binary()), 'rtc-host')
  const webrtc = () => platform === 'darwin' && existsSync(rtcHost())

  return {
    instances: withDesktopRequests(
      (sessionId) =>
        openMacScreen(pool, sessionId, () => {
          host.ask?.()

          return windows ? Promise.resolve() : startHost(pool, host.binary(), host.ownPermissions)
        }),
      instances,
    ),
    connectVnc: () =>
      new VncStream(
        pool,
        () => (windows ? new WindowsScreen(host.binary()) : connect(screenSocket(pool))),
        host.handOver,
        host.owner,
        webrtc() ? () => new RtcHost(rtcHost()) : undefined,
      ),
    status: () => ({ ...status(), ...macScreenStatus(pool), webrtc: webrtc() }),
  }
}
