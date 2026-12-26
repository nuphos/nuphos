import { Hono } from 'hono'

import { canAnswerIn } from '@/lib/agent/channel-chat'
import { getConversationBySessionId } from '@/lib/agent/db'
import { isBotChat } from '@/lib/agent/db/archive'
import { isChannel } from '@/lib/agent/db/channels'
import { AppError } from '@/lib/errors'
import { endVoiceCall, renewVoiceCall, startVoiceCall, voiceUsageView } from '@/lib/voice-calls'
import { assertConversationSendable } from '@/routes/agent/team-scope'
import { createRouter } from '@/routes/registry/router'

import type { AgentConversation } from '@/lib/agent/db'
import type { TeamAuthVariables } from '@/middleware/auth'

/** Tasks and 1:1 Bot chats with an active, reachable Bot can take a live voice call. */
async function assertCallableConversation(conversation: AgentConversation) {
  if (!isChannel(conversation)) return
  if (!isBotChat(conversation))
    throw new AppError(
      409,
      'voice_call_unsupported',
      'Live voice calls are only available in Tasks and 1:1 Bot chats.',
    )
  const botId = conversation.agentSessionIds?.[0]
  const bot = botId ? await getConversationBySessionId(botId) : null

  if (!(await canAnswerIn(conversation, bot)))
    throw new AppError(403, 'bot_unavailable', 'This Bot cannot answer calls right now.')
}

/**
 * Live voice calls from Desktop (#7096): each start or renewal returns a short-lived
 * Gemini Live token for the next stretch of the call. When the deployment has a billing
 * service, a team needs the voice minutes billing sets on it.
 */
const router = createRouter(
  '/teams/:teamId/voice-calls',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

router.handle('teams.voiceCalls.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { sessionId?: unknown } | null
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
  const teamId = c.get('teamId')
  const userId = c.get('userId')

  if (!sessionId) throw new AppError(400, 'invalid_input', 'sessionId is required')
  // A call asks the conversation's agent as the caller, so it needs what sending a message needs.
  const conversation = await assertConversationSendable(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  await assertCallableConversation(conversation)

  return c.json(await startVoiceCall(teamId, userId, sessionId), 201)
})

router.handle('teams.voiceCalls.renew.create', async (c) =>
  c.json(await renewVoiceCall(c.get('teamId'), c.get('userId'), c.req.param('callId'))),
)

router.handle('teams.voiceCalls.end.create', async (c) => {
  const body = (await c.req.json().catch(() => null)) as { usage?: unknown } | null

  return c.json(
    await endVoiceCall(
      c.get('teamId'),
      c.get('userId'),
      c.req.param('callId'),
      usageTotals(body?.usage),
    ),
  )
})

/** The Live session's numeric usage totals, the only part of the client's report that is kept. */
function usageTotals(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const totals = Object.entries(value)
    .filter(
      (entry): entry is [string, number] => Number.isFinite(entry[1]) && entry[0].length <= 64,
    )
    .slice(0, 20)

  return totals.length ? Object.fromEntries(totals) : undefined
}

/** This month's live voice use against the team's limit. */
const usageRouter = createRouter(
  '/teams/:teamId/voice-usage',
  new Hono<{ Variables: TeamAuthVariables }>(),
)

usageRouter.handle('teams.voiceUsage.list', async (c) =>
  c.json(await voiceUsageView(c.get('teamId'))),
)

export const voiceCallsRoutes = router.mount()

export const voiceUsageRoutes = usageRouter.mount()
