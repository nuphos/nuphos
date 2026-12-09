// Process tree inspection and emergency cleanup for memory protection (> 90% host memory).
// Keeps openab, agent cores, adapters, and MCP/desktop helpers online while stopping spawned tools.

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DOCKER_STOP_GRACE_SECONDS = 5
const RUNTIME_HELPER_SCRIPTS = [
  'mcp-http-bridge.mjs',
  'desktop-session.mjs',
  'attachment-job.mjs',
  'panel-job.mjs',
  'session-home-reclaim-job.mjs',
]

export type HostProcess = {
  pid: number
  ppid: number
  args: string
  cgroup?: string
}

export type RuntimeRoot = {
  pid?: number
  scope?: string
}

function isRuntimeHelper(args: string): boolean {
  return RUNTIME_HELPER_SCRIPTS.some((script) => args.includes(script))
}

function matchesScope(cgroup: string | undefined, scopes: Set<string>): boolean {
  if (!cgroup || scopes.size === 0) return false
  for (const scope of scopes) {
    if (cgroup === scope || cgroup.endsWith(`/${scope}`)) return true
  }

  return false
}

function addSubtree(
  startPid: number,
  childrenByPid: Map<number, number[]>,
  target: Set<number>,
): void {
  const stack = [...(childrenByPid.get(startPid) ?? [])]

  while (stack.length > 0) {
    const pid = stack.pop()

    if (pid === undefined || target.has(pid)) continue
    target.add(pid)
    for (const child of childrenByPid.get(pid) ?? []) stack.push(child)
  }
}

function addAncestors(
  startPid: number,
  byPid: Map<number, HostProcess>,
  target: Set<number>,
): void {
  let cur: number | undefined = startPid

  while (cur !== undefined && !target.has(cur)) {
    target.add(cur)
    cur = byPid.get(cur)?.ppid
  }
}

function indexProcesses(processes: readonly HostProcess[]) {
  const byPid = new Map<number, HostProcess>()
  const childrenByPid = new Map<number, number[]>()

  for (const proc of processes) {
    byPid.set(proc.pid, proc)
    const list = childrenByPid.get(proc.ppid)

    if (list) list.push(proc.pid)
    else childrenByPid.set(proc.ppid, [proc.pid])
  }

  return { byPid, childrenByPid }
}

function collectCandidates(
  processes: readonly HostProcess[],
  childrenByPid: Map<number, number[]>,
  rootPids: Set<number>,
  scopes: Set<string>,
): Set<number> {
  const candidates = new Set<number>()

  for (const pid of rootPids) addSubtree(pid, childrenByPid, candidates)
  for (const proc of processes) {
    if (!rootPids.has(proc.pid) && matchesScope(proc.cgroup, scopes)) candidates.add(proc.pid)
  }

  return candidates
}

function collectProtected(
  byPid: Map<number, HostProcess>,
  childrenByPid: Map<number, number[]>,
  rootPids: Set<number>,
  candidates: Set<number>,
  selfPid: number,
): Set<number> {
  const protectedPids = new Set<number>()

  addAncestors(selfPid, byPid, protectedPids)
  for (const rootPid of rootPids) {
    protectedPids.add(rootPid)
    // Depth 1 is the ACP adapter; depth 2 is the agent CLI entrypoint it launched.
    for (const adapterPid of childrenByPid.get(rootPid) ?? []) {
      protectedPids.add(adapterPid)
      for (const workerPid of childrenByPid.get(adapterPid) ?? []) protectedPids.add(workerPid)
    }
  }
  for (const pid of candidates) {
    const proc = byPid.get(pid)

    if (!proc || !isRuntimeHelper(proc.args)) continue
    // Protecting helper ancestors preserves multi-hop workers (e.g. codex app-server, agy worker).
    addAncestors(pid, byPid, protectedPids)
    if (proc.args.includes('desktop-session.mjs')) addSubtree(pid, childrenByPid, protectedPids)
  }

  return protectedPids
}

/** Picks non-core child and orphaned processes spawned by runtimes. */
export function selectRuntimeChildTargets(
  processes: readonly HostProcess[],
  roots: readonly RuntimeRoot[],
  selfPid = process.pid,
): number[] {
  const { byPid, childrenByPid } = indexProcesses(processes)
  const rootPids = new Set(roots.flatMap((root) => (root.pid ? [root.pid] : [])))
  const scopes = new Set(roots.flatMap((root) => (root.scope ? [root.scope] : [])))
  const candidates = collectCandidates(processes, childrenByPid, rootPids, scopes)

  if (candidates.size === 0) return []
  const protectedPids = collectProtected(byPid, childrenByPid, rootPids, candidates, selfPid)

  return [...candidates].filter((pid) => !protectedPids.has(pid))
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
    const ppid = Number(stat.slice(end + 2).split(' ')[1])

    if (!Number.isFinite(ppid)) return null
    const args = cmdline.toString('utf8').replace(/\0+/gu, ' ').trim()
    const cgroup = cgroupRaw.trim().split('\n').at(-1)?.split(':').at(-1)

    return { pid, ppid, args, ...(cgroup ? { cgroup } : {}) }
  } catch {
    return null
  }
}

function parsePsLine(line: string): HostProcess | null {
  const trimmed = line.trimStart()
  const firstSpace = trimmed.indexOf(' ')

  if (firstSpace === -1) return null
  const pid = Number(trimmed.slice(0, firstSpace))
  const afterPid = trimmed.slice(firstSpace).trimStart()
  const secondSpace = afterPid.indexOf(' ')
  const ppid = Number(secondSpace === -1 ? afterPid : afterPid.slice(0, secondSpace))

  if (!Number.isFinite(pid) || !Number.isFinite(ppid)) return null
  const args = secondSpace === -1 ? '' : afterPid.slice(secondSpace).trimStart()

  return { pid, ppid, args }
}

export async function listHostProcesses(): Promise<HostProcess[]> {
  if (process.platform === 'linux') {
    const entries = await readdir('/proc').catch(() => [])
    const pids = entries.filter((name) => /^\d+$/u.test(name)).map(Number)
    const results = await Promise.all(pids.map(readLinuxProcess))

    return results.filter((proc): proc is HostProcess => proc !== null)
  }
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid=,args='], {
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

export function signalProcess(pid: number, signal: 'SIGTERM' | 'SIGKILL' | 0): boolean {
  try {
    process.kill(pid, signal)

    return true
  } catch {
    return false
  }
}

export async function stopRunningDockerContainers(): Promise<number> {
  const listed = await execFileAsync('docker', ['ps', '-q'], {
    encoding: 'utf8',
    timeout: 10_000,
  }).catch(() => null)
  const ids = (listed?.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  if (ids.length === 0) return 0
  await execFileAsync('docker', ['stop', '--time', String(DOCKER_STOP_GRACE_SECONDS), ...ids], {
    encoding: 'utf8',
    timeout: 30_000,
  }).catch(() => null)

  return ids.length
}

const KILL_GRACE_MS = 2_000

export async function terminateRuntimeChildren(
  roots: readonly RuntimeRoot[],
  deps: {
    selfPid?: number
    listProcesses?: () => Promise<HostProcess[]>
    signal?: (pid: number, sig: 'SIGTERM' | 'SIGKILL' | 0) => boolean
    waitMs: (ms: number) => Promise<void>
  },
): Promise<number> {
  if (roots.length === 0) return 0
  const listProcesses = deps.listProcesses ?? listHostProcesses
  const signal = deps.signal ?? signalProcess
  const targets = selectRuntimeChildTargets(await listProcesses(), roots, deps.selfPid)

  if (targets.length === 0) return 0
  let sent = 0

  for (const pid of targets) {
    if (signal(pid, 'SIGTERM')) sent++
  }
  if (sent === 0) return 0
  await deps.waitMs(KILL_GRACE_MS)
  for (const pid of targets) {
    if (signal(pid, 0)) signal(pid, 'SIGKILL')
  }

  return sent
}
