// One ACP WebSocket to a local agent's loopback openab, with the key its purpose takes. In an
// end-to-end encrypted team its turns are opened and sealed on the way (vault/turns.ts).

import { sealingTurns } from '../../vault/turns.ts'

import type { Keys } from '../../vault/turns.ts'
import type { LocalAgentProvider } from './agent-cli.ts'
import type { RunningRuntime } from './controller-types.ts'
import type { TunnelClientDeps } from './tunnel-streams.ts'

export const runtimeSockets = (
  keys: Keys,
  runtime: (provider: LocalAgentProvider, instanceId?: string) => RunningRuntime | null,
) =>
  sealingTurns<Parameters<TunnelClientDeps['connectRuntime']>>(
    keys,
    (purpose, provider, instanceId) => {
      const running = runtime(provider, instanceId)

      if (!running) return null
      const key = purpose === 'control' ? running.controlKey : running.authKey

      return new WebSocket(`ws://127.0.0.1:${String(running.port)}/acp`, [
        `openab.bearer.${key}`,
        'acp.v1',
      ])
    },
  )
