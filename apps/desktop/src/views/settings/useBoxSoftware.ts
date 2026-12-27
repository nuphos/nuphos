import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../../api'

import type { RuntimeUpdateStatus } from '../../types/runtime-update'

/** How often a Box is read again while one of its agent CLIs updates. */
const UPDATING_POLL_MS = 3_000

/**
 * What a Box runs: its Nuphos and each agent CLI, installed and latest. Every agent on a Box
 * reports its host's software, signed in or not, so any asks. `update` is undefined until then.
 */
export function useBoxSoftware(teamId: string, runtimeId: string | undefined) {
  const [found, setFound] = useState<{ key: string; update: RuntimeUpdateStatus | undefined }>()
  const key = runtimeId && `${teamId}/${runtimeId}`
  const current = useRef(key)
  const update = key && found?.key === key ? found.update : undefined

  const reload = useCallback(async () => {
    if (!runtimeId || !key) return
    const status = await api.atlasGetRuntimeInstanceStatus(teamId, runtimeId).catch(() => null)

    // Each read replaces the last: the host reads again when it is back from an update, and
    // an answer that it is current takes the badge away.
    if (status && current.current === key) setFound({ key, update: status.runtimeUpdate })
  }, [teamId, runtimeId, key])

  useEffect(() => {
    current.current = key
    void reload()

    return () => {
      current.current = undefined
    }
  }, [key, reload])

  const updating = update?.agents?.some((agent) => agent.updating) ?? false

  useEffect(() => {
    if (!updating) return
    const timer = setInterval(() => void reload(), UPDATING_POLL_MS)

    return () => clearInterval(timer)
  }, [updating, reload])

  return { update, reload }
}
