import { t } from '../../../i18n/index.ts'
import { noteInputRequestFrame } from '../../../lib/inputRequestRefresh.ts'
import { applyLiveToolOutputDelta, clearLiveToolOutput } from '../../../lib/liveToolOutput.ts'
import { rememberTerminalRuntimeStream } from '../../../lib/runtimeWakeup'

import { applyStreamEvent } from './agentEventsApply'
import { handleSseControlFrame } from './agentEventsSse'
import {
  adoptSideStream,
  dispatchedDraft,
  failQueued,
  showQueued,
  takeSideSend,
} from './queuedAutoSend'
import { provesStored } from './sessionActions'
import { normalizeAgentError } from './stall'
import { observeTurnUnread } from './turnUnread'

import type { PanelCtx } from './ctx'
import type { Tab } from './model'

export type AgentEventCtx = Pick<
  PanelCtx,
  | 'enqueueTextDelta'
  | 'flushTextBuffer'
  | 'handleEndEvent'
  | 'queueTranscriptSync'
  | 'setTabs'
  | 'streamOwnersRef'
  | 'stoppedRunIdsRef'
  | 'syncTimersRef'
  | 'tabsRef'
  | 'textBuffersRef'
  | 'turnCompleteRef'
  | 'turnPausedRef'
>

/**
 * A message sent while the tab showed another turn waits in the queue strip.
 * If the server started it at once instead, the tab follows its stream.
 */
export function followSideSend(
  ctx: Pick<AgentEventCtx, 'streamOwnersRef' | 'tabsRef' | 'setTabs'>,
  streamId: string,
  ev: Record<string, unknown>,
) {
  const evType = ev.type as string | undefined
  const tabId = takeSideSend(streamId)
  const draft = dispatchedDraft(streamId)
  // Once a tab has shown the stream, the server took the message: a failure is the turn's own.
  const failed = SIDE_SEND_FAILED.has(evType ?? '') && !ctx.streamOwnersRef.current.has(streamId)

  // A failed message stays in the strip with why, to be sent again (#5951).
  if (draft && (evType === 'queued' || failed)) {
    ctx.setTabs((tabs) =>
      tabs.map((t) => {
        // The tab sent this as its own turn, then attached to another client's (#8240).
        const messages = t.messages.filter((m) => m.id !== draft.id)
        const next = messages.length < t.messages.length ? showQueued({ ...t, messages }, draft) : t

        return failed ? failQueued(next, draft.id, sideSendFailure(ev)) : next
      }),
    )
  }
  if (!tabId || !evType || evType === 'queued' || evType === 'end' || failed) return
  const adopt = (tabs: Tab[]) =>
    tabs.map((t) => (t.id === tabId ? adoptSideStream(t, streamId, draft?.id) : t))

  // Synchronously too: this event and the next must route to the tab.
  ctx.tabsRef.current = adopt(ctx.tabsRef.current)
  ctx.setTabs(adopt)
}

// Events that end a side send without the server holding its message.
const SIDE_SEND_FAILED = new Set(['runtime-not-ready', 'error', 'aborted', 'agent-setup-required'])

export function sideSendFailure(ev: Record<string, unknown>): string {
  if (ev.type === 'error' && typeof ev.error === 'string') return normalizeAgentError(ev.error)
  if (ev.type === 'agent-setup-required' && typeof ev.message === 'string') return ev.message
  if (ev.type === 'runtime-not-ready') return t("The runtime isn't ready yet")

  return t('Your message was not sent')
}

export function handleAgentEvent(ctx: AgentEventCtx, streamId: string, event: unknown) {
  const { tabsRef, setTabs, streamOwnersRef, textBuffersRef, syncTimersRef, handleEndEvent } = ctx
  const ev = event as Record<string, unknown>
  const evType = ev.type as string | undefined

  if (!tabsRef.current.some((t) => t.streamId === streamId)) followSideSend(ctx, streamId, ev)
  const owner = tabsRef.current.find((t) => t.streamId === streamId)

  if (owner) {
    rememberTerminalRuntimeStream(ctx.stoppedRunIdsRef.current, owner.sessionId, streamId, ev)
    streamOwnersRef.current.set(streamId, {
      sessionId: owner.sessionId,
      title: owner.title,
    })
  }
  if (owner && !owner.stored && provesStored(evType)) {
    setTabs((prev) => prev.map((t) => (t.streamId === streamId ? { ...t, stored: true } : t)))
  }
  const sessionId = owner?.sessionId ?? streamOwnersRef.current.get(streamId)?.sessionId

  observeTurnUnread(sessionId, ev)
  if (evType === 'sse') {
    noteInputRequestFrame(ev.data)
    const sse = ev.data as Record<string, unknown>

    if (sse.type === 'tool-output-delta') applyLiveToolOutputDelta(sessionId, sse)
    else if (
      (sse.type === 'tool-output-available' || sse.type === 'tool-output-error') &&
      typeof sse.toolCallId === 'string'
    ) {
      clearLiveToolOutput(sessionId, sse.toolCallId)
    }
  }
  if (evType === 'aborted') clearLiveToolOutput(sessionId)
  if (
    evType === 'sse' &&
    handleSseControlFrame(ctx, streamId, ev.data as Record<string, unknown>)
  ) {
    return
  }
  // Main process is silently restarting an unresumable run. Drop the
  // partial assistant turn so the fresh stream's frames don't get merged
  // into a half-finished message.
  if (evType === 'reset-partial') {
    clearLiveToolOutput(sessionId)
    const entry = textBuffersRef.current.get(streamId)

    if (entry?.timer !== null && entry?.timer !== undefined) {
      window.clearTimeout(entry.timer)
    }
    textBuffersRef.current.delete(streamId)
    setTabs((prev) =>
      prev.map((t) => {
        if (t.streamId !== streamId) return t
        // Cancel any pending transcript-sync debounce for this session;
        // otherwise its captured pre-reset tab snapshot would write the
        // partial assistant turn back to the backend after we drop it.
        const queuedSync = syncTimersRef.current.get(t.sessionId)

        if (queuedSync) {
          clearTimeout(queuedSync)
          syncTimersRef.current.delete(t.sessionId)
        }
        const msgs = t.messages.slice()

        if (msgs.length > 0 && msgs[msgs.length - 1].role === 'assistant') {
          msgs.pop()
        }

        return { ...t, messages: msgs, connected: false, phase: null, error: null }
      }),
    )

    return
  }
  // End-of-stream needs to consult the turn-complete sentinel and may fire
  // a side-effecting auto-resume — handled out-of-band from the main
  // reducer below.
  if (evType === 'end') {
    handleEndEvent(streamId)

    return
  }
  applyStreamEvent(ctx, streamId, ev, evType)
}
