import { noteResetSuggestion } from '@/lib/claude-code-preview/runtime-reset-suggestion'
import { getTeamsByIds } from '@/lib/identity'
import { isAgentCredential } from '@/lib/identity/cli-token-access'
import { capture, isPostHogConfigured } from '@/lib/posthog'
import { requestClient } from '@/lib/request-origin'

import type { AgentConversation } from '@/lib/agent/db/shared'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

/** What a person did: sent a chat turn, posted in a channel, or answered an Inbox card. */
type Surface = 'chat' | 'channel' | 'decision'

/**
 * Counts one genuine human action, once the server has accepted it, the same way for every
 * client. Agent tokens (a run's and a Bot's included) act for an agent, so they are not counted.
 * Only the surface, the app and the team (id and name) are sent, nothing from the conversation.
 */
export function captureHumanInteraction(
  c: Context<{ Variables: AuthVariables }>,
  surface: Surface,
  teamId: string,
  channelKind?: 'group' | 'bot_chat',
): void {
  if (isAgentCredential(c.get('cliToken'))) return
  const distinctId = c.get('userId')
  const properties = {
    surface,
    platform: requestClient((name) => c.req.header(name)),
    team_id: teamId,
    ...(channelKind ? { channel_kind: channelKind } : {}),
  }

  // Read per action so a renamed team is sent under its new name; a failed read still counts.
  void (isPostHogConfigured() ? getTeamsByIds([teamId]) : Promise.resolve([]))
    .catch(() => [])
    .then(([team]) => {
      capture('user_interaction', {
        distinctId,
        properties: { ...properties, ...(team ? { team_name: team.name } : {}) },
      })
    })
}

/** A new chat message; a resume or a continuation carries on a turn that was already counted. */
export function captureHumanChatTurn(
  c: Context<{ Variables: AuthVariables }>,
  body: { resume?: boolean; resumeReason?: string; continueAfterInterruption?: boolean },
  teamId: string | undefined,
  conversation: AgentConversation | null,
): void {
  if (!teamId || body.resume || body.resumeReason || body.continueAfterInterruption) return
  captureHumanInteraction(c, 'chat', teamId)
  if (!isAgentCredential(c.get('cliToken'))) noteResetSuggestion(conversation, c.get('userId'))
}
