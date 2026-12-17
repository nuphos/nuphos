import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import {
  agentConversations,
  getConversationBySessionId,
  upsertConversationShell,
} from '@/lib/agent/db'
import { guestSomewhere, mayAddChannelAgent, ownerAbsent } from '@/lib/agent/db/bot-guests'
import { assertBot, speakingBot } from '@/lib/agent/db/bot-membership'
import { isChannel } from '@/lib/agent/db/channels'
import { conversationParticipantIds } from '@/lib/agent/db/participants'
import { resolveEntityRefs } from '@/lib/agent/entity-refs'
import { getActiveAgentRunForSession, knownRunChannels } from '@/lib/agent/run-store'
import { getTeamMembers, getTeamMembership } from '@/lib/identity'
import { toolError, toolResult } from '@/lib/mcp/protocol'
import { plaintextRefused } from '@/lib/team-encryption'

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
  const channel = await getConversationBySessionId(id)

  if (
    !channel ||
    !isChannel(channel) ||
    channel.teamId !== ctx.teamId ||
    !channel.agentSessionIds?.includes(ctx.sessionId)
  )
    throw new Error('This conversation is not in that channel.')

  return { channel, self: await owner(ctx) }
}

/**
 * A channel this conversation posts in, and who speaks there: itself as a Bot, else the Bot
 * above it, as a Task opens a chat in its Bot's place. That Bot must be in the channel. In an
 * end-to-end encrypted team it says only what its computer sealed (#7259).
 */
export async function speakerIn(ctx: PreviewToolContext, id: string, text: string) {
  const refused = await plaintextRefused(ctx.teamId, text)

  if (refused) throw new Error(refused)
  const self = await owner(ctx)
  const speaker = await speakingBot(self).catch(() => self)
  const channel = await getConversationBySessionId(id)

  if (
    !channel ||
    !isChannel(channel) ||
    channel.teamId !== ctx.teamId ||
    !channel.agentSessionIds?.includes(speaker.sessionId)
  )
    throw new Error('This conversation is not in that channel.')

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
 * closed: any chat a teammate brought the Bot into could be the one.
 */
export async function answeringTeammate(ctx: PreviewToolContext, self: AgentConversation) {
  const active = await getActiveAgentRunForSession(self.userId, ctx.sessionId)
  const channels = active && (await knownRunChannels(self.userId, active.streamId))

  if (!channels) return guestSomewhere(ctx.sessionId, self.userId, ctx.teamId)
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

/** A group chat's record, named and owned: with only its owner and one Bot it would be the Bot's own chat. */
export async function openGroup(teamId: string, userId: string, title: string) {
  const sessionId = randomUUID()

  await upsertConversationShell({
    sessionId,
    userId,
    teamId,
    title,
    firstMessage: '',
    kind: 'channel',
  })
  await agentConversations().updateOne({ sessionId }, { $set: { group: true } })

  return sessionId
}

/** Whether these Bots are one Bot, and a teammate's: asked alone, it is their direct chat. */
export async function onlyTeammatesBot(ids: string[], userId: string) {
  if (ids.length !== 1) return false

  return Boolean(
    await agentConversations().findOne(
      { sessionId: ids[0], userId: { $ne: userId } },
      { projection: { _id: 1 } },
    ),
  )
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
