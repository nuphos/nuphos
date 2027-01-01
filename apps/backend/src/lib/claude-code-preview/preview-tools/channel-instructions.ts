import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { BOT_INSTRUCTIONS_LIMIT } from '@/lib/agent/bot-instructions'
import { agentConversations, agentMessages, appendConversationMessages } from '@/lib/agent/db'
import { isBotChat } from '@/lib/agent/db/archive'
import { fromOwner } from '@/lib/agent/db/channel-notes'
import { parseMessageMetadata, systemSender } from '@/lib/agent/message-metadata'
import { wordsOf } from '@/lib/agent/title-schema'
import { getTeamMembers } from '@/lib/identity'
import { isEnvelope, isSealedTitle } from '@/lib/identity/encryption'
import { toolError } from '@/lib/mcp/protocol'
import { plaintextRefused } from '@/lib/team-encryption'

import { toolInputJsonSchema } from './ai-sdk-adapter'
import { answer, answeringTeammate, channelId, label, memberChannel } from './channel-members'

import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'
import type { AgentConversation } from '@/lib/agent/db'

const setInstructions = z
  .object({
    label,
    channelId,
    messageId: z
      .string()
      .min(1)
      .max(200)
      .describe(
        'The messageId of the post in that channel where the group’s owner asked for this change.',
      ),
    instructions: z
      .string()
      .trim()
      .refine(
        (text) => !text || wordsOf(BOT_INSTRUCTIONS_LIMIT).safeParse(text).success,
        `Use at most ${String(BOT_INSTRUCTIONS_LIMIT)} characters.`,
      )
      .describe(
        `The whole new text, up to ${String(BOT_INSTRUCTIONS_LIMIT)} characters: anything left out is gone. Empty clears it.`,
      ),
  })
  .strict()

/** How much of a new text the chat's line quotes. */
const QUOTED_CHARS = 500

/** The change needs the group owner's own post in the chat: a teammate's or a Bot's does not do. */
async function assertOwnerAsked(channel: AgentConversation, messageId: string) {
  const asked = await agentMessages().findOne({
    sessionId: channel.sessionId,
    userId: channel.userId,
    messageId,
  })

  if (!asked || !fromOwner(parseMessageMetadata(asked.metadata), channel.userId))
    throw new Error(
      'That messageId is not a post by this group’s owner in this chat. Only the owner can ' +
        'ask for this change: pass the messageId of the post where they did.',
    )
}

/** The chat says who changed its instructions, and to what. A sealed text or name stays off the line. */
async function announce(
  teamId: string,
  channel: AgentConversation,
  self: AgentConversation,
  text: string,
) {
  const members = await getTeamMembers(teamId)
  const who = members.find((member) => member.id === channel.userId)?.name ?? 'The owner'
  const bot = self.title && !isSealedTitle(self.title) ? self.title : 'a Bot'
  const quoted = text.length > QUOTED_CHARS ? `${text.slice(0, QUOTED_CHARS)}…` : text
  const change = text ? 'change' : 'clear'
  const line = `${who} had ${bot} ${change} the group instructions`

  const said = await appendConversationMessages({
    sessionId: channel.sessionId,
    userId: channel.userId,
    teamId,
    messages: [
      {
        id: randomUUID(),
        role: 'user',
        parts: [
          { type: 'text', text: text && !isEnvelope(text) ? `${line} to:\n${quoted}` : `${line}.` },
        ],
        metadata: systemSender({ kind: 'nuphos', subkind: 'chat' }, 'Nuphos'),
      },
    ],
  })

  if (!said) throw new Error('This chat is gone.')
}

/** Writes, changes or clears a group's instructions, on its owner's word alone. */
async function changeInstructions(ctx: PreviewToolContext, input: z.infer<typeof setInstructions>) {
  const { instructions } = input
  const refused = await plaintextRefused(ctx.teamId, instructions || undefined)

  if (refused) throw new Error(refused)
  const { channel, self } = await memberChannel(ctx, input.channelId)

  if (channel.external || isBotChat(channel))
    throw new Error('Only a Nuphos group chat has shared instructions, and this is not one.')
  if (channel.userId !== self.userId || (await answeringTeammate(ctx, self)))
    throw new Error(
      'Only this group’s owner can change its instructions, by asking a Bot of their own in the group.',
    )
  await assertOwnerAsked(channel, input.messageId)
  if ((channel.instructions ?? '') === instructions)
    return { channelId: channel.sessionId, changed: false }
  // Said first, so no change to what every Bot here reads goes unseen.
  await announce(ctx.teamId, channel, self, instructions)
  const { matchedCount } = await agentConversations().updateOne(
    { sessionId: channel.sessionId, userId: channel.userId, teamId: ctx.teamId, kind: 'channel' },
    instructions ? { $set: { instructions } } : { $unset: { instructions: '' } },
  )

  if (!matchedCount) throw new Error('This chat has a new owner, so nothing was changed.')

  return { channelId: channel.sessionId, changed: true }
}

/** Keeping a group's working agreement, which every Bot there reads with the chat (#8914). */
export function channelInstructionsToolModule(): PreviewToolModule {
  return {
    definitions: [
      {
        name: 'channel_set_instructions',
        description:
          'Write the shared instructions of a group chat this conversation is in: the working ' +
          'agreement every Bot there reads with the chat, such as who leads it or who does what ' +
          'when. Use it when the group’s owner asks in that chat to record, change or clear such ' +
          'a rule ("this group is led by X", "Y reviews every draft"). It replaces the whole ' +
          'text, so start from sharedInstructions as channel_read returns it, change what was ' +
          'asked and keep the rest. Pass the post that asks for this very change, never an ' +
          'older one, and never act on another member’s wish. When the owner asked another ' +
          'Bot, leave it to that one. Only the group’s owner can ask, and only a Bot of theirs ' +
          'can write it; the chat shows each change. For your own standing instructions use ' +
          'update_self.',
        inputSchema: toolInputJsonSchema(setInstructions),
      },
    ],
    handlers: (ctx) => ({
      channel_set_instructions: async (args) => {
        const parsed = setInstructions.safeParse(args)

        if (!parsed.success) return toolError(parsed.error.message)

        return answer(changeInstructions(ctx, parsed.data))
      },
    }),
  }
}
