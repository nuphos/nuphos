import { parseAtlasError } from '../../../api/errors.ts'
import { t } from '../../../i18n/index.ts'
import { failureOf, runtimeAllows, runtimeStateLabel } from '../../../lib/runtimeExecution.ts'
import { formatResetsDuration } from '../../../lib/runtimeQuota.ts'

import type { Message, QueuedMessage, Tab } from './model.ts'
import type { RuntimeExecution } from '../../../lib/runtimeExecution.ts'

// The session's queue lives on the server. Every message is sent at once; a
// busy session answers that it is waiting, and the queue strip shows it until
// its turn starts. This module is the client's view of that queue.

export type SendDraft = {
  id: string
  text: string
  filePaths: string[]
  turnKind?: Message['turnKind']
}

const dispatchedDrafts = new Map<string, SendDraft>()
// Sends made while the tab showed another turn; they must not take its stream.
const sideSends = new Map<string, string>()

/** Remember what a turn sent, so a queued or refused send can be shown waiting. */
export function rememberDispatchedDraft(streamId: string, draft: SendDraft): void {
  if (dispatchedDrafts.size > 200) dispatchedDrafts.clear()
  dispatchedDrafts.set(streamId, draft)
}

export function dispatchedDraft(streamId: string): SendDraft | undefined {
  return dispatchedDrafts.get(streamId)
}

/** A send from a tab that already shows a running turn. */
export function rememberSideSend(streamId: string, tabId: string): void {
  if (sideSends.size > 200) sideSends.clear()
  sideSends.set(streamId, tabId)
}

/** The tab a side send belongs to, once; later frames route by the tab's own stream. */
export function takeSideSend(streamId: string): string | undefined {
  const tabId = sideSends.get(streamId)

  sideSends.delete(streamId)

  return tabId
}

// Messages this person took back. A queue read already in flight when they did still
// lists them, and must not put them back in the strip to be taken back again (a 404).
// Queue ids are never reused, so remembering them for the app's life is safe.
const takenBack = new Set<string>()

export function rememberTakenBack(queuedId: string): void {
  takenBack.add(queuedId)
}

/** The take-back failed and the message still waits; reads may show it again. */
export function forgetTakenBack(queuedId: string): void {
  takenBack.delete(queuedId)
}

/** Messages still on their way to the server queue; a sync must not drop them. */
export function sendingDraftIds(): Set<string> {
  return new Set(
    [...sideSends.keys()].flatMap((streamId) => dispatchedDrafts.get(streamId)?.id ?? []),
  )
}

/**
 * The strip as the server sees it: this person's waiting messages, in order,
 * plus the ones still being sent.
 */
export function syncQueued(
  tab: Tab,
  server: { id: string; mine: boolean; text: string; unreadable?: boolean }[],
  held?: { until?: string },
  runtime?: RuntimeExecution,
): Tab {
  const sending = sendingDraftIds()
  const local = new Map((tab.queued ?? []).map((item) => [item.id, item]))
  const waiting = server
    .filter((item) => item.mine && !takenBack.has(item.id))
    .map((item) => {
      // The server holds it, so it was sent after all (a request that threw can still arrive).
      const kept = local.get(item.id)
      const { failed: _failed, ...waits } =
        kept && !kept.unreadable
          ? kept
          : { id: item.id, text: item.text, filePaths: [], unreadable: item.unreadable }

      return waits
    })
  const known = new Set(waiting.map((item) => item.id))
  const inTranscript = new Set(tab.messages.map((message) => message.id))
  // What still waits did not run, so it is not in the transcript (#5430). A turn
  // that took the head keeps it listed until the agent answers, unless the usage
  // limit holds it; nothing behind the head has started.
  const waits = new Set((held ? server : server.slice(1)).map((item) => item.id))
  const stale = tab.messages.some((message) => waits.has(message.id))

  return {
    ...tab,
    // A new transcript reads the queue again (useQueueSync), so keep it unless one left.
    messages: stale ? tab.messages.filter((message) => !waits.has(message.id)) : tab.messages,
    queueHeld: held,
    // The refusal that held it; once taken back, that refusal is about nothing (#5430),
    // including one from a try the server had already started.
    heldFailure: heldFailure(tab.heldFailure, held, runtime),
    queued: [
      ...waiting,
      ...(tab.queued ?? []).filter(
        (item) =>
          (sending.has(item.id) || (item.failed && !inTranscript.has(item.id))) &&
          !known.has(item.id),
      ),
    ],
  }
}

// This tab can hear of that refusal after the queue says held, even after the take-back
// (#7095). Until then it waits for the next outcome after the held read: a refusal is it,
// and a turn that ended well means it never came. A revision moves with any field, so
// the outcome itself says whether a new one came.
function heldFailure(was: string | undefined, held: unknown, runtime?: RuntimeExecution) {
  const failure = failureOf(runtime)
  const waits = `waits ${runtime?.epoch ?? ''}:${JSON.stringify(runtime?.lastOutcome ?? null)}`

  if (held) return failure ?? waits
  if (!was?.startsWith('waits ') || was === waits || (!failure && runtime?.lastOutcome == null))
    return was

  return failure
}

/** The strip's status line while the agent's usage limit holds the queue. */

export function usageHoldNotice(held: { until?: string } | undefined) {
  if (!held) return null
  const time = formatResetsDuration(held.until)

  return {
    status: 'pending' as const,
    text: time
      ? t('Out of usage. These run when usage resets in {time}.', { time })
      : t('Out of usage. These run when usage resets.'),
  }
}

/** A runtime that reports it will never accept sends (outdated agent) should not be waited on. */
export function runtimeMayAcceptLater(snapshot: RuntimeExecution | undefined): boolean {
  return !snapshot || snapshot.schemaVersion === 2 || snapshot.state === 'disconnected'
}

/** Why Send is blocked by the runtime itself: it takes nothing now and never will, so no queue. */
export function runtimeSendRefusal(snapshot: RuntimeExecution | undefined): string | null {
  if (!snapshot || runtimeMayAcceptLater(snapshot)) return null
  const takes = (['send', 'steer', 'reply'] as const).some((action) =>
    runtimeAllows(snapshot, action),
  )

  return takes ? null : runtimeStateLabel(snapshot)
}

/** An unsaved fork has no server session to report a runtime state, so its first
 *  send goes out at once, like a new chat's; sends during that one queue. */
export function sendsAsNewSession(tab: Pick<Tab, 'unsaved' | 'streaming'>): boolean {
  return tab.unsaved === true && !tab.streaming
}

/** Show a message as waiting in the session queue. */
export function showQueued(tab: Tab, draft: SendDraft): Tab {
  const queued = (tab.queued ?? []).filter((item) => item.id !== draft.id)

  return { ...tab, queued: [...queued, { ...draft }] }
}

/**
 * The server queued this turn's message instead of starting it: it leaves the
 * transcript for the queue strip, and the tab follows whichever turn runs.
 */
export function showTurnQueued(tab: Tab, draft: SendDraft | undefined): Tab {
  const reset: Tab = {
    ...tab,
    streaming: false,
    streamId: null,
    streamStartedAt: null,
    phase: null,
    autoResumeAttempts: 0,
    error: null,
    agentSetupRequired: null,
  }

  if (!draft) return reset

  return showQueued(
    { ...reset, messages: reset.messages.filter((message) => message.id !== draft.id) },
    draft,
  )
}

/** A side send started its own turn: the tab follows that stream now. */
export function adoptSideStream(tab: Tab, streamId: string, draftId: string | undefined): Tab {
  return {
    ...tab,
    streaming: true,
    connected: false,
    streamId,
    attachedStreamId: null,
    streamStartedAt: Date.now(),
    phase: null,
    error: null,
    queued: tab.queued?.filter((item) => item.id !== draftId),
  }
}

/** What still waits: a message whose turn started is in the transcript already. */
export function waitingMessages(tab: Pick<Tab, 'queued' | 'messages'>): QueuedMessage[] {
  const started = new Set(tab.messages.map((message) => message.id))

  return (tab.queued ?? []).filter((item) => !started.has(item.id))
}

/**
 * Stop is offered whenever something is ahead of this person: the runtime's
 * turn, this tab's own stream, or whatever their queued messages wait for. After
 * a dropped runtime connection the runtime can report nothing to cancel while
 * the other two remain, and Stop is then the only way forward. A queue the
 * usage limit holds waits for the reset, not for a turn, so it has nothing to stop.
 */
export function canStopTurn(
  tab: Pick<Tab, 'runtimeState' | 'streaming' | 'queued' | 'messages' | 'queueHeld'>,
): boolean {
  return (
    runtimeAllows(tab.runtimeState, 'cancel') ||
    tab.streaming ||
    (!tab.queueHeld && waitingMessages(tab).some((item) => !item.failed))
  )
}

/** This message swaps places with the one ahead of it in the strip. */
export function movedUp(tab: Tab, queuedId: string): Tab {
  const queued = [...(tab.queued ?? [])]
  const index = queued.findIndex((item) => item.id === queuedId)

  if (index < 1) return tab
  const ahead = queued[index - 1]!

  queued[index - 1] = queued[index]!
  queued[index] = ahead

  return { ...tab, queued }
}

/** A message the server never took: it stays in the strip with why. */
export function failQueued(tab: Tab, queuedId: string, why: unknown): Tab {
  const failed = parseAtlasError(why).message

  return {
    ...tab,
    queued: tab.queued?.map((item) => (item.id === queuedId ? { ...item, failed } : item)),
  }
}

/**
 * A send refused before its turn began is only in this tab's transcript, and the next
 * turn's messages replace that. It waits in the strip with why instead (#8262).
 */
export function keepRefusedSend(tab: Tab): Tab {
  const why = tab.error ?? tab.agentSetupRequired?.message
  const last = tab.messages.at(-1)
  const draft = [...dispatchedDrafts.values()].find((sent) => sent.id === last?.id)

  if (!why || !draft || tab.streaming || tab.connected) return tab

  return failQueued(showTurnQueued(tab, draft), draft.id, why)
}

export function withoutQueued(tab: Tab, queuedId: string): Tab {
  return { ...tab, queued: tab.queued?.filter((item) => item.id !== queuedId) }
}
