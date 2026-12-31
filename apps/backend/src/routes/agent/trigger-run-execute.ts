import { randomUUID } from 'node:crypto'

import { startMode } from '@/lib/agent/auto-mode/store'
import { agentConversations, getConversationBySessionId } from '@/lib/agent/db'
import { keepFirstSessionPick } from '@/lib/agent/db/conversations-runtime'
import { startTraceSpan } from '@/lib/agent/tracing'
import { recordRuntimeTurnUsage } from '@/lib/agent/turn-usage-record'
import { registry } from '@/lib/claude-code-preview/agent-chat-registry'
import { resolveConversationChatRuntime } from '@/lib/claude-code-preview/agent-chat-runtime'
import { fallBackBeforeTurn } from '@/lib/claude-code-preview/runtime-fallback'
import { logError } from '@/lib/observability'
import { getSlackAgentThreadBySessionId } from '@/lib/slack/agent-bot'

import { ensurePreviewChannelCredentialsSafe } from './chat-preview-credentials'
import { runClaudeCodePreviewChatTurn } from './chat-preview-turn'
import { HEADLESS_TURN_DEADLINE_MS } from './constants'
import {
  appendAgentRunDone,
  appendAgentRunError,
  appendAgentRunPhase,
  finishAgentRun,
} from './run-frames'
import { HUMAN_SENDER_SOURCES, attachAgentRunFrameSink, createAgentRun } from './run-registry'
import { persistAcceptedConversationTurn } from './transcript'
import { recordTriggerRunFailure } from './trigger-run-observability'
import { acceptAgentRun } from './turn-start-frame'
import { restoreArchivedForTurn } from './turn-unarchive'

import type { AgentRun, AgentRunTrace } from './types'
import type { AgentRunOutcome, TriggerRunParams } from '@/lib/agent/turn-runner'

export type { AgentRunFrameSink, TriggerRunParams } from '@/lib/agent/turn-runner'

/**
 * Execute an agent session on behalf of a trigger (cron or webhook).
 * Runs to completion without returning an HTTP stream to the trigger caller,
 * while still creating the same resumable AgentRun used by the interactive UI.
 * Slack sessions can therefore be opened mid-run from Nuphos and observe the
 * accepted user turn plus live model/tool output.
 */
export async function executeAgentForTrigger(params: TriggerRunParams): Promise<AgentRunOutcome> {
  const { userId, teamId, sessionId, messages, firstMessage } = params
  const conversationOwnerUserId = params.conversationOwnerUserId ?? userId
  const source = params.source ?? 'agent.trigger'
  // Only bridges whose actor is the verified human sender, or a turn carrying a
  // person's own answer, act as that person; triggers, agent threads and
  // resource events act as the session owner.
  const humanTurn = HUMAN_SENDER_SOURCES.has(source) || params.humanTurn === true
  const channelDefaults = source === 'discord.agent' || source === 'slack.agent'
  const fullAccessDefault =
    source !== 'agent.resource' && (channelDefaults || (params.origin ?? 'user') !== 'user')
  const locale = params.locale ?? 'en-US'
  const requestId = randomUUID()
  const streamId = randomUUID()
  const isPotentialNewConversation = messages.length === 1 && messages[0]?.role === 'user'
  // Callers hold the session's run claim before an existing conversation runs.
  const existingConversation = await fallBackBeforeTurn(
    await getConversationBySessionId(sessionId),
    userId,
    true,
  )
  const chatRuntime = await resolveConversationChatRuntime(teamId, existingConversation, {
    userId,
    ownerUserId: conversationOwnerUserId,
    sessionId,
    source,
    ...(params.runtimeId ? { runtimeId: params.runtimeId } : {}),
  })
  const runtimeProvider = chatRuntime.runtime
  const runtimeModelId = chatRuntime.runtime

  await restoreArchivedForTurn(existingConversation, params)
  // A conversation opened over MCP starts with the app's default selection, as a
  // new chat does; a Task under a Bot uses the Bot's instead.
  const mcpFirstTurn = source === 'mcp' && !existingConversation && !params.parentSessionId

  const chatSpan = startTraceSpan({
    name: 'turn',
    type: 'task',
    metadata: {
      route: source,
      requestId,
      userId,
      conversationOwnerUserId,
      sessionId,
      teamId,
      streamId,
      locale,
      provider: runtimeProvider,
      modelId: runtimeModelId,
      isNewConversation: isPotentialNewConversation,
      messageCount: messages.length,
    },
  })

  // The live run belongs to the same durable conversation/session that the
  // desktop observes, even when a teammate is the actor for this turn.
  const runTrace: AgentRunTrace = {
    requestId,
    userId,
    sessionId,
    ...(teamId ? { teamId } : {}),
    streamId,
    route: source,
    method: 'TRIGGER',
    chatSpan,
  }
  const run = createAgentRun(conversationOwnerUserId, sessionId, streamId, runTrace, {
    channelIds: params.channelIds,
    channelWoken: params.channelWoken,
    triggerWoken: params.triggerWoken,
    internalWoken: params.internalWoken,
  })

  // Every caller of this function is headless — nobody on the other end can
  // press Stop, so the turn needs an outer bound of its own.
  run.deadlineAt = Date.now() + HEADLESS_TURN_DEADLINE_MS
  acceptAgentRun(run, messages)

  const attachFrameSink = (target: AgentRun) => {
    if (!params.frameSink) return
    attachAgentRunFrameSink(target, params.frameSink, 'agent.trigger.frame_sink.error', {
      request_id: requestId,
      session_id: sessionId,
      stream_id: target.streamId,
      source,
    })
  }

  attachFrameSink(run)

  try {
    if (fullAccessDefault) await startMode(sessionId, userId, 'source-default')
    appendAgentRunPhase(run, 'saving-turn')
    const isNewConversationPromise = persistAcceptedConversationTurn({
      sessionId,
      userId: conversationOwnerUserId,
      teamId,
      messages,
      firstMessage,
      locale,
      credentialAccess: conversationOwnerUserId === userId ? params.credentialAccess : undefined,
      source,
      trigger: params.trigger,
      client: params.client,
      agentRuntime: chatRuntime.runtime,
      runtimeId: chatRuntime.runtimeId,
      runtimeLabel: chatRuntime.runtimeLabel,
      ...(params.parentSessionId ? { parentSessionId: params.parentSessionId } : {}),
      ...(params.webhookId ? { webhookId: params.webhookId } : {}),
    })
      .then((acceptedTurn) => acceptedTurn?.isNew ?? isPotentialNewConversation)
      .catch((err: unknown) => {
        logError('agent.trigger.accepted_turn_persist.error', err, {
          request_id: requestId,
          user_id: userId,
          session_id: sessionId,
          team_id: teamId,
          stream_id: streamId,
          source,
        })
        throw err
      })

    if (!teamId) throw new Error('An agent conversation is missing its Team scope.')
    const [, , slackThread] = await Promise.all([
      // The accepted-turn write stays authoritative: the preflight below is best-effort,
      // but a failed durable Claude conversation must still prevent the runtime prompt.
      isNewConversationPromise,
      ensurePreviewChannelCredentialsSafe({
        selectAllCredentials: channelDefaults,
        appDefaults: mcpFirstTurn,
        byAgent: params.byAgent,
        channelOriginated:
          channelDefaults || mcpFirstTurn || Boolean(params.slackReply ?? params.larkReply),
        sessionId,
        teamId,
        actorUserId: userId,
        conversationOwnerUserId,
        acceptedTurn: isNewConversationPromise,
        requestId,
        source,
      }),
      getSlackAgentThreadBySessionId(sessionId).catch(() => null),
    ])

    // Fixed before the first session exists, as the app's first-turn pick is.
    if (params.initialSessionConfig && (await isNewConversationPromise))
      await keepFirstSessionPick(sessionId, teamId, params.initialSessionConfig, {
        actorId: params.userId,
        via: source === 'mcp' ? 'mcp_ask' : 'trigger',
        ...(params.client?.name ? { client: params.client.name.slice(0, 80) } : {}),
      })
    const ended = await runClaudeCodePreviewChatTurn({
      run,
      sessionId,
      teamId,
      userId: conversationOwnerUserId,
      actorUserId: userId,
      origin: params.origin ?? 'user',
      humanTurn,
      messages,
      firstMessage,
      locale,
      endpoint: chatRuntime.endpoint,
      onRunHandoff: attachFrameSink,
      ...(params.onPromptLost ? { onPromptLost: params.onPromptLost } : {}),
      onTurnUsage: (report) => {
        recordRuntimeTurnUsage({
          sessionId,
          userId: conversationOwnerUserId,
          teamId,
          provider: chatRuntime.endpoint.provider ?? 'claude-code',
          ...report,
          actorUserId: humanTurn ? userId : conversationOwnerUserId,
          turnSource: source,
          runtimeId: chatRuntime.endpoint.runtimeId,
          deviceId: chatRuntime.endpoint.local?.deviceId,
          ...(params.trigger ? { trigger: params.trigger } : {}),
        })
      },
      ...(channelDefaults || /^(lark|whatsapp)\.agent$/.test(source) ? { channelTurn: true } : {}),
      ...(params.turnContext ? { turnContext: params.turnContext } : {}),
      ...(params.clientResendsRefusal ? { clientResendsRefusal: true } : {}),
      ...(params.waitsOutUsage ? { waitsOutUsage: true } : {}),
      ...(slackThread
        ? {
            slackThread: {
              teamId: slackThread.slackWorkspaceId,
              channelId: slackThread.slackChannelId,
              threadTs: slackThread.slackThreadTs,
            },
          }
        : {}),
    })

    chatSpan.end()

    return { status: 'completed', finishReason: ended ?? 'stop' }
  } catch (err) {
    const failed = recordTriggerRunFailure(
      err,
      runTrace,
      source,
      {
        ...(teamId ? registry.connectionInfo(teamId, [chatRuntime.endpoint.url]) : {}),
        host: chatRuntime.endpoint.host,
      },
      { clientResendsRefusal: params.clientResendsRefusal, waitsOutUsage: params.waitsOutUsage },
    )

    chatSpan.end()
    if (!run.abortController.signal.aborted) {
      if (failed) appendAgentRunError(run, err)
      appendAgentRunDone(run)
    }
    finishAgentRun(run)
    throw err
  }
}
