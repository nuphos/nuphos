import { z } from 'zod'

import { getConversationBySessionId } from '@/lib/agent/db'
import { assertBot } from '@/lib/agent/db/bot-membership'
import { isChannel, mayAddChannelAgent } from '@/lib/agent/db/channels'
import { getTeamMembers, getTeamMembership } from '@/lib/identity'
import { toolError, toolResult } from '@/lib/mcp/protocol'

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

/** The agent acts as its owner, who must still be on the team. */
export async function owner(ctx: PreviewToolContext) {
  const self = await getConversationBySessionId(ctx.sessionId)

  if (!self || !(await getTeamMembership(self.userId, ctx.teamId)))
    throw new Error('This agent’s owner is no longer on the team.')

  return self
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

// A refusal is the answer the agent needs, so it gets the reason.
export function answer(work: Promise<unknown>) {
  return work.then(toolResult, (error: unknown) =>
    toolError(error instanceof Error ? error.message : String(error)),
  )
}
