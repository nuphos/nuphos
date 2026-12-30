// The systemd scope openab runs in on Linux.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'

/**
 * On Linux, agents share one memory-capped cgroup apart from the host. Running out of
 * memory then OOM-kills an agent inside it, while the host keeps the tunnel alive;
 * sharing the host's cgroup, a thrashing agent starved the host of the heartbeat.
 * Only MemoryMax: without swap, MemoryHigh stalls an agent instead of killing it.
 * Needs the user's systemd manager; without it agents run as before.
 */
export const AGENT_SLICE = 'nuphos-agents.slice'
let agentSlice: Promise<string[] | undefined> | undefined

/** What `systemctl --user` and `systemd-run --user` need to reach the user's manager. */
export const systemdUserEnv = (): Record<string, string> | undefined =>
  process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : undefined

/** Undefined when the command succeeded, else what it said. */
const failure = (command: string, args: string[]): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 5_000, env: systemdUserEnv() }, (error) => {
      resolve(error?.message)
    })
  })

/** TimeoutStopSec: a leftover ignoring SIGTERM is killed after openab's grace, not 90 s. */
const agentScopeBase = (stopGraceMs: number): string[] => [
  '--user',
  '--scope',
  '--quiet',
  '--collect',
  `--slice=${AGENT_SLICE}`,
  `--property=TimeoutStopSec=${String(stopGraceMs / 1000)}`,
]

/** The kernel kills only the process that ran the slice out of memory; the default
 * `stop` then stops the scope with openab and every session in it. */
export const OOM_CONTINUE = '--property=OOMPolicy=continue'

/**
 * The `systemd-run` options openab starts under, tried on `/bin/true` first; undefined
 * runs it uncapped. A systemd that rejects OOMPolicy on a scope (before 253, unless
 * backported) goes without it: up to 251 it never stops a scope over an OOM kill, and
 * an early 252 does, which still beats no agent at all.
 */
export async function agentScopeOptions(
  stopGraceMs: number,
  run = failure,
): Promise<string[] | undefined> {
  const cap = ['--user', 'set-property', '--runtime', AGENT_SLICE, 'MemoryMax=85%']

  if ((await run('/usr/bin/systemctl', cap)) !== undefined) return undefined
  const base = agentScopeBase(stopGraceMs)
  const full = [...base, OOM_CONTINUE]
  const error = await run('/usr/bin/systemd-run', [...full, '--', '/bin/true'])

  if (error === undefined) return full

  return error.includes('Unknown assignment: OOMPolicy') ? base : undefined
}

/** Remembers only success, so a miss (the user manager not up yet) is retried next start. */
export async function capAgentMemory(stopGraceMs: number): Promise<string[] | undefined> {
  if (!systemdUserEnv()) return undefined
  agentSlice ??= agentScopeOptions(stopGraceMs)
  const options = await agentSlice

  if (!options) agentSlice = undefined

  return options
}

/**
 * One scope per config. A daemon a tool started (`ssh-agent -s`, a `--fork`ed dbus)
 * escapes openab's own reaping and outlives it in the scope; stopping the scope kills
 * everything still in it. The fixed name also finds the scope a dead host left behind.
 */
export const agentScope = (configPath: string): string =>
  `nuphos-openab-${createHash('sha256').update(configPath).digest('hex').slice(0, 12)}`

export const stopAgentScope = (configPath: string): Promise<void> =>
  new Promise((resolve) => {
    const stop = ['--user', 'stop', `${agentScope(configPath)}.scope`]

    execFile('/usr/bin/systemctl', stop, { timeout: 15_000, env: systemdUserEnv() }, () => {
      resolve()
    })
  })

/** `systemd-run --scope` execs openab in the same process, inside the agents' cgroup. */
export function openabCommand(
  openab: string,
  configPath: string,
  options?: string[],
): [string, string[]] {
  const args = ['run', '-c', configPath]

  if (!options) return [openab, args]
  const scope = [...options, `--unit=${agentScope(configPath)}`]

  return ['/usr/bin/systemd-run', [...scope, '--', openab, ...args]]
}
