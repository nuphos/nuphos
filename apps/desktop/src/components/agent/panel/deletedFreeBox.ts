import { useEffect, useState } from 'react'

import { api } from '../../../api'

import { wasDeletedFreeBox } from './runtimeControlSignOut'

/** Read only once a runtime is known gone, so a Task that is fine costs no team request. */
export function useDeletedFreeBox(
  teamId: string | undefined,
  runtimeId: string | undefined,
  gone: boolean,
): boolean {
  const [deletedRuntime, setDeletedRuntime] = useState<string>()

  useEffect(() => {
    if (!gone || !teamId || !runtimeId) return
    let live = true

    void api
      .atlasListTeams()
      .then((teams) => {
        if (
          live &&
          wasDeletedFreeBox(
            teams.find((team) => team.id === teamId),
            runtimeId,
          )
        )
          setDeletedRuntime(runtimeId)
      })
      .catch(() => undefined)

    return () => {
      live = false
    }
  }, [gone, teamId, runtimeId])

  return gone && deletedRuntime === runtimeId
}
