import type { ConversationMoveCheck } from '../../src/api/agent-types'
import type { AgentProvider } from '../../src/types/runtime'
import { openConversation, sealText, sealTranscript } from '../vault/conversation.ts'

import { AtlasHttpError, callJson, teamQuery } from './http.ts'
import { openMessages } from './open-messages.ts'
import { importInChunks } from './transcript-import.ts'
import { storedMessageCountFromDetails } from './transcript-window.ts'

import type {
  AgentConversationCredentialsResponse,
  AgentCredentialOptions,
  AgentCredentialSelection,
  ConversationDetail,
  ConversationMessagesPage,
} from './types'

/** What moved with it: a Bot goes with its chats. The ids are absent from older servers. */
type ArchiveResult = {
  ok: boolean
  archived: boolean
  sessionIds?: string[]
  botSessionId?: string
}

export async function setConversationArchived(
  sessionId: string,
  archived: boolean,
  teamId?: string,
): Promise<ArchiveResult> {
  return callJson<ArchiveResult>(
    'PATCH',
    `/agent/conversations/${encodeURIComponent(sessionId)}/archive${teamQuery(teamId)}`,
    { archived },
  )
}

export async function steerConversation(
  sessionId: string,
  text: string,
  teamId?: string,
  groupId?: string,
  queuedId?: string,
): Promise<{ ok: boolean; messageId: string; text?: string }> {
  const sealed = await sealText(teamId, sessionId, text)
  const sent = await callJson<{ ok: boolean; messageId: string; text?: string }>(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/steer${teamQuery(teamId)}`,
    { text: sealed, ...(groupId ? { groupId } : {}), ...(queuedId ? { queuedId } : {}) },
  )

  return openConversation(teamId, sessionId, sent)
}

// The secure input card: the value goes straight to a file on the agent's
// runtime and only that file's path comes back. Its failure carries the
// backend's code, which the card reads to tell an outdated runtime — a retry
// that can never work — from a failure worth trying again.
export async function saveConversationSecret(
  sessionId: string,
  name: string,
  value: string,
  teamId?: string,
): Promise<{ ok: boolean; path: string }> {
  return callJson<{ ok: boolean; path: string }>(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/secrets${teamQuery(teamId)}`,
    { name, value },
  )
}

export type SlackPickupResult = {
  status: 'bound' | 'already_bound'
  slackThread: {
    workspaceId: string
    channelId: string
    threadTs: string
    url: string | null
  }
}

// "Pick up in Slack": bind this conversation to a DM thread so it can be
// continued from Slack. Idempotent — an existing binding comes back as
// 'already_bound' with its link.
export async function pickUpConversationInSlack(
  sessionId: string,
  teamId?: string,
): Promise<SlackPickupResult> {
  return callJson<SlackPickupResult>(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/slack-pickup${teamQuery(teamId)}`,
    {},
  )
}

export async function getConversation(
  sessionId: string,
  teamId?: string,
  options?: { tail?: number; runtimeState?: 'omit'; messages?: 'omit' },
): Promise<ConversationDetail> {
  const params = new URLSearchParams()

  if (teamId) params.set('teamId', teamId)
  if (options?.tail) params.set('tail', String(options.tail))
  if (options?.runtimeState) params.set('runtimeState', options.runtimeState)
  if (options?.messages) params.set('messages', options.messages)
  const q = params.toString() ? `?${String(params)}` : ''

  // Not found and forbidden reach the renderer as such, so it can tell a gone chat from an outage.
  const detail = await callJson<ConversationDetail>(
    'GET',
    `/agent/conversations/${encodeURIComponent(sessionId)}${q}`,
  )

  return openMessages(detail.teamId ?? teamId, sessionId, detail)
}

export async function getConversationMessages(
  sessionId: string,
  args: { before: number; limit?: number },
  teamId?: string,
): Promise<ConversationMessagesPage> {
  const params = new URLSearchParams()

  if (teamId) params.set('teamId', teamId)
  params.set('before', String(args.before))
  if (args.limit) params.set('limit', String(args.limit))

  const page = await callJson<ConversationMessagesPage>(
    'GET',
    `/agent/conversations/${encodeURIComponent(sessionId)}/messages?${String(params)}`,
  )

  return openMessages(teamId, sessionId, page)
}

export async function getCredentialOptions(teamId?: string): Promise<AgentCredentialOptions> {
  return callJson<AgentCredentialOptions>('GET', `/agent/credential-options${teamQuery(teamId)}`)
}

export async function updateConversationCredentials(args: {
  sessionId: string
  teamId?: string
  credentialAccess: AgentCredentialSelection
}): Promise<AgentConversationCredentialsResponse> {
  return callJson<AgentConversationCredentialsResponse>(
    'PATCH',
    `/agent/conversations/${encodeURIComponent(args.sessionId)}/credentials${teamQuery(args.teamId)}`,
    { teamId: args.teamId, credentialAccess: args.credentialAccess },
  )
}

export async function syncConversationTranscript(args: {
  sessionId: string
  agentRuntime?: AgentProvider
  runtimeId?: string
  teamId?: string
  title: string
  messages: {
    id: string
    role: 'user' | 'assistant'
    parts: unknown[]
  }[]
  baseIndex?: number
  import?: boolean
  workspace?: { kind: 'folder'; path: string }
  permissionMode?: 'auto' | 'bypass'
}): Promise<void> {
  const sealed = await sealTranscript(args.teamId, args.sessionId, args)
  const put = (messages: typeof args.messages, baseIndex: number | undefined) => {
    const firstChunk = !baseIndex || baseIndex <= 0

    return callJson<{ ok: boolean; skipped?: string; messageCount?: number }>(
      'PUT',
      `/agent/conversations/${encodeURIComponent(args.sessionId)}/transcript${teamQuery(args.teamId)}`,
      {
        title: sealed.title,
        agentRuntime: args.agentRuntime,
        runtimeId: args.runtimeId,
        messages,
        baseIndex: baseIndex && baseIndex > 0 ? baseIndex : undefined,
        import: args.import,
        ...(firstChunk && args.workspace ? { workspace: args.workspace } : {}),
        ...(firstChunk && args.permissionMode ? { permissionMode: args.permissionMode } : {}),
      },
    )
  }

  // An import has no stored prefix to window against: it goes in chunks.
  if (args.import) return importInChunks(sealed.messages, put)
  // `messages` is already the current turn's tail (the preload windows it, see
  // transcript-window.ts); the PUT is delete-absent over the hydrated transcript.
  try {
    await put(sealed.messages, args.baseIndex)
  } catch (err) {
    // A rejection carrying the server's stored count: retry the same tail at that count.
    const storedCount =
      err instanceof AtlasHttpError && err.status === 409 && err.code === 'transcript_out_of_sync'
        ? storedMessageCountFromDetails(err.details)
        : undefined

    if (storedCount === undefined) throw err
    console.warn('[agent] transcript window rejected on sync; rebasing onto stored count', {
      sessionId: args.sessionId,
      storedCount,
    })
    await put(sealed.messages, storedCount)
  }
}

export async function deleteConversation(sessionId: string, teamId?: string): Promise<void> {
  await callJson<{ ok: boolean }>(
    'DELETE',
    `/agent/conversations/${encodeURIComponent(sessionId)}${teamQuery(teamId)}`,
  )
}

export async function sendMessageFeedback(args: {
  sessionId: string
  messageId: string
  rating: 'up' | 'down' | null
  comment?: string
  teamId?: string
}): Promise<void> {
  await callJson<{ ok: boolean }>(
    'POST',
    `/agent/conversations/${encodeURIComponent(args.sessionId)}/messages/${encodeURIComponent(args.messageId)}/feedback${teamQuery(args.teamId)}`,
    {
      rating: args.rating,
      ...(args.comment ? { comment: args.comment } : {}),
    },
  )
}

/** Adds or removes the caller's emoji reaction on a message. */
export async function setMessageReaction(args: {
  sessionId: string
  messageId: string
  emoji: string
  add: boolean
  teamId?: string
}): Promise<void> {
  await callJson<{ ok: boolean }>(
    args.add ? 'PUT' : 'DELETE',
    `/agent/conversations/${encodeURIComponent(args.sessionId)}/messages/${encodeURIComponent(args.messageId)}/reactions/${encodeURIComponent(args.emoji)}${teamQuery(args.teamId)}`,
  )
}

export async function moveConversationRuntime(
  sessionId: string,
  teamId: string,
  runtimeId: string,
  grantComputerUse?: boolean,
): Promise<{
  runtimeId: string
  runtimeLabel: string
  agentRuntime: AgentProvider
}> {
  return callJson(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/runtime${teamQuery(teamId)}`,
    // Older backends require `mode`. Only the conversation history moves.
    { runtimeId, mode: 'history', ...(grantComputerUse ? { grantComputerUse } : {}) },
  )
}

/** Before a move: who would lose reply on the target's computer, and whether the mover can give it. */
export async function checkConversationMove(
  sessionId: string,
  teamId: string,
  runtimeId: string,
): Promise<ConversationMoveCheck> {
  const query = new URLSearchParams({ teamId, runtimeId })

  return callJson(
    'GET',
    `/agent/conversations/${encodeURIComponent(sessionId)}/runtime-move?${query.toString()}`,
  )
}

export function cancelRuntime(
  sessionId: string,
  teamId?: string,
): Promise<{ ok: boolean; status: string }> {
  return callJson(
    'POST',
    `/agent/conversations/${encodeURIComponent(sessionId)}/cancel-runtime${teamQuery(teamId)}`,
    {},
  )
}
