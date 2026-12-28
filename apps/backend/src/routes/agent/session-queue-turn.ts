// The server queue is a session's only queue. Every new message from any
// client runs now when the session is free, or waits in the queue behind
// whatever arrived first, human or agent. The release that frees the session
// starts the next one (startQueuedTurn).
import { randomUUID } from 'node:crypto'

import { agentMessages } from '@/lib/agent/db'
import { parseMessageMetadata } from '@/lib/agent/message-metadata'
import { buildPendingUserMessage, enqueuePendingUserMessage } from '@/lib/agent/pending-messages'
import { hasQueuedTranscriptMessage, takePendingUserMessages } from '@/lib/agent/pending-queue'
import { sessionReleased } from '@/lib/agent/session-released'
import { startTraceSpan } from '@/lib/agent/tracing'
import { resolveConversationChatRuntime } from '@/lib/claude-code-preview/agent-chat-runtime'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

import { launchAcceptedChatTurn } from './chat-post-run'
import { buildSlackBoundTurnPlan, findSlackBoundThread } from './chat-slack-bound'
import { assertDecisionUnanswered, decisionReplyOf } from './decision-reply'
import { claimAgentRunForSession, createAgentRun } from './run-registry'
import { queuedChatBody } from './session-queue-body'
import { getFirstUserMessage } from './transcript'
import { acceptAgentRun } from './turn-start-frame'

import type { AgentChatBody, AgentRunTrace, InternalChatCtx } from './types'
import type { AgentConversation, AgentCredentialAccess } from '@/lib/agent/db'
import type { PendingUserMessage, QueuedChatTurn } from '@/lib/agent/pending-message-types'
import type { SessionExecutionState } from '@/lib/claude-code-preview/runtime-execution-snapshot'
import type { UIMessage } from 'ai'
import type { Context } from 'hono'

export type QueueableChat = {
  body: AgentChatBody
  conversation: AgentConversation | null
  runOwnerUserId: string
  userId: string
  streamId: string
  readOnlyResume: boolean
  clientView: UIMessage[]
  /** Of what the client sent, before the stored copy replaced a known id's parts. */
  contentHash?: string
  snapshot: SessionExecutionState | undefined
  context: Omit<QueuedChatTurn, 'streamId' | 'message' | 'credentialAccess'>
  credentialAccess: AgentCredentialAccess | undefined
  /** An agent's request sends it. */
  byAgent?: boolean
  /** Its Box is offline and resuming: the message waits in the queue for it. */
  runtimeOffline?: boolean
}

/** The per-turn desktop context a queued send runs with later. */
export function queuedChatContext(
  c: Context,
  locale: string,
  body: Pick<AgentChatBody, 'clientCapabilities' | 'decisionReplyTo'>,
  kubeContext: string | undefined,
): QueueableChat['context'] {
  const diagramId = c.req.header('X-Atlas-Diagram-Id')?.trim()
  const capabilities = body.clientCapabilities
  const decisionReplyTo = decisionReplyOf(body)

  return {
    locale,
    localTools: capabilities?.localTools === true,
    ...(capabilities?.secretCard === true ? { secretCard: true } : {}),
    ...(decisionReplyTo ? { decisionReplyTo } : {}),
    currentUrl:
      c.req.header('X-Atlas-Url') ?? c.req.header('referer') ?? c.req.header('origin') ?? null,
    ...(kubeContext ? { kubeContext } : {}),
    ...(diagramId ? { diagramId } : {}),
  }
}

export function messageText(message: UIMessage): string {
  return message.parts
    .flatMap((part) => (part.type === 'text' && part.text ? [part.text] : []))
    .join('\n\n')
}

// A queued id is shown to everyone in the conversation and removed by value.
const QUEUED_ID = /^[\w-]{1,128}$/
// What a direct send can store: its message becomes one Mongo document, capped
// at 16 MB. A waiting message (inline photos included) sits in Redis until then.
const MAX_QUEUED_MESSAGE_CHARS = 12_000_000

/** A new message, not a continuation or a reply. */
function freshSend({ body, ...args }: QueueableChat): boolean {
  return (
    !args.readOnlyResume &&
    !body.resume &&
    !body.resumeReason &&
    !body.continueAfterInterruption &&
    args.clientView.at(-1)?.role === 'user'
  )
}

/**
 * The session claim when the message runs now, 'queued' when it waits. Null
 * leaves the request to the runtime's own admission (continuations, replies).
 */
export async function admitQueueableChat(
  args: QueueableChat,
): Promise<
  { mode: 'run'; release: () => void; item: PendingUserMessage } | { mode: 'queued' } | null
> {
  const { conversation } = args
  const message = args.clientView.at(-1)

  if (!freshSend(args) || !message) return null
  // A runtime that did not answer its status read is waited for, like an offline one.
  const waits =
    args.runtimeOffline === true ||
    (Boolean(conversation?.claudeCodePreview) && args.snapshot?.state === 'disconnected')

  if (conversation?.claudeCodePreview && args.snapshot?.schemaVersion !== 2 && !waits) return null
  if (!QUEUED_ID.test(message.id))
    throw new AppError(400, 'invalid_request', 'A message id may use letters, digits, - and _')
  if (JSON.stringify(message).length > MAX_QUEUED_MESSAGE_CHARS)
    throw new AppError(413, 'message_too_large', 'This message is too large to send')
  if (conversation && args.context.decisionReplyTo)
    await assertDecisionUnanswered(conversation, args.context.decisionReplyTo, message.id)
  const owner = args.runOwnerUserId
  const sessionId = args.body.id
  // Nothing overtakes a message that is already waiting.
  const release = (await hasQueuedTranscriptMessage(owner, sessionId))
    ? null
    : await claimAgentRunForSession(owner, sessionId)
  // Runtime-owned work (an automatic continuation) holds no backend claim.
  const runtimeBusy = waits || (args.snapshot?.schemaVersion === 2 && !args.snapshot.actions?.send)

  const item: PendingUserMessage = {
    ...buildPendingUserMessage({
      renderedText: messageText(message),
      source: 'app',
      actorUserId: args.userId,
      metadata: parseMessageMetadata(message.metadata),
    }),
    id: message.id,
    ...(args.contentHash ? { contentHash: args.contentHash } : {}),
    ...(args.byAgent ? { byAgent: true as const } : {}),
    chat: {
      ...args.context,
      streamId: args.streamId,
      message,
      ...(args.credentialAccess ? { credentialAccess: args.credentialAccess } : {}),
    },
  }

  // Run now; a runtime refusal mid-start puts it at the head of the queue. A
  // conversation not stored yet always runs now: its first turn stores it before
  // the runtime can refuse, so nothing ever waits for a conversation that may never exist.
  if (!conversation || (release && !runtimeBusy))
    return { mode: 'run', release: release ?? (() => {}), item }
  const queued = await enqueuePendingUserMessage(owner, sessionId, item)

  // Letting go of the claim starts the queue; otherwise nudge it ourselves.
  if (release) release()
  else sessionReleased(owner, sessionId)
  if (queued === 'conflict')
    throw new AppError(
      409,
      'message_id_conflict',
      'A different message with this id is already waiting. Send it with a new id.',
    )
  if (!queued)
    throw new AppError(
      503,
      'message_queue_unavailable',
      'Could not queue this message. Send it again.',
    )
  logEvent('info', 'agent.chat.queued', {
    user_id: args.userId,
    session_id: sessionId,
    message_id: message.id,
    stream_id: args.streamId,
    runtime_busy: runtimeBusy,
  })

  return { mode: 'queued' }
}

/**
 * Every reply to a send that waits in the queue: behind a busy session, an
 * offline Box, or an owner's approval. iOS and Android up to their current
 * releases read only an event stream: it ends this send cleanly, and their
 * idle poll follows the queued turn when it starts. Delete the stream once
 * both declare serverQueue.
 */
export function queuedChatReply(
  body: AgentChatBody,
  reply: { status: 'queued'; streamId: string },
): Response {
  if (body.clientCapabilities?.serverQueue === true) return Response.json(reply, { status: 202 })

  return new Response(`data: ${JSON.stringify({ type: 'atlas-stream-done' })}\n\n`, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  })
}

/**
 * Runs a queued app send as its sender's chat turn, with the context and stream
 * the sender's device sent it with. The caller's session claim passes to the
 * turn, which lets go of it when it ends.
 */
export async function launchQueuedChatTurn(
  conversation: AgentConversation,
  item: PendingUserMessage & { chat: QueuedChatTurn },
  releaseClaim: () => void,
): Promise<void> {
  const { chat } = item
  const sessionId = conversation.sessionId
  const teamId = conversation.teamId
  const actorUserId = item.actorUserId ?? conversation.userId

  if (!teamId) throw new Error('A queued message lost its conversation team.')
  // A refused attempt stored its input before calling the runtime; a copy left behind is not a run.
  // Only unattempted deliveries can use input presence as the duplicate guard:
  // a counted retry explicitly did not run and still needs to reach the agent.
  const retrying = (item.attempts ?? 0) > 0

  if (
    !retrying &&
    (await agentMessages().findOne(
      { sessionId, userId: conversation.userId, messageId: item.id },
      { projection: { _id: 1 } },
    ))
  ) {
    await takePendingUserMessages(conversation.userId, sessionId, [item]).finally(releaseClaim)

    return
  }
  const body = queuedChatBody(sessionId, teamId, chat)
  const slackThread = await findSlackBoundThread(sessionId, conversation.metadata?.source)
  const { messages, mirror } = await buildSlackBoundTurnPlan({
    body,
    clientView: [chat.message],
    serverHistoryOnly: true,
    sessionId,
    runOwnerUserId: conversation.userId,
    teamId,
  })
  const chatRuntime = await resolveConversationChatRuntime(teamId, conversation, {
    userId: actorUserId,
  })
  const requestId = randomUUID()
  const chatSpan = startTraceSpan({
    name: 'turn',
    type: 'task',
    metadata: { route: '/agent/chat', method: 'QUEUED', requestId, sessionId, teamId },
  })
  const chatCtx: InternalChatCtx = {
    requestId,
    streamId: chat.streamId,
    userId: actorUserId,
    locale: chat.locale,
    currentUrl: chat.currentUrl ?? null,
    localToolsEnabled: chat.localTools,
    secretCardEnabled: chat.secretCard,
    kubeContext: chat.kubeContext,
    diagramId: chat.diagramId,
    isInApp: true,
    agentOrigin: 'user',
  }
  const runTrace: AgentRunTrace = {
    requestId,
    userId: actorUserId,
    sessionId,
    teamId,
    streamId: chat.streamId,
    route: '/agent/chat',
    method: 'QUEUED',
    chatSpan,
  }
  const run = createAgentRun(conversation.userId, sessionId, chat.streamId, runTrace)

  logEvent('info', 'agent.chat.queued_turn_start', {
    request_id: requestId,
    user_id: actorUserId,
    session_id: sessionId,
    stream_id: chat.streamId,
    message_id: item.id,
    waited_ms: Date.now() - Date.parse(item.receivedAt),
  })
  acceptAgentRun(run, messages)
  launchAcceptedChatTurn({
    run,
    chatCtx,
    chatSpan,
    body,
    teamId,
    messages,
    firstMessage: getFirstUserMessage(messages),
    locale: chat.locale,
    credentialAccess: chat.credentialAccess,
    credentialAccessRequested: Boolean(chat.credentialAccess),
    releaseClaim,
    slack: slackThread
      ? {
          thread: slackThread,
          runOwnerUserId: conversation.userId,
          userName: item.metadata?.sender?.displayName ?? '',
          mirror,
        }
      : null,
    chatRuntime,
    queued: item,
  })
}
