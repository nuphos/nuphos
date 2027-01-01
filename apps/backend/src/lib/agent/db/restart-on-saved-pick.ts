import { storedPick } from '@/lib/claude-code-preview/session-config-options'

import { savedPick, updateConversationSettings } from './settings-history'
import { agentConversations } from './shared'

import type { RuntimeDefaults } from '@/lib/claude-code-preview/openab-acp-session'

/**
 * The agent session behind an attachment is gone while the attachment stays. Its replacement
 * starts on the saved pick, not on what the lost one fell back to. Returns what it starts on.
 */
export async function restartOnSavedPick(
  sessionId: string,
  teamId: string,
): Promise<RuntimeDefaults | undefined> {
  const doc = await agentConversations().findOne({ sessionId, teamId })
  const attachment = doc?.claudeCodePreview

  if (!attachment) return undefined
  const held = storedPick(attachment)
  const pick = savedPick(doc)

  if (pick.model === held.model && pick.effort === held.effort) return held
  await updateConversationSettings(
    { sessionId, teamId, 'claudeCodePreview.openabSessionId': attachment.openabSessionId },
    {
      $set: { 'claudeCodePreview.runtimeDefaults': pick },
      $unset: { 'claudeCodePreview.sessionConfig': '' },
    },
    { actorId: 'system', via: 'session_lost' },
  )

  return pick
}

/** The saved pick, sent with every resume for a session that replaces a lost one. */
export async function replacementPick(
  sessionId: string,
  teamId: string,
): Promise<RuntimeDefaults | undefined> {
  const doc = await agentConversations().findOne({ sessionId, teamId })

  return doc?.claudeCodePreview ? savedPick(doc) : undefined
}
