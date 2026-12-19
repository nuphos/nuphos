import { logError, logEvent } from '@/lib/observability'

import { openBotDmOf } from './bot-dm-open'
import { appendConversationMessages, getConversationBySessionId } from './db'
import { speakingBot } from './db/bot-membership'
import { isChannel } from './db/channels'

import type { ThreadActor } from './thread-bridge'

export const BOT_DM_DEPRECATION =
  'Sending to another Bot with send_message_to_thread is deprecated: this message is also kept in ' +
  'the one Bot DM of the two Bots. To talk to a Bot, call channel_create with it in `agents` (it ' +
  'returns that same Bot DM) and use channel_post. send_message_to_thread is for your own Tasks.'

/**
 * A message sent to another Bot of the same owner, kept in the pair's Bot DM (#7440). The Bot
 * is still sent it as before, so nothing wakes from the record. Null when the target is not a
 * Bot, or the sender speaks as no other Bot: a Task and its own Bot, say.
 */
export async function recordInBotDm(
  actor: ThreadActor,
  targetSessionId: string,
  prompt: string,
  messageId: string,
): Promise<{ channelId: string } | null> {
  const [source, target] = await Promise.all([
    getConversationBySessionId(actor.sessionId),
    getConversationBySessionId(targetSessionId),
  ])

  if (!source || !target?.avatar || isChannel(target)) return null
  const speaker = await speakingBot(source).catch(() => null)

  if (!speaker || speaker.sessionId === target.sessionId) return null
  // What retiring this path (#7440) has to count: who still sends to a Bot, and as what.
  logEvent('info', 'agent.thread.bot_to_bot', {
    caller_session_id: source.sessionId,
    caller_kind: speaker.sessionId === source.sessionId ? 'bot' : 'task',
    speaker_session_id: speaker.sessionId,
    target_session_id: target.sessionId,
  })
  const channelId = await openBotDmOf(
    actor.teamId,
    actor.userId,
    [speaker.sessionId, target.sessionId],
    `${speaker.title} & ${target.title}`,
    actor.sessionId,
  )

  await appendConversationMessages({
    sessionId: channelId,
    userId: actor.userId,
    teamId: actor.teamId,
    messages: [
      {
        id: messageId,
        role: 'user',
        parts: [{ type: 'text', text: prompt }],
        metadata: {
          version: 1,
          sender: { type: 'agent', id: speaker.sessionId, displayName: speaker.title },
          source: 'agent.thread',
          sourceSessionId: actor.sessionId,
          sentAt: new Date().toISOString(),
        },
      },
    ],
  })

  return { channelId }
}

/**
 * A sent message's receipt, with its Bot DM and the deprecation note when it went to another
 * Bot. Delivered as ever: the record is a copy, so a failure of it never undoes the message.
 */
export async function withBotDm<Receipt extends { messageId: string }>(
  actor: ThreadActor,
  targetSessionId: string,
  prompt: string,
  sent: Receipt,
) {
  const dm = await recordInBotDm(actor, targetSessionId, prompt, sent.messageId).catch(
    (error: unknown) => {
      logError('agent.thread.bot_dm_record_failed', error, { session_id: actor.sessionId })

      return null
    },
  )

  return dm
    ? {
        ...sent,
        botDm: { channelId: dm.channelId, url: `/teams/${actor.teamId}/agent/${dm.channelId}` },
        deprecated: BOT_DM_DEPRECATION,
      }
    : sent
}
