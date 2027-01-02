import { savedPick, updateConversationSettings } from '@/lib/agent/db/settings-history'
import { agentConversations } from '@/lib/agent/db/shared'

import { settledCodexStopReason } from './codex-turn-settle'
import { parseSessionConfigOptions, storedPick } from './session-config-options'

import type { OpenAbAcpClient } from './openab-acp-client'
import type { RuntimeDefaults } from './openab-acp-session'
import type { SessionConfigOption } from './session-config-options'
import type { TeamSession } from './team-openab-runtime'
import type { SettingsChangeBy } from '@/lib/agent/db/settings-history'
import type { AgentConversation, ConversationPreviewAttachment } from '@/lib/agent/db/shared'
import type { Filter } from 'mongodb'

/** A session attachment with the model picks its conversation queued for itself; its next prompt confirms them. */
export type QueuedAttachment = ConversationPreviewAttachment & {
  pendingSessionConfig?: RuntimeDefaults
}

/**
 * A session's settings as the chip reads them. Scoped to the session id, so a newer
 * session's are never overwritten, and written only when they changed: a session
 * reports them with every turn (#3789). Returns the effort level it queued, if the
 * change brought one back.
 */
export async function storeSessionConfig(
  conversationId: string,
  teamId: string | undefined,
  openabSessionId: string,
  options: SessionConfigOption[],
  by: SettingsChangeBy,
): Promise<string | undefined> {
  const filter = {
    sessionId: conversationId,
    teamId,
    'claudeCodePreview.openabSessionId': openabSessionId,
  }
  const effort =
    by.via === 'runtime_reported' ? undefined : await effortToBringBack(filter, options)

  await updateConversationSettings(
    { ...filter, 'claudeCodePreview.sessionConfig': { $ne: options } },
    {
      $set: {
        'claudeCodePreview.sessionConfig': options,
        ...(effort ? { 'claudeCodePreview.pendingSessionConfig.effort': effort } : {}),
      },
    },
    by,
  )

  return effort
}

/**
 * Going back to the model a fallback left also brings back the effort level the fallback
 * took away. It is queued like any pick, so the session takes it before its next prompt.
 */
async function effortToBringBack(
  filter: Filter<AgentConversation>,
  options: SessionConfigOption[],
): Promise<string | undefined> {
  const conversation = await agentConversations().findOne(filter)

  if (!conversation) return undefined
  const saved = savedPick(conversation)
  const next = storedPick({ sessionConfig: options })
  const returned =
    next.model === saved.model &&
    storedPick(conversation.claudeCodePreview).model !== saved.model &&
    next.effort !== saved.effort
  const offered = options
    .find((option) => option.kind === 'effort')
    ?.options.some((choice) => choice.value === saved.effort)

  return returned && offered ? saved.effort : undefined
}

/** A model change reported while the user's own `/model` runs is their pick. */
export function startedTurn(
  cancelled: boolean,
  text: string,
  userId: string,
): NonNullable<TeamSession['activeTurn']> {
  return { cancelled, ...(/^\/model\s+\S/u.test(text) ? { modelPickedBy: userId } : {}) }
}

/**
 * Who a session's report of its own settings comes from: the agent's own doing, unless a
 * person's `/model` is what is running.
 */
export function reportedBy(turn?: TeamSession['activeTurn']): SettingsChangeBy {
  return turn?.modelPickedBy
    ? { actorId: turn.modelPickedBy, via: 'picker' }
    : { actorId: 'system', via: 'runtime_reported' }
}

/**
 * Store what the session runs now. The runtime changes settings on its own
 * (Claude Code turns fast mode off when the account has no extra usage), and a
 * chat started on the agent's defaults has picked none, so a chip built only
 * from picks shows wrong values or none. A busy or gone session keeps the
 * settings stored last.
 */
export async function recordSessionConfig(
  client: Pick<OpenAbAcpClient, 'getSessionConfigOptions'>,
  conversationId: string,
  teamId: string | undefined,
  openabSessionId: string,
  by = reportedBy(),
) {
  try {
    const result = await client.getSessionConfigOptions(openabSessionId)
    const options = parseSessionConfigOptions(result.configOptions)

    if (options.length)
      await storeSessionConfig(conversationId, teamId, openabSessionId, options, by)
  } catch {
    // The reply already succeeded; the chip keeps its last stored settings.
  }
}

/** A finished reply's stop reason, once the settings it ran on are stored for the chip. */
export async function settledTurn(
  client: Pick<OpenAbAcpClient, 'getSessionConfigOptions'>,
  session: TeamSession,
  result: Record<string, unknown>,
  lastTextChunk: string,
): Promise<string> {
  await recordSessionConfig(
    client,
    session.conversationId,
    session.teamId,
    session.openabSessionId,
    reportedBy(session.activeTurn),
  )

  return settledCodexStopReason(session, result, lastTextChunk)
}

/** Drops one of a conversation's queued picks for itself once the session confirmed, refused or replaced it. */
export async function clearPendingSessionConfig(
  conversationId: string,
  teamId: string | undefined,
  attachment: QueuedAttachment,
  configId: keyof RuntimeDefaults,
  by: SettingsChangeBy,
): Promise<QueuedAttachment> {
  if (attachment.pendingSessionConfig?.[configId] === undefined) return attachment
  const pendingSessionConfig = { ...attachment.pendingSessionConfig }

  delete pendingSessionConfig[configId]
  // Replace only the object consumed here; a newer pick stays queued for another turn.
  await updateConversationSettings(
    {
      sessionId: conversationId,
      teamId,
      'claudeCodePreview.openabSessionId': attachment.openabSessionId,
      'claudeCodePreview.pendingSessionConfig': attachment.pendingSessionConfig,
    },
    { $set: { 'claudeCodePreview.pendingSessionConfig': pendingSessionConfig } },
    by,
  )

  return { ...attachment, pendingSessionConfig }
}

/** A manual pick supersedes the conversation's own queued pick for the same setting. */
export async function clearReplacedPick(
  conversationId: string,
  teamId: string | undefined,
  attachment: QueuedAttachment,
  options: SessionConfigOption[],
  configId: string,
  by: SettingsChangeBy,
): Promise<QueuedAttachment> {
  const kind = options.find((entry) => entry.id === configId || entry.kind === configId)?.kind

  return kind
    ? await clearPendingSessionConfig(conversationId, teamId, attachment, kind, by)
    : attachment
}
