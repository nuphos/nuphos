import { parseMessageMetadata } from '../message-metadata'

import { agentConversations, agentMessages } from './shared'

import type { AgentMessage, AgentMessageReaction } from './shared'

const RGI_EMOJI = /^\p{RGI_Emoji}$/v

/** Distinct emoji one message can carry, and reactions in all. */
export const MAX_REACTION_EMOJI = 20
export const MAX_REACTIONS = 200

export type ReactionActor = AgentMessageReaction['by']

export type ReactionResult =
  { ok: true; changed: boolean } | { ok: false; reason: 'not_found' | 'not_a_person' | 'too_many' }

/**
 * One emoji as the picker sends it, or null. A bare text-style symbol such as
 * ❤ is taken with its emoji presentation selector, so both spell one reaction.
 */
export function normalizeReactionEmoji(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32) return null
  if (RGI_EMOJI.test(value)) return value
  const presented = `${value}️`

  return RGI_EMOJI.test(presented) ? presented : null
}

/**
 * Whether a person wrote the message: agents react to people, never to agents.
 * A user message with no metadata is the owner's own; one whose metadata does
 * not read is no one's.
 */
export function isPersonMessage(message: Pick<AgentMessage, 'role' | 'metadata'>): boolean {
  if (message.role !== 'user') return false
  if (message.metadata === undefined) return true

  return parseMessageMetadata(message.metadata)?.sender.type === 'user'
}

/**
 * Adds or removes one actor's emoji on a message. It writes the message's
 * `reactions` and the conversation's `transcriptUpdatedAt` (so open views
 * refetch) and nothing else: no message, activity, read mark, wake or write time.
 */
export async function setMessageReaction(args: {
  sessionId: string
  ownerUserId: string
  messageId: string
  emoji: string
  actor: ReactionActor
  action: 'add' | 'remove'
}): Promise<ReactionResult> {
  const filter = { sessionId: args.sessionId, userId: args.ownerUserId, messageId: args.messageId }
  const message = await agentMessages().findOne(filter)

  if (!message) return { ok: false, reason: 'not_found' }
  if (args.actor.type === 'agent' && !isPersonMessage(message))
    return { ok: false, reason: 'not_a_person' }
  const mine = { emoji: args.emoji, 'by.id': args.actor.id }
  let changed: boolean

  if (args.action === 'remove') {
    const result = await agentMessages().updateOne(
      { ...filter, reactions: { $elemMatch: mine } },
      { $pull: { reactions: mine } },
    )

    changed = result.modifiedCount > 0
  } else {
    const reactions = message.reactions ?? []

    if (reactions.some((r) => r.emoji === args.emoji && r.by.id === args.actor.id))
      return { ok: true, changed: false }
    const emoji = new Set(reactions.map((r) => r.emoji))

    if (
      reactions.length >= MAX_REACTIONS ||
      (!emoji.has(args.emoji) && emoji.size >= MAX_REACTION_EMOJI)
    )
      return { ok: false, reason: 'too_many' }
    const reaction: AgentMessageReaction = { emoji: args.emoji, by: args.actor, at: new Date() }
    // The guard keeps a double click from adding the same reaction twice.
    const result = await agentMessages().updateOne(
      { ...filter, reactions: { $not: { $elemMatch: mine } } },
      { $push: { reactions: reaction } },
    )

    changed = result.modifiedCount > 0
  }
  if (changed) await touchTranscript(args.sessionId)

  return { ok: true, changed }
}

/**
 * Moves `transcriptUpdatedAt`, so open views refetch, but not
 * `transcriptWrittenAt`. A conversation last written before that field existed
 * keeps its old `transcriptUpdatedAt` there first, so a Discord transcript with
 * no synced ids still syncs from its last write.
 */
async function touchTranscript(sessionId: string) {
  const conversation = await agentConversations().findOne(
    { sessionId },
    { projection: { transcriptUpdatedAt: 1, transcriptWrittenAt: 1 } },
  )

  if (conversation?.transcriptUpdatedAt && !conversation.transcriptWrittenAt)
    await agentConversations().updateOne(
      { sessionId, transcriptWrittenAt: { $exists: false } },
      { $set: { transcriptWrittenAt: conversation.transcriptUpdatedAt } },
    )
  await agentConversations().updateOne({ sessionId }, { $set: { transcriptUpdatedAt: new Date() } })
}

export type ReactionGroup = {
  emoji: string
  by: { type: 'user' | 'agent'; id: string; name: string }[]
}

/** Reactions grouped by emoji, in the order each emoji first appeared. */
export function groupReactions(reactions: AgentMessageReaction[] | undefined): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>()

  for (const { emoji, by } of reactions ?? []) {
    const group = groups.get(emoji) ?? { emoji, by: [] }

    group.by.push({ type: by.type, id: by.id, name: by.name })
    groups.set(emoji, group)
  }

  return [...groups.values()]
}
