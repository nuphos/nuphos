import { keepFirstSessionPick } from '@/lib/agent/db/conversations-runtime'
import { replacementPick } from '@/lib/agent/db/restart-on-saved-pick'
import { updateConversationSettings } from '@/lib/agent/db/settings-history'
import { liveAttachment } from '@/lib/agent/db/shared'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { controlSessionConfig, runtimeCatalog } from './session-config'
import { catalogState } from './session-config-catalog'
import { storedPick, unofferedChoiceMessage } from './session-config-options'
import { clearPendingSessionConfig, storeSessionConfig } from './session-config-record'
import { turnDefaults } from './session-context'

import type { OpenAbAcpClient } from './openab-acp-client'
import type { RuntimeDefaults } from './openab-acp-session'
import type { RuntimeSettings } from './runtime-defaults-meta'
import type { SessionConfigState } from './session-config-options'
import type { QueuedAttachment } from './session-config-record'
import type { TeamSession } from './team-openab-runtime'
import type { AgentConversation } from '@/lib/agent/db'
import type { SettingsChangeBy } from '@/lib/agent/db/settings-history'

/** Validate a conversation's picks for itself without writing its busy session. */
export async function ownSessionConfigUpdate(
  conversation: AgentConversation,
  pick: RuntimeDefaults,
  viewerUserId?: string,
): Promise<{
  initialSessionConfig?: RuntimeDefaults
  pendingSessionConfig?: RuntimeDefaults
}> {
  if (!pick.model && !pick.effort && !pick.fast) return {}
  const attachment = liveAttachment(conversation)
  const stored = attachment ? storedPick(attachment) : (conversation.initialSessionConfig ?? {})
  const { status, options, kept } = await catalogState(
    { ...stored, ...pick },
    runtimeCatalog(conversation, viewerUserId),
    !attachment && Boolean(conversation.runtimeMigration),
  )

  if (status === 'offline')
    throw new AppError(409, 'runtime_unavailable', 'The conversation’s agent is unavailable.')

  for (const configId of ['model', 'effort', 'fast'] as const) {
    const value = pick[configId]

    if (value === undefined) continue
    const option = options.find((entry) => entry.id === configId)

    if (option?.currentValue === value) continue
    const choices = option?.options ?? []

    throw new Error(unofferedChoiceMessage("this conversation's agent", configId, value, choices))
  }

  return attachment ? { pendingSessionConfig: pick } : { initialSessionConfig: kept }
}

/**
 * A conversation picks its own model, effort or fast mode. The reply in progress keeps
 * its settings: a running session takes the pick before its next prompt, and an unstarted
 * one starts with it.
 */
export async function queueOwnSessionConfig(
  conversation: AgentConversation,
  pick: RuntimeDefaults,
  by: SettingsChangeBy,
): Promise<RuntimeDefaults> {
  const viewerUserId = by.actorId
  const { initialSessionConfig, pendingSessionConfig } = await ownSessionConfigUpdate(
    conversation,
    pick,
    viewerUserId,
  )
  const pending = Object.entries(pendingSessionConfig ?? {}).map(([key, value]) => [
    `claudeCodePreview.pendingSessionConfig.${key}`,
    value,
  ])

  // Either way the chip shows the pick at once, so it is recorded now.
  if (initialSessionConfig)
    await keepFirstSessionPick(
      conversation.sessionId,
      conversation.teamId,
      initialSessionConfig,
      by,
    )
  else
    await updateConversationSettings(
      { sessionId: conversation.sessionId, teamId: conversation.teamId },
      { $set: Object.fromEntries(pending) },
      by,
    )

  return (
    initialSessionConfig ?? { ...storedPick(liveAttachment(conversation) ?? undefined), ...pick }
  )
}

/** The turn's model settings, once the picks the conversation queued for it are confirmed. */
export async function pendingTurnSettings(
  client: Pick<OpenAbAcpClient, 'getSessionConfigOptions' | 'setSessionConfigOption'>,
  session: TeamSession,
  attachment: QueuedAttachment | null,
): Promise<RuntimeSettings> {
  const confirmed = attachment?.pendingSessionConfig
    ? await applyPendingSessionConfig(client, session.conversationId, session.teamId, attachment, {
        actorId: session.conversationOwnerUserId ?? session.userId,
        agentSessionId: session.conversationId,
        via: 'update_thread',
      })
    : attachment

  return {
    defaults: turnDefaults(session, confirmed),
    replacementDefaults: await replacementPick(session.conversationId, session.teamId).catch(
      () => undefined,
    ),
  }
}

/** Answers meaning a queued pick cannot apply as it stands (session-config.ts). */
const DROPPED_PICK_CODES = new Set(['invalid_runtime_config', 'runtime_config_rejected'])

/** Confirm queued settings before a prompt: model first, then that model's effort. */
export async function applyPendingSessionConfig(
  client: Pick<OpenAbAcpClient, 'getSessionConfigOptions' | 'setSessionConfigOption'>,
  conversationId: string,
  teamId: string | undefined,
  attachment: QueuedAttachment,
  by: SettingsChangeBy,
): Promise<QueuedAttachment> {
  let current = attachment

  for (const configId of ['model', 'effort', 'fast'] as const) {
    const value = current.pendingSessionConfig?.[configId]

    if (value === undefined) continue
    let options: SessionConfigState['options']

    try {
      ;({ options } = await controlSessionConfig(client, current.openabSessionId, {
        configId,
        value,
      }))
    } catch (error) {
      if (!(error instanceof AppError) || !DROPPED_PICK_CODES.has(error.code)) throw error
      // The agent no longer offers this pick, or turned it down. Drop it so later prompts
      // run on the last confirmed settings instead of failing every turn. Logged, not retried.
      logError('agent.session.pending_config_rejected', error, {
        session_id: conversationId,
        config_id: configId,
      })
      current = await clearPendingSessionConfig(conversationId, teamId, current, configId, by)
      continue
    }

    await storeSessionConfig(conversationId, teamId, current.openabSessionId, options, by)
    current = await clearPendingSessionConfig(conversationId, teamId, current, configId, by)
    current = { ...current, sessionConfig: options }
  }

  return current
}
