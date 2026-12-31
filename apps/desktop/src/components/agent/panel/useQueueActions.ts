import { useCallback } from 'react'

import { api } from '../../../api'
import { parseAtlasError } from '../../../api/errors'
import { t } from '../../../i18n/index.ts'
import { runtimeAllows } from '../../../lib/runtimeExecution'
import { toast } from '../../ui/toast'

import {
  forgetTakenBack,
  movedUp,
  rememberTakenBack,
  showQueued,
  syncQueued,
  withoutQueued,
} from './queuedAutoSend'

import type { PanelCtx } from './ctx'
import type { Tab } from './model'

/** The queue strip's actions on this person's messages waiting in the server queue. */
export function useQueueActions({
  tabsRef,
  setTabs,
  teamId,
  sendSteering,
}: Pick<PanelCtx, 'tabsRef' | 'setTabs' | 'teamId'> & {
  sendSteering: (
    tabId: string,
    text: string,
    filePaths: string[],
    queuedId: string,
  ) => Promise<void>
}) {
  // Steer a waiting message into the running turn; the server moves it off the queue.
  const steerQueued = useCallback(
    async (tabId: string, queuedId: string) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === tabId)
      const draft = tab?.queued?.find((candidate) => candidate.id === queuedId)

      if (
        !tab ||
        !draft ||
        draft.steering ||
        draft.unreadable ||
        !runtimeAllows(tab.runtimeState, 'steer')
      )
        return
      await sendSteering(tabId, draft.text, draft.filePaths, queuedId)
    },
    [sendSteering, tabsRef],
  )

  // Take a waiting message back. A 404 means its turn already started, or it is gone.
  const removeQueued = useCallback(
    async (tabId: string, queuedId: string) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === tabId)

      if (!tab) return false
      const item = tab.queued?.find((candidate) => candidate.id === queuedId)

      setTabs((previous) =>
        previous.map((candidate) =>
          candidate.id === tabId ? withoutQueued(candidate, queuedId) : candidate,
        ),
      )
      rememberTakenBack(queuedId)

      return api
        .agentUnqueueMessage(tab.sessionId, queuedId, teamId)
        .then(() => true)
        .catch((error: unknown) => {
          // A 404 means its turn started or it is gone; anything else, it still waits,
          // and later reads show it again even when this tab no longer holds it.
          if (parseAtlasError(error).code === 'not_found') return true
          forgetTakenBack(queuedId)
          if (item) {
            setTabs((previous) =>
              previous.map((candidate) =>
                candidate.id === tabId ? showQueued(candidate, item) : candidate,
              ),
            )
          }
          toast.apiError(t('Could not take the message back'), error)

          return false
        })
    },
    [tabsRef, setTabs, teamId],
  )

  // Run a waiting message before the one ahead of it. The server swaps their places
  // in the queue; if it refuses, the strip shows the queue as the server has it.
  const moveQueuedUp = useCallback(
    async (tabId: string, queuedId: string) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === tabId)
      const queued = tab?.queued ?? []
      const ahead = queued[queued.findIndex((item) => item.id === queuedId) - 1]

      if (!tab || !ahead) return
      const apply = (change: (candidate: Tab) => Tab) =>
        setTabs((previous) =>
          previous.map((candidate) => (candidate.id === tabId ? change(candidate) : candidate)),
        )

      apply((candidate) => movedUp(candidate, queuedId))
      try {
        await api.agentReorderQueue(tab.sessionId, [queuedId, ahead.id], teamId)
      } catch (error) {
        toast.apiError(t('Could not move the message'), error)
        const read = await api.agentListQueue(tab.sessionId, teamId).catch(() => null)

        if (read) apply((candidate) => syncQueued(candidate, read.messages, read.held))
      }
    },
    [tabsRef, setTabs, teamId],
  )

  return { steerQueued, removeQueued, moveQueuedUp }
}
