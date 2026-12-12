import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'
import { notifyNudge } from '@/lib/push/notify'

import { executeConversationTurn } from './conversation-turn'
import { agentConversations } from './db'
import { relatedQuestionsNote } from './db/pending-decision'
import { systemSender } from './message-metadata'
import { authorizedResourceTurn } from './resource-webhook'

import type { ResourceTurn } from './resource-webhook'

type Authorized = NonNullable<Awaited<ReturnType<typeof authorizedResourceTurn>>>
type Event = Authorized & { data: ResourceTurn }

export async function executeResourceTurn(data: ResourceTurn, notify = notifyNudge) {
  await executeResourceBatch([data], notify)
}

/** The webhook stored the state and health. Recheck each binding and its access at delivery. */
export async function executeResourceBatch(batch: ResourceTurn[], notify = notifyNudge) {
  const owner = batch[0]

  if (!owner) return
  const events: Event[] = []
  const checked = new Map<string, Authorized | null>()

  for (const data of batch) {
    if (data.sessionId !== owner.sessionId) throw new Error('Mixed resource sessions')
    if (!checked.has(data.resourceId))
      checked.set(data.resourceId, await authorizedResourceTurn(data))
    const authorized = checked.get(data.resourceId)

    if (authorized) events.push({ ...authorized, data })
  }
  const first = events[0]

  if (!first) return
  const { conversation, resource } = first
  const single = events.length === 1
  const summary = events
    .map(
      ({ data, resource: link }) =>
        (single ? data.summary : link.url + ' — ' + data.summary) +
        relatedQuestionsNote(conversation, link.id, 'resource'),
    )
    .join('\n')

  try {
    await executeConversationTurn(
      {
        userId: conversation.userId,
        teamId: conversation.teamId!,
        targetSessionId: owner.sessionId,
        // Keep the id stable even if the first binding is no longer authorized on retry.
        messageId: owner.messageId,
        locale: conversation.metadata?.locale ?? 'en-US',
      },
      conversation,
      summary,
      'agent.resource',
      systemSender('github', 'GitHub', single ? resource.url : undefined),
    )
  } catch (error) {
    if (!(error instanceof AppError && error.code === 'runtime_not_found')) throw error

    for (const entry of checked.values()) {
      if (entry) await unlinkGone(entry, error, notify)
    }
  }
}

async function unlinkGone(
  { conversation, resource }: Authorized,
  error: AppError,
  notify: typeof notifyNudge,
) {
  // Every later event would fail the same way, unseen: unlink it and tell the owner once.
  // The event itself stays in the conversation, marked undelivered.
  // Only the event that removed the link tells the owner: concurrent ones see nothing to remove.
  const { modifiedCount } = await agentConversations().updateOne(
    { sessionId: conversation.sessionId },
    { $pull: { linkedResources: { id: resource.id } } },
  )

  if (!modifiedCount) return
  notify([conversation.userId], {
    sessionId: conversation.sessionId,
    teamId: conversation.teamId!,
    title: 'GitHub updates stopped',
    body: `${resource.title} no longer wakes this conversation. ${error.message} Then link it again.`,
  })
  logEvent('warn', 'agent.resource.unlinked_runtime_gone', {
    session_id: conversation.sessionId,
    resource_key: resource.key,
  })
}
