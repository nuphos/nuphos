import { noteResetSuggestion } from '@/lib/claude-code-preview/runtime-reset-suggestion'
import { isAgentCredential } from '@/lib/identity/cli-token-access'
import { capture, identify } from '@/lib/posthog'
import { requestClient, requestOrigin } from '@/lib/request-origin'

import type { AgentConversation } from '@/lib/agent/db/shared'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

/** What a person did: sent a chat turn, posted in a channel, or answered an Inbox card. */
type Surface = 'chat' | 'channel' | 'decision'

// Each person is identified once per process, so their email and name are not sent with every action.
const identifiedUsers = new Set<string>()

/** Attaches email and name to the person's PostHog profile. */
function identifyOnce(c: Context<{ Variables: AuthVariables }>): void {
  const userId = c.get('userId')

  if (identifiedUsers.has(userId)) return
  identifiedUsers.add(userId)
  identify(userId, { email: c.get('userEmail'), name: c.get('userName') })
}

/**
 * Counts one genuine human action, once the server has accepted it, the same way for every
 * client. Agent tokens (a run's and a Bot's included) act for an agent, so they are not counted.
 * Only the surface, the app, the team and the country are sent: no text, title or id of the
 * conversation.
 */
export function captureHumanInteraction(
  c: Context<{ Variables: AuthVariables }>,
  surface: Surface,
  teamId: string,
  channelKind?: 'group' | 'bot_chat',
): void {
  if (isAgentCredential(c.get('cliToken'))) return
  identifyOnce(c)
  // PostHog places no server event by itself; this is the property its own GeoIP sets on app events.
  const country = requestOrigin(c)?.country

  capture('user_interaction', {
    distinctId: c.get('userId'),
    properties: {
      surface,
      platform: requestClient((name) => c.req.header(name)),
      team_id: teamId,
      ...(country ? { $geoip_country_code: country } : {}),
      ...(channelKind ? { channel_kind: channelKind } : {}),
    },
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
