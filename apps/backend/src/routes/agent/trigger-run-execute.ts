import { randomUUID } from 'node:crypto'

import { initializeSessionBypass } from '@/lib/agent/auto-mode/store'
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

import type { AgentRunOutcome } from './run-pump-helpers'
import type { AgentRunFrameSink } from './run-registry'
import type { AgentRun, AgentRunTrace } from './types'
import type { ConversationTriggerRun } from '@/lib/agent/conversation-trigger-run'
import type { AgentClientMeta, AgentCredentialAccess } from '@/lib/agent/db'
import type { AgentSessionOrigin } from '@/lib/agent/message-origin'
import type { LarkReplyToolContext, SlackReplyToolContext } from '@/lib/agent/tools-skilled/types'
import type { RuntimeDefaults } from '@/lib/claude-code-preview/openab-acp-session'
import type { UIMessage } from 'ai'

export type { AgentRunFrameSink } from './run-registry'

export type TriggerRunParams = {
  // Actor for this turn. Tools and credentials always resolve as this user.
  userId: string
  // Durable conversation owner when a shared external thread is continued by
  // another teammate. Defaults to `userId`.
  conversationOwnerUserId?: string
  nuphosToken: string
  teamId: string | undefined
  sessionId: string
  messages: UIMessage[]
  firstMessage: string
  /** Background shown to the model beside this turn's message, never stored in it. */
  turnContext?: string
  credentialAccess?: AgentCredentialAccess
  source?: string
  /** Trigger-created conversations list under their Trigger; channel bridges remain chats. */
  trigger?: ConversationTriggerRun
  // 'trigger' (Trigger-fired: no trigger tools, Full Access); interactive
  // channels omit it and default to 'user'.
  origin?: AgentSessionOrigin
  client?: AgentClientMeta
  /** The agent a new conversation runs on, already checked against the caller. */
  runtimeId?: string
  /** The model and effort a new conversation starts with, already checked against its agent. */
  initialSessionConfig?: RuntimeDefaults
  /** The Bot a new conversation starts under, already checked against the caller: its credentials and mode apply. */
  parentSessionId?: string
  webhookId?: string // nuphos_ask's webhook_id, already checked.
  locale?: string
  slackReply?: SlackReplyToolContext
  larkReply?: LarkReplyToolContext
  frameSink?: AgentRunFrameSink
  /** A refused turn is not recorded as interrupted; the caller requeues its messages. */
  clientResendsRefusal?: boolean
  /** An agent out of usage is not recorded either; the caller requeues its messages. */
  waitsOutUsage?: boolean
  /** The channels whose posts this turn answers. */
  channelIds?: string[]
  /** Only channel posts started this turn: its end is not pushed to the owner. */
  channelWoken?: boolean
}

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
    if (fullAccessDefault) await initializeSessionBypass(sessionId, userId, true)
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
      // Only bridges whose actor is the verified human sender act as that sender;
      // triggers, agent threads and resource events act as the session owner.
      humanTurn: HUMAN_SENDER_SOURCES.has(source),
      messages,
      firstMessage,
      locale,
      endpoint: chatRuntime.endpoint,
      onRunHandoff: attachFrameSink,
      onTurnUsage: (report) => {
        recordRuntimeTurnUsage({
          sessionId,
          userId: conversationOwnerUserId,
          teamId,
          provider: chatRuntime.endpoint.provider ?? 'claude-code',
          ...report,
          actorUserId: HUMAN_SENDER_SOURCES.has(source) ? userId : conversationOwnerUserId,
          turnSource: source,
          runtimeId: chatRuntime.endpoint.runtimeId,
          deviceId: chatRuntime.endpoint.local?.deviceId,
          ...(params.trigger ? { trigger: params.trigger } : {}),
        })
      },
      ...(channelDefaults || source === 'lark.agent' || source === 'whatsapp.agent' ? { channelTurn: true } : {}),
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
      teamId ? registry.connectionInfo(teamId, [chatRuntime.endpoint.url]) : {},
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
