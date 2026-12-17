import path from 'node:path'

import { userDir } from './controller-types.ts'
import { agentHomeName, FILE_LOGIN_ENV } from './providers.ts'

import type { TerminalLaunch } from '../../local-terminal.ts'
import type { LocalRuntimeState } from './controller-types.ts'

function quote(file: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `& '${file.replaceAll("'", "''")}'`

  return "'" + file.replaceAll("'", String.raw`'\''`) + "'"
}

/**
 * An interactive `agy` in the home the runtime runs with, its token in a file there as the
 * runtime reads it (FILE_LOGIN_ENV): signing in this way is what the runtime then sees.
 */
export function antigravityLoginLaunch(
  userDirectory: string,
  cli: string,
  platform: NodeJS.Platform = process.platform,
): TerminalLaunch {
  const home = path.join(userDirectory, agentHomeName('antigravity'))

  return {
    cwd: home,
    env: { ...FILE_LOGIN_ENV, HOME: home, USERPROFILE: home },
    input: `${quote(cli, platform)}\r`,
  }
}

/** The launch for this computer's Antigravity, the own one or an added runtime's. */
export function antigravityLoginFor(
  state: LocalRuntimeState,
  dataDir: string,
  instanceId?: string,
): TerminalLaunch {
  const agent = instanceId
    ? state.instances?.find(
        (one) => one.instanceId === instanceId && one.provider === 'antigravity',
      )
    : state.agents.antigravity
  const base = instanceId ? path.join(dataDir, 'instances', instanceId) : dataDir

  if (!state.userId || !agent?.cli?.installed) throw new Error('Antigravity is not installed here.')

  return antigravityLoginLaunch(userDir(base, state.userId), agent.cli.path)
}
