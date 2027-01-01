import { savedPick, updateConversationSettings } from './settings-history'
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
 * Which of these conversations nothing will prompt on this replica's session
 * again, and why: archived ones (#5002), and with `idleBefore`, ones idle since
 * then (#7645). One read, so a sweep over every session a replica holds costs
 * one query and not one per conversation.
 */
export async function releasableConversations(
  sessionIds: string[],
  teamId: string,
  idleBefore?: Date,
): Promise<Map<string, 'archived' | 'idle'>> {
  if (sessionIds.length === 0) return new Map()
  const docs = await agentConversations()
    .find(
      {
        sessionId: { $in: sessionIds },
        teamId,
        $or: [
          { archivedAt: { $exists: true } },
          ...(idleBefore ? [{ lastActiveAt: { $lt: idleBefore } }] : []),
        ],
      },
      { projection: { sessionId: 1, archivedAt: 1 } },
    )
    .toArray()

  return new Map(docs.map((doc) => [doc.sessionId, doc.archivedAt ? 'archived' : 'idle']))
}

/** Whether the conversation is archived: its runtime session is not resumed (#5002). */
export async function isConversationArchived(sessionId: string, teamId: string): Promise<boolean> {
  return (await releasableConversations([sessionId], teamId)).get(sessionId) === 'archived'
}

export async function setConversationPreviewAttachment(
  sessionId: string,
  teamId: string,
  attachment: ConversationPreviewAttachment,
): Promise<void> {
  // The settings the agent confirmed for a new session, its defaults included.
  await updateConversationSettings(
    { sessionId, teamId },
    { $set: { claudeCodePreview: attachment }, $unset: { forgottenFailure: '' } },
    { actorId: 'system', via: 'session_start' },
  )
}

/**
 * Forgets a session its agent lost, so the next prompt opens a new one, as a brand-new
 * conversation does, starting from the settings the lost one ran with. An empty pick leaves the
 * stored one alone. Only that session: one opened since is kept. What failed is kept until the
 * next session opens: the runtime's record of it goes with the session.
 */
export async function forgetConversationPreviewSession(
  sessionId: string,
  teamId: string,
  openabSessionId: string,
  initialSessionConfig?: RuntimeDefaults,
  failure?: string,
): Promise<void> {
  const pick = initialSessionConfig && Object.keys(initialSessionConfig).length > 0
  const doc = pick ? await agentConversations().findOne({ sessionId, teamId }) : null
  const { model, effort } = doc ? savedPick(doc) : {}
  const picked = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }

  await updateConversationSettings(
    { sessionId, teamId, 'claudeCodePreview.openabSessionId': openabSessionId },
    {
      $unset: { claudeCodePreview: '' },
      $set: {
        ...(pick ? { initialSessionConfig: { ...initialSessionConfig, ...picked } } : {}),
        ...(failure ? { forgottenFailure: failure } : {}),
      },
    },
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

/** A person's Stop, kept for a prompt the runtime has not had: it never hears of the Stop. */
export async function markConversationStopped(userId: string, sessionId: string): Promise<void> {
  await agentConversations().updateOne({ userId, sessionId }, { $set: { stoppedAt: new Date() } })
}

export async function conversationStoppedSince(sessionId: string, since: Date): Promise<boolean> {
  return Boolean(
    await agentConversations().findOne(
      { sessionId, stoppedAt: { $gte: since } },
      { projection: { _id: 1 } },
    ),
  )
}

export async function markConversationRetracted(sessionId: string, teamId: string): Promise<void> {
  await agentConversations().updateOne(
    { sessionId, teamId },
    { $set: { claudeCodePreviewRetractedAt: new Date() } },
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

/**
 * Whether computer access was lost for this turn. A cancel sent while the turn was still being
 * prepared found nothing at the runtime to stop.
 */
export async function isTurnRevoked(sessionId: string, turnKey?: string): Promise<boolean> {
  if (!turnKey) return false
  const revoked = await agentConversations().findOne(
    { sessionId, 'claudeCodePreviewContext.revokedTurnKey': turnKey },
    { projection: { _id: 1 } },
  )

  return revoked !== null
}
