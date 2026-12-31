import { listPendingUserMessages, queueHead } from './pending-queue'
import { sessionClaimed } from './run-admission'

/**
 * A failed turn whose message is still to be answered is not how the session
 * stands: listed as failed, its chat says "Couldn't reply" and then replies
 * (#9460). That is while a turn holds the session, such as the next try, and
 * between quick retries. A retry with a set wait may repeat without end, so the
 * failure stays listed, and another runtime can take over.
 */
export async function withoutResentFailure<
  T extends { phase?: string; label?: string; lastOutcome?: unknown },
>(state: T, { userId, sessionId }: { userId: string; sessionId: string }): Promise<T> {
  if (state.phase !== 'failed') return state
  if (!(await sessionClaimed(userId, sessionId).catch(() => false))) {
    const queue = await listPendingUserMessages(userId, sessionId).catch(() => [])
    const head = queueHead(queue, userId)[0]

    if (!head?.attempts || head.retryAfter || head.usageHold) return state
  }
  const { label: _label, lastOutcome: _lastOutcome, ...rest } = state

  return { ...rest, phase: 'idle' } as T
}
