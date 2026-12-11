import { z } from 'zod'

import { getConversationBySessionId } from '@/lib/agent/db'
import { isChannel } from '@/lib/agent/db/channels'
import { normalizeReactionEmoji, setMessageReaction } from '@/lib/agent/db/message-reactions'
import { getTeamMembership } from '@/lib/identity'
import { toolError, toolResult } from '@/lib/mcp/protocol'

import { toolInputJsonSchema } from './ai-sdk-adapter'

import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'

const react = z
  .object({
    label: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .describe('Short step label in the conversation language.'),
    messageId: z
      .string()
      .min(1)
      .max(200)
      .describe(
        'The messageId of the person’s message: from its nuphos_message_metadata here, or from channel_read.',
      ),
    emoji: z.string().min(1).max(32).describe('One emoji, e.g. 👍, ✅, 👀 or 🎉.'),
    action: z.enum(['add', 'remove']).describe('add your reaction, or remove one you added.'),
    channelId: z
      .string()
      .uuid()
      .optional()
      .describe('The channel the message is in. Omit for a message in this conversation.'),
  })
  .strict()

type ReactInput = z.infer<typeof react>

const REFUSALS = {
  not_a_person: 'You react only to a person’s message, never to an agent’s.',
  too_many: 'That message has too many reactions.',
  not_found: 'No message with that messageId here.',
} as const

/** The channel a reaction goes to: one this conversation is in, in its team. */
async function memberChannel(ctx: PreviewToolContext, id: string) {
  const channel = await getConversationBySessionId(id)

  if (
    !channel ||
    !isChannel(channel) ||
    channel.teamId !== ctx.teamId ||
    !channel.agentSessionIds?.includes(ctx.sessionId)
  )
    throw new Error('This conversation is not in that channel.')
  if (channel.external)
    throw new Error(
      'React to a Slack channel’s messages with slack_react; Telegram chats have no reactions yet.',
    )

  return channel
}

/** Reacts as this conversation, in itself or in a channel it is in. */
async function reactAsAgent(ctx: PreviewToolContext, input: ReactInput) {
  const emoji = normalizeReactionEmoji(input.emoji)

  if (!emoji) throw new Error('emoji must be a single emoji.')
  const self = await getConversationBySessionId(ctx.sessionId)

  if (!self || !(await getTeamMembership(self.userId, ctx.teamId)))
    throw new Error('This agent’s owner is no longer on the team.')
  const target = input.channelId ? await memberChannel(ctx, input.channelId) : self
  const result = await setMessageReaction({
    sessionId: target.sessionId,
    ownerUserId: target.userId,
    messageId: input.messageId,
    emoji,
    actor: { type: 'agent', id: self.sessionId, name: self.title || 'Nuphos agent' },
    action: input.action,
  })

  if (!result.ok) throw new Error(REFUSALS[result.reason])

  return { [input.action === 'add' ? 'added' : 'removed']: result.changed, emoji }
}

export function reactionToolModule(): PreviewToolModule {
  return {
    definitions: [
      {
        name: 'message_react',
        description:
          'Add or remove your emoji reaction on a person’s message, in this conversation or in ' +
          'a Nuphos channel this conversation is in (pass channelId). Use it in place of a ' +
          'text reply when a reaction says it all, e.g. 👀 when you start on a request, ✅ ' +
          'when a small one is done, 👍 for thanks, instead of an acknowledgement post. A ' +
          'reaction is only shown: it wakes no one, approves nothing and answers no ' +
          'request_user_decision card, so never use one where a person waits for an answer, a ' +
          'result or a choice. You can remove only reactions you added.',
        inputSchema: toolInputJsonSchema(react),
      },
    ],
    handlers: (ctx) => ({
      message_react: async (args) => {
        const parsed = react.safeParse(args)

        if (!parsed.success) return toolError(parsed.error.message)

        // A refusal is the answer the agent needs, so it gets the reason.
        return reactAsAgent(ctx, parsed.data).then(toolResult, (error: unknown) =>
          toolError(error instanceof Error ? error.message : String(error)),
        )
      },
    }),
  }
}
