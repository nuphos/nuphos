import { logError } from '@/lib/observability'

import { updateConversationSettings } from './settings-history'
import { agentConversations, liveAttachment } from './shared'

import type { SettingsChangeBy } from './settings-history'
import type { AgentConversation, BackgroundWorkLoss, ConversationPreviewAttachment } from './shared'
import type { RuntimeDefaults } from '@/lib/claude-code-preview/openab-acp-session'

/**
 * Write-once runtime stamp for legacy conversations and accepted-turn races.
 * The filter is the immutability guard: concurrent callers may agree on the
 * first value, but no later Team setting change can overwrite it.
 */
export async function stampConversationAgentRuntime(
  sessionId: string,
  runtime: NonNullable<AgentConversation['agentRuntime']>,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, agentRuntime: { $exists: false } },
    { $set: { agentRuntime: runtime } },
  )
}

// Hidden Full Access calls have no SSE card. Keep the last successful post across
// replicas and preview context cleanup until the notifier reads the conversation.
export async function recordChannelPostTurn({
  sessionId,
  teamId,
  turnKey,
}: {
  sessionId: string
  teamId: string
  turnKey?: string
}): Promise<void> {
  if (!turnKey) return
  try {
    await agentConversations().updateOne(
      { sessionId, teamId, 'claudeCodePreviewContext.activeTurnKey': turnKey },
      { $set: { lastChannelPostTurnKey: turnKey } },
    )
  } catch (error) {
    // The message already went out. Do not prompt a retry.
    logError('agent.channel_post_turn_failed', error)
  }
}

export async function clearConversationPreviewTurn(
  sessionId: string,
  teamId: string,
  turnKey: string,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId, 'claudeCodePreviewContext.activeTurnKey': turnKey },
    {
      $unset: {
        'claudeCodePreviewContext.activeTurnKey': '',
        'claudeCodePreviewContext.activeTurnOrigin': '',
      },
    },
  )
}

/**
 * Revoke the stored Desktop-tool capability on its own, so a failed context
 * write cannot leave an earlier Desktop turn's `true` readable by a client
 * that runs no local tools.
 */
export async function clearConversationPreviewLocalTools(
  sessionId: string,
  teamId: string,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId },
    { $unset: { 'claudeCodePreviewContext.localTools': '' } },
  )
}

/**
 * Record what became of this conversation's background work. Any replica's
 * next prompt reads it, so the notice outlives both the in-memory session
 * object and the backend pod that observed the loss. A mere loss of contact
 * never overwrites a confirmed one: the weaker wording must not displace the
 * stronger claim already on the record.
 */
export async function markConversationWorkLost(
  sessionId: string,
  teamId: string,
  reason: BackgroundWorkLoss,
): Promise<void> {
  const confirmed = { 'claudeCodePreviewWorkLost.reason': { $ne: 'session_lost' } }

  await agentConversations().updateOne(
    { sessionId, teamId, ...(reason === 'session_lost' ? {} : confirmed) },
    { $set: { claudeCodePreviewWorkLost: { at: new Date(), reason } } },
  )
}

/** Reads and clears the mark atomically; the reason when this turn owns it. */
export async function consumeConversationWorkLost(
  sessionId: string,
  teamId: string,
): Promise<BackgroundWorkLoss | null> {
  const previous = await agentConversations().findOneAndUpdate(
    { sessionId, teamId, claudeCodePreviewWorkLost: { $exists: true } },
    { $unset: { claudeCodePreviewWorkLost: '' } },
    { projection: { claudeCodePreviewWorkLost: 1 } },
  )

  return previous?.claudeCodePreviewWorkLost?.reason ?? null
}

/**
 * The runtime answered this turn, so its next-prompt guess may follow. The
 * empty string marks the slot open; the next turn's context write replaces
 * the context, so a guess that arrives after that has nowhere to land.
 */
export async function openConversationPromptSuggestion(
  sessionId: string,
  teamId: string,
  turnKey: string,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId, 'claudeCodePreviewContext.activeTurnKey': turnKey },
    { $set: { 'claudeCodePreviewContext.promptSuggestion': '' } },
  )
}

/** Offer the runtime's next-prompt guess to the composer, if its turn asked for one. */
export async function setConversationPromptSuggestion(
  sessionId: string,
  teamId: string,
  suggestion: string,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId, 'claudeCodePreviewContext.promptSuggestion': '' },
    { $set: { 'claudeCodePreviewContext.promptSuggestion': suggestion } },
  )
}

/**
 * Records the agent a conversation was first placed on. A group chat runs on
 * none (its Bots run on their own), so whatever resolved a runtime for it
 * records nothing.
 */
export async function stampConversationRuntimeInstance(
  sessionId: string,
  runtimeId: string,
  runtimeLabel?: string,
): Promise<void> {
  await updateConversationSettings(
    { sessionId, kind: { $ne: 'channel' }, runtimeId: { $exists: false } },
    { $set: { runtimeId, ...(runtimeLabel ? { runtimeLabel } : {}) } },
    { actorId: 'system', via: 'placement' },
  )
}

export async function getConversationPreviewAttachment(
  sessionId: string,
  teamId: string,
): Promise<ConversationPreviewAttachment | null> {
  const doc = await agentConversations().findOne(
    { sessionId, teamId },
    { projection: { claudeCodePreview: 1 } },
  )

  return liveAttachment(doc)
}

/**
 * Which of these conversations are archived: their sessions are released instead
 * of resumed (#5002). One read, so a sweep over every session a replica holds
 * costs one query and not one per conversation.
 */
export async function archivedConversations(
  sessionIds: string[],
  teamId: string,
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set()
  const docs = await agentConversations()
    .find(
      { sessionId: { $in: sessionIds }, teamId, archivedAt: { $exists: true } },
      { projection: { sessionId: 1 } },
    )
    .toArray()

  return new Set(docs.map((doc) => doc.sessionId))
}

/** Whether the conversation is archived: its runtime session is not resumed (#5002). */
export async function isConversationArchived(sessionId: string, teamId: string): Promise<boolean> {
  return (await archivedConversations([sessionId], teamId)).has(sessionId)
}

export async function setConversationPreviewAttachment(
  sessionId: string,
  teamId: string,
  attachment: ConversationPreviewAttachment,
): Promise<void> {
  // The settings the agent confirmed for a new session, its defaults included.
  await updateConversationSettings(
    { sessionId, teamId },
    { $set: { claudeCodePreview: attachment } },
    { actorId: 'system', via: 'session_start' },
  )
}

/**
 * Forgets a session its agent lost, so the next prompt opens a new one, as a brand-new
 * conversation does, starting from the settings the lost one ran with. An empty pick leaves the
 * stored one alone. Only that session: one opened since is kept.
 */
export async function forgetConversationPreviewSession(
  sessionId: string,
  teamId: string,
  openabSessionId: string,
  initialSessionConfig?: RuntimeDefaults,
): Promise<void> {
  const pick = initialSessionConfig && Object.keys(initialSessionConfig).length > 0

  await updateConversationSettings(
    { sessionId, teamId, 'claudeCodePreview.openabSessionId': openabSessionId },
    { $unset: { claudeCodePreview: '' }, ...(pick ? { $set: { initialSessionConfig } } : {}) },
    { actorId: 'system', via: 'session_lost' },
  )
}

/** Settings picked before the conversation's first session exists; that session starts on them. */
export async function keepFirstSessionPick(
  sessionId: string,
  teamId: string | undefined,
  pick: RuntimeDefaults,
  by: SettingsChangeBy,
): Promise<void> {
  await updateConversationSettings(
    { sessionId, teamId, claudeCodePreview: { $exists: false } },
    { $set: { initialSessionConfig: pick } },
    by,
  )
}

/** Reads and clears a retraction's mark atomically: whether the runtime holds a taken-back prompt. */
export async function consumeConversationRetracted(
  sessionId: string,
  teamId: string,
): Promise<boolean> {
  const previous = await agentConversations().findOneAndUpdate(
    { sessionId, teamId, claudeCodePreviewRetractedAt: { $exists: true } },
    { $unset: { claudeCodePreviewRetractedAt: '' } },
    { projection: { _id: 1 } },
  )

  return Boolean(previous)
}

/** Records the standing instructions this conversation's agent was given. */
export async function setConversationInstructionsDigest(
  sessionId: string,
  teamId: string,
  digest: string,
): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId },
    { $set: { instructionsDigest: digest } },
  )
}
