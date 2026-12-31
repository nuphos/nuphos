import { useEffect, useState } from 'react'

import { api } from '../../../api'
import { t } from '../../../i18n/index.ts'

import { refreshLocalModels } from './refreshLocalModels'
import { withEffortPicks } from './sessionConfigSync'

import type { SessionConfigPick, SessionConfigState } from '../../../api/session-config-types'
import type { RuntimeInstance } from '../../../types/runtime'
import type { ModelControl } from './ModelSelector'

type Result = { key: string; runtimeId: string; data: SessionConfigState; error?: string }

/** How often an open picker asks again while its computer has not reported its models. */
export const MODEL_WAIT_POLL_MS = 3_000

/** The agent a new chat can read models from, if any. */
export function modelRuntimeId(runtime: RuntimeInstance | null | undefined): string | undefined {
  // A computer lists an agent before it reports it running; asking in between is refused.
  return runtime?.status === 'active' && !runtime.starting && runtime.local?.online !== false
    ? runtime.id
    : undefined
}

/** Model settings for a conversation that has no session yet, read from the
 *  runtime itself. Picks stay with the caller and go out with the first
 *  message; the server keeps only those the runtime offers. */
export function useRuntimeModelConfig(
  teamId: string | undefined,
  runtimeId: string | undefined,
  pick: SessionConfigPick,
  onPick: (pick: SessionConfigPick) => void,
): ModelControl {
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<Result>()
  // What is asked for. A pick changes it; the revision only asks again, so opening
  // the menu re-reads the list without showing a save in flight.
  const key = JSON.stringify([teamId, runtimeId, pick])

  useEffect(() => {
    if (!teamId || !runtimeId) return
    let cancelled = false

    api.atlasGetRuntimeModelConfig(teamId, runtimeId, pick).then(
      (data) => {
        if (!cancelled) setResult({ key, runtimeId, data })
      },
      () => {
        // Unreachable reads as offline, like a conversation's agent would.
        if (!cancelled)
          setResult({
            key,
            runtimeId,
            data: { status: 'offline', options: [] },
            error: t('Could not load models. Check the runtime connection and retry.'),
          })
      },
    )

    return () => {
      cancelled = true
    }
  }, [teamId, runtimeId, pick, key, revision])

  const shown = result?.runtimeId === runtimeId ? result : undefined
  const pending = shown?.key !== key
  // Right after a sign-in a computer takes a while to list its models: an open menu keeps
  // asking, so the list appears in it instead of waiting for the menu to be opened again.
  const waiting = open && shown?.data.status === 'dormant' && shown.data.reason === 'unreported'

  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setRevision((previous) => previous + 1), MODEL_WAIT_POLL_MS)

    return () => clearTimeout(timer)
  }, [waiting, shown])

  return {
    // The last list stays visible while a refresh or a pick is in flight, with a picked
    // effort level already shown.
    data: shown?.data && pending ? withEffortPicks(shown.data, pick) : shown?.data,
    loading: !shown,
    slow: false,
    saving: Boolean(shown) && pending,
    error: pending ? undefined : shown?.error,
    queued: undefined,
    teamId,
    runtimeId,
    open,
    setOpen: (next: boolean) => {
      setOpen(next)
      if (!next) return
      setRevision((previous) => previous + 1)
      refreshLocalModels(
        () => api.localRuntimeRefreshModels(true),
        () => setRevision((previous) => previous + 1),
      )
    },
    select: ({ configId, value }) => onPick({ ...pick, [configId]: value }),
    refresh: () => setRevision((previous) => previous + 1),
  }
}
