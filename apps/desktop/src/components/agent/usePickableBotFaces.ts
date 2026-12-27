import { useEffect, useState } from 'react'

import { api } from '../../api'

/**
 * The faces this team can pick, by name in catalog order, plus any `wearing`: a Bot keeps what it
 * already has. Until the backend answers, or if it can't, only what is worn shows; the backend
 * refuses a face the team cannot pick.
 */
export function usePickableBotFaces(
  teamId: string,
  wearing: readonly (string | null | undefined)[] = [],
): readonly string[] {
  const [faces, setFaces] = useState<readonly string[]>([])

  useEffect(() => {
    let live = true

    void (async () => {
      try {
        const result = await api.agentGetBotFaces(teamId)

        if (live) setFaces(result.faces)
      } catch {
        // Only what is worn shows; the backend still refuses a face the team cannot pick.
      }
    })()

    return () => {
      live = false
    }
  }, [teamId])

  const worn = wearing.filter((name): name is string => !!name && !faces.includes(name))

  return [...faces, ...worn].toSorted((a, b) => a.localeCompare(b))
}
