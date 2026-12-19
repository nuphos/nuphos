import { useState } from 'react'

import { newAgentAction } from './agentPresentation'
import { BoxAgentSetup } from './BoxAgentSetup'
import { RuntimeLoginDialog } from './RuntimeLoginDialog'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

/** Adding an agent to a computer and signing one in: what starts each, and the dialog it opens. */
export function useAgentSetup(
  teamId: string,
  device: AgentDevice,
  agents: RuntimeInstance[],
  changed: () => void,
  onSelect: (runtimeId: string) => void,
) {
  // An older host's existing agent, signing in.
  const [signingIn, setSigningIn] = useState<string | null>(null)
  const [adding, setAdding] = useState<LocalAgentProvider | null>(null)
  const signingInAgent = agents.find((agent) => agent.id === signingIn)

  return {
    signIn: setSigningIn,
    add: (provider: LocalAgentProvider) => {
      const action = newAgentAction(agents, provider)

      if ('signIn' in action) return setSigningIn(action.signIn)
      setAdding(provider)
    },
    dialog: (
      <>
        {adding && (
          <BoxAgentSetup
            teamId={teamId}
            device={device}
            provider={adding}
            agents={agents}
            onDone={(runtimeId) => {
              setAdding(null)
              changed()
              if (runtimeId) onSelect(runtimeId)
            }}
          />
        )}
        {signingInAgent && (
          <RuntimeLoginDialog
            teamId={teamId}
            instance={signingInAgent}
            onClose={() => {
              setSigningIn(null)
              changed()
            }}
          />
        )}
      </>
    ),
  }
}
