import { useState } from 'react'

import { AddAccountDialog } from './AddAccountDialog'
import { RuntimeLoginDialog } from './RuntimeLoginDialog'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'

/** Adding an account to a computer and signing one in: what starts each, and the dialog it opens. */
export function useAgentSetup(
  teamId: string,
  device: AgentDevice,
  agents: RuntimeInstance[],
  changed: () => void,
  onSelect: (runtimeId: string) => void,
) {
  // An older host's existing agent, signing in.
  const [signingIn, setSigningIn] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const signingInAgent = agents.find((agent) => agent.id === signingIn)

  return {
    signIn: setSigningIn,
    add: () => setAdding(true),
    dialog: (
      <>
        {adding && (
          <AddAccountDialog
            teamId={teamId}
            deviceId={device.deviceId}
            onClose={() => {
              setAdding(false)
              changed()
            }}
            onAdded={onSelect}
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
