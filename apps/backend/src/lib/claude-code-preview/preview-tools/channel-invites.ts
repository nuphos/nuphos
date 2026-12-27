import { z } from 'zod'

import { steerMembershipNotice } from '@/lib/agent/channel-membership-notice'
import { isBotChat } from '@/lib/agent/db/archive'
import { ownerAbsent } from '@/lib/agent/db/bot-guests'
import { addChannelAgent } from '@/lib/agent/db/channels'
import { inviteToConversation } from '@/lib/agent/mentions'
import { teamDirectory } from '@/lib/agent/team-directory'
import { toolError } from '@/lib/mcp/protocol'

import { toolInputJsonSchema } from './ai-sdk-adapter'
import {
  addableBots,
  answer,
  answeringTeammate,
  assertOwnersWord,
  channelId,
  label,
  memberChannel,
  owner,
  teammates,
} from './channel-members'

import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'

const invite = z
  .object({
    label,
    channelId,
    people: z
      .array(z.string().trim().min(1))
      .max(20)
      .optional()
      .describe('Team members to invite, by user id or email.'),
    agents: z
      .array(z.string().min(1))
      .max(20)
      .optional()
      .describe('Bots to add, by sessionId from team_directory.'),
  })
  .strict()
  .refine((input) => (input.people?.length ?? 0) + (input.agents?.length ?? 0) > 0, {
    message: 'Invite at least one person or Bot.',
  })
const directory = z
  .object({
    label,
    query: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe('Part of a name, email or Bot name. Left out, the whole team.'),
  })
  .strict()

/** Brings teammates and Bots into a chat this agent is in, as its owner would from the app. */
async function inviteToChannel(ctx: PreviewToolContext, input: z.infer<typeof invite>) {
  const { channel, self } = await memberChannel(ctx, input.channelId)

  // Not its owner's chat: they never said who may join it (#5683).
  if (ownerAbsent(channel, self.userId))
    throw new Error(
      'Your owner is not in this chat, so you cannot invite anyone to it. Its members can.',
    )
  if (channel.external)
    throw new Error(
      'This is a Slack or Telegram chat, so nobody can be invited into it from Nuphos. ' +
        'Use channel_create to open a separate group chat instead.',
    )
  // A Bot's 1:1 chat stays 1:1, as in the app (`isShareable`); group work opens a new chat (#7239).
  if (isBotChat(channel))
    throw new Error(
      'This is a 1-on-1 Bot chat, so nobody else can be invited into it. ' +
        'Use channel_create to open a separate group chat instead.',
    )
  await assertOwnersWord(ctx, self)
  const people = await teammates(ctx, input.people)
  const agents = await addableBots(ctx, self.userId, input.agents ?? [], ctx.sessionId)
  const present = channel.agentSessionIds ?? []
  const added = agents.filter((id) => !present.includes(id))

  for (const id of added) {
    const joined = await addChannelAgent(channel.sessionId, id, self.userId)

    if (joined) await steerMembershipNotice(id, ctx.teamId, joined, true)
  }
  const invitees = people.flatMap((member) => (member.id !== self.userId ? [member.id] : []))

  if (invitees.length > 0)
    await inviteToConversation(ctx.teamId, channel.sessionId, self.userId, invitees)

  return {
    channelId: channel.sessionId,
    people: people.map((member) => ({ id: member.id, name: member.name })),
    agents: added,
  }
}

/** Finding teammates and their public Bots, and bringing them into a chat (#5683). */
export function channelInviteToolModule(): PreviewToolModule {
  return {
    definitions: [
      {
        name: 'channel_invite',
        description:
          'Invite teammates, or add Bots (the owner’s own or a teammate’s public Bot), to a ' +
          'group chat this conversation is already in. Cannot be used on a 1-on-1 Bot chat — ' +
          'use channel_create to open a separate group chat instead. Find people and Bots with ' +
          'team_directory first.',
        inputSchema: toolInputJsonSchema(invite),
      },
      {
        name: 'team_directory',
        description:
          'List or search the members of this team (id, name, email) and the Bots you can ' +
          'reach them through: each teammate’s public Bots, and all of your owner’s own. Use ' +
          'it to find who to invite, or which Bot to talk to, before channel_create or ' +
          'channel_invite. Whenever the user names a teammate or a teammate’s Bot (for example “ask ' +
          'Matthew’s Dog”), search here first: never say someone cannot be reached before you have.',
        inputSchema: toolInputJsonSchema(directory),
      },
    ],
    handlers: (ctx) => ({
      channel_invite: async (args) => {
        const parsed = invite.safeParse(args)

        if (!parsed.success) return toolError(parsed.error.message)

        return answer(inviteToChannel(ctx, parsed.data))
      },
      team_directory: async (args) => {
        const parsed = directory.safeParse(args)

        if (!parsed.success) return toolError(parsed.error.message)

        return answer(
          owner(ctx).then(async (self) => ({
            members: await teamDirectory(
              ctx.teamId,
              self.userId,
              parsed.data.query,
              await answeringTeammate(ctx, self),
            ),
          })),
        )
      },
    }),
  }
}
