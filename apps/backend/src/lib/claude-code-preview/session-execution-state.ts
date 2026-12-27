import { liveAttachment } from '@/lib/agent/db/shared'
import { sameRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { createMessageMetadata } from '@/lib/agent/message-attribution'
import { attributionHeader } from '@/lib/agent/message-metadata'
import { recordSteerSender, takeSteerSender } from '@/lib/agent/steer-senders'
import { AppError } from '@/lib/errors'
import { teamCapabilities } from '@/lib/team-encryption'

import { resolveConversationChatRuntime } from './conversation-chat-route'
import { abandonPendingPreviewWaits } from './decision-waiter'
import { OpenAbAcpClient } from './openab-acp-client'
import { OpenAbRpcError } from './openab-acp-errors'
import { materializeRuntimeAttachments, runtimeAttachments } from './runtime-attachments'
import { parseShownExecutionState } from './runtime-execution-snapshot'
import { rememberRuntimeState } from './runtime-state-store'
import { withSessionDesktops } from './session-desktops'
import { steerNotInjected, steerRejected } from './steer-refusal'
import { steeringText, steeringUpload } from './steering-receipt'

import type { RuntimeAttachment } from './runtime-attachments'
import type { SessionExecutionState } from './runtime-execution-snapshot'
import type { AgentConversation } from '@/lib/agent/db'
import type { MessageMetadata } from '@/lib/agent/message-metadata'
import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'

/** No live session to report on: the next prompt starts or restores one. */
export const READY_FOR_NEXT_MESSAGE: SessionExecutionState = {
  state: 'dormant',
  schemaVersion: 2,
  phase: 'dormant',
  actions: { send: true, cancel: false, steer: false, reply: false },
}

/** A read-only control connection: never resume, restore, prompt, or claim an output sink. */
type ExecutionStateConversation = Pick<
  AgentConversation,
  | 'teamId'
  | 'sessionId'
  | 'userId'
  | 'agentRuntime'
  | 'runtimeId'
  | 'claudeCodePreview'
  | 'runtimeMigration'
> &
  Partial<Pick<AgentConversation, 'messageCount'>>

/** The runtime's own state, plus the desktops the conversation holds on its Box. */
export async function conversationExecutionState(
  conversation: ExecutionStateConversation,
): Promise<SessionExecutionState> {
  // Polled, so it waits briefly. Only an agent out of reach lost its link; one refused (disabled, signed out, removed) meets that reason when a send starts.
  const state = await probeExecutionState(conversation, 3_000).catch((error: unknown) => {
    const code = error instanceof AppError || error instanceof OpenAbRpcError ? error.code : null

    return error instanceof AppError && error.status < 500 && code !== 'runtime_offline'
      ? READY_FOR_NEXT_MESSAGE
      : ({ state: code === -32601 ? 'unsupported' : 'disconnected' } as const)
  })

  return withSessionDesktops(state, conversation)
}

/**
 * Prompt admission must retain probe failures rather than treating them as runtime state.
 * It also keeps the default deadlines: a computer's tunnel can be slow to open a stream and
 * slow to answer the first call after it reconnects, and admission failing loses the turn
 * (a scheduled one is not retried). The prompt that follows waits that long anyway. Only the
 * polled status read, which falls back to 'disconnected', passes a short one.
 */
export async function probeExecutionState(
  conversation: ExecutionStateConversation,
  timeoutMs?: number,
): Promise<SessionExecutionState> {
  const attachment = liveAttachment(conversation)

  if (!conversation.teamId) return { state: 'disconnected' }
  // A freshly created Bot has a durable shell but no native Task session yet.
  // Only its first prompt creates that session; probing a placeholder session
  // reports a lost connection and prevents clients from sending that prompt.
  if (!attachment && conversation.messageCount === 0) return READY_FOR_NEXT_MESSAGE
  // A move clears the attachment; only the next prompt can create its replacement.
  // Keep probing legacy conversations with history: they may have an untracked session.
  if (!attachment && conversation.runtimeMigration) return READY_FOR_NEXT_MESSAGE
  let client: OpenAbAcpClient | undefined

  try {
    const { endpoint } = await resolveConversationChatRuntime(conversation.teamId, conversation, {
      purpose: 'control',
    })

    if (!endpoint || (attachment && !sameRuntimeUrl(endpoint.url, attachment.runtimeUrl)))
      return { state: 'disconnected' }
    client = await OpenAbAcpClient.connect({
      ...endpoint,
      connectTimeoutMs: timeoutMs,
      callTimeoutMs: timeoutMs,
    })
    await client.initialize()
    const state = parseShownExecutionState(
      await client.getSessionExecutionState(
        attachment?.openabSessionId ?? 'sess_00000000-0000-0000-0000-000000000000',
      ),
    )

    if (attachment)
      rememberRuntimeState(
        conversation.teamId,
        attachment.openabSessionId,
        state,
        conversation.sessionId,
      )

    // A continuation parked on a lost output connection moves again only when
    // a prompt reattaches it (runClaudeCodePreviewPrompt). The runtime says
    // send:false; the clients wait for send:true before prompting; so nothing
    // ever reattached it. Say what the backend will do: accept the prompt.
    if (state.schemaVersion === 2 && state.phase === 'resume_disconnected' && state.actions)
      return { ...state, actions: { ...state.actions, send: true } }

    return state
  } finally {
    client?.close()
  }
}

/** Send control over a separate connection; never depend on a backend stream lease. */
export async function cancelConversationRuntime(conversation: AgentConversation, userId?: string) {
  const attachment = liveAttachment(conversation)

  if (!attachment || !conversation.teamId) return
  const { endpoint } = await resolveConversationChatRuntime(conversation.teamId, conversation, {
    purpose: 'control',
    userId, // Who reaches the runtime, when the conversation's own person no longer can.
  })

  if (!endpoint || !sameRuntimeUrl(endpoint.url, attachment.runtimeUrl))
    throw new Error('Conversation runtime changed')
  const client = await OpenAbAcpClient.connect({
    ...endpoint,
    connectTimeoutMs: 3_000,
    callTimeoutMs: 3_000,
  })

  try {
    await client.initialize()
    client.cancel(attachment.openabSessionId, true)
    // Round-trip after the notification confirms delivery, not completion.
    await client.getSessionExecutionState(attachment.openabSessionId)
  } finally {
    client.close()
  }
  // A cancelled turn leaves no one to answer its cards: nothing stays parked.
  await abandonPendingPreviewWaits({
    userId: conversation.userId,
    sessionId: conversation.sessionId,
    reason: 'turn_cancelled',
  }).catch(() => {})
}

/**
 * Writes a secret the user typed into a file on the conversation's runtime and
 * returns its path. It rides the attachment program as an inline data URL, so
 * the value never lands in the transcript, the database or object storage.
 */
/** Puts files on the conversation's live runtime and returns their local paths. */
export async function placeOnConversationRuntime(
  conversation: AgentConversation,
  files: RuntimeAttachment[],
  userId: string,
  secret = false,
): Promise<string[]> {
  const attachment = liveAttachment(conversation)

  if (!attachment || !conversation.teamId)
    throw new AppError(409, 'runtime_unavailable', 'This conversation has no running agent')
  const { endpoint } = await resolveConversationChatRuntime(conversation.teamId, conversation, {
    purpose: 'control',
    userId,
  })

  if (!endpoint || !sameRuntimeUrl(endpoint.url, attachment.runtimeUrl))
    throw new AppError(409, 'runtime_unavailable', 'Conversation runtime changed')
  const placed = await materializeRuntimeAttachments(
    conversation.teamId,
    conversation.userId,
    endpoint,
    files,
    secret,
  )

  return placed.map((file) => {
    // file:///C:/x on a Windows computer, file:///tmp/x elsewhere.
    const path = decodeURIComponent(new URL(file.uri).pathname)

    return /^\/[A-Za-z]:\//u.test(path) ? path.slice(1) : path
  })
}

export async function putConversationSecret(
  conversation: AgentConversation,
  secret: { name: string; value: string; userId: string },
): Promise<string> {
  const bytes = Buffer.from(secret.value, 'utf8')
  const [path] = await placeOnConversationRuntime(
    conversation,
    [
      {
        name: secret.name,
        url: `data:application/octet-stream;base64,${bytes.toString('base64')}`,
        size: bytes.length,
      },
    ],
    secret.userId,
    true,
  )

  return path!
}

/** Deliver to the running native turn, never queueing or resuming. Returns the receipt. */
export async function steerConversationRuntime(
  conversation: AgentConversation,
  steer: {
    text: string
    groupId?: string
    userId: string
    deviceId?: string
    cliToken?: CliTokenPrincipal
    /** Who the steer is from, when not `userId` typing it (a channel's notice). */
    metadata?: MessageMetadata
  },
  messageId: string,
): Promise<{ text: string; upload?: ReturnType<typeof steeringUpload> }> {
  const attachment = liveAttachment(conversation)

  if (!attachment || !conversation.teamId) throw new Error('Conversation has no runtime session')
  // Steering carries the sender's input, so it is resolved as theirs, on a current sign-in.
  const { endpoint } = await resolveConversationChatRuntime(conversation.teamId, conversation, {
    purpose: 'steer',
    userId: steer.userId,
  })

  if (!endpoint || !sameRuntimeUrl(endpoint.url, attachment.runtimeUrl))
    throw new Error('Conversation runtime changed')
  // Same delivery as a normal turn: files land on the runtime as local paths.
  const files = steer.groupId
    ? await runtimeAttachments([{ type: 'transfer-upload', groupId: steer.groupId }], {
        teamId: conversation.teamId,
        userId: steer.userId,
        sessionId: conversation.sessionId,
      })
    : []
  const attachments = await materializeRuntimeAttachments(
    conversation.teamId,
    conversation.userId,
    endpoint,
    files,
  )
  // Names added to sealed text would unseal it, so an encrypted team records them instead.
  const fileNames = files.map((file) => file.name)
  const { plaintextTurns } = await teamCapabilities(conversation.teamId)
  const text = plaintextTurns ? steeringText(steer.text, fileNames) : steer.text
  // The same attribution a prompt carries: without it the agent cannot tell
  // a mid-turn instruction or approval from its sender's from anyone else's.
  // The receipt comes back with only id and text, so it is put on record too.
  const metadata =
    steer.metadata ??
    (await createMessageMetadata(steer.userId, 'nuphos', steer.deviceId, steer.cliToken))
  const client = await OpenAbAcpClient.connect({
    ...endpoint,
    connectTimeoutMs: 3_000,
    callTimeoutMs: 15_000,
  })

  const [names, typed] = plaintextTurns ? [] : ([fileNames, steer.text] as const)

  await recordSteerSender(conversation.sessionId, messageId, metadata, names, typed)
  try {
    await client.initialize()
    const result = await client.steerSession(
      attachment.openabSessionId,
      text,
      messageId,
      attachments,
      attributionHeader(messageId, metadata),
    )

    const refused = steerNotInjected(result)

    if (refused) throw refused

    return { text, upload: steeringUpload(messageId, fileNames) }
  } catch (error) {
    // A refused steer has no receipt to read its sender back.
    await takeSteerSender(conversation.sessionId, messageId)
    throw steerRejected(error)
  } finally {
    client.close()
  }
}
