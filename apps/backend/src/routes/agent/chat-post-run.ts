// The detached execution of an accepted /agent/chat turn: persist the user
// turn, run the model, pump its frames into the run, and — for Slack-bound
// conversations — mirror the turn into the bound thread. Split from
// routes-chat-post.ts so the route reads as request orchestration and stays
// within the file-size budget.

import { agentConversations } from '@/lib/agent/db'
import { keepFirstSessionPick } from '@/lib/agent/db/conversations-runtime'
import { takeLaunched } from '@/lib/agent/pending-queue'
import { trackAgentProducer } from '@/lib/agent/producer-drain'
import { recordRuntimeTurnUsage } from '@/lib/agent/turn-usage-record'
import { noteLostTurn } from '@/lib/agent/undelivered-send'
import { runtimeModelCatalog } from '@/lib/claude-code-preview/runtime-models'
import { offeredSessionConfig } from '@/lib/claude-code-preview/session-config-catalog'
import { mirrorAppTurnToDiscord } from '@/routes/discord/turn'

import { isFirstTurn } from './chat-permission-mode'
import { runClaudeCodePreviewChatTurn } from './chat-preview-turn'
import { beginSlackBoundTurnDelivery } from './chat-slack-bound'
import { decisionReplyOf } from './decision-reply'
import {
  appendAgentRunDone,
  appendAgentRunError,
  appendAgentRunPhase,
  finishAgentRun,
} from './run-frames'
import { attachAgentRunFrameSink } from './run-registry'
import { traceAgentChatError, traceAgentChatRefusal } from './trace'
import { persistAcceptedConversationTurn } from './transcript'
import { restoreArchivedSession } from './turn-unarchive'

import type { SlackMirrorPayload } from './chat-slack-bound'
import type { RequestedAccess } from './credential-requested'
import type { AgentRunFrameSink } from './run-registry'
import type { AgentChatBody, AgentRun, InternalChatCtx } from './types'
import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { LostPrompt } from '@/lib/agent/lost-turn'
import type { PendingUserMessage } from '@/lib/agent/pending-messages'
import type { SpanLike } from '@/lib/agent/tracing'
import type { ConversationChatRuntime } from '@/lib/claude-code-preview/agent-chat-runtime'
import type { SlackAgentThread } from '@/lib/slack/agent-bot'
import type { UIMessage } from 'ai'

export type SlackBoundTurn = {
  thread: SlackAgentThread
  runOwnerUserId: string
  userName: string
  /** Null for continuations and duplicate retries — reply mirroring only. */
  mirror: SlackMirrorPayload | null
}

type AcceptedTurn = RequestedAccess & {
  body: AgentChatBody
  teamId: string | undefined
  messages: UIMessage[]
  firstMessage: string
  locale: string
  chatRuntime: ConversationChatRuntime
}

/** Store the app's user turn: the conversation shell, the message, the transcript. */
export function persistAppTurn(userId: string, turn: AcceptedTurn) {
  return persistAcceptedConversationTurn({
    sessionId: turn.body.id,
    userId,
    teamId: turn.teamId,
    messages: turn.messages,
    firstMessage: turn.firstMessage,
    locale: turn.locale,
    credentialAccess: turn.credentialAccess,
    initialCredentialAccess: turn.initialCredentialAccess,
    source: 'app',
    agentRuntime: turn.chatRuntime.runtime,
    runtimeId: turn.chatRuntime.runtimeId,
    runtimeLabel: turn.chatRuntime.runtimeLabel,
  })
}

export function launchAcceptedChatTurn(args: {
  run: AgentRun
  chatCtx: InternalChatCtx
  chatSpan: SpanLike
  body: AgentChatBody
  teamId: string | undefined
  messages: UIMessage[]
  firstMessage: string
  locale: string
  credentialAccess: AgentCredentialAccess | undefined
  credentialAccessRequested: boolean
  /** Session claim held for every Claude Code or Slack-bound turn. */
  releaseClaim: (() => void) | null
  slack: SlackBoundTurn | null
  chatRuntime: ConversationChatRuntime
  /** The message this turn runs, and whether it was sent just now (see PreviewChatTurnArgs). */
  queued?: PendingUserMessage
  direct?: boolean
  /** A new conversation's turn, already stored by the route before the run was accepted. */
  storedTurn?: { isNew: boolean } | null
}): void {
  const { run, chatCtx, chatSpan, body, teamId, messages, slack, chatRuntime } = args
  const sessionId = body.id

  const attachFrameSink = (target: AgentRun, sink: AgentRunFrameSink) => {
    attachAgentRunFrameSink(target, sink, 'agent.chat.frame_sink.error', {
      request_id: chatCtx.requestId,
      session_id: sessionId,
      stream_id: target.streamId,
    })
  }

  void trackAgentProducer(async () => {
    // Set up in parallel with the user-turn persist below; resolved (and the
    // frame sink attached — buffered frames replay) before the model request
    // needs the slackReply context.
    const slackDeliveryPromise = slack
      ? beginSlackBoundTurnDelivery({
          thread: slack.thread,
          userId: slack.runOwnerUserId,
          userName: slack.userName,
          streamId: chatCtx.streamId,
          mirror: slack.mirror,
          attach: (sink) => {
            attachFrameSink(run, sink)
          },
        })
      : Promise.resolve(null)

    let slackDelivery: Awaited<typeof slackDeliveryPromise> = null
    let discordSink: Awaited<ReturnType<typeof mirrorAppTurnToDiscord>> = null
    let pumpError: unknown

    try {
      appendAgentRunPhase(run, 'saving-turn')
      void restoreArchivedSession(sessionId, { source: 'turn', userId: chatCtx.userId })
      // The user-turn persist joins the parallel prep group: handleChatRequest
      // awaits it before anything that needs the write to have landed
      // (default-credential persist on a new conversation, telemetry, title
      // generation), overlapping it with the rest of turn prep.
      const persisted =
        args.storedTurn !== undefined
          ? Promise.resolve(args.storedTurn)
          : persistAppTurn(run.userId, args)
      const isNewConversationPromise = persisted
        .then((acceptedTurn) => acceptedTurn?.isNew ?? false)
        .catch((err: unknown) => {
          traceAgentChatError('agent.chat.accepted_turn_persist.error', err, run.trace, {
            credential_access_requested: args.credentialAccessRequested,
            message_count: messages.length,
          })
          // The runtime cannot run on a process-local guess: the durable
          // conversation runtime binding must exist before ACP is prompted.
          throw err
        })

      if (!teamId) throw new Error('An agent conversation is missing its Team scope.')
      // Settings picked before the conversation existed: keep only what the
      // runtime offers, so session creation never meets a value it refuses.
      // Only the owner's first turn chooses them.
      const { runtimeId } = chatRuntime
      const initialPick =
        body.initialSessionConfig &&
        runtimeId &&
        chatCtx.userId === run.userId &&
        isFirstTurn(body, null)
          ? offeredSessionConfig(
              (model) => runtimeModelCatalog(teamId, runtimeId, model, run.userId),
              body.initialSessionConfig,
            ).then(
              ({ kept }) => kept,
              () => {},
            )
          : undefined

      // The sink must be attached before frames flow; the claim release and
      // finalize in `finally` then close the Slack turn.
      slackDelivery = await slackDeliveryPromise
      // A session bound to a Discord thread mirrors what is said in the app.
      discordSink = await mirrorAppTurnToDiscord({
        sessionId,
        teamId,
        ...(body.continueAfterInterruption
          ? {}
          : { message: messages.findLast((message) => message.role === 'user') }),
      }).catch(() => null)
      if (discordSink) attachFrameSink(run, discordSink.frameSink)
      await isNewConversationPromise
      const kept = await initialPick

      if (kept && Object.keys(kept).length)
        await keepFirstSessionPick(sessionId, teamId, kept, {
          actorId: run.userId,
          via: 'new_chat',
          ...(chatCtx.client ? { client: chatCtx.client } : {}),
        })
      // The task's folder is fixed before its first session exists, by its owner only.
      if (body.workspace && runtimeId && chatCtx.userId === run.userId && isFirstTurn(body, null))
        await agentConversations().updateOne(
          {
            sessionId,
            teamId,
            userId: run.userId,
            workspace: { $exists: false },
            claudeCodePreview: { $exists: false },
          },
          { $set: { workspace: { kind: 'folder', path: body.workspace.path, runtimeId } } },
        )
      const lost: LostPrompt[] = []
      const outcome = await runClaudeCodePreviewChatTurn({
        run,
        sessionId,
        teamId,
        userId: run.userId,
        actorUserId: chatCtx.userId,
        origin: chatCtx.agentOrigin,
        // The signed-in member posting from the app.
        humanTurn: true,
        messages,
        firstMessage: args.firstMessage,
        locale: args.locale,
        endpoint: chatRuntime.endpoint,
        onPromptLost: (prompt) => lost.push(prompt),
        onRunHandoff: (next) => {
          if (slackDelivery) attachFrameSink(next, slackDelivery.frameSink)
          if (discordSink) attachFrameSink(next, discordSink.frameSink)
        },
        onTurnUsage: (report) => {
          recordRuntimeTurnUsage({
            sessionId,
            userId: run.userId,
            teamId,
            provider: chatRuntime.endpoint.provider ?? 'claude-code',
            ...report,
            actorUserId: chatCtx.userId,
            turnSource: 'app',
            runtimeId: chatRuntime.endpoint.runtimeId,
            deviceId: chatRuntime.endpoint.local?.deviceId,
          })
        },
        localToolsEnabled: chatCtx.localToolsEnabled,
        secretCardEnabled: chatCtx.secretCardEnabled,
        decisionReplyTo: decisionReplyOf(body),
        ...(args.queued ? { queued: args.queued, direct: args.direct } : {}),
        ...(body.continueAfterInterruption
          ? { resume: { ...(body.resumeReason ? { reason: body.resumeReason } : {}) } }
          : {}),
        ...(chatCtx.kubeContext ? { kubeContext: chatCtx.kubeContext } : {}),
        ...(chatCtx.diagramId ? { diagramId: chatCtx.diagramId } : {}),
        currentUrl: chatCtx.currentUrl,
        ...(slack
          ? {
              slackThread: {
                teamId: slack.thread.slackWorkspaceId,
                channelId: slack.thread.slackChannelId,
                threadTs: slack.thread.slackThreadTs,
              },
            }
          : {}),
      })

      // Not awaited: it waits for the computer to come back, which may be never.
      if (outcome?.startsWith('connection-lost'))
        void noteLostTurn({ userId: run.userId, teamId, targetSessionId: sessionId, lost: lost[0] })
      chatSpan.end()
    } catch (err) {
      pumpError = err
      const event = { error: 'agent.chat.request.error', queued: 'agent.chat.request.queued' }

      traceAgentChatRefusal(event, err, run.trace, {
        provider: chatRuntime.runtime,
        model_id: chatRuntime.runtime,
        aborted: run.abortController.signal.aborted,
        frame_count: run.frames.length,
        last_finish_reason: run.lastFinishReason,
      })
      chatSpan.end()
      if (!run.abortController.signal.aborted) {
        appendAgentRunError(run, err)
        appendAgentRunDone(run)
      }
      finishAgentRun(run)
    } finally {
      // Before the release starts the queue again: a send launched from it is done.
      if (args.queued && !args.direct)
        await takeLaunched(run.userId, sessionId, args.queued).catch(() => {})
      // Release BEFORE finalize's serial Slack I/O: the claim exists to stop
      // two RUNS overlapping, and this run is over — holding it through the
      // card/transcript tail would 409 the desktop's machine-speed
      // continuations (client-tool re-POSTs, stall auto-resume).
      args.releaseClaim?.()
      await discordSink?.finish().catch(() => {})
      if (slackDelivery) {
        await slackDelivery
          .finalize({ stopped: run.abortController.signal.aborted, error: pumpError })
          .catch(() => {})
      }
    }
  })
}
