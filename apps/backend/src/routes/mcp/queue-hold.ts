import { listPendingUserMessages } from '@/lib/agent/pending-queue'
import { hasActiveAgentRunForSession } from '@/routes/agent'
import { usageHeld } from '@/routes/agent/routes-conversation-queue'

/** The usage limit the session's queue waits out, if its head is held by one. */
export async function queueHold(ownerUserId: string, sessionId: string) {
  return usageHeld((await listPendingUserMessages(ownerUserId, sessionId))[0])
}

/** What a caller is told while the session is not running a turn: why, and until when. */
export function holdNote(held: Awaited<ReturnType<typeof queueHold>>) {
  if (!held) return ''

  return (
    ' The session is waiting for its usage limit to reset' +
    (held.until ? ` (at ${held.until})` : '') +
    ', then it continues on its own.'
  )
}

/** What nuphos_ask tells a caller whose prompt joined the queue. */
export async function queuedReply(ownerUserId: string, sessionId: string) {
  if (await hasActiveAgentRunForSession(ownerUserId, sessionId)) {
    return {
      status: 'running',
      session_id: sessionId,
      progress: {
        message:
          'The Nuphos Agent is already working on this session; your prompt was handed ' +
          'to the run in progress. Poll nuphos_check for the answer.',
      },
    }
  }
  // Nothing runs: the queue waits for its next turn, or for a usage limit to reset.
  const held = await queueHold(ownerUserId, sessionId)

  return {
    status: 'running',
    session_id: sessionId,
    ...(held ? { held } : {}),
    progress: {
      message: `Your prompt is queued and runs when the session starts its next turn.${holdNote(held)} Poll nuphos_check.`,
    },
  }
}
