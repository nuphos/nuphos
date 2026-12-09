// Process tree target selection and termination for memory protection (> 90% and > 95%).
// Positively identifies agent cores and MCP servers, verifies PID identity, and stops largest RSS first.

import {
  listHostProcesses,
  readHostProcess,
  sameProcessIdentity,
  signalProcess,
  stopRunningDockerContainers,
} from './memory-protection-host.ts'

import type { HostProcess, RuntimeRoot } from './memory-protection-host.ts'
import type { LocalAgentProvider } from './providers.ts'

export { sameProcessIdentity, stopRunningDockerContainers }
export type { HostProcess, RuntimeRoot }

const KILL_GRACE_MS = 2_000
const OPENAB_STOP_GRACE_MS = 5_000
const RUNTIME_HELPER_SCRIPTS = [
  'mcp-http-bridge.mjs',
  'desktop-session.mjs',
  'attachment-job.mjs',
  'panel-job.mjs',
  'session-home-reclaim-job.mjs',
]
const SHELL_BASENAMES = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh'])

function isRuntimeHelper(args: string): boolean {
  return RUNTIME_HELPER_SCRIPTS.some((script) => args.includes(script))
}

function isMultiHopWorker(args: string, provider?: LocalAgentProvider): boolean {
  if ((provider === 'codex' || !provider) && /\bcodex(?:-code-mode)?\b/iu.test(args)) return true
  if ((provider === 'antigravity' || !provider) && /\bagy\b/iu.test(args)) return true

  return false
}

function isStdioMcpServer(args: string): boolean {
  const firstToken = args.trim().split(/\s+/u)[0] ?? ''
  const base = firstToken.split('/').at(-1) ?? ''

  if (SHELL_BASENAMES.has(base)) return false
  if (isRuntimeHelper(args) || args.includes('open-computer-use')) return true

  return /(?:@modelcontextprotocol\/|mcp[-_]server|[/-]mcp(?:\s|$)|\bmcp\b(?:\s|$))/iu.test(args)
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

type ProcessIndex = ReturnType<typeof indexProcesses>

function collectEntryCorePids(
  adapterPid: number,
  provider: LocalAgentProvider | undefined,
  index: ProcessIndex,
  protectedPids: Set<number>,
  corePids: Set<number>,
): void {
  const queue = [...(index.childrenByPid.get(adapterPid) ?? [])]

  for (const entryPid of queue) {
    protectedPids.add(entryPid)
    corePids.add(entryPid)
  }
  while (queue.length > 0) {
    const parentPid = queue.pop()

    if (parentPid === undefined) continue
    for (const subPid of index.childrenByPid.get(parentPid) ?? []) {
      const sub = index.byPid.get(subPid)

      if (!sub || corePids.has(subPid) || !isMultiHopWorker(sub.args, provider)) continue
      protectedPids.add(subPid)
      corePids.add(subPid)
      queue.push(subPid)
    }
  }
}

function collectCorePids(
  roots: readonly RuntimeRoot[],
  index: ProcessIndex,
  protectedPids: Set<number>,
): Set<number> {
  const corePids = new Set<number>()

  for (const root of roots) {
    if (!root.pid) continue
    protectedPids.add(root.pid)
    for (const adapterPid of index.childrenByPid.get(root.pid) ?? []) {
      protectedPids.add(adapterPid)
      collectEntryCorePids(adapterPid, root.provider, index, protectedPids, corePids)
    }
  }

  return corePids
}

function collectProtected(
  roots: readonly RuntimeRoot[],
  index: ProcessIndex,
  candidates: Set<number>,
  selfPid: number,
): Set<number> {
  const protectedPids = new Set<number>()

  addAncestors(selfPid, index.byPid, protectedPids)
  const corePids = collectCorePids(roots, index, protectedPids)

  for (const corePid of corePids) {
    for (const childPid of index.childrenByPid.get(corePid) ?? []) {
      const child = index.byPid.get(childPid)

      if (child && isStdioMcpServer(child.args)) {
        protectedPids.add(childPid)
        addSubtree(childPid, index.childrenByPid, protectedPids)
      }
    }
  }
  for (const pid of candidates) {
    const proc = index.byPid.get(pid)

    if (!proc || !isRuntimeHelper(proc.args)) continue
    addAncestors(pid, index.byPid, protectedPids)
    if (proc.args.includes('desktop-session.mjs'))
      addSubtree(pid, index.childrenByPid, protectedPids)
  }

  return protectedPids
}

/** Picks non-core child and orphaned runtime processes, ordered largest RSS first. */
export function selectRuntimeChildTargets(
  processes: readonly HostProcess[],
  roots: readonly RuntimeRoot[],
  selfPid = process.pid,
): HostProcess[] {
  const index = indexProcesses(processes)
  const rootPids = new Set(roots.flatMap((root) => (root.pid ? [root.pid] : [])))
  const scopes = new Set(roots.flatMap((root) => (root.scope ? [root.scope] : [])))
  const candidates = new Set<number>()

  for (const pid of rootPids) addSubtree(pid, index.childrenByPid, candidates)
  for (const proc of processes) {
    if (!rootPids.has(proc.pid) && matchesScope(proc.cgroup, scopes)) candidates.add(proc.pid)
  }
  if (candidates.size === 0) return []
  const protectedPids = collectProtected(roots, index, candidates, selfPid)

  return [...candidates]
    .filter((pid) => !protectedPids.has(pid))
    .map((pid) => index.byPid.get(pid))
    .filter((proc): proc is HostProcess => proc !== undefined)
    .toSorted((a, b) => (b.rssBytes ?? 0) - (a.rssBytes ?? 0))
}

/** Terminates largest-RSS targets first, verifying PID identity before SIGTERM and SIGKILL. */
export async function terminateRuntimeChildren(
  roots: readonly RuntimeRoot[],
  deps: {
    selfPid?: number
    listProcesses?: () => Promise<HostProcess[]>
    readProcess?: (pid: number) => Promise<HostProcess | null>
    signal?: (pid: number, sig: 'SIGTERM' | 'SIGKILL') => boolean
    readMemoryPercent: () => Promise<number | null>
    stopAtPercent: number
    waitMs: (ms: number) => Promise<void>
  },
): Promise<{ killed: number; percent: number | null }> {
  if (roots.length === 0) return { killed: 0, percent: null }
  const targets = selectRuntimeChildTargets(
    await (deps.listProcesses ?? listHostProcesses)(),
    roots,
    deps.selfPid,
  )
  const readProcess = deps.readProcess ?? readHostProcess
  const signal = deps.signal ?? signalProcess
  let killed = 0
  let percent: number | null = null

  for (const target of targets) {
    if (!sameProcessIdentity(target, await readProcess(target.pid))) continue
    if (!signal(target.pid, 'SIGTERM')) continue
    killed++
    await deps.waitMs(KILL_GRACE_MS)
    if (sameProcessIdentity(target, await readProcess(target.pid))) signal(target.pid, 'SIGKILL')
    percent = await deps.readMemoryPercent()
    if (percent !== null && percent <= deps.stopAtPercent) break
  }

  return { killed, percent }
}

function isOwnedOpenab(proc: HostProcess | null, selfPid: number): proc is HostProcess {
  return proc !== null && proc.ppid === selfPid && /\bopenab\b/iu.test(proc.args)
}

/** Stops all openab runtimes on > 95% memory; openab saves sessions on SIGTERM and restarts clean. */
export async function terminateOpenabRuntimes(
  roots: readonly RuntimeRoot[],
  deps: {
    selfPid?: number
    readProcess?: (pid: number) => Promise<HostProcess | null>
    signal?: (pid: number, sig: 'SIGTERM' | 'SIGKILL') => boolean
    waitMs: (ms: number) => Promise<void>
  },
): Promise<number> {
  const selfPid = deps.selfPid ?? process.pid
  const readProcess = deps.readProcess ?? readHostProcess
  const signal = deps.signal ?? signalProcess
  const targets: HostProcess[] = []

  for (const root of roots) {
    if (!root.pid) continue
    const proc = await readProcess(root.pid)

    if (isOwnedOpenab(proc, selfPid) && signal(proc.pid, 'SIGTERM')) targets.push(proc)
  }
  if (targets.length === 0) return 0
  await deps.waitMs(OPENAB_STOP_GRACE_MS)
  for (const target of targets) {
    if (sameProcessIdentity(target, await readProcess(target.pid))) signal(target.pid, 'SIGKILL')
  }

  return targets.length
}
