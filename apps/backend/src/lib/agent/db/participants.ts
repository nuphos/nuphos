import { randomUUID } from 'node:crypto'

import { withTransaction } from '@/lib/db'

import { agentConversations, agentMessages } from './shared'

import type { GeneralAccess } from './access'
import type { AgentConversation } from './shared'
import type { ConversationTimelineEvent } from './timeline-events'

/**
 * Append teammates to a conversation's participant list and answer with the
 * conversation as it now stands. `$addToSet` makes this idempotent, so the send
 * path can call it without first reading the doc and two simultaneous invites
 * of the same person cannot duplicate them; returning the post-write document
 * means a caller rendering the result cannot miss a concurrent invite either.
 */
export async function addConversationParticipants(
  sessionId: string,
  userIds: readonly string[],
): Promise<AgentConversation | null> {
  const ids = Array.from(new Set(userIds.filter((id) => id.length > 0)))

  if (ids.length === 0) return null

  return await agentConversations().findOneAndUpdate(
    { sessionId },
    { $addToSet: { participantIds: { $each: ids } } },
    { returnDocument: 'after' },
  )
}

// Bounded so the conversation doc, which every detail read returns, cannot grow
// without limit in a session people keep coming and going from.
const MAX_TIMELINE_EVENTS = 200

export function pushTimelineEvent(event: ConversationTimelineEvent) {
  return { timelineEvents: { $each: [event], $slice: -MAX_TIMELINE_EVENTS } }
}

/** Takes away an agent's couldn't-reply record in a channel: it replied there, or a newer one replaces it. */
export async function clearReplyFailed(channelId: string, agentId: string) {
  await agentConversations().updateOne(
    { sessionId: channelId },
    { $pull: { timelineEvents: { kind: 'agent_reply_failed', agentId } } },
  )
}

const spentRecord = { kind: 'agent_reply_failed', cause: 'usage_limit' } as const

/**
 * The agents a spent allowance that no reset gives back stopped from replying in some chat
 * (#8995). Their queue holds nothing to say so, and a chat is sent no record of the failure.
 */
export async function spentAgents(agentIds: string[]): Promise<Set<string>> {
  if (agentIds.length === 0) return new Set()
  const chats = await agentConversations()
    .find({
      kind: 'channel',
      agentSessionIds: { $in: agentIds },
      timelineEvents: { $elemMatch: spentRecord },
    })
    .project<Pick<AgentConversation, 'timelineEvents'>>({ _id: 0, timelineEvents: 1 })
    .toArray()

  return new Set(
    chats.flatMap((chat) =>
      (chat.timelineEvents ?? []).flatMap((event) =>
        event.kind === 'agent_reply_failed' && event.cause === 'usage_limit' && event.agentId
          ? [event.agentId]
          : [],
      ),
    ),
  )
}

/** It replied, so its allowance is back, whichever chat it was refused in. */
export async function clearSpent(agentId: string) {
  await agentConversations().updateMany(
    { kind: 'channel', agentSessionIds: agentId },
    { $pull: { timelineEvents: { ...spentRecord, agentId } } },
  )
}

/**
 * Bring teammates in on someone's behalf, record who did it, and give each an
 * entry kept like an @mention's, which their desktop announces. Each id is a
 * separate conditional write, so only a person who was actually absent gets an
 * "invited" event and an entry, and is in `added` — re-inviting a participant, the owner, or
 * racing another invite of the same person adds nothing twice.
 */
export async function inviteConversationParticipants(
  sessionId: string,
  actor: { id: string; name: string },
  userIds: readonly string[],
): Promise<{ conversation: AgentConversation | null; added: string[] }> {
  const added: string[] = []

  for (const id of new Set(userIds)) {
    const at = new Date()
    const entry = { messageId: `invite:${randomUUID()}`, at, by: actor }
    const { modifiedCount } = await agentConversations().updateOne(
      { sessionId, userId: { $ne: id }, participantIds: { $ne: id } },
      {
        $push: {
          participantIds: id,
          ...pushTimelineEvent({
            kind: 'participant_invited',
            at,
            actorId: actor.id,
            targetId: id,
          }),
        },
        $set: { [`mentions.${id}`]: entry },
      },
    )

    if (modifiedCount > 0) added.push(id)
  }

  return { conversation: await agentConversations().findOne({ sessionId }), added }
}

export async function setGeneralAccess(
  sessionId: string,
  generalAccess: GeneralAccess,
): Promise<AgentConversation | null> {
  return await agentConversations().findOneAndUpdate(
    { sessionId },
    { $set: { generalAccess } },
    { returnDocument: 'after' },
  )
}

/** Take someone out of the conversation; a no-op when they were not in it. */
export async function removeConversationParticipant(
  sessionId: string,
  actorId: string,
  userId: string,
): Promise<AgentConversation | null> {
  await agentConversations().updateOne(
    { sessionId, participantIds: userId },
    {
      $pull: { participantIds: userId },
      // Their mention or invite entry here goes with them.
      $unset: { [`mentions.${userId}`]: '' },
      $push: pushTimelineEvent({
        kind: 'participant_removed',
        at: new Date(),
        actorId,
        targetId: userId,
      }),
    },
  )

  return await agentConversations().findOne({ sessionId })
}

/**
 * A group chat's owner leaving: whoever joined it first owns it from then on.
 * A chat keeps its posts under its owner, so they move with it. Answers null when
 * nobody else is in the chat to hand it to.
 */
export async function handOverChannel(
  channel: AgentConversation,
): Promise<AgentConversation | null> {
  const owner = channel.userId
  const next = conversationParticipantIds(channel)[1]

  if (!next) return null
  await withTransaction(async (session) => {
    const moved = await agentConversations().updateOne(
      { sessionId: channel.sessionId, userId: owner, participantIds: next },
      {
        $set: { userId: next },
        $pull: { participantIds: { $in: [owner, next] } },
        $unset: { [`mentions.${owner}`]: '' },
        $push: pushTimelineEvent({
          kind: 'participant_removed',
          at: new Date(),
          actorId: owner,
          targetId: owner,
        }),
      },
      { session },
    )

    if (moved.matchedCount === 0) return
    await agentMessages().updateMany(
      { sessionId: channel.sessionId, userId: owner },
      { $set: { userId: next } },
      { session },
    )
  })

  return await agentConversations().findOne({ sessionId: channel.sessionId })
}

/**
 * The conversation's people, owner first. Callers already hold the doc, so this
 * is a pure shaping step: it de-duplicates the owner out of the participant
 * list (a legacy row could carry them) and keeps the order stable for the UI.
 */
export function conversationParticipantIds(conversation: {
  userId: string
  participantIds?: string[]
}): string[] {
  const seen = new Set<string>([conversation.userId])
  const ids = [conversation.userId]

  for (const id of conversation.participantIds ?? []) {
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }

  return ids
}
