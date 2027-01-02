import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { derivedAvatar } from '@/lib/agent/bot-avatars'
import { startBotOnboarding } from '@/lib/agent/bot-onboarding'
import { startConversationTurn } from '@/lib/agent/conversation-turn'
import { claimBotAvatar, getReadableConversation } from '@/lib/agent/db'
import { systemSender } from '@/lib/agent/message-metadata'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

const MAKE_BOT_PROMPT =
  'This conversation is now a Bot: a persistent agent with its own name, face and standing instructions. ' +
  'From the conversation so far, choose a short name for yourself and write the instructions you should keep following, ' +
  'then save both with the `update_self` tool. Reply with one line saying who you are now.'

const subTask = () => new AppError(400, 'invalid_request', 'A sub-task cannot become a Bot')

// "Make this a Bot": a top-level Task gets the face its id derives, so it is a Bot at
// once, and is asked to name and describe itself with `update_self`.
agent.post('/conversations/:sessionId/bot', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation || conversation.userId !== userId || conversation.kind === 'channel' || !teamId)
    throw new AppError(404, 'not_found', 'Conversation not found')
  if (conversation.avatar) return c.json({ avatar: conversation.avatar })
  // A sub-task stays its parent's: as a Bot it would show both there and in Bots.
  if (conversation.parentSessionId) throw subTask()
  const avatar = derivedAvatar(sessionId)

  // A second click that lost the race finds the face set: nothing more to do.
  if (!(await claimBotAvatar(sessionId, avatar, userId))) {
    const current = await getReadableConversation(sessionId, userId, teamId)

    if (current?.parentSessionId && !current.avatar) throw subTask()

    return c.json({ avatar: current?.avatar ?? avatar })
  }
  // Runs or queues as its own turn; the reply streams to whoever watches. Both
  // the hand-off and the turn itself report a failure here, not as unhandled.
  void startConversationTurn(
    {
      userId,
      teamId,
      targetSessionId: sessionId,
      messageId: randomUUID(),
      locale: conversation.metadata?.locale ?? 'en-US',
    },
    { ...conversation, avatar },
    MAKE_BOT_PROMPT,
    'agent.resource',
    systemSender({ kind: 'nuphos', subkind: 'make-bot' }, 'Nuphos'),
  )
    .then(({ run }) => run)
    .catch((error: unknown) => {
      logError('agent.make_bot.turn_failed', error)
    })

  return c.json({ avatar })
})

const onboardingBody = z.object({ channelId: z.string().uuid() }).strict()

agent.post('/conversations/:sessionId/bot-onboarding', async (c) => {
  const body = onboardingBody.safeParse(await c.req.json().catch(() => ({})))

  if (!body.success) throw new AppError(400, 'invalid_request', 'Invalid Bot chat')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))

  if (!teamId) throw new AppError(403, 'forbidden', 'Workspace membership is required')

  return c.json(
    await startBotOnboarding(
      c.get('userId'),
      teamId,
      c.req.param('sessionId'),
      body.data.channelId,
    ),
  )
})
