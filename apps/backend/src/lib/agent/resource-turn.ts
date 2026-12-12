import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'
import { notifyNudge } from '@/lib/push/notify'

import { executeConversationTurn } from './conversation-turn'
import { agentConversations } from './db'
import { relatedQuestionsNote } from './db/pending-decision'
import { systemSender } from './message-metadata'
import { authorizedResourceTurn } from './resource-webhook'

import type { ResourceTurn } from './resource-webhook'

export async function executeResourceTurn(data: ResourceTurn, notify = notifyNudge) {
  const authorized = await authorizedResourceTurn(data)

  if (!authorized) return
  // The webhook already stored the state and health this event changed, so the
  // wakeup reads nothing more from GitHub and can't be lost to a failed read.
  const { conversation, resource } = authorized

  try {
    await executeConversationTurn(
      {
        userId: conversation.userId,
        teamId: conversation.teamId!,
        targetSessionId: data.sessionId,
        messageId: data.messageId,
        locale: conversation.metadata?.locale ?? 'en-US',
      },
      conversation,
      data.summary + relatedQuestionsNote(conversation, authorized.resource.id, 'resource'),
      'agent.resource',
      systemSender('github', 'GitHub', resource.url),
    )
  } catch (error) {
    if (!(error instanceof AppError && error.code === 'runtime_not_found')) throw error
    // Every later event would fail the same way, unseen: unlink it and tell the owner once.
    // The event itself stays in the conversation, marked undelivered.
    // Only the event that removed the link tells the owner: concurrent ones see nothing to remove.
    const { modifiedCount } = await agentConversations().updateOne(
      { sessionId: data.sessionId },
      { $pull: { linkedResources: { id: resource.id } } },
    )

    if (!modifiedCount) return
    notify([conversation.userId], {
      sessionId: data.sessionId,
      teamId: conversation.teamId!,
      title: 'GitHub updates stopped',
      body: `${resource.title} no longer wakes this conversation. ${error.message} Then link it again.`,
    })
    logEvent('warn', 'agent.resource.unlinked_runtime_gone', {
      session_id: data.sessionId,
      resource_key: resource.key,
    })
  }
}
