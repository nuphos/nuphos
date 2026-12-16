import { ObjectId } from 'mongodb'

import { logEvent } from '@/lib/observability'

import { getConversationBySessionId } from './db'
import { agentTriggers } from './trigger-db'
import { triggerIdOf } from './trigger-missed-runs'

import type { PendingUserMessage } from './pending-messages'

type Deps = {
  archived: (sessionId: string) => Promise<boolean>
  live: (triggerId: string, sessionId: string) => Promise<boolean>
}

export const triggerIsLive = async (triggerId: string, sessionId: string): Promise<boolean> =>
  Boolean(
    await agentTriggers().findOne(
      {
        _id: new ObjectId(triggerId),
        targetSessionId: sessionId,
        // A one-time Trigger is switched off when it fires, before its message is delivered.
        $or: [{ enabled: true }, { fireOnce: true, lastFiredAt: { $exists: true } }],
      },
      { projection: { _id: 1 } },
    ),
  )

const deps: Deps = {
  archived: async (sessionId) => Boolean((await getConversationBySessionId(sessionId))?.archivedAt),
  live: triggerIsLive,
}

/** Drop stale Trigger deliveries without affecting human or other resource messages. */
export async function liveTriggerMessages(
  sessionId: string,
  messages: PendingUserMessage[],
  check: Deps = deps,
): Promise<PendingUserMessage[]> {
  if (!messages.some((message) => triggerIdOf(message))) return messages
  const archived = await check.archived(sessionId)
  const kept: PendingUserMessage[] = []

  for (const message of messages) {
    const id = triggerIdOf(message)

    if (!id || (!archived && (await check.live(id, sessionId)))) kept.push(message)
    else
      logEvent('info', 'agent.trigger_fire.dropped', {
        session_id: sessionId,
        trigger_id: id,
        reason: archived ? 'task_archived' : 'trigger_inactive', // Deleted, disabled or moved to another Task.
      })
  }

  return kept
}
