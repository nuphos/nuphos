import { onBoardChange } from '@/lib/agent/board-changes'
import { onBoardFolderChange } from '@/lib/agent/board-folder-changes'
import { conversationChangesBody, onConversationChange } from '@/lib/agent/conversation-changes'
import { verifyAgentForActor } from '@/lib/agents/identity'
import { verifyPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { getTeamMembership } from '@/lib/identity'
import { isTokenRevoked } from '@/lib/internal-token/revocation'
import { SSE_HEARTBEAT_INTERVAL_MS } from '@/routes/agent/constants'

import type { ConversationTeamAuthVariables } from './conversation-auth'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { Handler } from 'hono'

// Which of the team's conversations changed, as they change, for the chats on screen (#3523):
// each member hears only of the ones they may read.
export const teamAgentChanges: Handler<{
  Variables: TeamAuthVariables & ConversationTeamAuthVariables
}> = (c) => {
  const teamId = c.get('teamId')
  const userId = c.get('userId')
  const agent = c.get('conversationAgent')
  const token = c.get('authToken')
  const body = conversationChangesBody({
    teamId,
    viewerId: userId,
    viewerRole: c.get('teamRole'),
    ...(agent ? {} : { subscribe: onConversationChange }),
    subscribeBoards: onBoardChange,
    subscribeBoardFolders: onBoardFolderChange,
    isMember: async () => {
      if (!(await getTeamMembership(userId, teamId))) return false
      if (!agent) return true
      const claims = verifyPreviewMcpToken(token)

      if (!claims || (await isTokenRevoked(claims))) return false

      return Boolean(await verifyAgentForActor(claims.sub, claims.own, claims.sid))
    },
    heartbeatMs: SSE_HEARTBEAT_INTERVAL_MS,
  })

  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}
