// OS process inspection, Docker stop, and openab idle-reclaim RPC helpers for memory protection.

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

import type { RunningRuntime } from './controller-types.ts'
import type { LocalAgentProvider } from './providers.ts'
import type { SocketLike } from './tunnel-streams.ts'

const execFileAsync = promisify(execFile)

const DOCKER_STOP_GRACE_SECONDS = 5
const LINUX_PAGE_BYTES = 4096

export const MIN_IDLE_RECLAIM_SECS = 60

export type HostProcess = {
  pid: number
  ppid: number
  args: string
  cgroup?: string
  rssBytes?: number
  startTime?: string
}

export type RuntimeRoot = {
  pid?: number
  scope?: string
  provider?: LocalAgentProvider
}

export function sameProcessIdentity(expected: HostProcess, current: HostProcess | null): boolean {
  if (current?.pid !== expected.pid) return false
  if (expected.startTime !== undefined && current.startTime !== undefined)
    return expected.startTime === current.startTime

  return expected.ppid === current.ppid && expected.args === current.args
}

async function readLinuxProcess(pid: number): Promise<HostProcess | null> {
  const base = `/proc/${String(pid)}`

  try {
    const [stat, cmdline, cgroupRaw] = await Promise.all([
      readFile(`${base}/stat`, 'utf8'),
      readFile(`${base}/cmdline`).catch(() => Buffer.alloc(0)),
      readFile(`${base}/cgroup`, 'utf8').catch(() => ''),
    ])
    const end = stat.lastIndexOf(')')

    if (end === -1) return null
    const fields = stat.slice(end + 2).split(' ')

    if (fields[0] === 'Z' || fields[0] === 'X') return null
    const ppid = Number(fields[1])
    const startTime = fields[19]
    const rssPages = Number(fields[21])

    if (!Number.isFinite(ppid)) return null
    const args = cmdline.toString('utf8').replace(/\0+/gu, ' ').trim()
    const cgroup = cgroupRaw.trim().split('\n').at(-1)?.split(':').at(-1)
    const rssBytes = Number.isFinite(rssPages) ? rssPages * LINUX_PAGE_BYTES : undefined

    return { pid, ppid, args, ...(cgroup ? { cgroup } : {}), startTime, rssBytes }
  } catch {
    return null
  }
}

function parsePsLine(line: string): HostProcess | null {
  const parts = line.trim().split(/\s+/u)

  if (parts.length < 3) return null
  const pid = Number(parts[0])
  const ppid = Number(parts[1])
  const rssKib = Number(parts[2])

  if (!Number.isFinite(pid) || !Number.isFinite(ppid)) return null
  const args = parts.slice(3).join(' ')
  const rssBytes = Number.isFinite(rssKib) ? rssKib * 1024 : undefined

  return { pid, ppid, args, rssBytes }
}

export async function readHostProcess(pid: number): Promise<HostProcess | null> {
  if (process.platform === 'linux') return readLinuxProcess(pid)
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync(
      '/bin/ps',
      ['-o', 'pid=,ppid=,rss=,args=', '-p', String(pid)],
      { encoding: 'utf8', timeout: 2_000 },
    ).catch(() => ({ stdout: '' }))

    return parsePsLine(stdout.trim().split('\n')[0] ?? '')
  }

  return null
}

export async function listHostProcesses(): Promise<HostProcess[]> {
  if (process.platform === 'linux') {
    const entries = await readdir('/proc').catch(() => [])
    const results = await Promise.all(
      entries.filter((name) => /^\d+$/u.test(name)).map((n) => readLinuxProcess(Number(n))),
    )

    return results.filter((proc): proc is HostProcess => proc !== null)
  }
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,args='], {
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: 4 * 1024 * 1024,
    }).catch(() => ({ stdout: '' }))

    return stdout
      .split('\n')
      .map(parsePsLine)
      .filter((proc): proc is HostProcess => proc !== null)
  }

  return []
}

export function signalProcess(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean {
  try {
    process.kill(pid, signal)

    return true
  } catch {
    return false
  }
}

export async function stopRunningDockerContainers(
  run: typeof execFileAsync = execFileAsync,
): Promise<number> {
  const listed = await run('docker', ['ps', '-q'], { encoding: 'utf8', timeout: 10_000 }).catch(
    () => null,
  )
  const ids = (listed?.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  if (ids.length === 0) return 0
  await run('docker', ['stop', '--time', String(DOCKER_STOP_GRACE_SECONDS), ...ids], {
    encoding: 'utf8',
    timeout: 30_000,
  }).catch(() => null)

  return ids.length
}

/** Asks one openab over its control socket to suspend its oldest idle, resumable worker. */
export function askReclaimIdle(
  socket: SocketLike,
  minIdleSecs = MIN_IDLE_RECLAIM_SECS,
  timeoutMs = 3_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (reclaimed: boolean) => {
      resolve(reclaimed)
      clearTimeout(timer)
      socket.close()
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    const call = (id: number, method: string, params: object) =>
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))

    socket.addEventListener('open', () => call(1, 'initialize', { protocolVersion: 1 }))
    socket.addEventListener('message', ({ data }) => {
      let reply: { id?: unknown; result?: { reclaimed?: unknown }; error?: unknown }

      try {
        reply = JSON.parse(String(data)) as typeof reply
      } catch {
        return
      }
      if (reply.error) done(false)
      else if (reply.id === 1) call(2, '_openab/runtime/reclaim_idle', { minIdleSecs })
      else if (reply.id === 2) done(reply.result?.reclaimed === true)
    })
    socket.addEventListener('close', () => done(false))
    socket.addEventListener('error', () => done(false))
  })
}

export const reclaimIdleRuntime = (runtime: RunningRuntime, minIdleSecs = MIN_IDLE_RECLAIM_SECS) =>
  askReclaimIdle(
    new WebSocket(`ws://127.0.0.1:${String(runtime.port)}/acp`, [
      `openab.bearer.${runtime.controlKey}`,
      'acp.v1',
    ]),
    minIdleSecs,
  )

export type RuntimeStatusShape = {
  agents: Partial<Record<LocalAgentProvider, unknown>>
  instances?: { provider: LocalAgentProvider; instanceId: string }[]
}

export function collectRunningRuntimes(
  status: RuntimeStatusShape,
  lookup: (provider: LocalAgentProvider, instanceId?: string) => RunningRuntime | null,
): RunningRuntime[] {
  const keys: { provider: LocalAgentProvider; instanceId?: string }[] = [
    ...Object.keys(status.agents).map((provider) => ({ provider: provider as LocalAgentProvider })),
    ...(status.instances ?? []),
  ]

  return keys.flatMap(({ provider, instanceId }) => {
    const running = lookup(provider, instanceId)

    return running ? [running] : []
  })
}

export const INITIAL_BACKOFF_MS = 30_000
export const MAX_BACKOFF_MS = 300_000

export type BackoffSlot = { until: number; delayMs: number }

export type MemoryProtectionBackoff = {
  idle: BackoffSlot
  emergency: BackoffSlot
  critical: BackoffSlot
}

export const createMemoryBackoff = (): MemoryProtectionBackoff => ({
  idle: { until: 0, delayMs: 0 },
  emergency: { until: 0, delayMs: 0 },
  critical: { until: 0, delayMs: 0 },
})

export function advanceBackoff(slot: BackoffSlot, now: number): void {
  slot.delayMs =
    slot.delayMs === 0 ? INITIAL_BACKOFF_MS : Math.min(slot.delayMs * 2, MAX_BACKOFF_MS)
  slot.until = now + slot.delayMs
}

export function resetBackoff(backoff: MemoryProtectionBackoff): void {
  for (const slot of [backoff.idle, backoff.emergency, backoff.critical]) {
    slot.delayMs = 0
    slot.until = 0
  }
}
