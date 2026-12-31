// Import the registry-free stamp to avoid a runtime → identity → conversations cycle.
import { resolveForNewSession } from '@/lib/agent/memory-slots/session-stamp'
import { AppError } from '@/lib/errors'
import { isSealedTitle } from '@/lib/identity/encryption'
import { shownText, shownTitle } from '@/lib/secrets/shown-text'
import { teamCapabilities } from '@/lib/team-encryption'
import { queueWebhookEvents } from '@/lib/webhooks/store'

import { canReplyIn } from '../devices/conversation-computer'
import { fallbackTitle } from '../title-fallback'

import { initialReadGrants, readableConversationScope } from './access'
import { recordAgentEvent } from './events'
import { withLinks } from './resource-links'
import { agentConversations, agentMessages, withTeamScope } from './shared'
import { initialWatcherIds } from './watch'

import type { ConversationShellInput } from './conversation-shell-input'
import type {
  AgentConversation,
  AgentCredentialAccess,
  ConversationPreviewAttachment,
  ConversationPreviewContext,
  AgentMessage,
} from './shared'
import type { ConversationTimelineEvent } from './timeline-events'

export {
  buildModelFallbackMark,
  getConversationModelFallbackModelId,
  markConversationModelFallbackActive,
  pickModelFallbackModelId,
} from './conversations-model-fallback'

export async function upsertConversationShell(
  data: ConversationShellInput,
): Promise<{ isNew: boolean }> {
  const now = new Date()
  // An E2EE team's first message is not kept or named after, and a title given must be sealed.
  const { serverTitles: titles } = await teamCapabilities(data.teamId)
  const title =
    titles || isSealedTitle(data.title) ? data.title && (await shownTitle(data.title)) : undefined
  const firstMessage = titles ? await shownText(data.firstMessage) : ''
  // MongoDB rejects a field in both $setOnInsert and $set (code 40): default only an empty title.
  const setOnInsert: Record<string, unknown> = {
    sessionId: data.sessionId,
    userId: data.userId,
    // Memory-backend stamp (SPI decision 4 / A3): insert-only, so no upsert re-routes a session.
    memoryProvider: resolveForNewSession({ teamId: data.teamId ?? null }).providerId,
    firstMessage: firstMessage.slice(0, 500),
    messageCount: 0,
    createdAt: now,
    watcherIds: initialWatcherIds(data.userId, data),
    ...initialReadGrants(data.source, data.parentGrants),
    ...(data.agentRuntime ? { agentRuntime: data.agentRuntime } : {}),
    ...(data.runtimeId ? { runtimeId: data.runtimeId, runtimeLabel: data.runtimeLabel } : {}),
    ...(data.parentSessionId ? { parentSessionId: data.parentSessionId } : {}),
    ...(data.webhookId ? { webhookId: data.webhookId } : {}),
    ...(data.delegation ? { delegation: data.delegation } : {}),
    ...(data.originChannelIds?.length ? { originChannelIds: data.originChannelIds } : {}),
    ...(data.kind ? { kind: data.kind } : {}),
    ...(data.bot
      ? {
          avatar: data.bot.avatar,
          ...(data.bot.background ? { avatarBackground: data.bot.background } : {}),
          ...(data.bot.public ? { public: true } : {}),
          titleManuallySet: true,
          timelineEvents: [data.bot.change],
        }
      : {}),
    ...(data.instructions ? { instructions: data.instructions } : {}),
    ...(data.botOnboarding ? { botOnboarding: data.botOnboarding } : {}),
    ...(data.workspace ? { workspace: data.workspace } : {}),
    ...(data.initialCredentialAccess ? { credentialAccess: data.initialCredentialAccess } : {}),
    metadata: {
      locale: data.locale,
      provider: data.provider,
      ...(data.source ? { source: data.source } : {}),
      ...(data.trigger ? { trigger: data.trigger } : {}),
      ...(data.client ? { client: data.client } : {}),
    },
  }

  if (!title) setOnInsert.title = titles ? fallbackTitle(firstMessage) : ''
  const set = {
    lastActiveAt: now,
    ...(data.teamId ? { teamId: data.teamId } : {}),
    ...(title ? { title } : {}),
    ...(data.credentialAccess ? { credentialAccess: data.credentialAccess } : {}),
  }
  const { matchedCount, upsertedCount } = await agentConversations().updateOne(
    withTeamScope({ sessionId: data.sessionId, userId: data.userId }, data.teamId),
    data.delegation
      ? { $setOnInsert: { ...setOnInsert, ...set } }
      : { $setOnInsert: setOnInsert, $set: set },
    // Only a group chat is stored without a runtime; anything else updates an existing one.
    { upsert: Boolean(data.agentRuntime) || data.kind === 'channel' },
  )

  if (matchedCount === 0 && upsertedCount === 0)
    throw new AppError(409, 'runtime_required', 'Choose an agent before starting a conversation.')

  if (upsertedCount > 0 && data.webhookId) queueWebhookEvents(data.sessionId, 'session.started')

  return { isNew: upsertedCount > 0 }
}

// Per-turn memory resolution read (Phase 2 chat-path swap): the stamp is a
// property of the conversation itself, independent of the viewing user, so
// this deliberately reads by sessionId alone (shared-conversation turns must
// resolve the owner's stamp, not re-derive one). Undefined = unstamped legacy
// doc OR the doc has not landed yet (brand-new conversation racing its own
// accepted-turn upsert) — both resolve to the global default downstream.
export async function getConversationMemoryProvider(
  sessionId: string,
): Promise<string | undefined> {
  const doc = await agentConversations().findOne(
    { sessionId },
    { projection: { _id: 0, memoryProvider: 1 } },
  )

  return doc?.memoryProvider
}

// Lazy write-once stamp for pre-stamp legacy conversations: the filter is the
// once-guard — a doc that already carries ANY stamp never matches, so a racing
// upsert/stamp pair can never re-route a session (SPI decision 4). Missing doc
// (accepted-turn upsert not landed yet) matches nothing; that upsert's
// $setOnInsert stamps the same resolved default itself.
export async function stampConversationMemoryProvider(
  sessionId: string,
  providerId: string,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, memoryProvider: { $exists: false } },
    { $set: { memoryProvider: providerId } },
  )
}

export async function getConversation(
  sessionId: string,
  userId: string,
  teamId?: string,
): Promise<AgentConversation | null> {
  const scope = withTeamScope({ sessionId, userId }, teamId)

  return withLinks(await agentConversations().findOne(scope))
}

export async function getConversationBySessionId(
  sessionId: string,
): Promise<AgentConversation | null> {
  return withLinks(await agentConversations().findOne({ sessionId }))
}

export async function setConversationPreviewContext(
  sessionId: string,
  teamId: string,
  context: ConversationPreviewContext,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId },
    { $set: { claudeCodePreviewContext: context } },
  )
}

export async function updateConversationCredentialAccess(
  sessionId: string,
  userId: string,
  teamId: string | undefined,
  credentialAccess: AgentCredentialAccess,
): Promise<AgentConversation | null> {
  const result = await agentConversations().findOneAndUpdate(
    withTeamScope({ sessionId, userId }, teamId),
    {
      $set: {
        credentialAccess,
        lastActiveAt: new Date(),
        ...(teamId ? { teamId } : {}),
      },
    },
    { returnDocument: 'after' },
  )

  if (result) {
    recordAgentEvent({
      conversationId: sessionId,
      event: 'credentials.updated',
      userId,
      data: { ...credentialAccess },
    })
  }

  return result
}

export async function getConversationMessages(
  sessionId: string,
  userId: string,
  options?: { tail?: number; beforeIndex?: number },
): Promise<AgentMessage[]> {
  const filter: Record<string, unknown> = { sessionId, userId }

  if (options?.beforeIndex !== undefined) {
    filter.index = { $lt: options.beforeIndex }
  }
  if (options?.tail !== undefined) {
    // Last N of the (filtered) range: sort desc, limit, then restore order.
    const docs = await agentMessages()
      .find(filter)
      .sort({ index: -1 })
      .limit(options.tail)
      .toArray()

    return docs.reverse()
  }

  return await agentMessages().find(filter).sort({ index: 1 }).toArray()
}

/** Set or clear (rating null) the viewer's feedback on a message. Message docs
 *  are keyed by the conversation owner's userId, not the voter's. */
export async function setMessageFeedback(args: {
  sessionId: string
  ownerUserId: string
  messageId: string
  rating: 'up' | 'down' | null
  comment?: string
  voterUserId: string
}): Promise<boolean> {
  const filter = {
    sessionId: args.sessionId,
    userId: args.ownerUserId,
    messageId: args.messageId,
  }
  // Field-level $set so the vote click and the later comment submit compose:
  // a rating-only write must not wipe a comment that already landed.
  const result = await agentMessages().updateOne(
    filter,
    args.rating === null
      ? { $unset: { feedback: '' } }
      : {
          $set: {
            'feedback.rating': args.rating,
            'feedback.userId': args.voterUserId,
            'feedback.updatedAt': new Date(),
            ...(args.comment ? { 'feedback.comment': await shownText(args.comment) } : {}),
          },
        },
  )

  return result.matchedCount > 0
}

/**
 * Conversation readable by the viewer in a verified team: shared with them, or
 * opened by link on a computer they may use. Only their own without a team.
 */
export async function getReadableConversation(
  sessionId: string,
  viewerUserId: string,
  teamId?: string,
): Promise<AgentConversation | null> {
  const scope = readableConversationScope({ sessionId }, viewerUserId, teamId)
  const shared = await agentConversations().findOne(scope)

  if (shared || !scope.teamId) return withLinks(shared)
  const other = await agentConversations().findOne({ sessionId, teamId: scope.teamId })

  return other && (await canReplyIn(other, viewerUserId)) ? withLinks(other) : null
}

/** The session's newest assistant message, read alone: a long transcript runs to hundreds of MB. */
export async function getLatestAssistantMessage(
  sessionId: string,
  userId: string,
): Promise<AgentMessage | null> {
  return await agentMessages().findOne(
    { sessionId, userId, role: 'assistant' },
    { sort: { index: -1 } },
  )
}

export async function getConversationWithMessages(
  sessionId: string,
  viewerUserId: string,
  teamId?: string,
  options?: { tail?: number },
): Promise<{ conversation: AgentConversation; messages: AgentMessage[] } | null> {
  const conversation = await getReadableConversation(sessionId, viewerUserId, teamId)

  if (!conversation) return null
  // `tail: 0` asks for none; Mongo would read `limit(0)` as no limit.
  const messages =
    options?.tail === 0
      ? []
      : await getConversationMessages(sessionId, conversation.userId, { tail: options?.tail })

  return { conversation, messages }
}
