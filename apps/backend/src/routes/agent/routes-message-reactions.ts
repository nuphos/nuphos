import { recordAgentEvent } from '@/lib/agent/db'
import { normalizeReactionEmoji, setMessageReaction } from '@/lib/agent/db/message-reactions'
import { createMessageMetadata } from '@/lib/agent/message-attribution'
import { AppError } from '@/lib/errors'

import { agent } from './router'
import {
  assertConversationSendable,
  readTeamIdCandidate,
  resolveVerifiedTeamId,
} from './team-scope'

import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

/**
 * Anyone who may reply in a conversation may react to its messages. A reaction
 * is only shown: it is not a message, so it wakes no agent, answers no question
 * card and approves nothing, and it is not the owner's 👍/👎 rating.
 */
async function react(c: Context<{ Variables: AuthVariables }>, action: 'add' | 'remove') {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId') ?? ''
  const messageId = c.req.param('messageId') ?? ''
  const emoji = normalizeReactionEmoji(c.req.param('emoji'))

  if (!emoji) throw new AppError(400, 'invalid_request', 'emoji must be a single emoji')
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))
  const conversation = await assertConversationSendable(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  // A Bot token reacts as its Bot, the way it posts.
  const { sender } = await createMessageMetadata(userId, 'nuphos', undefined, c.get('cliToken'))
  const result = await setMessageReaction({
    sessionId,
    ownerUserId: conversation.userId,
    messageId,
    emoji,
    actor: {
      type: sender.type === 'agent' ? 'agent' : 'user',
      id: sender.id,
      name: sender.displayName,
    },
    action,
  })

  if (!result.ok) {
    if (result.reason === 'too_many')
      throw new AppError(409, 'too_many_reactions', 'This message has too many reactions')
    if (result.reason === 'not_a_person')
      throw new AppError(403, 'forbidden', 'Agents react only to people’s messages')
    throw new AppError(404, 'not_found', 'Message not found')
  }
  if (result.changed)
    recordAgentEvent({
      conversationId: sessionId,
      event: action === 'add' ? 'message.reaction.added' : 'message.reaction.removed',
      userId,
      data: { messageId, emoji },
    })

  return c.json({ ok: true })
}

agent.put('/conversations/:sessionId/messages/:messageId/reactions/:emoji', (c) => react(c, 'add'))
agent.delete('/conversations/:sessionId/messages/:messageId/reactions/:emoji', (c) =>
  react(c, 'remove'),
)
