import { EnvironmentError } from './environment-types.ts'

import type { DetectorDeps, LocalEnvironment } from './environment-types.ts'

const STOP_STEPS: { signal: NodeJS.Signals; waitMs: number }[] = [
  { signal: 'SIGTERM', waitMs: 10_000 },
  { signal: 'SIGKILL', waitMs: 2_000 },
]

/** Ends a detected server and waits until its port is free. Signals that
 *  process only: a server an agent started shares the agent's group. */
export async function stopEnvironment(
  env: LocalEnvironment,
  deps: DetectorDeps,
  signal?: AbortSignal,
): Promise<void> {
  if (process.platform === 'win32') {
    throw new EnvironmentError(
      'unsupported',
      'Local environments are not supported on this platform yet',
    )
  }
  if (env.source !== 'detected' || env.pid <= 0 || env.pid === process.pid) {
    throw new EnvironmentError('unknown', 'This machine has no record of that environment')
  }
  const listening = () => stillListening(env, deps, signal)

  if (!(await listening())) return
  for (const step of STOP_STEPS) {
    if (!sendSignal(env.pid, step.signal, deps.signal)) return
    if (await waitUntilQuiet(listening, step.waitMs, deps, signal)) return
  }
  throw new Error(`${env.name} is still listening on port ${String(env.port)}`)
}

export function focusEnvironment(
  env: LocalEnvironment,
  deps: DetectorDeps,
  signal?: AbortSignal,
): Promise<void> {
  if (env.kind !== 'app' || env.pid <= 0) {
    throw new EnvironmentError('gone', 'The app is no longer running')
  }
  if (!deps.focus) {
    throw new EnvironmentError(
      'unsupported',
      'Bringing an app forward is not supported on this platform yet',
    )
  }

  return deps.focus(env.pid, env.bundle, signal)
}

async function stillListening(
  env: LocalEnvironment,
  deps: DetectorDeps,
  signal?: AbortSignal,
): Promise<boolean> {
  const rows = await deps.list(signal)

  return rows.some((row) => row.pid === env.pid && row.port === env.port)
}

/** False when the process is already gone. */
function sendSignal(pid: number, signame: NodeJS.Signals, signal: DetectorDeps['signal']): boolean {
  const send = signal ?? ((target, name) => process.kill(target, name))

  try {
    send(pid, signame)

    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

async function waitUntilQuiet(
  listening: () => Promise<boolean>,
  waitMs: number,
  deps: DetectorDeps,
  signal?: AbortSignal,
): Promise<boolean> {
  const now = deps.clock ?? Date.now
  const pause = deps.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const deadline = now() + waitMs

  while (now() < deadline) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    await pause(500)
    if (!(await listening())) return true
  }

  return false
}
