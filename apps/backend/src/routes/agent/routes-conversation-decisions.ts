import { z } from 'zod'

import { agent } from './router'
import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

import { getReadableConversation, resolveInputRequest } from '@/lib/agent/db'
import { openInputRequests, snoozeInputRequest } from '@/lib/agent/db/pending-decision'
import { dismissDecision } from '@/lib/agent/decision-answer'
import { answerWithSameScreen } from '@/lib/agent/decision-same-screen'
import { captureHumanInteraction } from '@/lib/agent/human-interaction'
import { canReplyIn } from '@/lib/agent/devices/conversation-computer'
import { createMessageMetadata } from '@/lib/agent/message-attribution'
import { grantConnectorChange, revokeConnectorChange } from '@/lib/byos/connector-grants'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'
import { isEnvelope } from '@/lib/identity/encryption'
import { requireRecentVerification } from '@/lib/identity/step-up'
import { logEvent } from '@/lib/observability'

import type { AgentConversation } from '@/lib/agent/db'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

const choices = z.array(z.string().trim().min(1).max(300)).max(10)

/** Up to `max` characters, or that many sealed: 3 bytes each at most, in base64url. */
const words = (max: number) =>
  z
    .string()
    .trim()
    .max(4 * max + 100)
    .refine((value) => value.length <= max || isEnvelope(value))
const text = words(8_000).refine(Boolean)
const answerBody = z
  .object({
    choices: choices.optional(),
    text: text.optional(),
    questions: z
      .array(z.object({ choices: choices.optional(), text: text.optional() }).strict())
      .max(4)
      .optional(),
    answeredIn: z.literal('inbox').optional(),
  })
  .strict()
  .refine((answer) => answer.choices?.length || answer.text || answer.questions?.length)
const resolveBody = z.object({
  resolution: z.enum(['answered', 'dismissed']),
  reason: words(1_000).optional(),
})
const SNOOZE_MAX_MS = 30 * 24 * 3_600_000
const snoozeBody = z.object({ until: z.string().datetime({ offset: true }).nullable() })

/** Marks a question answered, or dismisses it: closed, and the agent that asked is told. */
agent.post('/conversations/:sessionId/decisions/:toolCallId/resolve', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const toolCallId = c.req.param('toolCallId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  if (!(await canReplyIn(conversation, userId)))
    throw new AppError(403, 'conversation_read_only', 'You can only view this conversation')
  const body = resolveBody.safeParse(await c.req.json().catch(() => null))

  if (!toolCallId || toolCallId.length > 200 || !body.success)
    throw new AppError(400, 'invalid_request', 'A question id and resolution are required')
  const { resolution, reason } = body.data
  const resolved =
    resolution === 'dismissed'
      ? await dismiss(conversation, toolCallId, userId, reason)
      : await resolveInputRequest(sessionId, conversation.userId, toolCallId)

  if (resolved)
    logEvent('info', 'agent.pending_decision.resolved', {
      user_id: userId,
      session_id: sessionId,
      tool_call_id: toolCallId,
      resolution,
    })

  return c.json({ ok: true, resolved })
})

/** Dismissing tells the agent that asked, and says so when there was nothing left to dismiss. */
async function dismiss(
  conversation: AgentConversation,
  requestId: string,
  userId: string,
  reason: string | undefined,
) {
  if (!conversation.teamId) throw new AppError(404, 'not_found', 'Conversation not found')
  const { sender } = await createMessageMetadata(userId, 'nuphos')

  await dismissDecision({
    conversation,
    requestId,
    actor: { id: userId, displayName: sender.displayName },
    teamId: conversation.teamId,
    reason,
  })

  return true
}

/**
 * The owner snoozes a question out of their Inbox until a time, or brings it
 * back with `until: null`. It stays open and the agent is not told.
 */
agent.post('/conversations/:sessionId/decisions/:requestId/snooze', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const requestId = c.req.param('requestId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  if (conversation.userId !== userId)
    throw new AppError(403, 'forbidden', 'Only the owner can snooze a question in their Inbox')
  const body = snoozeBody.safeParse(await c.req.json().catch(() => null))
  const until = body.success && body.data.until ? new Date(body.data.until) : null
  const wait = until ? until.getTime() - Date.now() : 0

  if (!body.success || requestId.length > 200 || wait < 0 || wait > SNOOZE_MAX_MS)
    throw new AppError(400, 'invalid_request', 'Snooze until a time within the next 30 days')
  if (!(await snoozeInputRequest(sessionId, userId, requestId, until)))
    throw new AppError(409, 'decision_already_answered', 'This question is no longer open')

  return c.json({ ok: true, snoozedUntil: until?.toISOString() ?? null })
})

/** A person answers a question: no message is sent; the asking agent is woken with the answer. */
agent.post('/conversations/:sessionId/decisions/:requestId/answer', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const requestId = c.req.param('requestId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation?.teamId) throw new AppError(404, 'not_found', 'Conversation not found')
  if (!(await canReplyIn(conversation, userId)))
    throw new AppError(403, 'conversation_read_only', 'You can only view this conversation')
  const answer = answerBody.safeParse(await c.req.json().catch(() => null))

  if (!answer.success || requestId.length > 200)
    throw new AppError(400, 'invalid_request', 'An answer needs choices, text or questions')
  const { sender } = await createMessageMetadata(userId, 'nuphos')
  const cliToken = c.get('cliToken')
  const approved = await approveConnectorChange(c, conversation, requestId, answer.data.choices)

  await answerWithSameScreen({
    conversation,
    requestId,
    answer: answer.data,
    actor: {
      id: userId,
      displayName: sender.displayName,
      avatarURL: sender.avatarURL,
      ...(cliToken ? { sent: { cliTokenId: cliToken.id } } : {}),
    },
    teamId: conversation.teamId,
  }).catch(async (err: unknown) => {
    if (approved) await revokeConnectorChange(requestId)
    throw err
  })
  logEvent('info', 'agent.pending_decision.answered', {
    user_id: userId,
    session_id: sessionId,
    tool_call_id: requestId,
  })
  captureHumanInteraction(c, 'decision', conversation.teamId)

  return c.json({ ok: true })
})

/**
 * Approve on a manage_connector card, by a team Admin who verified recently:
 * recorded before the agent is told, so its next call can spend it once. Only
 * this route records one, so an answer typed in chat or a channel never does.
 */
async function approveConnectorChange(
  c: Context<{ Variables: AuthVariables }>,
  conversation: AgentConversation,
  requestId: string,
  choices: string[] | undefined,
): Promise<boolean> {
  const change = openInputRequests(conversation).find((r) => r.id === requestId)?.connectorChange
  const { teamId, sessionId } = conversation
  const userId = c.get('userId')

  if (!change || !teamId || choices?.length !== 1 || choices[0] !== 'Approve') return false
  // A CLI token took a step-up when it was minted, as on the routes themselves.
  if (!c.get('cliToken')) await requireRecentVerification(userId, c.get('sessionId'))
  if ((await getTeamMembership(userId, teamId))?.role !== 'ADMINISTRATOR')
    throw new AppError(403, 'forbidden', 'Only a team Admin can approve a connector change')
  await grantConnectorChange({ teamId, sessionId, userId: conversation.userId }, requestId, change)

  return true
}
