// Whoever uses this computer giving one of its agents a custom provider from another device,
// through the backend: `customProvider` reads the saved one (never its key), `setCustomProvider`
// saves or removes it, and `checkCustomProvider` tests one without saving. Saved the same way as
// from this computer's own settings (custom-provider-local.ts).
//
// Runtime imports stay free of Electron so this loads under plain `node --test`.

import { buildAtlasError } from '../../atlas/error.ts'

import { answerInTime } from './answer-in-time.ts'

import type { LocalRuntimeState } from './controller-types.ts'
import type { CustomProviderAgent } from './custom-provider.ts'

/** The agents this works for. Antigravity's Google Cloud sign-in is only on this computer. */
const AGENTS = ['claude-code', 'codex', 'opencode'] as const

type Providers = {
  saved: (agent: CustomProviderAgent, instanceId?: unknown) => Promise<unknown>
  /** Answers with what restarts the agent. */
  save: (
    agent: CustomProviderAgent,
    value: unknown,
    instanceId?: unknown,
  ) => Promise<() => Promise<unknown>>
  check: (agent: CustomProviderAgent, value: unknown, instanceId?: unknown) => Promise<unknown>
}
type Request = { method?: unknown; provider?: unknown; instanceId?: unknown; value?: unknown }

export function customProviderTunnel<S extends object>(
  status: () => S,
  instances: ((request: unknown) => Promise<unknown>) | undefined,
  providers: Providers,
  state: () => Pick<LocalRuntimeState, 'agents' | 'instances'>,
): [() => S & { customProviders: string[] }, (request: unknown) => Promise<unknown>] {
  /**
   * The agent asked about: an added one by its id, or this computer's own while it is listed.
   * A test needs no agent yet: a new one's provider is tested before the agent is added.
   */
  function agentOf({ method, provider, instanceId }: Request) {
    const { agents, instances: added = [] } = state()
    const agent = AGENTS.find((id) =>
      instanceId === undefined
        ? id === provider && (method === 'checkCustomProvider' || agents[id].adopted)
        : added.some((one) => one.instanceId === instanceId && one.provider === id),
    )

    if (!agent) throw buildAtlasError('Runtime instance not found', 'agent_not_found')

    return agent
  }

  return [
    () => ({ ...status(), customProviders: [...AGENTS] }),
    async (raw) => {
      const request = (raw ?? {}) as Request
      const { method, instanceId, value } = request

      if (method === 'customProvider')
        return { customProvider: await providers.saved(agentOf(request), instanceId) }
      if (method === 'checkCustomProvider')
        return { check: await providers.check(agentOf(request), value, instanceId) }
      if (method === 'setCustomProvider') {
        const restart = await providers.save(agentOf(request), value ?? null, instanceId)

        // Saved, or a refusal was thrown. How the restart went is on the agent's card.
        return answerInTime(
          restart().catch((error: unknown) => {
            console.warn('[local-runtime] restarting with a custom provider', error)
          }),
        )
      }
      if (!instances) throw new Error('Instance management unavailable')

      return instances(raw)
    },
  ]
}
