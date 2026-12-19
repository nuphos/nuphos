import { useEffect, useState } from 'react'

import { api } from '../../api'

/**
 * The built-in faces and backgrounds the pickers hide for this team, as the deployment's
 * availability settings decide. `wearing` stays pickable: a Bot keeps what it already has.
 * Until the backend answers, or if it can't, nothing is hidden; it refuses an unavailable pick itself.
 */
export function useUnavailableBotAvatars(
  teamId: string,
  wearing: readonly (string | null | undefined)[] = [],
): ReadonlySet<string> {
  const [unavailable, setUnavailable] = useState<readonly string[]>([])

  useEffect(() => {
    let live = true

    void (async () => {
      try {
        const result = await api.agentGetUnavailableBotAvatars(teamId)

        if (live) setUnavailable(result.unavailable)
      } catch {
        // Nothing hidden; the backend still refuses an unavailable pick.
      }
    })()

    return () => {
      live = false
    }
  }, [teamId])

  return new Set(unavailable.filter((name) => !wearing.includes(name)))
}
