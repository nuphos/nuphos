import { useEffect } from 'react'

import { api } from '../../../api.ts'
import { failureOf, runtimeTurnActive } from '../../../lib/runtimeExecution.ts'

import { syncQueued } from './queuedAutoSend.ts'

import type { PanelCtx } from './ctx'

const QUEUE_POLL_MS = 4_000

/**
 * Read the server queue whenever a tab comes into view or a turn ends, so
 * the strip drops what the server dropped or another device took back, and
 * shows what still waits after a restart. A turn the server starts from the
 * queue counts too: it can put the message back held by the usage limit.
 * Turns from a Trigger or another agent are often too quick to show as busy,
 * so a transcript that moved reads it again (#5355). While something waits,
 * it is read again every few seconds: another device can take it back, and
 * nothing tells this one (#5427).
 */
export function useQueueSync({
  activeTab,
  setTabs,
  teamId,
}: Pick<PanelCtx, 'activeTab' | 'setTabs' | 'teamId'>) {
  const tabId = activeTab?.id
  const sessionId = activeTab?.unsaved ? undefined : activeTab?.sessionId
  const busy = Boolean(activeTab?.streaming) || runtimeTurnActive(activeTab?.runtimeState)
  const transcript = activeTab?.messages
  const waiting = Boolean(activeTab?.queued?.some((item) => !item.failed) || activeTab?.queueHeld)

  const runtime = activeTab?.runtimeState
  const failure = failureOf(runtime)
  // A taken-back refusal explains only that outcome; the runtime's next one shows.
  const stale = activeTab?.withdrawnFailure !== undefined && activeTab.withdrawnFailure !== failure

  useEffect(() => {
    if (stale)
      setTabs((tabs) =>
        tabs.map((t) => (t.id === tabId ? { ...t, withdrawnFailure: undefined } : t)),
      )
  }, [stale, tabId, setTabs])

  useEffect(() => {
    if (!tabId || !sessionId || busy) return
    let current = true
    const read = () =>
      void api
        .agentListQueue(sessionId, teamId)
        .then(({ messages, held }) => {
          if (!current) return
          setTabs((tabs) =>
            tabs.map((t) => (t.id === tabId ? syncQueued(t, messages, held, runtime) : t)),
          )
        })
        .catch(() => {})

    read()
    const timer = waiting ? setInterval(read, QUEUE_POLL_MS) : undefined

    return () => {
      current = false
      clearInterval(timer)
    }
  }, [tabId, sessionId, busy, transcript, waiting, failure, setTabs, teamId])
}
