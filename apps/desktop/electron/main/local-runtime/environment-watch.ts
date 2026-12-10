import { realpath } from 'node:fs/promises'

import { LOCAL_AGENT_PROVIDERS } from '../../../src/api/local-agent-providers.ts'

import { agentCliCommand } from './agent-cli-find.ts'
import { EnvironmentDetector } from './environment-detect.ts'
import { probeDevTools } from './environment-devtools.ts'
import { focusApp, inspectProcesses, listListeners } from './environment-listeners.ts'
import { pathWithin } from './environment-rows.ts'
import { toEnvironmentReport } from './environment-types.ts'

import type { EnvironmentSession, LocalEnvironmentReport } from './environment-types.ts'

const SESSION_ID = /^[\w.-]{1,128}$/u
const SCAN_INTERVAL_MS = 30_000

type SessionInput = { sessionId: string; rootDir: string }
type HeldSession = { sessionId: string; canonical: string; aliases: string[] }

export type EnvironmentWatchOptions = {
  onChange?: (reports: LocalEnvironmentReport[]) => void
  log?: (error: unknown) => void
  detector?: EnvironmentDetector
  resolvePath?: (root: string) => Promise<string>
  intervalMs?: number
}

/** Agent CLIs and this app: their own listeners are not a conversation's server. */
export function environmentIgnoreCommands(): string[] {
  return ['openab', ...LOCAL_AGENT_PROVIDERS.map((provider) => agentCliCommand(provider))]
}

/**
 * Scans this computer for servers and apps inside the conversation folders the
 * desktop has reported. A server shows up on the second scan, about one interval
 * after it starts.
 */
export class EnvironmentWatch {
  private readonly options: EnvironmentWatchOptions
  private readonly teams = new Map<string, HeldSession[]>()
  private readonly generation = new Map<string, number>()
  private readonly detector: EnvironmentDetector
  private readonly resolvePath: (root: string) => Promise<string>
  private readonly intervalMs: number
  private reports: LocalEnvironmentReport[] = []
  private published = ''
  private tail: Promise<void> = Promise.resolve()
  private timer?: ReturnType<typeof setInterval>

  constructor(options: EnvironmentWatchOptions = {}) {
    this.options = options
    this.detector =
      options.detector ??
      new EnvironmentDetector({
        ignore: environmentIgnoreCommands(),
        list: listListeners,
        inspect: inspectProcesses,
        isDevTools: probeDevTools,
        focus: focusApp,
      })
    this.resolvePath = options.resolvePath ?? ((root) => realpath(root))
    this.intervalMs = options.intervalMs ?? SCAN_INTERVAL_MS
  }

  start(): void {
    if (this.timer) return
    void this.scan()
    const timer = setInterval(() => void this.scan(), this.intervalMs)

    timer.unref()
    this.timer = timer
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = undefined
  }

  current(): LocalEnvironmentReport[] {
    return this.reports
  }

  /** Replaces one team's folders. A bad payload is ignored. */
  setSessions(teamId: unknown, value: unknown): Promise<void> {
    if (typeof teamId !== 'string' || !SESSION_ID.test(teamId)) return Promise.resolve()
    const sessions = readSessions(value)

    if (!sessions) return Promise.resolve()

    return this.replaceTeam(teamId, sessions)
  }

  async replaceTeam(teamId: string, sessions: SessionInput[]): Promise<void> {
    const generation = (this.generation.get(teamId) ?? 0) + 1

    this.generation.set(teamId, generation)
    const held = await Promise.all(sessions.map((session) => this.hold(session)))

    if (this.generation.get(teamId) !== generation) return
    if (held.length === 0) this.teams.delete(teamId)
    else this.teams.set(teamId, held)
    await this.scan()
  }

  scan(): Promise<void> {
    const run = this.tail.then(() => this.scanOnce())

    this.tail = run.then(swallow, swallow)

    return run
  }

  private async hold(session: SessionInput): Promise<HeldSession> {
    const canonical = await this.resolvePath(session.rootDir).catch(() => session.rootDir)

    return {
      sessionId: session.sessionId,
      canonical,
      aliases: canonical === session.rootDir ? [] : [session.rootDir],
    }
  }

  private sessionFor(cwd: string): EnvironmentSession | undefined {
    let best: HeldSession | undefined

    for (const sessions of this.teams.values()) {
      for (const session of sessions) {
        if (!matches(cwd, session)) continue
        if (!best || session.canonical.length > best.canonical.length) best = session
      }
    }

    return best && { sessionId: best.sessionId, rootDir: best.canonical }
  }

  private async scanOnce(): Promise<void> {
    if (this.teams.size === 0) {
      this.publish([])

      return
    }
    try {
      const found = await this.detector.detect((cwd) => this.sessionFor(cwd))

      this.publish(found.map(toEnvironmentReport))
    } catch (error) {
      this.options.log?.(error)
    }
  }

  private publish(reports: LocalEnvironmentReport[]): void {
    const encoded = JSON.stringify(reports)

    if (encoded === this.published) return
    this.published = encoded
    this.reports = reports
    this.options.onChange?.(reports)
  }
}

function swallow(): void {
  return
}

function matches(cwd: string, session: HeldSession): boolean {
  return [session.canonical, ...session.aliases].some((root) => pathWithin(cwd, root))
}

function readSessions(value: unknown): SessionInput[] | undefined {
  if (!Array.isArray(value)) return undefined
  const sessions: SessionInput[] = []

  for (const item of value.slice(0, 200)) {
    const session = readSession(item)

    if (session) sessions.push(session)
  }

  return sessions
}

function readSession(item: unknown): SessionInput | undefined {
  if (!item || typeof item !== 'object') return undefined
  const sessionId = (item as { sessionId?: unknown }).sessionId
  const rootDir = (item as { rootDir?: unknown }).rootDir

  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return undefined
  if (typeof rootDir !== 'string' || rootDir.length > 4096 || rootDir.includes('\0'))
    return undefined
  if (!rootDir.startsWith('/') && !/^[A-Za-z]:[\\/]/u.test(rootDir)) return undefined

  return { sessionId, rootDir }
}
