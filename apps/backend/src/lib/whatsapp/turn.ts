import { createMessageMetadata } from '@/lib/agent/message-attribution'
import { buildPendingUserMessage } from '@/lib/agent/pending-messages'
import { pausedTurnKind } from '@/lib/agent/round-continuation'
import { turnRunner } from '@/lib/agent/turn-runner'
import { getTeamMembership, signNuphosToken } from '@/lib/identity'
import { logError } from '@/lib/observability'
import { SlackAgentRunSink } from '@/lib/slack/stream-sink'
import { teamCapabilities } from '@/lib/team-encryption'
import { buildMessagesForLarkTurn } from '@/routes/lark/transcript'

import { whatsappAgents } from './store'

import type { WhatsAppClient, WhatsAppText } from './api'
import type { WhatsAppAgent } from './store'

type WhatsAppRunner = Pick<typeof turnRunner, 'admitChannelTurn' | 'runAgentForTrigger'>

const FAILED = 'Nuphos hit an error while handling this request.'

/**
 * Admits one WhatsApp message into the member's WhatsApp session and resolves
 * once it is stored there; the turn it starts carries on in the background. A
 * message that arrives while a turn runs is taken by that turn at its next step.
 * Never rejects.
 */
export async function handleWhatsAppMessage(args: {
  agent: WhatsAppAgent
  client: Pick<WhatsAppClient, 'sendText'>
  message: WhatsAppText
  signal: AbortSignal
  runner?: WhatsAppRunner
}): Promise<void> {
  const { agent, client, message, signal, runner = turnRunner } = args
  // A disconnected agent (lease lost, key removed) stays silent.
  const say = async (text: string) => {
    if (!signal.aborted) await client.sendText(message.from, text)
  }

  try {
    // The agent acts as the member, so leaving the team ends it, as does the team turning on
    // end-to-end encryption.
    if (
      !(await getTeamMembership(agent.userId, agent.teamId)) ||
      !(await teamCapabilities(agent.teamId)).channelBridges
    ) {
      await whatsappAgents().deleteOne({ _id: agent._id })

      return
    }
    const metadata = await createMessageMetadata(agent.userId, 'whatsapp')
    const turn = await runner.admitChannelTurn({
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

    void runTurn({ agent, message, metadata, turn, say, runner })
  } catch (err) {
    // Only ids go in the log: never the message text.
    logError('whatsapp.turn.error', err, { team_id: agent.teamId, session_id: agent.sessionId })
    await say(FAILED).catch(() => {})
  }
}

async function runTurn(args: {
  agent: WhatsAppAgent
  message: WhatsAppText
  metadata: Awaited<ReturnType<typeof createMessageMetadata>>
  turn: Extract<Awaited<ReturnType<typeof turnRunner.admitChannelTurn>>, { mode: 'run' }>
  runner: WhatsAppRunner
  say: (text: string) => Promise<void>
}): Promise<void> {
  const { agent, message, metadata, turn, say, runner } = args

  try {
    const sink = new SlackAgentRunSink(say)
    const outcome = await runner.runAgentForTrigger({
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
  } catch (err) {
    logError('whatsapp.turn.error', err, { team_id: agent.teamId, session_id: agent.sessionId })
    await say(FAILED).catch(() => {})
  } finally {
    turn.release()
  }
}
