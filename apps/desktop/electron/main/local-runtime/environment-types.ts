import type { Listener, ProcessInfo } from './environment-parse.ts'

/** A conversation whose project folder is on this computer. */
export type EnvironmentSession = { sessionId: string; rootDir: string }

export type EnvironmentKind = 'server' | 'app'
export type EnvironmentSource = 'detected' | 'config'

/** One server or desktop app a conversation's folder is running. `pid`, `bundle`
 *  and `dir` stay on this machine. */
export type LocalEnvironment = {
  key: string
  sessionId: string
  source: EnvironmentSource
  kind: EnvironmentKind
  name: string
  url: string
  port: number
  state: 'running'
  detail: string
  startedAt: Date
  dir: string
  pid: number
  bundle: string
}

/** What the desktop shows. The process id and folder never leave this machine. */
export type LocalEnvironmentReport = {
  key: string
  sessionId: string
  source: EnvironmentSource
  kind: EnvironmentKind
  name: string
  url: string
  port: number
  state: 'running'
  detail: string
  startedAt: string
}

export function toEnvironmentReport(env: LocalEnvironment): LocalEnvironmentReport {
  return {
    key: env.key,
    sessionId: env.sessionId,
    source: env.source,
    kind: env.kind,
    name: env.name,
    url: env.url,
    port: env.port,
    state: env.state,
    detail: env.detail,
    startedAt: env.startedAt.toISOString(),
  }
}

export class EnvironmentError extends Error {
  readonly code: 'gone' | 'unsupported' | 'unknown'

  constructor(code: 'gone' | 'unsupported' | 'unknown', message: string) {
    super(message)
    this.name = 'EnvironmentError'
    this.code = code
  }
}

export type DetectorDeps = {
  ignore?: readonly string[]
  list: (signal?: AbortSignal) => Promise<Listener[]>
  inspect: (pids: number[], signal?: AbortSignal) => Promise<Map<number, ProcessInfo>>
  isDevTools: (port: number, signal?: AbortSignal) => Promise<boolean>
  focus?: (pid: number, bundle: string, signal?: AbortSignal) => Promise<void>
  signal?: (pid: number, signame: NodeJS.Signals) => void
  now?: () => Date
  /** Clock for the stop wait, so a test can advance time without sleeping. */
  clock?: () => number
  pause?: (ms: number) => Promise<void>
}
