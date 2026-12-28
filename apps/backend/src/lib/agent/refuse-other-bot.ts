import { logEvent } from '@/lib/observability'

import { speakingBot } from './db/bot-membership'

import type { AgentConversation } from './db'

/**
 * Another Bot is reached in the pair's Bot DM, never by its thread (#7440). Refused only for a
 * sender that can post there: a Bot, or a Task speaking as the Bot above it.
 */
export async function refuseOtherBot(source: AgentConversation, target: AgentConversation) {
  if (!target.avatar) return
  const speaker = await speakingBot(source).catch(() => null)

  if (!speaker || speaker.sessionId === target.sessionId) return
  const isTask = speaker.sessionId !== source.sessionId

  logEvent('info', 'agent.thread.bot_to_bot', {
    caller_session_id: source.sessionId,
    caller_kind: isTask ? 'task' : 'bot',
    speaker_session_id: speaker.sessionId,
    target_session_id: target.sessionId,
  })
  throw new Error(
    'Not sent: send_message_to_thread is for Tasks and cannot message another Bot. ' +
      `Call channel_create with "${target.sessionId}" in \`agents\` (it returns your one Bot DM ` +
      'with that Bot), then send your message there with channel_post.' +
      (isTask
        ? ` Its posts there reach your Bot, not this Task: to get the answer here, ask in the post for it to be sent to thread ${source.sessionId}.`
        : ''),
  )
}
