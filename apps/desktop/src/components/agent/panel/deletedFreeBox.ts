import { useEffect, useState } from 'react'

import { api } from '../../../api'

import { wasDeletedFreeBox } from './runtimeControlSignOut'

/** Read only once a runtime is known gone, so a Task that is fine costs no team request. */
export function useDeletedFreeBox(
  teamId: string | undefined,
  runtimeId: string | undefined,
  gone: boolean,
): boolean {
  const [deleted, setDeleted] = useState(false)

  useEffect(() => {
    if (!gone || !teamId) return setDeleted(false)
    let live = true

    void api
      .atlasListTeams()
      .then((teams) => {
        if (live)
          setDeleted(
            wasDeletedFreeBox(
              teams.find((team) => team.id === teamId),
              runtimeId,
            ),
          )
      })
      .catch(() => undefined)

    return () => {
      live = false
    }
  }, [gone, teamId, runtimeId])

  return deleted
}
