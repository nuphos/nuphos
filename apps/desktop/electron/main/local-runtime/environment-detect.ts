import { focusEnvironment, stopEnvironment } from './environment-control.ts'
import { EMPTY_PROCESS, debugsOn } from './environment-parse.ts'
import {
  applyDebugDetail,
  byAge,
  candidatesOf,
  rememberApp,
  rememberOwnedApp,
  rememberServer,
} from './environment-rows.ts'

import type { Listener, ProcessInfo } from './environment-parse.ts'
import type { Candidate } from './environment-rows.ts'
import type { DetectorDeps, EnvironmentSession, LocalEnvironment } from './environment-types.ts'

type Sighting = { first: Date; scans: number }

/** Repeated lookups of an answer that may still change: every scan for the first
 *  few, then every tenth, so a process that never becomes an app costs little. */
class Recheck {
  wait = 0
  private tries: number

  constructor(tries = 0) {
    this.tries = tries
  }

  due(): boolean {
    if (this.wait > 0) {
      this.wait -= 1

      return false
    }
    this.tries += 1
    if (this.tries > 5) this.wait = 9

    return true
  }
}

/**
 * Finds servers and desktop apps running inside conversation folders that nobody
 * declared. A server is reported from its second sighting, so one that lives
 * for a moment never shows. A DevTools port is never a URL.
 */
export class EnvironmentDetector {
  private readonly deps: DetectorDeps
  private readonly ignore: Set<string>
  private readonly seen = new Map<string, Sighting>()
  private readonly procs = new Map<number, ProcessInfo>()
  private readonly devtools = new Set<string>()
  private readonly procChecks = new Map<number, Recheck>()
  private readonly probeChecks = new Map<string, Recheck>()
  private gate: Promise<void> = Promise.resolve()

  constructor(deps: DetectorDeps) {
    this.deps = deps
    this.ignore = new Set(['nuphos'])
    for (const command of deps.ignore ?? []) {
      const name = command.trim().toLowerCase()

      if (name) this.ignore.add(name)
    }
  }

  detect(
    resolve: (cwd: string) => EnvironmentSession | undefined,
    owner: (pid: number) => string = () => '',
    signal?: AbortSignal,
  ): Promise<LocalEnvironment[]> {
    return this.exclusive(() => this.scan(resolve, owner, signal))
  }

  /** How many answers are still being rechecked. */
  rechecks(): { processes: number; ports: number } {
    return { processes: this.procChecks.size, ports: this.probeChecks.size }
  }

  hasProcess(pid: number): boolean {
    return this.procs.has(pid)
  }

  stop(env: LocalEnvironment, signal?: AbortSignal): Promise<void> {
    return this.exclusive(() => stopEnvironment(env, this.deps, signal))
  }

  focus(env: LocalEnvironment, signal?: AbortSignal): Promise<void> {
    return this.exclusive(async () => focusEnvironment(env, this.deps, signal))
  }

  private async scan(
    resolve: (cwd: string) => EnvironmentSession | undefined,
    owner: (pid: number) => string,
    signal?: AbortSignal,
  ): Promise<LocalEnvironment[]> {
    const listeners = await this.deps.list(signal)
    const candidates = candidatesOf(listeners, resolve, owner, this.ignore)
    const procs = await this.processes(
      candidates.map((candidate) => candidate.listener.pid),
      signal,
    )
    const found = new Map<string, LocalEnvironment>()
    const debugPorts = new Map<string, number[]>()

    for (const candidate of candidates) {
      await this.consider(candidate, procs, found, debugPorts, signal)
    }
    applyDebugDetail(found, debugPorts)

    return this.remember(found, this.deps.now?.() ?? new Date())
  }

  private async consider(
    candidate: Candidate,
    procs: Map<number, ProcessInfo>,
    found: Map<string, LocalEnvironment>,
    debugPorts: Map<string, number[]>,
    signal?: AbortSignal,
  ): Promise<void> {
    const { listener, session, owner } = candidate
    const proc = procs.get(listener.pid) ?? EMPTY_PROCESS

    if (owner) {
      rememberOwnedApp(found, candidate, proc)

      return
    }
    const debug = await this.isDebugPort(proc, listener, signal)

    if (proc.app) rememberApp(found, debugPorts, { session, proc, listener, debug })
    if (!debug) rememberServer(found, session, listener)
  }

  private async isDebugPort(
    proc: ProcessInfo,
    listener: Listener,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (debugsOn(proc, listener.port)) return true
    if (!proc.app && !proc.unsettled) return false

    return this.speaksDevTools(listener.pid, listener.port, signal)
  }

  private async processes(pids: number[], signal?: AbortSignal): Promise<Map<number, ProcessInfo>> {
    const live = new Set<number>()
    const ask: number[] = []

    for (const pid of pids) {
      if (live.has(pid)) continue
      live.add(pid)
      const known = this.procs.get(pid)

      if (!known || (known.unsettled && this.recheck(this.procChecks, pid, () => new Recheck(1))))
        ask.push(pid)
    }
    if (ask.length > 0) await this.learn(ask, signal)
    this.forgetStopped(live)
    const out = new Map<number, ProcessInfo>()

    for (const pid of pids) out.set(pid, this.procs.get(pid) ?? EMPTY_PROCESS)

    return out
  }

  private recheck<K>(checks: Map<K, Recheck>, key: K, create: () => Recheck): boolean {
    const check = checks.get(key) ?? create()

    checks.set(key, check)

    return check.due()
  }

  private async learn(pids: number[], signal?: AbortSignal): Promise<void> {
    const learned = await this.deps.inspect(pids, signal)

    for (const [pid, proc] of learned) {
      this.procs.set(pid, proc)
      if (!proc.unsettled) this.procChecks.delete(pid)
    }
  }

  private forgetStopped(live: Set<number>): void {
    for (const pid of this.procs.keys()) {
      if (live.has(pid)) continue
      this.procs.delete(pid)
      this.procChecks.delete(pid)
    }
    for (const key of this.devtools) if (!live.has(pidOf(key))) this.devtools.delete(key)
    for (const key of this.probeChecks.keys()) {
      if (!live.has(pidOf(key))) this.probeChecks.delete(key)
    }
  }

  /** A port that answered as DevTools stays one. One that did not may simply
   *  not be serving yet, so it is asked again. */
  private async speaksDevTools(pid: number, port: number, signal?: AbortSignal): Promise<boolean> {
    const key = `${String(pid)}:${String(port)}`

    if (this.devtools.has(key)) return true
    if (!this.recheck(this.probeChecks, key, () => new Recheck())) return false
    if (!(await this.deps.isDevTools(port, signal))) return false
    this.devtools.add(key)
    this.probeChecks.delete(key)

    return true
  }

  private remember(found: Map<string, LocalEnvironment>, now: Date): LocalEnvironment[] {
    const out: LocalEnvironment[] = []

    for (const [key, env] of found) {
      const sighting = this.seen.get(key) ?? { first: now, scans: 0 }

      sighting.scans += 1
      this.seen.set(key, sighting)
      if (sighting.scans >= 2) out.push({ ...env, startedAt: sighting.first })
    }
    for (const key of this.seen.keys()) if (!found.has(key)) this.seen.delete(key)
    out.sort(byAge)

    return out
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.gate.then(run, run)

    this.gate = result.then(swallow, swallow)

    return result
  }
}

function swallow(): void {
  return
}

function pidOf(key: string): number {
  return Number(key.slice(0, key.indexOf(':')))
}
