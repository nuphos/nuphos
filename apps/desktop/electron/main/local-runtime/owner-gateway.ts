import os from 'node:os'
import path from 'node:path'

import { hostGatewayName } from './host-provider.ts'
import { ownerCodexKeyEnv } from './owner-codex-provider.ts'
import { claudeEndpointEnv, hasClaudeCredential, ownerClaudeEnv } from './owner-login.ts'

import type { LocalRuntimeControllerDeps } from './controller-types.ts'

/**
 * The gateway the user's terminal Claude Code already uses, read from its settings.json at every
 * start and handed to the agent as process env, so nothing is copied to disk and a rotated or
 * removed token follows the terminal. A key typed in Nuphos (or a saved
 * provider) in the agent's own settings is used alone, so it still wins. An operator's provider variables
 * (host-provider.ts) already set the gateway, so they win over the terminal's. An account token is
 * no gateway: Claude Code itself uses the terminal's gateway over it, so the host provider stands
 * aside for it (`hasOwnerGateway`) and the two are never mixed.
 */
function gateway(
  provider: string,
  agentHome: string | undefined,
  owner: NodeJS.ProcessEnv,
  runtimeEnv: NodeJS.ProcessEnv = {},
): Record<string, string> {
  if (!agentHome) return {}
  // Codex's terminal provider is in its home already (agent-home.ts); only its key is env. A
  // provider saved in Nuphos or set by the host replaces that import, which leaves no key to pass.
  if (provider === 'codex') return ownerCodexKeyEnv(agentHome, { ...owner, ...runtimeEnv })
  if (provider !== 'claude-code' || hostGatewayName(owner)) return {}
  // A key or token the agent was signed in with is used alone, never mixed with the terminal's.
  if (hasClaudeCredential(claudeEndpointEnv(path.join(agentHome, 'settings.json')))) return {}
  const dir = owner.CLAUDE_CONFIG_DIR ?? path.join(owner.HOME ?? os.homedir(), '.claude')

  return ownerClaudeEnv(agentHome, dir)
}

export function withOwnerGateway(
  deps: LocalRuntimeControllerDeps,
  owner: NodeJS.ProcessEnv = process.env,
): LocalRuntimeControllerDeps {
  return {
    ...deps,
    hasOwnerGateway: (agentHome) =>
      Object.keys(gateway('claude-code', agentHome, owner)).length > 0,
    probeCli: async (provider, env, agentHome) => {
      const cli = await deps.probeCli(provider, env, agentHome)

      return cli.installed &&
        !cli.loggedIn &&
        Object.keys(gateway(provider, agentHome, owner, env)).length
        ? { ...cli, loggedIn: true }
        : cli
    },
    createProcess: () => {
      const process = deps.createProcess()

      return {
        start: (options) => {
          const env = gateway(options.provider, options.agentHome, owner, options.env)

          return process.start(
            Object.keys(env).length
              ? { ...options, secretEnv: { ...env, ...options.secretEnv } }
              : options,
          )
        },
        stop: () => process.stop(),
        onExit: (listener) => process.onExit(listener),
      }
    },
  }
}
