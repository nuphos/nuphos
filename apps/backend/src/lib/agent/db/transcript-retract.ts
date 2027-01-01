import { agentConversations, agentMessages, withTeamScope } from './shared'
import { withTranscriptWriteLock } from './transcript-write-lock'

import type { AgentMessage } from './shared'

import { withoutEmptyTurnSentinel } from '@/lib/claude-code-preview/codex-turn-failure'
import { TOOL } from '@/lib/sealed-transcript-parts'

export type RetractOutcome = 'retracted' | 'not_found' | 'not_sender' | 'answered'

type Stored = Pick<AgentMessage, 'messageId' | 'role' | 'parts' | 'metadata'>

/** Parts that are only a turn's bookkeeping, not anything the agent said or did. */
function isOutput(part: unknown): boolean {
  const type = (part as { type?: unknown }).type

  if (type === 'text' || type === 'reasoning')
    return Boolean((part as { text?: string }).text?.trim())

  return (
    type === 'file' || type === 'data-steering' || (typeof type === 'string' && TOOL.test(type))
  )
}

/**
 * Whether `actorUserId` may take back `messageId`: it must be the last user
 * message, sent by them, and whatever the turn appended after it carries no
 * output. Returns the index to cut the transcript at.
 */
export function retractableAt(
  stored: Stored[],
  messageId: string,
  actorUserId: string,
  ownerUserId: string,
): { outcome: Exclude<RetractOutcome, 'retracted'> } | { outcome: 'retracted'; index: number } {
  const index = stored.findIndex((message) => message.messageId === messageId)
  const message = stored[index]

  if (!message || message.role !== 'user') return { outcome: 'not_found' }
  const sender = message.metadata?.sender
  // An agent token's message is its user's to take back.
  const senderUserId =
    sender?.type === 'agent'
      ? sender.onBehalfOf?.id
      : sender?.type === 'user'
        ? sender.id
        : undefined

  if (sender ? senderUserId !== actorUserId : actorUserId !== ownerUserId)
    return { outcome: 'not_sender' }
  const answered = stored
    .slice(index + 1)
    .some(
      (next) =>
        next.role === 'user' ||
        withoutEmptyTurnSentinel(next.parts as never).some((part) => isOutput(part)),
    )

  return answered ? { outcome: 'answered' } : { outcome: 'retracted', index }
}

/** Remove a just-sent user message (and the empty turn after it) from the transcript. */
export async function retractTrailingUserMessage(args: {
  sessionId: string
  ownerUserId: string
  teamId: string
  messageId: string
  actorUserId: string
  /** Only report what a retraction would do; change nothing. */
  dryRun?: boolean
}): Promise<RetractOutcome> {
  const { sessionId, ownerUserId } = args

  return await withTranscriptWriteLock(sessionId, ownerUserId, async () => {
    const stored = await agentMessages()
      .find({ sessionId, userId: ownerUserId })
      .sort({ index: 1 })
      .toArray()
    const verdict = retractableAt(stored, args.messageId, args.actorUserId, ownerUserId)

    if (verdict.outcome !== 'retracted' || args.dryRun) return verdict.outcome
    await agentMessages().deleteMany({
      sessionId,
      userId: ownerUserId,
      messageId: { $in: stored.slice(verdict.index).map((message) => message.messageId) },
    })
    await agentConversations().updateOne(
      withTeamScope({ sessionId, userId: ownerUserId }, args.teamId),
      // The runtime's own session still holds the prompt; its next prompt there
      // is told to drop it (consumeConversationRetracted). Set under the same
      // lock, so no turn can start between the removal and the mark.
      {
        $set: {
          messageCount: verdict.index,
          transcriptUpdatedAt: new Date(),
          claudeCodePreviewRetractedAt: new Date(),
        },
      },
    )

    return 'retracted'
  })
}

/**
 * A turn that never reached the agent put its messages back in the queue: they
 * leave the transcript until a turn runs them, so a held message shows only as
 * waiting. The turn stored nothing after them (resentAfter, Stop before the send).
 */
export async function unstoreRequeuedMessages(args: {
  sessionId: string
  ownerUserId: string
  teamId: string | undefined
  messageIds: string[]
}): Promise<void> {
  const { sessionId, ownerUserId } = args

  if (args.messageIds.length === 0) return
  await withTranscriptWriteLock(sessionId, ownerUserId, async () => {
    const { deletedCount } = await agentMessages().deleteMany({
      sessionId,
      userId: ownerUserId,
      role: 'user',
      messageId: { $in: args.messageIds },
    })

    if (deletedCount === 0) return
    await agentConversations().updateOne(
      withTeamScope({ sessionId, userId: ownerUserId }, args.teamId),
      { $inc: { messageCount: -deletedCount }, $set: { transcriptUpdatedAt: new Date() } },
    )
  })
}

/**
 * A client retries a turn that never ran on the same stream, and a reply is stored under its
 * stream's id: the failed attempt's leaves the transcript, or the retry's is dropped as
 * already stored.
 */
export async function unstoreFailedReply(args: {
  sessionId: string
  ownerUserId: string
  teamId: string | undefined
  streamId: string
}): Promise<void> {
  const { sessionId, ownerUserId } = args
  const filter = { sessionId, userId: ownerUserId, messageId: args.streamId }

  await withTranscriptWriteLock(sessionId, ownerUserId, async () => {
    const reply = await agentMessages().findOne(
      { ...filter, role: 'assistant', 'parts.type': 'turn-interrupted' },
      { projection: { parts: 1 } },
    )

    // Anything the agent said or did stays: only a turn that never ran is retried.
    if (!reply || reply.parts.some((part) => isOutput(part))) return
    await agentMessages().deleteOne(filter)
    await agentConversations().updateOne(
      withTeamScope({ sessionId, userId: ownerUserId }, args.teamId),
      { $inc: { messageCount: -1 }, $set: { transcriptUpdatedAt: new Date() } },
    )
  })
}
