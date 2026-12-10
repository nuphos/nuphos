import path from 'node:path'

import { detectedAppKey, detectedKey, truncateName } from './environment-parse.ts'

import type { Listener, ProcessInfo } from './environment-parse.ts'
import type {
  EnvironmentKind,
  EnvironmentSession,
  EnvironmentSource,
  LocalEnvironment,
} from './environment-types.ts'

export type Candidate = { listener: Listener; session: EnvironmentSession; owner: string }

export function candidatesOf(
  listeners: Listener[],
  resolve: (cwd: string) => EnvironmentSession | undefined,
  owner: (pid: number) => string,
  ignore: Set<string>,
): Candidate[] {
  const candidates: Candidate[] = []

  for (const listener of listeners) {
    if (!listener.cwd || ignore.has(listener.command.toLowerCase())) continue
    const session = resolve(listener.cwd)

    if (!session) continue
    candidates.push({ listener, session, owner: owner(listener.pid) })
  }

  return candidates
}

/** A desktop app among a declared environment's processes, under that environment's key. */
export function rememberOwnedApp(
  found: Map<string, LocalEnvironment>,
  candidate: Candidate,
  proc: ProcessInfo,
): void {
  if (!proc.app || found.has(candidate.owner)) return
  found.set(
    candidate.owner,
    blank(candidate.session, {
      key: candidate.owner,
      source: 'config',
      kind: 'app',
      name: proc.app,
      pid: candidate.listener.pid,
      bundle: proc.bundle,
    }),
  )
}

export function rememberApp(
  found: Map<string, LocalEnvironment>,
  debugPorts: Map<string, number[]>,
  row: { session: EnvironmentSession; proc: ProcessInfo; listener: Listener; debug: boolean },
): void {
  const { session, proc, listener, debug } = row
  const key = detectedAppKey(session.rootDir, proc)

  if (!found.has(key)) {
    found.set(
      key,
      blank(session, {
        key,
        source: 'detected',
        kind: 'app',
        name: proc.app,
        pid: listener.pid,
        bundle: proc.bundle,
      }),
    )
  }
  if (!debug) return
  const ports = debugPorts.get(key) ?? []

  ports.push(listener.port)
  debugPorts.set(key, ports)
}

export function rememberServer(
  found: Map<string, LocalEnvironment>,
  session: EnvironmentSession,
  listener: Listener,
): void {
  const key = detectedKey(session.rootDir, listener.port)

  if (found.has(key)) return
  const env = blank(session, {
    key,
    source: 'detected',
    kind: 'server',
    name: listener.command,
    pid: listener.pid,
    bundle: '',
  })

  env.port = listener.port
  env.url = `http://localhost:${String(listener.port)}`
  found.set(key, env)
}

export function applyDebugDetail(
  found: Map<string, LocalEnvironment>,
  debugPorts: Map<string, number[]>,
): void {
  for (const [key, ports] of debugPorts) {
    const env = found.get(key)

    if (!env) continue
    const hosts = [...new Set(ports)]
      .sort((left, right) => left - right)
      .map((port) => `localhost:${String(port)}`)

    env.detail = `Remote debugging on ${hosts.join(', ')}`
  }
}

export function byAge(left: LocalEnvironment, right: LocalEnvironment): number {
  const age = left.startedAt.getTime() - right.startedAt.getTime()

  if (age !== 0) return age
  if (left.key < right.key) return -1
  if (left.key > right.key) return 1

  return 0
}

/** Whether `child` is `root` or a directory inside it. */
export function pathWithin(child: string, root: string): boolean {
  if (!child || !root) return false
  const relative = path.relative(root, child)

  if (relative === '') return true
  if (path.isAbsolute(relative)) return false

  return relative !== '..' && !relative.startsWith(`..${path.sep}`)
}

function blank(
  session: EnvironmentSession,
  fields: {
    key: string
    source: EnvironmentSource
    kind: EnvironmentKind
    name: string
    pid: number
    bundle: string
  },
): LocalEnvironment {
  return {
    key: fields.key,
    sessionId: session.sessionId,
    source: fields.source,
    kind: fields.kind,
    name: truncateName(fields.name),
    url: '',
    port: 0,
    state: 'running',
    detail: '',
    startedAt: new Date(0),
    dir: session.rootDir,
    pid: fields.pid,
    bundle: fields.bundle,
  }
}
