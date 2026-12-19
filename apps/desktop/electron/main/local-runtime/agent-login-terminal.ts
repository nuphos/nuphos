import path from 'node:path'

import { cliPath } from './agent-cli.ts'
import { agentCliEnv } from './config.ts'
import { prepareHomeFor } from './controller-types.ts'
import { instanceControllerDeps } from './instance-deps.ts'
import { AGENT_HOME_UNAVAILABLE } from './providers.ts'

import type { TerminalLaunch } from '../../local-terminal.ts'
import type { LocalRuntimeControllerDeps, LocalRuntimeState } from './controller-types.ts'

function quote(file: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `& '${file.replaceAll("'", "''")}'`

  return "'" + file.replaceAll("'", String.raw`'\''`) + "'"
}

/**
 * An interactive `agy` run exactly as the status probe runs it: the same home and environment, so
 * the token it stores is the one the runtime reads. (An added runtime's environment keeps its token
 * in a file; the computer's own Antigravity uses the OS keyring.)
 */
export function antigravityLoginLaunch(
  cli: string,
  agentHome: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): TerminalLaunch {
  const login = agentCliEnv({ provider: 'antigravity', env, cliPath: cli, agentHome })

  // A launch flag for the adapter's Node, not for a shell the person types into.
  delete login.ELECTRON_RUN_AS_NODE

  return { cwd: agentHome, env: login, input: `${quote(cli, platform)}\r` }
}

/** The sign-in terminal of this computer's own Antigravity or an added runtime's, with the deps its status is probed with. */
export async function antigravityLoginFor(
  deps: LocalRuntimeControllerDeps,
  state: LocalRuntimeState,
  instanceId?: string,
): Promise<TerminalLaunch> {
  const { userId } = state
  const agent = instanceId
    ? state.instances?.find(
        (one) => one.instanceId === instanceId && one.provider === 'antigravity',
      )
    : state.agents.antigravity
  const file = cliPath(agent?.cli ?? null)

  if (!userId || !file) throw new Error('Antigravity is not installed here.')
  const own = instanceId
    ? instanceControllerDeps(
        deps,
        path.join(deps.dataDir(), 'instances', instanceId),
        userId,
        () => {},
      )
    : deps
  const env = await own.userEnv()
  const home = prepareHomeFor(own, 'antigravity', userId, env)

  if (!home) throw new Error(AGENT_HOME_UNAVAILABLE.antigravity)

  return antigravityLoginLaunch(file, home, env)
}
