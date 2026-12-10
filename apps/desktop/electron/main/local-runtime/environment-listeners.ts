import { execFile } from 'node:child_process'
import { readFile, readdir, readlink } from 'node:fs/promises'

import {
  parseLsofCwd,
  parseLsofListeners,
  parseProcNetTCP,
  parsePsArgs,
} from './environment-parse.ts'
import { EnvironmentError } from './environment-types.ts'

import type { Listener, ProcessInfo } from './environment-parse.ts'

const LIST_TIMEOUT_MS = 10_000

/** TCP listeners on this machine. Windows has no scan yet, matching a host
 *  where process groups are not available either. */
export function listListeners(signal?: AbortSignal): Promise<Listener[]> {
  if (process.platform === 'darwin') return listDarwin(signal)
  if (process.platform === 'linux') return listLinux(signal)

  return Promise.resolve([])
}

export function inspectProcesses(
  pids: number[],
  signal?: AbortSignal,
): Promise<Map<number, ProcessInfo>> {
  if (pids.length === 0) return Promise.resolve(new Map<number, ProcessInfo>())
  if (process.platform === 'darwin') return inspectDarwin(pids, signal)
  if (process.platform === 'linux') return inspectLinux(pids)

  return Promise.resolve(new Map<number, ProcessInfo>())
}

/** Brings the app at `pid` forward when it is still the app at `bundle`. */
export async function focusApp(pid: number, bundle: string, signal?: AbortSignal): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new EnvironmentError(
      'unsupported',
      'Bringing an app forward is not supported on this platform yet',
    )
  }
  const answer = (
    await commandOutput(
      'osascript',
      ['-l', 'JavaScript', '-e', FOCUS_APP, String(pid), bundle],
      signal,
    )
  ).trim()

  if (answer === 'gone') throw new EnvironmentError('gone', 'The app is no longer running')
  if (answer === 'open') await commandOutput('/usr/bin/open', [bundle], signal)
  else if (answer !== 'requested') throw new Error(`Could not bring the app forward (${answer})`)
  await new Promise((resolve) => setTimeout(resolve, 400))
  const front = (
    await commandOutput('osascript', ['-l', 'JavaScript', '-e', FRONTMOST], signal)
  ).trim()

  if (front !== String(pid)) throw new Error('macOS kept another app in front')
}

async function listDarwin(signal?: AbortSignal): Promise<Listener[]> {
  // +c 0 keeps full command names; lsof otherwise truncates them.
  const listed = await commandOutput(
    'lsof',
    ['-nP', '+c', '0', '-iTCP', '-sTCP:LISTEN', '-Fpcn'],
    signal,
    true,
  )
  const listeners = parseLsofListeners(listed)

  if (listeners.length === 0) return []
  const cwds = await workingDirectories(
    [...new Set(listeners.map((listener) => listener.pid))],
    signal,
  )

  return listeners.map((listener) => ({ ...listener, cwd: cwds.get(listener.pid) ?? '' }))
}

async function workingDirectories(
  pids: number[],
  signal?: AbortSignal,
): Promise<Map<number, string>> {
  const cwds = new Map<number, string>()

  for (let index = 0; index < pids.length; index += 200) {
    const chunk = pids.slice(index, index + 200)
    const out = await commandOutput(
      'lsof',
      ['-a', '-d', 'cwd', '-Fpn', '-p', chunk.join(',')],
      signal,
      true,
    )

    for (const [pid, cwd] of parseLsofCwd(out)) cwds.set(pid, cwd)
  }

  return cwds
}

async function listLinux(signal?: AbortSignal): Promise<Listener[]> {
  const inodes = new Map<string, number>()

  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const text = await readFile(file, 'utf8').catch(() => '')

    if (text) parseProcNetTCP(text, inodes)
  }
  if (inodes.size === 0) return []
  const names = await readdir('/proc')
  const listeners: Listener[] = []

  for (const name of names) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    listeners.push(...(await linuxListeners(name, inodes)))
  }

  return listeners
}

async function linuxListeners(name: string, inodes: Map<string, number>): Promise<Listener[]> {
  const pid = Number(name)

  if (!Number.isInteger(pid) || pid <= 0) return []
  const base = `/proc/${name}`
  const fds = await readdir(`${base}/fd`).catch(() => [])
  const ports = new Set<number>()

  for (const fd of fds) {
    const link = await readlink(`${base}/fd/${fd}`).catch(() => '')
    const port = socketPort(link, inodes)

    if (port) ports.add(port)
  }
  if (ports.size === 0) return []
  const cwd = await readlink(`${base}/cwd`).catch(() => '')
  const command = (await readFile(`${base}/comm`, 'utf8').catch(() => '')).trim()

  return [...ports].map((port) => ({ pid, port, command, cwd }))
}

function socketPort(link: string, inodes: Map<string, number>): number | undefined {
  if (!link.startsWith('socket:[') || !link.endsWith(']')) return undefined

  return inodes.get(link.slice('socket:['.length, -1))
}

async function inspectDarwin(
  pids: number[],
  signal?: AbortSignal,
): Promise<Map<number, ProcessInfo>> {
  const out = await commandOutput(
    'ps',
    ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')],
    signal,
    true,
  )
  const procs = parsePsArgs(out)
  const candidates = markAppCandidates(procs)

  if (candidates.length > 0) await nameRunningApps(procs, candidates, signal)

  return procs
}

function markAppCandidates(procs: Map<number, ProcessInfo>): string[] {
  const candidates: string[] = []

  for (const [pid, proc] of procs) {
    // Only an executable inside an app bundle can be an app.
    if (!proc.args.includes('.app/Contents/MacOS/')) continue
    proc.unsettled = true
    candidates.push(String(pid))
  }

  return candidates
}

async function nameRunningApps(
  procs: Map<number, ProcessInfo>,
  candidates: string[],
  signal?: AbortSignal,
): Promise<void> {
  let raw: string

  try {
    raw = await commandOutput(
      'osascript',
      ['-l', 'JavaScript', '-e', RUNNING_APPS, ...candidates],
      signal,
    )
  } catch {
    // Still starting, or osascript failed this once: leave them unsettled.
    return
  }
  const apps = JSON.parse(raw) as Record<string, { name?: string; bundle?: string }>

  for (const [key, app] of Object.entries(apps)) {
    const proc = procs.get(Number(key))

    if (!proc || !app.name) continue
    proc.app = app.name
    proc.bundle = app.bundle ?? ''
    proc.unsettled = false
  }
}

async function inspectLinux(pids: number[]): Promise<Map<number, ProcessInfo>> {
  const procs = new Map<number, ProcessInfo>()

  for (const pid of pids) {
    const cmdline = await readFile(`/proc/${String(pid)}/cmdline`).catch(() => null)

    if (!cmdline) continue
    procs.set(pid, {
      args: cmdline.toString('utf8').replaceAll('\0', ' ').trim(),
      app: '',
      bundle: '',
      unsettled: false,
    })
  }

  return procs
}

function commandOutput(
  command: string,
  args: string[],
  signal?: AbortSignal,
  emptyIsOk = false,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { encoding: 'utf8', timeout: LIST_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, signal },
      (error, stdout) => {
        if (!error) {
          resolve(stdout)

          return
        }
        const status = 'status' in error ? error.status : undefined

        if (emptyIsOk && status === 1) resolve(stdout)
        else reject(error instanceof Error ? error : new Error('command failed'))
      },
    )
  })
}

// AppKit through JavaScript for Automation needs neither Accessibility nor
// Automation permission. A regular policy is an app with a Dock icon.
const RUNNING_APPS = `ObjC.import('AppKit')
function run(argv) {
  const found = {}
  for (const pid of argv) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid))
    if (app.isNil() || app.activationPolicy !== $.NSApplicationActivationPolicyRegular) continue
    found[pid] = {
      name: app.localizedName.isNil() ? '' : String(app.localizedName.js),
      bundle: app.bundleURL.isNil() ? '' : String(app.bundleURL.path.js),
    }
  }
  return JSON.stringify(found)
}`

const FOCUS_APP = `ObjC.import('AppKit')
function run(argv) {
  const pid = Number(argv[0])
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid)
  if (app.isNil() || app.activationPolicy !== $.NSApplicationActivationPolicyRegular) return 'gone'
  const bundle = app.bundleURL.isNil() ? '' : String(app.bundleURL.path.js)
  if (bundle !== argv[1]) return 'gone'
  app.unhide
  const running = ObjC.unwrap($.NSWorkspace.sharedWorkspace.runningApplications)
  const twins = bundle === '' ? 0 : running.filter((other) => !other.bundleURL.isNil() && String(other.bundleURL.path.js) === bundle).length
  if (twins === 1) return 'open'
  app.activateWithOptions($.NSApplicationActivateAllWindows)
  return 'requested'
}`

const FRONTMOST = `ObjC.import('AppKit')
$.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier`
