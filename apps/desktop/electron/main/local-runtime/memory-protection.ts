// Host-wide memory protection for local runtimes: >80% suspends idle workers across all providers,
// >90% stops non-core child processes largest RSS first (plus optional Docker stop), and >95%
// restarts all openab runtimes so sessions persist and bots recover.

import { readHostMemoryPercent } from '../device-metrics.ts'

import {
  askReclaimIdle,
  collectRunningRuntimes,
  MIN_IDLE_RECLAIM_SECS,
  reclaimIdleRuntime,
  stopRunningDockerContainers,
} from './memory-protection-host.ts'
import {
  readMemoryProtection,
  withMemoryProtection,
  writeMemoryProtection,
} from './memory-protection-prefs.ts'
import { terminateOpenabRuntimes, terminateRuntimeChildren } from './memory-protection-processes.ts'

import type { RunningRuntime } from './controller-types.ts'
import type { HostProcess, RuntimeStatusShape } from './memory-protection-host.ts'
import type { MemoryProtectionPreferences } from './memory-protection-prefs.ts'
import type { LocalAgentProvider } from './providers.ts'

export { askReclaimIdle, collectRunningRuntimes, MIN_IDLE_RECLAIM_SECS }

export const IDLE_RECLAIM_PERCENT = 80
export const EMERGENCY_RECLAIM_PERCENT = 90
export const CRITICAL_RECLAIM_PERCENT = 95
export const MEMORY_CHECK_INTERVAL_MS = 5_000
export const INITIAL_BACKOFF_MS = 30_000
export const MAX_BACKOFF_MS = 300_000
const MIN_MEASURABLE_DROP_PERCENT = 0.5
const RECHECK_WAIT_MS = 250
const MAX_IDLE_RECLAIM_PASSES = 50

type BackoffSlot = { until: number; delayMs: number }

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

function advanceBackoff(slot: BackoffSlot, now: number): void {
  slot.delayMs =
    slot.delayMs === 0 ? INITIAL_BACKOFF_MS : Math.min(slot.delayMs * 2, MAX_BACKOFF_MS)
  slot.until = now + slot.delayMs
}

export type MemoryProtectionDeps = {
  preferences: () => MemoryProtectionPreferences
  readMemoryPercent: () => Promise<number | null>
  runtimes: () => RunningRuntime[]
  selfPid?: number
  now?: () => number
  backoff?: MemoryProtectionBackoff
  reclaimIdle?: (runtime: RunningRuntime, minIdleSecs: number) => Promise<boolean>
  listProcesses?: () => Promise<HostProcess[]>
  readProcess?: (pid: number) => Promise<HostProcess | null>
  signal?: (pid: number, sig: 'SIGTERM' | 'SIGKILL') => boolean
  stopDockerContainers?: () => Promise<number>
  waitMs?: (ms: number) => Promise<void>
  log?: (message: string, data?: Record<string, unknown>) => void
}

export type MemoryProtectionOutcome = {
  percent: number | null
  reclaimedIdle: number
  killedProcesses: number
  stoppedContainers: number
  restartedRuntimes: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const above = (percent: number | null, threshold: number): percent is number =>
  percent !== null && percent > threshold

async function reclaimIdleAcrossRuntimes(deps: MemoryProtectionDeps, initialPercent: number) {
  const reclaimIdle = deps.reclaimIdle ?? reclaimIdleRuntime
  const waitMs = deps.waitMs ?? sleep
  let percent: number | null = initialPercent
  let reclaimed = 0

  for (let pass = 0; pass < MAX_IDLE_RECLAIM_PASSES; pass++) {
    if (!above(percent, IDLE_RECLAIM_PERCENT)) break
    const passBefore = percent
    let reclaimedThisPass = false

    for (const runtime of deps.runtimes()) {
      if (!above(percent, IDLE_RECLAIM_PERCENT)) return { percent, reclaimed }
      if (!(await reclaimIdle(runtime, MIN_IDLE_RECLAIM_SECS).catch(() => false))) continue
      reclaimed++
      reclaimedThisPass = true
      await waitMs(RECHECK_WAIT_MS)
      percent = await deps.readMemoryPercent()
    }
    const dropped = percent !== null && passBefore - percent >= MIN_MEASURABLE_DROP_PERCENT

    if (!reclaimedThisPass || !dropped) break
  }

  return { percent, reclaimed }
}

async function runEmergencyReclaim(
  deps: MemoryProtectionDeps,
  initialPercent: number,
  stopDockerEnabled: boolean,
) {
  let percent: number | null = initialPercent
  const roots = deps.runtimes().map(({ pid, scope, provider }) => ({ pid, scope, provider }))
  const procResult = await terminateRuntimeChildren(roots, {
    selfPid: deps.selfPid,
    listProcesses: deps.listProcesses,
    readProcess: deps.readProcess,
    signal: deps.signal,
    readMemoryPercent: deps.readMemoryPercent,
    stopAtPercent: EMERGENCY_RECLAIM_PERCENT,
    waitMs: deps.waitMs ?? sleep,
  })

  if (procResult.percent !== null) percent = procResult.percent
  const stopDocker = deps.stopDockerContainers ?? stopRunningDockerContainers
  const stoppedContainers =
    stopDockerEnabled && above(percent, EMERGENCY_RECLAIM_PERCENT)
      ? await stopDocker().catch(() => 0)
      : 0

  if (stoppedContainers > 0) percent = await deps.readMemoryPercent()

  return { percent, killedProcesses: procResult.killed, stoppedContainers }
}

async function runCriticalReclaim(deps: MemoryProtectionDeps, initialPercent: number) {
  const roots = deps.runtimes().map(({ pid, scope, provider }) => ({ pid, scope, provider }))
  const restartedRuntimes = await terminateOpenabRuntimes(roots, {
    readProcess: deps.readProcess,
    signal: deps.signal,
    waitMs: deps.waitMs ?? sleep,
  })
  const percent = restartedRuntimes > 0 ? await deps.readMemoryPercent() : initialPercent

  return { percent, restartedRuntimes }
}

function resetBackoff(backoff: MemoryProtectionBackoff): void {
  backoff.idle.delayMs = 0
  backoff.emergency.delayMs = 0
  backoff.critical.delayMs = 0
}

async function runEscalation(
  deps: MemoryProtectionDeps,
  prefs: MemoryProtectionPreferences,
  backoff: MemoryProtectionBackoff,
  now: number,
  initialPercent: number,
): Promise<MemoryProtectionOutcome> {
  let percent: number | null = initialPercent
  let reclaimedIdle = 0
  let killedProcesses = 0
  let stoppedContainers = 0
  let restartedRuntimes = 0

  if (now >= backoff.idle.until && above(percent, IDLE_RECLAIM_PERCENT)) {
    const tier1 = await reclaimIdleAcrossRuntimes(deps, percent)

    percent = tier1.percent
    reclaimedIdle = tier1.reclaimed
    if (tier1.reclaimed === 0 || above(percent, IDLE_RECLAIM_PERCENT))
      advanceBackoff(backoff.idle, now)
  }
  if (now >= backoff.emergency.until && above(percent, EMERGENCY_RECLAIM_PERCENT)) {
    const tier2 = await runEmergencyReclaim(deps, percent, prefs.stopDocker)

    percent = tier2.percent
    killedProcesses = tier2.killedProcesses
    stoppedContainers = tier2.stoppedContainers
    if (above(percent, EMERGENCY_RECLAIM_PERCENT)) advanceBackoff(backoff.emergency, now)
  }
  if (now >= backoff.critical.until && above(percent, CRITICAL_RECLAIM_PERCENT)) {
    const tier3 = await runCriticalReclaim(deps, percent)

    percent = tier3.percent
    restartedRuntimes = tier3.restartedRuntimes
    if (above(percent, CRITICAL_RECLAIM_PERCENT)) advanceBackoff(backoff.critical, now)
  }

  return { percent, reclaimedIdle, killedProcesses, stoppedContainers, restartedRuntimes }
}

export async function enforceMemoryProtection(
  deps: MemoryProtectionDeps,
): Promise<MemoryProtectionOutcome> {
  const empty: MemoryProtectionOutcome = {
    percent: null,
    reclaimedIdle: 0,
    killedProcesses: 0,
    stoppedContainers: 0,
    restartedRuntimes: 0,
  }
  const prefs = deps.preferences()

  if (!prefs.enabled) return empty
  const now = (deps.now ?? Date.now)()
  const backoff = deps.backoff ?? createMemoryBackoff()
  const percent = await deps.readMemoryPercent()

  if (!above(percent, IDLE_RECLAIM_PERCENT)) {
    resetBackoff(backoff)

    return { ...empty, percent }
  }
  const outcome = await runEscalation(deps, prefs, backoff, now, percent)
  const actions =
    outcome.reclaimedIdle +
    outcome.killedProcesses +
    outcome.stoppedContainers +
    outcome.restartedRuntimes

  if (actions > 0) deps.log?.('memory protection reclaimed resources', outcome)

  return outcome
}

export function startMemoryProtection(
  deps: Omit<MemoryProtectionDeps, 'readMemoryPercent'> & {
    readMemoryPercent?: () => Promise<number | null>
  },
  intervalMs = MEMORY_CHECK_INTERVAL_MS,
): () => void {
  let busy = false
  const fullDeps = {
    ...deps,
    backoff: deps.backoff ?? createMemoryBackoff(),
    readMemoryPercent: deps.readMemoryPercent ?? readHostMemoryPercent,
  }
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
  options: {
    ownsMachine?: boolean
    log?: (message: string, data?: Record<string, unknown>) => void
  } = {},
) {
  let stopGuard: (() => void) | undefined
  const defaultDocker = options.ownsMachine === true
  const prefs = {
    read: () => readMemoryProtection(dir(), defaultDocker),
    write: (value: unknown) => writeMemoryProtection(dir(), value, defaultDocker),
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
        preferences: () => prefs.read(),
        runtimes: () => collectRunningRuntimes(runtimeStatus(), runtime),
        log: options.log,
      })

      return withMemoryProtection(status, instances, prefs, changed)
    },
    stop: () => {
      stopGuard?.()
      stopGuard = undefined
    },
  }
}
