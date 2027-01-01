import { getReadableConversation } from '@/lib/agent/db'
import {
  openInputRequests,
  recordSecretSite,
  resolveInputRequest,
  siteAskedFor,
} from '@/lib/agent/db/pending-decision'
import { canReplyIn } from '@/lib/agent/devices/conversation-computer'
import { captureHumanInteraction } from '@/lib/agent/human-interaction'
import { removePendingUserMessage } from '@/lib/agent/pending-messages'
import { getActiveAgentRunForSession } from '@/lib/agent/run-store'
import { SECRET_NAME } from '@/lib/agent/tools-skilled/decision-secrets'
import { sealConnectorSecret } from '@/lib/byos/connector-grants'
import {
  conversationExecutionState,
  putConversationSecret,
  steerConversationRuntime,
} from '@/lib/claude-code-preview/session-execution-state'
import { steeringMessageId } from '@/lib/claude-code-preview/steering-receipt'
import { AppError } from '@/lib/errors'
import { isAgentCredential } from '@/lib/identity/cli-token-access'
import { isEnvelope } from '@/lib/identity/encryption'
import { logEvent } from '@/lib/observability'
import { redisEnabled } from '@/lib/redis'
import { teamCapabilities } from '@/lib/team-encryption'

import { agent } from './router'
import { ownQueued } from './routes-conversation-queue'
import { stopConversationTurn } from './run-cancel'
import { resolveVerifiedTeamId, readTeamIdCandidate } from './team-scope'

agent.post('/conversations/:sessionId/cancel-runtime', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  if (!(await canReplyIn(conversation, userId)))
    throw new AppError(403, 'conversation_read_only', 'You can only view this conversation')
  const status = await stopConversationTurn(conversation)

  logEvent('info', 'agent.runtime.cancel_requested', {
    trace_id: c.get('requestId'),
    auth_source: 'authenticated_http',
    user_id: userId,
    team_id: teamId,
    session_id: sessionId,
    runtime_id: conversation.runtimeId,
    status,
  })

  return c.json(
    status === 'runtime_unreachable'
      ? { ok: true, status, message: "The runtime didn't respond; the turn was stopped here." }
      : { ok: true, status },
  )
})

agent.post('/conversations/:sessionId/steer', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  if (!(await canReplyIn(conversation, userId)))
    throw new AppError(403, 'conversation_read_only', 'You can only view this conversation')
  const body = await c.req.json<{ text?: unknown; groupId?: unknown; queuedId?: unknown }>()
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  const groupId = typeof body.groupId === 'string' ? body.groupId : ''
  const queuedId = typeof body.queuedId === 'string' ? body.queuedId : ''

  if (!text && !groupId) throw new AppError(400, 'invalid_request', 'text or groupId is required')
  if (text && !isEnvelope(text) && !(await teamCapabilities(conversation.teamId)).plaintextTurns)
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted, so it takes message text only when sealed. Update Nuphos, then try again.',
    )
  const runtime = await conversationExecutionState(conversation)
  const refused = (reason: string, extra: Record<string, unknown> = {}) =>
    logEvent('info', 'agent.steer.refused', {
      trace_id: c.get('requestId'),
      session_id: sessionId,
      runtime_id: conversation.runtimeId,
      reason,
      ...extra,
    })

  if (!runtime.actions?.steer) {
    // The runtime's own snapshot decides; these fields say which part of it refused.
    refused('runtime_actions', {
      runtime_state: runtime.state,
      phase: runtime.phase,
      provider_state: runtime.providerState,
      operation: runtime.operation,
      automation_running: runtime.automation?.running,
    })
    throw new AppError(409, 'runtime_steering_unavailable', 'This agent cannot accept steering')
  }
  // Only the turn's actor steers it; anyone else's message waits its turn. Agent,
  // resource and trigger turns act as the session owner, so the owner can steer them.
  // With no run on record to name the actor, nobody does. Without Redis none ever is.
  const active = await getActiveAgentRunForSession(conversation.userId, sessionId)

  if (active ? active.actorUserId !== userId : redisEnabled()) {
    refused(active ? 'another_actor' : 'no_active_run')
    throw new AppError(
      409,
      'runtime_steering_unavailable',
      'Only the person who started the running turn can steer it; send your message to run after it',
    )
  }
  const messageId = steeringMessageId(groupId)
  // A waiting message stays queued until the runtime accepts the steer, so a
  // refused steer has nothing to put back.
  const claimed = queuedId ? await ownQueued(conversation, userId, queuedId) : null

  // A waiting answer to a card stays its person's: steering replaces its text.
  if (isAgentCredential(c.get('cliToken')) && claimed?.chat?.decisionReplyTo)
    throw new AppError(403, 'forbidden', 'Only its person steers their answer to a question')
  const sent = await steerConversationRuntime(
    conversation,
    {
      text,
      groupId,
      userId,
      // Attributed like a chat message: an agent token's steer is that agent's.
      deviceId: c.req.header('X-Nuphos-Device-Id')?.trim() || undefined,
      cliToken: c.get('cliToken'),
    },
    messageId,
  ).catch(async (error: unknown) => {
    // The adapter's own outcome (e.g. promptRequired / noRunningTurn) says why it did not inject.
    if (error instanceof AppError && error.code === 'runtime_steering_unavailable') {
      const runtime = (error.details ?? {}) as { outcome?: unknown; reason?: unknown }

      refused('not_injected', { outcome: runtime.outcome, outcome_reason: runtime.reason })
    }
    throw error
  })

  const removed =
    claimed && (await removePendingUserMessage(conversation.userId, sessionId, claimed.id))
  const answers = claimed?.chat?.decisionReplyTo

  // A message taken from the queue was counted when it queued.
  if (!queuedId && conversation.teamId) captureHumanInteraction(c, 'chat', conversation.teamId)

  // Someone else took it first, as a turn of its own: that turn resolves its request.
  if (claimed && !removed)
    logEvent('warn', 'agent.steer.queued_message_taken', { session_id: sessionId })
  // A waiting answer steered in has reached the agent: no turn of its own will resolve it.
  else if (claimed && answers) await resolveInputRequest(sessionId, conversation.userId, answers)

  return c.json({
    ok: true,
    messageId,
    text: sent.text,
    upload: sent.upload,
  })
})

// The secure input card: the value goes to a file on the runtime and only its
// path comes back. One asked for manage_connector is sealed here instead and
// only its handle comes back. Never log or store the body.
agent.post('/conversations/:sessionId/secrets', async (c) => {
  const userId = c.get('userId')
  const sessionId = c.req.param('sessionId')
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const conversation = await getReadableConversation(sessionId, userId, teamId)

  if (!conversation) throw new AppError(404, 'not_found', 'Conversation not found')
  // The secret lands on the owner's runtime, so only the owner provides it.
  if (conversation.userId !== userId)
    throw new AppError(
      403,
      'secret_owner_only',
      'Only the owner of this conversation can provide a secret',
    )
  const body = await c.req.json<{ name?: unknown; value?: unknown }>()
  const name = typeof body.name === 'string' ? body.name : ''
  const value = typeof body.value === 'string' ? body.value : ''

  if (!SECRET_NAME.test(name) || !value || value.length > 16_384)
    throw new AppError(400, 'invalid_request', 'A valid name and a value up to 16 KB are required')
  const forConnector = openInputRequests(conversation).some(
    (request) => request.secretName === name && request.forConnector,
  )

  if (forConnector && !conversation.teamId)
    throw new AppError(400, 'invalid_request', 'This conversation has no team to connect to')
  const path =
    forConnector && conversation.teamId
      ? await sealConnectorSecret({ teamId: conversation.teamId, sessionId, userId }, value)
      : await putConversationSecret(conversation, { name, value, userId })
  // Asked for a website's form: `fill` will enter this file only on that site.
  const site = forConnector ? undefined : siteAskedFor(conversation, name)

  if (site) await recordSecretSite(sessionId, userId, { path, site })

  logEvent('info', 'agent.secret.saved', {
    trace_id: c.get('requestId'),
    user_id: userId,
    team_id: teamId,
    session_id: sessionId,
    secret_name: name,
    sealed: forConnector,
  })

  return c.json({ ok: true, path })
})
