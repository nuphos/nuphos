import { readFileSync } from 'node:fs'

import { loadYaml } from '../../../src/lib/yaml.ts'
import { CLI_CONFIG_PATH } from '../../cli-config-path.ts'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { LOCAL_AGENT_NAMES as NAMES } from './providers.ts'

import type { LocalRuntimeState } from './controller-types.ts'

/** What `nuphos login` leaves in cli.yaml: the token, or the keychain item holding it. */
export type CliConfig = { token?: string; keychainAccount?: string } | null

export function readCliConfig(): CliConfig {
  try {
    return loadYaml(readFileSync(CLI_CONFIG_PATH, 'utf8')) as CliConfig
  } catch {
    return null
  }
}

/**
 * The CLI's session: the token in cli.yaml, or the launch token while cli.yaml
 * still names the keychain item the CLI read it from. Tokens are opaque here:
 * a device-login or agent token (`nup_…`) is not a JWT.
 */
export function cliSessionToken(
  cfg: CliConfig,
  launch: { token: string | null; keychainAccount: string | undefined },
): string | null {
  if (cfg?.token) return cfg.token

  return launch.token && cfg?.keychainAccount && cfg.keychainAccount === launch.keychainAccount
    ? launch.token
    : null
}

/** Whose agents this host runs, from `/auth/me`; an agent token may not run a computer. */
export function hostOwner(
  me: { id?: unknown; cliToken?: { kind?: unknown } } | null,
): { userId: string } | { error: string } {
  if (me?.cliToken?.kind === 'agent') {
    return {
      error:
        "An agent token cannot run this computer's runtimes. Sign in as yourself (`nuphos login --device`, then Approve as me), or join with `nuphos agent --join <token>`.",
    }
  }

  return typeof me?.id === 'string' && me.id
    ? { userId: me.id }
    : { error: 'Not signed in; run `nuphos login`, or join with `nuphos agent --join <token>`.' }
}

/** One status line per bundled agent for CLI console output. */
export function formatRuntimeSummary(agents: LocalRuntimeState['agents']): string {
  return LOCAL_AGENT_PROVIDERS.filter((p) => p !== 'custom')
    .map((provider) => {
      const agent = agents[provider]
      let detail = 'starting…'

      if (agent.online && agent.cli?.installed && agent.cli.loggedIn === false)
        detail = 'not signed in; run `nuphos agent` in a terminal to sign in'
      else if (agent.online) detail = 'online'
      else if (agent.error) detail = agent.error
      else if (!agent.available) detail = 'not bundled for this computer'

      return `  ${NAMES[provider]}: ${detail}`
    })
    .join('\n')
}
