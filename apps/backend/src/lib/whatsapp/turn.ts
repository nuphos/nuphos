import { createMessageMetadata } from '@/lib/agent/message-attribution'
import { buildPendingUserMessage } from '@/lib/agent/pending-messages'
import { pausedTurnKind } from '@/lib/agent/round-continuation'
import { turnRunner } from '@/lib/agent/turn-runner'
import { getTeamMembership, signNuphosToken } from '@/lib/identity'
import { logError } from '@/lib/observability'
import { SlackAgentRunSink } from '@/lib/slack/stream-sink'
import { buildMessagesForLarkTurn } from '@/routes/lark/transcript'

import { whatsappAgents } from './store'

import type { WhatsAppClient, WhatsAppText } from './api'
import type { WhatsAppAgent } from './store'

const FAILED = 'Nuphos hit an error while handling this request.'

/** Answers one WhatsApp message with a turn in the member's WhatsApp session. Never rejects. */
export async function handleWhatsAppMessage(args: {
  agent: WhatsAppAgent
  client: Pick<WhatsAppClient, 'sendText'>
  message: WhatsAppText
}): Promise<void> {
  const { agent, client, message } = args
  const say = (text: string) => client.sendText(message.from, text)

  try {
    // The agent acts as the member, so leaving the team ends it.
    if (!(await getTeamMembership(agent.userId, agent.teamId))) {
      await whatsappAgents().deleteOne({ _id: agent._id })

      return
    }
    const metadata = await createMessageMetadata(agent.userId, 'whatsapp')
    // A message that arrives mid-turn is queued; the running turn takes it at its next step.
    const turn = await turnRunner.admitChannelTurn({
      userId: agent.userId,
      sessionId: agent.sessionId,
      message: buildPendingUserMessage({
        renderedText: message.text,
        source: 'whatsapp',
        metadata,
        actorUserId: agent.userId,
      }),
    })

    if (turn.mode === 'taken') return
    if (turn.mode !== 'run') {
      await say(
        "I'm mid-way through the previous message and couldn't hold on to that one — send it again in a moment.",
      )

      return
    }

    try {
      const sink = new SlackAgentRunSink(say)
      const outcome = await turnRunner.runAgentForTrigger({
        userId: agent.userId,
        nuphosToken: signNuphosToken(agent.userId, 60 * 60 * 8),
        teamId: agent.teamId,
        sessionId: agent.sessionId,
        messages: await buildMessagesForLarkTurn({
          sessionId: agent.sessionId,
          userId: agent.userId,
          teamId: agent.teamId,
          renderedText: message.text,
          metadata,
          carried: turn.carried,
        }),
        firstMessage: message.text,
        source: 'whatsapp.agent',
        frameSink: sink,
      })

      await sink.settle()
      if (sink.terminal() === 'paused') {
        await sink.say(
          pausedTurnKind(outcome.pauseReason) === 'budget-exhausted'
            ? 'This task needs another turn. Reply here and I will continue.'
            : 'This turn stopped before finishing. Reply here to resume.',
        )
      } else if (sink.terminal() === 'error') {
        await sink.say(FAILED)
      }
    } finally {
      turn.release()
    }
  } catch (err) {
    // Only ids go in the log: never the message text.
    logError('whatsapp.turn.error', err, { team_id: agent.teamId, session_id: agent.sessionId })
    await say(FAILED).catch(() => {})
  }
}
