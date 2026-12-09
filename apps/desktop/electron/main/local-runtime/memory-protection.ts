// Host-wide memory protection for local runtimes: above 80% memory it suspends idle runtime
// workers across every provider; above 90% it stops non-core child processes spawned by runtimes
// and stops running Docker containers. Enabled by default; toggled from Computer Settings.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { readHostMemoryPercent } from '../device-metrics.ts'

import {
  stopRunningDockerContainers,
  terminateRuntimeChildren,
} from './memory-protection-processes.ts'

import type { HostProcess } from './memory-protection-processes.ts'
import type { RunningRuntime } from './openab-process.ts'
import type { LocalAgentProvider } from './providers.ts'
import type { SocketLike } from './tunnel-streams.ts'

export { selectRuntimeChildTargets } from './memory-protection-processes.ts'
export type { HostProcess, RuntimeRoot } from './memory-protection-processes.ts'

export const IDLE_RECLAIM_PERCENT = 80
export const EMERGENCY_RECLAIM_PERCENT = 90
export const MEMORY_CHECK_INTERVAL_MS = 5_000
const RECHECK_WAIT_MS = 250
const MAX_IDLE_RECLAIM_PASSES = 50

export type MemoryProtectionPreferences = { enabled: boolean }

export const DEFAULT_MEMORY_PROTECTION: MemoryProtectionPreferences = { enabled: true }

export const memoryProtectionFile = (dir: string) => path.join(dir, 'memory-protection.json')

export function parseMemoryProtection(value: unknown): MemoryProtectionPreferences {
  const enabled = (value as { enabled?: unknown } | null)?.enabled

  if (typeof enabled !== 'boolean') throw new Error('Invalid memory protection preferences')

  return { enabled }
}

export function readMemoryProtection(dir: string): MemoryProtectionPreferences {
  try {
    return parseMemoryProtection(JSON.parse(readFileSync(memoryProtectionFile(dir), 'utf8')))
  } catch {
    return { ...DEFAULT_MEMORY_PROTECTION }
  }
}

export function writeMemoryProtection(dir: string, value: unknown): MemoryProtectionPreferences {
  const next = parseMemoryProtection(value)

  mkdirSync(dir, { recursive: true })
  writeFileSync(memoryProtectionFile(dir), JSON.stringify(next))

  return next
}

export function withMemoryProtection<S extends object>(
  status: () => S,
  instances: ((request: unknown) => Promise<unknown>) | undefined,
  prefs: {
    read: () => MemoryProtectionPreferences
    write: (value: unknown) => MemoryProtectionPreferences
  },
  changed?: () => void,
): [() => S & { memoryProtection: boolean }, (request: unknown) => Promise<unknown>] {
  const handle = (request: unknown): Promise<unknown> => {
    const { method, enabled } = (request ?? {}) as { method?: unknown; enabled?: unknown }

    if (method !== 'memoryProtection')
      return instances?.(request) ?? Promise.reject(new Error('Instance management unavailable'))
    try {
      const next = prefs.write({ enabled })

      changed?.()

      return Promise.resolve(next)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  return [() => ({ ...status(), memoryProtection: prefs.read().enabled }), handle]
}

type RuntimeStatusShape = {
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

/** Asks one openab over its control socket to suspend its oldest idle, resumable worker. */
export function askReclaimIdle(socket: SocketLike, timeoutMs = 3_000): Promise<boolean> {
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
      else if (reply.id === 1) call(2, '_openab/runtime/reclaim_idle', {})
      else if (reply.id === 2) done(reply.result?.reclaimed === true)
    })
    socket.addEventListener('close', () => done(false))
    socket.addEventListener('error', () => done(false))
  })
}

export const reclaimIdleRuntime = (runtime: RunningRuntime): Promise<boolean> =>
  askReclaimIdle(
    new WebSocket(`ws://127.0.0.1:${String(runtime.port)}/acp`, [
      `openab.bearer.${runtime.controlKey}`,
      'acp.v1',
    ]),
  )

export type MemoryProtectionDeps = {
  enabled: () => boolean
  readMemoryPercent: () => Promise<number | null>
  runtimes: () => RunningRuntime[]
  selfPid?: number
  reclaimIdle?: (runtime: RunningRuntime) => Promise<boolean>
  listProcesses?: () => Promise<HostProcess[]>
  signal?: (pid: number, sig: 'SIGTERM' | 'SIGKILL' | 0) => boolean
  stopDockerContainers?: () => Promise<number>
  waitMs?: (ms: number) => Promise<void>
  log?: (message: string, data?: Record<string, unknown>) => void
}

export type MemoryProtectionOutcome = {
  percent: number | null
  reclaimedIdle: number
  killedProcesses: number
  stoppedContainers: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function reclaimIdleAcrossRuntimes(
  deps: MemoryProtectionDeps,
  initialPercent: number,
  reclaimIdle: (runtime: RunningRuntime) => Promise<boolean>,
  waitMs: (ms: number) => Promise<void>,
): Promise<{ percent: number | null; reclaimed: number }> {
  let percent: number | null = initialPercent
  let reclaimed = 0

  for (let pass = 0; pass < MAX_IDLE_RECLAIM_PASSES; pass++) {
    let reclaimedThisPass = false

    for (const runtime of deps.runtimes()) {
      if (percent === null || percent <= IDLE_RECLAIM_PERCENT) return { percent, reclaimed }
      if (!(await reclaimIdle(runtime).catch(() => false))) continue
      reclaimed++
      reclaimedThisPass = true
      await waitMs(RECHECK_WAIT_MS)
      percent = await deps.readMemoryPercent()
    }
    if (!reclaimedThisPass || percent === null || percent <= IDLE_RECLAIM_PERCENT) break
  }

  return { percent, reclaimed }
}

async function runEmergencyReclaim(deps: MemoryProtectionDeps, initialPercent: number) {
  let percent: number | null = initialPercent
  const roots = deps.runtimes().map(({ pid, scope }) => ({ pid, scope }))
  const killedProcesses = await terminateRuntimeChildren(roots, {
    selfPid: deps.selfPid,
    listProcesses: deps.listProcesses,
    signal: deps.signal,
    waitMs: deps.waitMs ?? sleep,
  })

  if (killedProcesses > 0) percent = await deps.readMemoryPercent()
  const stopDocker = deps.stopDockerContainers ?? stopRunningDockerContainers
  const stoppedContainers =
    percent !== null && percent > EMERGENCY_RECLAIM_PERCENT ? await stopDocker().catch(() => 0) : 0

  return { percent, killedProcesses, stoppedContainers }
}

export async function enforceMemoryProtection(
  deps: MemoryProtectionDeps,
): Promise<MemoryProtectionOutcome> {
  const empty = { percent: null, reclaimedIdle: 0, killedProcesses: 0, stoppedContainers: 0 }

  if (!deps.enabled()) return empty
  const initial = await deps.readMemoryPercent()

  if (initial === null || initial <= IDLE_RECLAIM_PERCENT) return { ...empty, percent: initial }
  const tier1 = await reclaimIdleAcrossRuntimes(
    deps,
    initial,
    deps.reclaimIdle ?? reclaimIdleRuntime,
    deps.waitMs ?? sleep,
  )
  const emergency =
    tier1.percent !== null && tier1.percent > EMERGENCY_RECLAIM_PERCENT
      ? await runEmergencyReclaim(deps, tier1.percent)
      : { percent: tier1.percent, killedProcesses: 0, stoppedContainers: 0 }
  const outcome = { reclaimedIdle: tier1.reclaimed, ...emergency }

  if (outcome.reclaimedIdle || outcome.killedProcesses || outcome.stoppedContainers)
    deps.log?.('memory protection reclaimed resources', outcome)

  return outcome
}

export function startMemoryProtection(
  deps: Omit<MemoryProtectionDeps, 'readMemoryPercent'> & {
    readMemoryPercent?: () => Promise<number | null>
  },
  intervalMs = MEMORY_CHECK_INTERVAL_MS,
): () => void {
  let busy = false
  const fullDeps = { ...deps, readMemoryPercent: deps.readMemoryPercent ?? readHostMemoryPercent }
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void enforceMemoryProtection(fullDeps)
      .catch(() => null)
      .finally(() => {
        busy = false
      })
  }, intervalMs)

  timer.unref()

  return () => clearInterval(timer)
}

/** Wires host-wide memory protection into a Desktop or CLI host tunnel. */
export function hostMemoryProtection(
  dir: () => string,
  changed: () => void,
  log?: (message: string, data?: Record<string, unknown>) => void,
) {
  let stopGuard: (() => void) | undefined
  const prefs = {
    read: () => readMemoryProtection(dir()),
    write: (value: unknown) => writeMemoryProtection(dir(), value),
  }

  return {
    wrap: <S extends object>(
      runtime: (provider: LocalAgentProvider, instanceId?: string) => RunningRuntime | null,
      runtimeStatus: () => RuntimeStatusShape,
      status: () => S,
      instances?: (request: unknown) => Promise<unknown>,
    ) => {
      stopGuard?.()
      stopGuard = startMemoryProtection({
        enabled: () => prefs.read().enabled,
        runtimes: () => collectRunningRuntimes(runtimeStatus(), runtime),
        log,
      })

      return withMemoryProtection(status, instances, prefs, changed)
    },
    stop: () => {
      stopGuard?.()
      stopGuard = undefined
    },
  }
}
