// One ACP WebSocket to a local agent's loopback openab, with the key its purpose takes. In an
// end-to-end encrypted team its turns are opened and sealed on the way (vault/turns.ts).

import { sealedTeams } from '../../vault/sealed-teams.ts'
import { sealingTurns } from '../../vault/turns.ts'

import type { Keys } from '../../vault/turns.ts'
import type { LocalAgentProvider } from './agent-cli.ts'
import type { RunningRuntime } from './controller-types.ts'
import type { TunnelClientDeps } from './tunnel-streams.ts'

export function runtimeSockets(
  keys: Keys,
  dataDir: string,
  deviceId: () => string,
  runtime: (provider: LocalAgentProvider, instanceId?: string) => RunningRuntime | null,
  encrypts?: (teamId?: string) => boolean,
): Pick<TunnelClientDeps, 'sealedTeams' | 'connectRuntime'> {
  const teams = sealedTeams(keys, dataDir, deviceId, encrypts)
  const sealing = sealingTurns(teams)

  return {
    sealedTeams: teams,
    connectRuntime: (purpose, provider, instanceId, teamId) => {
      const running = runtime(provider, instanceId)

      if (!running) return null
      const key = purpose === 'control' ? running.controlKey : running.authKey
      const socket = new WebSocket(`ws://127.0.0.1:${String(running.port)}/acp`, [
        `openab.bearer.${key}`,
        'acp.v1',
      ])

      return sealing(socket, teamId, instanceId ?? provider)
    },
  }
}
