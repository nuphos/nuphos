import { useEffect, useState } from 'react'

import { api } from '../../api'
import { RUNTIME_INSTANCES_CHANGED } from '../../hooks/useRuntimeInstances'
import { t } from '../../i18n'
import { pausedBoxLabel } from '../agent/panel/runtimeControlSignOut'

import { ipcErrorMessage } from './botTemplates'

import type { RuntimeInstance } from '../../types/runtime'

const POLL_MS = 2_000
/** How many times to look (three minutes) before the dialog stops waiting and offers Retry. */
const POLLS = 90

/**
 * With nothing to import to, wakes the first paused Box in the list (the same `wake` request
 * sign-in uses) until it answers. Once it is online the list refreshes and the picker takes it
 * on its own, which ends the wait.
 */
export function useWakePausedBox(teamId: string, instances: RuntimeInstance[], waiting: boolean) {
  const box = waiting
    ? instances.find((instance) => pausedBoxLabel(instance.local) !== null)
    : undefined
  const id = box?.id
  const [error, setError] = useState<string | null>(null)
  // A failure stops the wait; Retry clears it, which starts it again.
  const failed = error !== null

  useEffect(() => {
    if (!id || failed) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let polls = POLLS
    const poll = () => {
      void api.atlasGetRuntimeInstanceStatus(teamId, id, true).then(
        (status) => {
          if (stopped) return
          // Online: refresh the list, and keep looking until it shows the Box back.
          if (status.online) window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
          else if (--polls === 0) {
            setError(t('It did not come online in time.'))

            return
          }
          timer = setTimeout(poll, POLL_MS)
        },
        (cause: unknown) => {
          if (!stopped) setError(ipcErrorMessage(cause, t('Check your connection and try again.')))
        },
      )
    }

    poll()

    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [teamId, id, failed])

  return {
    box: box ? pausedBoxLabel(box.local) : null,
    error: box ? error : null,
    retry: () => setError(null),
  }
}
