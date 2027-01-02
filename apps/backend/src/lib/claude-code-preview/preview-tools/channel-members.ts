import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { canAnswerIn } from '@/lib/agent/channel-chat'
import {
  agentConversations,
  getConversationBySessionId,
  upsertConversationShell,
} from '@/lib/agent/db'
import { isBotChat } from '@/lib/agent/db/archive'
import { inChatWithoutOwner, mayAddChannelAgent, ownerAbsent } from '@/lib/agent/db/bot-guests'
import { assertBot, speakingBot } from '@/lib/agent/db/bot-membership'
import { conversationParticipantIds } from '@/lib/agent/db/participants'
import { resolveEntityRefs } from '@/lib/agent/entity-refs'
import { getActiveAgentRunForSession, knownRunChannels } from '@/lib/agent/run-store'
import { getTeamMembers, getTeamMembership } from '@/lib/identity'
import { toolError, toolResult } from '@/lib/mcp/protocol'
import { plaintextRefused } from '@/lib/team-encryption'

import { joinedChannel } from './channel-refusal'

import type { AgentConversation } from '@/lib/agent/db'
import type { EntityRef } from '@/lib/agent/entity-refs'
import type { PreviewToolContext } from '../preview-tool-context'

export const label = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe('Short step label in the conversation language.')
export const channelId = z.string().uuid().describe('The channelId from the channel wake-up.')
/** A channel this conversation is in, in its team. Anything else reads as absent. */
export async function memberChannel(ctx: PreviewToolContext, id: string) {
  const channel = joinedChannel(ctx, await getConversationBySessionId(id), id, ctx.sessionId)

  return { channel, self: await owner(ctx) }
}

/**
 * A channel this conversation posts in, and who speaks there: itself as a Bot, else the Bot
 * above it, as a Task opens a chat in its Bot's place. That Bot must be in the channel. In an
 * end-to-end encrypted team it says only what its computer sealed (#7259), so it takes no
 * `card`: nothing seals one.
 */
export async function speakerIn(ctx: PreviewToolContext, id: string, text: string, card?: object) {
  const refused = await plaintextRefused(ctx.teamId, text, card)

  if (refused) throw new Error(refused)
  const self = await owner(ctx)
  const speaker = await speakingBot(self).catch(() => self)
  const channel = joinedChannel(ctx, await getConversationBySessionId(id), id, speaker.sessionId)

  return { channel, self, speaker }
}

/** The agent acts as its owner, who must still be on the team. */
export async function owner(ctx: PreviewToolContext) {
  const self = await getConversationBySessionId(ctx.sessionId)

  if (!self || !(await getTeamMembership(self.userId, ctx.teamId)))
    throw new Error('This agent’s owner is no longer on the team.')

  return self
}

/**
 * Whether this turn answers a chat its owner is not in (#5683): a teammate asks there, so the
 * agent does not speak for its owner by naming their private Bots or bringing anyone in.
 * When the run store cannot say which chats this turn answers, as without Redis, it fails
 * closed: any chat of the Bot's without its owner could be the one.
 */
export async function answeringTeammate(ctx: PreviewToolContext, self: AgentConversation) {
  const active = await getActiveAgentRunForSession(self.userId, ctx.sessionId)
  const channels = active && (await knownRunChannels(self.userId, active.streamId))

  if (!channels) return inChatWithoutOwner(ctx.sessionId, self.userId, ctx.teamId)
  for (const id of channels) {
    const chat = await getConversationBySessionId(id)

    if (chat && ownerAbsent(chat, self.userId)) return true
  }

  return false
}

/** Only on its owner's word does an agent bring anyone into a chat. */
export async function assertOwnersWord(ctx: PreviewToolContext, self: AgentConversation) {
  if (await answeringTeammate(ctx, self))
    throw new Error(
      'This turn answers a chat your owner is not in, so you cannot bring people or Bots ' +
        'into a chat for them. Ask the teammate to add them, or your owner to.',
    )
}

export async function teammates(ctx: PreviewToolContext, wanted: string[] = []) {
  const members = await getTeamMembers(ctx.teamId)
  const people = wanted.map((one) =>
    members.find((member) => member.id === one || member.email.toLowerCase() === one.toLowerCase()),
  )
  const unknown = wanted.filter((_, index) => !people[index])

  if (unknown.length > 0)
    throw new Error(
      `Not a member of this team: ${unknown.join(', ')}. Only teammates can be invited.`,
    )

  return people.flatMap((member) => (member ? [member] : []))
}

/** The Bots this owner may bring in: their own, or a teammate's public one (#5683). */
export async function addableBots(
  ctx: PreviewToolContext,
  userId: string,
  ids: string[],
  skip: string,
) {
  const agents = [...new Set(ids)].filter((id) => id !== skip)

  for (const id of agents) {
    const allowed = await mayAddChannelAgent(id, userId, ctx.teamId).catch(() => false)

    if (!allowed)
      throw new Error(`Agent ${id} is neither one of this owner’s Bots nor a public Bot.`)
    await assertBot(id)
  }

  return agents
}

/** The open 1:1 chat a teammate already has with this Bot, if the Bot still answers there. */
export async function openBotChat(teamId: string, userId: string, bot: AgentConversation) {
  const chats = await agentConversations()
    .find({
      teamId,
      kind: 'channel',
      userId,
      agentSessionIds: bot.sessionId,
      archivedAt: { $exists: false },
    })
    .sort({ updatedAt: -1 })
    .toArray()

  for (const chat of chats)
    if (isBotChat(chat) && (await canAnswerIn(chat, bot))) return chat.sessionId
}

/**
 * Creates a chat's record. Without `group`, a chat whose only members are its owner and one
 * Bot is that person's 1:1 chat with the Bot.
 */
export async function openChannel(teamId: string, userId: string, title: string, group: boolean) {
  const sessionId = randomUUID()

  await upsertConversationShell({
    sessionId,
    userId,
    teamId,
    title,
    firstMessage: '',
    kind: 'channel',
  })
  if (group) await agentConversations().updateOne({ sessionId }, { $set: { group: true } })

  return sessionId
}

// A refusal is the answer the agent needs, so it gets the reason.
export function answer(work: Promise<unknown>) {
  return work.then(toolResult, (error: unknown) =>
    toolError(error instanceof Error ? error.message : String(error)),
  )
}

/** Whether someone in the chat sees one of the post's refs as unavailable. */
export const hiddenFromSomeone = async (
  channel: AgentConversation,
  teamId: string,
  refs: EntityRef[],
) =>
  !channel.external &&
  refs.length > 0 &&
  (
    await Promise.all(
      conversationParticipantIds(channel).map((userId) =>
        resolveEntityRefs(refs, { userId, teamId }),
      ),
    )
  )
    .flat()
    .some((ref) => !ref.accessible)
