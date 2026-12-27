import { isChannel } from '@/lib/agent/db/channels'
import { logEvent } from '@/lib/observability'

import type { AgentConversation } from '@/lib/agent/db'
import type { PreviewToolContext } from '../preview-tool-context'

/**
 * The channel a tool call names, if `memberId` is in it. The refusal reads the same whatever
 * failed, so the log says which it was (#8156). Ids only, never message content.
 */
export function joinedChannel(
  ctx: PreviewToolContext,
  channel: AgentConversation | null | undefined,
  channelId: string,
  memberId: string,
): AgentConversation {
  let reason: 'unknown_channel' | 'team_mismatch' | 'non_member'

  if (!channel || !isChannel(channel)) reason = 'unknown_channel'
  else if (channel.teamId !== ctx.teamId) reason = 'team_mismatch'
  else if (!channel.agentSessionIds?.includes(memberId)) reason = 'non_member'
  else return channel

  logEvent('warn', 'agent.channel.refused', {
    reason,
    session_id: ctx.sessionId,
    // Differs from session_id when a Task posts in its Bot's place.
    member_session_id: memberId,
    team_id: ctx.teamId,
    channel_id: channelId,
  })
  throw new Error('This conversation is not in that channel.')
}
