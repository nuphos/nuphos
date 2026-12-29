// One desktop per Linux computer (#5547): the agents' env names the wrapper Claude
// runs as each session's `nuphos-desktop` MCP server (desktop-session.mjs), all on
// the same display, which stays up until the computer restarts and starts again
// on the next session's first desktop call.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, watch } from 'node:fs'
import { connect } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import type { ChildProcess } from 'node:child_process'

export type SessionDesktop = { display: number; sessionId: string }

/** The display desktop-session.mjs runs the computer's desktop on; keep the two in step. */
const DISPLAY = 1000

/** The record that `sessionId` uses this computer's desktop (desktop-session.mjs, mac-screen.ts). */
export const sessionFile = (pool: string, sessionId: string) =>
  path.join(pool, `${encodeURIComponent(sessionId)}.session`)

/** Whether a desktop's host takes connections on `socket`. */
export function listening(socket: string): Promise<boolean> {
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

/** The same, but a `host` that still runs without listening (it is starting or ending) gets a second first. */
export async function settled(socket: string, host?: ChildProcess): Promise<boolean> {
  for (let tries = 10; tries && host?.exitCode === null && host.signalCode === null; tries--) {
    if (await listening(socket)) return true
    await sleep(100)
  }

  return listening(socket)
}

/** The desktop, once per session using it, as the wrapper lists them from its records. */
export function listDesktops(wrapper: string, pool: string): SessionDesktop[] {
  const out = spawnSync(process.execPath, [wrapper, 'list', pool], {
    encoding: 'utf8',
    timeout: 5_000,
  })

  try {
    const parsed = JSON.parse(out.stdout) as { display: number; sessionId: string }[]

    return parsed.map(({ display, sessionId }) => ({ display, sessionId }))
  } catch {
    return []
  }
}

/** The computer-use proxy forgets a human owner this long after their last renewal (vnc-stream.ts); desktop-session.mjs reads the same hold. */
const HUMAN_HOLD_MS = 30_000

export const HELD =
  'A person has taken over this computer’s desktop, so the browser waits too. Do not retry now: end your turn, and continue when you are told they handed it back.'

/**
 * Whether a person holds the computer's desktop right now, read from the control file
 * the desktop stream renews while they do (vnc-stream.ts). Every agent's other input,
 * its headless browser, waits for them as the desktop does.
 */
export function humanHolds(pool: string, now = Date.now()): boolean {
  try {
    const control = path.join(pool, `${String(DISPLAY)}.xdg`, 'instabox-control')
    const [owner, , since] = readFileSync(control, 'utf8').trim().split(' ')

    return owner === 'human' && now - Number(since) * 1000 < HUMAN_HOLD_MS
  } catch {
    // No desktop, or it ended as we read.
    return false
  }
}

/** What the tunnel status says about this computer's desktops: who holds which, that it opens them on request, and whether it serves them over WebRTC. */
export function desktopStatus(wrapper: string, pool: string, webrtc = false) {
  return { desktops: listDesktops(wrapper, pool), desktopOpen: true, webrtc }
}

/** Opens the computer's desktop for `sessionId` by hand, or for a `computer` card. */
export function openDesktop(wrapper: string, pool: string, sessionId: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wrapper, 'open', pool, sessionId], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''

    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString()
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      const display = Number(out.trim())

      if (code === 0 && Number.isInteger(display)) resolve(display)
      else reject(new Error(/Error: (.+)/u.exec(err)?.[1] ?? 'The desktop did not start'))
    })
  })
}

/** The backend's one-shot requests: agent instances, and a desktop the owner opens by hand. */
export function withDesktopRequests(
  open: (sessionId: string) => Promise<number>,
  instances?: (request: unknown) => Promise<unknown>,
): (request: unknown) => Promise<unknown> {
  return (request) => {
    const { method, sessionId } = (request ?? {}) as { method?: unknown; sessionId?: unknown }

    if (method !== 'desktop')
      return instances?.(request) ?? Promise.reject(new Error('Instance management unavailable'))
    if (typeof sessionId !== 'string' || !sessionId)
      return Promise.reject(new Error('A desktop needs its session'))

    return open(sessionId).then((display) => ({ display }))
  }
}

/** What desktop-session.mjs runs the desktop with, and what to install for it. */
const DESKTOP_NEEDS = {
  Xvnc: 'tigervnc-standalone-server',
  'xfce4-session': 'xfce4',
  // Its Linux runtime reads apps through AT-SPI.
  'open-computer-use':
    'npm install -g open-computer-use (with python3-gi, gir1.2-atspi-2.0 and at-spi2-core)',
}

/** Whether `command` is in one of PATH's directories. */
export const onPath = (command: string, PATH = process.env.PATH ?? '') =>
  PATH.split(path.delimiter).some((dir) => dir && existsSync(path.join(dir, command)))

/** What this computer lacks, of DESKTOP_NEEDS, to host desktops. */
export function missingForDesktops(PATH = process.env.PATH ?? ''): string[] {
  return Object.entries(DESKTOP_NEEDS)
    .filter(([command]) => !onPath(command, PATH))
    .map(([, install]) => install)
}

/** Returns the pool directory, or null where this computer cannot host desktops. */
// TODO(team Box): a Box shared by a team runs every session as the same OS user,
// so this pool must stay off there until sessions get Unix users of their own.
export function enableDesktopPool(bundleRoot: string, dataDir: string): string | null {
  const wrapper = path.join(bundleRoot, 'desktop-session.mjs')

  if (process.platform !== 'linux' || !existsSync(wrapper)) return null
  const missing = missingForDesktops()

  if (missing.length > 0) {
    console.log(
      `To hand this computer's screen to you for a sign-in, install: ${missing.join(', ')}.`,
    )

    return null
  }
  const pool = path.join(dataDir, 'desktops')

  process.env.NUPHOS_DESKTOP_SESSION = wrapper
  process.env.NUPHOS_DESKTOP_POOL = pool

  return pool
}

/** Calls `changed` (debounced) whenever a session starts or stops using the desktop. */
export function watchDesktops(pool: string, changed: () => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined

  mkdirSync(pool, { recursive: true, mode: 0o700 })
  watch(pool, () => {
    clearTimeout(timer)
    timer = setTimeout(changed, 300)
  }).unref()
}
