import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { api } from '../../../api'

import { newChatChoiceKey, saveNewChatChoice, sentChatChoice } from './newChatChoice'
import { namesNoModel, refreshLocalModels } from './refreshLocalModels'
import { SessionConfigSync } from './sessionConfigSync'
import { announceSettingsChanged, onSettingsChanged } from './sessionSettingsChanged'
import { announceTimelineChange } from './timelineEvents'

import type { SessionConfigSelection } from '../../../api/session-config-types'

export type ModelSession = {
  sessionId: string
  teamId: string
  runtimeId?: string
  /** When the transcript last showed a settings change, by anyone. */
  settingsAt?: string
}

/** `holdsPick`: this instance picks, so a pick it holds during a reply outlives a quit (#5623).
 *  Read-only instances leave it be, or each would apply it again when the reply ends. */
export function useSessionConfig(
  session: ModelSession | undefined,
  streaming: boolean,
  holdsPick = false,
) {
  const [open, setOpen] = useState(false)
  const sessionId = session?.sessionId
  const teamId = session?.teamId
  const runtimeId = session?.runtimeId
  const settingsAt = session?.settingsAt
  const sync = useMemo(
    () =>
      new SessionConfigSync(
        {
          read: () => api.agentGetSessionConfig(sessionId!, teamId!),
          write: (selection) =>
            api.agentSetSessionConfig(sessionId!, teamId!, selection).then((data) => {
              announceSettingsChanged(sessionId!)
              // The change's line in the transcript (#3699) shows now, not on the next poll.
              announceTimelineChange(sessionId!)

              return data
            }),
        },
        holdsPick && sessionId && teamId
          ? `nuphos.heldModelPick.${teamId}.${sessionId}`
          : undefined,
      ),
    [sessionId, teamId, holdsPick],
  )
  const state = useSyncExternalStore(sync.subscribe, sync.getSnapshot)
  const unnamed = namesNoModel(state.data)

  useEffect(() => {
    if (sessionId && teamId) return sync.start()
  }, [sync, sessionId, teamId])
  useEffect(() => {
    const refresh = () => void sync.refresh()

    const stopChanged = sessionId ? onSettingsChanged(sessionId, refresh) : undefined

    window.addEventListener('focus', refresh)
    window.addEventListener('nuphos:conversation-runtime-moved', refresh)

    return () => {
      stopChanged?.()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('nuphos:conversation-runtime-moved', refresh)
    }
  }, [sync, sessionId])
  // A change the session reports itself, as when it opens on a model of its own (#3789), shows
  // in the transcript; the chip has no other word of it until the turn ends (#5407).
  useEffect(() => {
    if (settingsAt) void sync.refresh()
  }, [sync, settingsAt])
  useEffect(() => {
    sync.setStreaming(streaming)
    if (open) void sync.refresh()
  }, [sync, open, streaming])
  useEffect(() => {
    if (unnamed) refreshLocalModels(api.localRuntimeRefreshModels, () => void sync.refresh())
  }, [sync, unnamed])
  // A refused change explains itself while the picker is open; closing it lets
  // the reason go, so reopening starts from the settings the runtime holds.
  useEffect(() => {
    if (!open) sync.dismissWriteError()
  }, [sync, open])

  return {
    ...state,
    teamId,
    runtimeId,
    open,
    setOpen: (next: boolean) => {
      setOpen(next)
      if (next)
        refreshLocalModels(
          () => api.localRuntimeRefreshModels(true),
          () => void sync.refresh(),
        )
    },
    select: (selection: SessionConfigSelection) => {
      void sync.select(selection)
    },
    refresh: () => void sync.refresh(),
    /** Cmd+N starts from the chat a message was last sent in. */
    wrapSend:
      <A extends unknown[], R>(send: (...args: A) => R) =>
      (...args: A): R => {
        const choice = sentChatChoice(runtimeId, state.data)

        if (choice) saveNewChatChoice(newChatChoiceKey(teamId), choice)

        return send(...args)
      },
  }
}
