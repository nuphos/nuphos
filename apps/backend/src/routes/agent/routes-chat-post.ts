import { randomUUID } from 'node:crypto'

import { startMode } from '@/lib/agent/auto-mode/store'
import { captureHumanChatTurn } from '@/lib/agent/human-interaction'
import { withAdoptingStream } from '@/lib/agent/run-store'
import { sentContentHash } from '@/lib/agent/sent-content-hash'
import { resolveConversationChatRuntime } from '@/lib/claude-code-preview/agent-chat-runtime'
import { conversationExecutionState } from '@/lib/claude-code-preview/session-execution-state'
import { AppError } from '@/lib/errors'
import { isAgentCredential } from '@/lib/identity/cli-token-access'
import { logEvent } from '@/lib/observability'

import { buildChatCtx, startChatTurnTelemetry } from './chat-context'
import { resolveChatConversation } from './chat-conversation'
import { requestedStartMode, shouldInitializePermissionMode } from './chat-permission-mode'
import { launchAcceptedChatTurn, persistAppTurn } from './chat-post-run'
import { awaitAdoptedPreviewRun, resolvePreviewWaitFromChat } from './chat-preview-resume'
import { handleExistingRun, resumeFromRedisOrThrow } from './chat-resume'
import { buildSlackBoundTurnPlan, findSlackBoundThread } from './chat-slack-bound'
import { acceptClientTail, validateChatBody } from './chat-validate'
import { requestedCredentialAccess } from './credential-requested'
import { agent } from './router'
import { agentRunKey, agentRuns, claimAgentRunForSession, createAgentRun } from './run-registry'
import { streamAgentRunResponse } from './run-stream'
import { admitRuntimeChat } from './runtime-chat-admission'
import { queueForOfflineComputer } from './session-queue-offline'
import { isQueued, queuedReply, queueForSignIn } from './session-queue-sign-in'
import { isAnsweredResend } from './session-queue-resend'
import { admitQueueableChat, queuedChatContext, queuedChatReply } from './session-queue-turn'
import { readTeamIdCandidate, resolveVerifiedTeamId, sanitizeKubeContextHeader } from './team-scope'
import { getFirstUserMessage } from './transcript'
import { acceptAgentRun } from './turn-start-frame'

import type { AgentChatBody, AgentRunTrace } from './types'
import type { PendingUserMessage } from '@/lib/agent/pending-messages'

agent.post('/chat', async (c) => {
  const userId = c.get('userId')
  const requestId = c.get('requestId') ?? randomUUID()
  const locale = c.req.header('X-Atlas-Locale') ?? 'en-US'
  const body = await c.req.json<AgentChatBody>().catch(() => {
    throw new AppError(400, 'invalid_request', 'The request body is not valid JSON')
  })
  const { id } = body
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c, body.teamId))

  validateChatBody(body)
  const localToolsEnabled = body.clientCapabilities?.localTools === true
  const conversationForResume = await resolveChatConversation(body, userId, teamId)
  const runOwnerUserId = conversationForResume?.userId ?? userId
  const streamId = body.streamId?.trim() || randomUUID()
  const runKey = agentRunKey(runOwnerUserId, streamId)
  const run = async (keepAdopting: () => void): Promise<Response> => {
    const fromAgent = isAgentCredential(c.get('cliToken'))
    const counted = () => captureHumanChatTurn(c, body, teamId, conversationForResume)

    if (fromAgent) delete body.decisionReplyTo // Only its person's message closes a card.
    if (runOwnerUserId === userId && shouldInitializePermissionMode(body, conversationForResume)) {
      await startMode(id, userId, requestedStartMode(body, c.get('principal')))
    }
    const readOnlyResume = body.resume === true && runOwnerUserId !== userId
    // Taken now: for an id already stored, acceptClientTail puts the stored parts in its place.
    const contentHash = sentContentHash(userId, body.messages.at(-1)?.parts)
    const clientView = await acceptClientTail(
      body,
      id,
      runOwnerUserId,
      conversationForResume,
      userId,
      c.req.header('X-Nuphos-Device-Id')?.trim() || undefined,
      c.get('cliToken'),
      teamId,
    )
    const slackThread =
      !body.resume && conversationForResume
        ? await findSlackBoundThread(id, conversationForResume.metadata?.source)
        : null

    const kubeContext = sanitizeKubeContextHeader(c.req.header('X-Atlas-Kube-Context'))
    const requested = await requestedCredentialAccess({
      selection: body.credentialAccess,
      fromAgent,
      conversation: conversationForResume,
      ownerUserId: runOwnerUserId,
      teamId,
      userId,
      kubeContext,
    })
    const accessRequested = Object.values(requested).some(Boolean)
    const existingRun = agentRuns.get(runKey)
    const resumeParams = {
      requestId,
      userId,
      runOwnerUserId,
      sessionId: id,
      teamId,
      streamId,
      body,
      readOnlyResume,
      conversation: conversationForResume,
      clientView,
      contentHash,
      credentialAccess: requested.credentialAccess,
      byAgent: fromAgent,
      context: queuedChatContext(c, locale, body, kubeContext),
    }

    if (existingRun) {
      const attached = handleExistingRun(existingRun, resumeParams)

      if (attached) return attached
    }
    if (body.resume) return await resumeFromRedisOrThrow(resumeParams)
    // Someone was asked to sign this agent in: the send waits for them.
    const chatRuntime =
      (await queueForSignIn(resumeParams)) ??
      (await resolveConversationChatRuntime(teamId, conversationForResume, {
        userId,
        sessionId: id,
        ...(body.agentRuntime ? { runtime: body.agentRuntime } : {}),
        ...(body.runtimeId ? { runtimeId: body.runtimeId } : {}),
      }).catch((error: unknown) => queueForOfflineComputer(error, resumeParams)))

    if (isQueued(chatRuntime)) {
      counted()

      return queuedChatReply(body, queuedReply(streamId, chatRuntime))
    }
    const runtimeProvider = chatRuntime.runtime
    let releaseAgentRunClaim: (() => void) | null = null
    let queuedItem: PendingUserMessage | undefined

    // The runtime says whether it can take work; a new message also holds the session claim.
    const runtimeSnapshot = conversationForResume?.claudeCodePreview
      ? await conversationExecutionState(conversationForResume)
      : undefined

    if (!readOnlyResume) {
      // A runtime that does not answer cannot say what it waits for: a new message queues for it.
      // The queue holds on the same state (queued-turn.ts `ready`); keep the two in step.
      const previewWait =
        runtimeSnapshot?.state === 'disconnected' && !body.resumeReason
          ? null
          : await resolvePreviewWaitFromChat({
              userId,
              sessionId: id,
              streamId,
              body,
              snapshot: runtimeSnapshot,
              fromAgent,
            })

      if (previewWait) {
        const adopted = await awaitAdoptedPreviewRun(runOwnerUserId, id, streamId)
        const attached = adopted ? handleExistingRun(adopted, resumeParams) : null

        if (!attached) keepAdopting()

        return attached ?? (await resumeFromRedisOrThrow(resumeParams))
      }
      const queue = await admitQueueableChat({ ...resumeParams, snapshot: runtimeSnapshot })

      if (queue?.mode === 'queued') {
        counted()

        return queuedChatReply(body, { status: 'queued', streamId })
      }
      if (queue) [releaseAgentRunClaim, queuedItem] = [queue.release, queue.item]
      else {
        // A continuation or a reply belongs to a turn already running: the runtime admits it.
        await admitRuntimeChat(runtimeSnapshot, {
          attached: conversationForResume?.claudeCodePreview ? conversationForResume : undefined,
          replying: Boolean(body.resumeReason),
          read: conversationExecutionState,
        })
        if (runtimeSnapshot?.schemaVersion !== 2)
          releaseAgentRunClaim = await claimAgentRunForSession(runOwnerUserId, id)
      }
    }

    try {
      // Taken, as the queue takes a stored message: nothing starts again.
      if (await isAnsweredResend(resumeParams)) {
        releaseAgentRunClaim?.()
        counted()

        return queuedChatReply(body, { status: 'queued', streamId })
      }
      const slackPlan =
        slackThread || conversationForResume
          ? await buildSlackBoundTurnPlan({
              body,
              clientView,
              sessionId: id,
              runOwnerUserId,
              teamId,
              serverHistoryOnly: !body.continueAfterInterruption || runOwnerUserId !== userId,
            })
          : null
      const messages = slackPlan?.messages ?? clientView
      const firstMessage = getFirstUserMessage(messages)
      const isPotentialNewConversation = messages.length === 1 && messages[0]?.role === 'user'
      const turn = { body, teamId, messages, firstMessage, locale, ...requested, chatRuntime }

      // A conversation the server does not have yet is stored before the run is
      // accepted: the app takes the run's first frame to mean the chat exists, and
      // reads it (participants, model config) from then on. A failure here is the
      // request's own error, before any run or frame exists.
      if (!conversationForResume && !teamId) {
        throw new AppError(
          400,
          'invalid_request',
          'An agent conversation is missing its Team scope.',
        )
      }
      const storedTurn = conversationForResume
        ? undefined
        : await persistAppTurn(runOwnerUserId, turn).catch((err: unknown) => {
            logEvent('error', 'agent.chat.accepted_turn_persist.error', {
              request_id: requestId,
              session_id: id,
              team_id: teamId,
              credential_access_requested: accessRequested,
              error_message: err instanceof Error ? err.message : String(err),
            })
            throw err
          })

      const chatSpan = startChatTurnTelemetry(c, {
        requestId,
        userId,
        sessionId: id,
        teamId,
        streamId,
        locale,
        runtimeProvider,
        messageCount: messages.length,
        isNewConversation: isPotentialNewConversation,
        localToolsEnabled,
        body,
      })

      const chatCtx = buildChatCtx(c, {
        requestId,
        streamId,
        locale,
        localToolsEnabled,
        kubeContext,
        body,
      })

      const runTrace: AgentRunTrace = {
        requestId,
        userId,
        sessionId: id,
        teamId,
        streamId,
        route: '/agent/chat',
        method: 'POST',
        chatSpan,
      }
      const agentRun = createAgentRun(runOwnerUserId, id, streamId, runTrace)

      acceptAgentRun(agentRun, messages)
      keepAdopting()
      counted()
      launchAcceptedChatTurn({
        ...turn,
        run: agentRun,
        chatCtx,
        chatSpan,
        credentialAccessRequested: accessRequested,
        releaseClaim: releaseAgentRunClaim,
        slack: slackThread
          ? {
              thread: slackThread,
              runOwnerUserId,
              userName: c.get('userName'),
              mirror: slackPlan?.mirror ?? null,
            }
          : null,
        queued: queuedItem,
        direct: true,
        storedTurn,
      })

      return streamAgentRunResponse(agentRun, body.resumeFrom)
    } catch (err) {
      releaseAgentRunClaim?.()
      throw err
    }
  }

  return !body.resume && !agentRuns.has(runKey)
    ? withAdoptingStream(runOwnerUserId, streamId, run)
    : run(() => undefined)
})
