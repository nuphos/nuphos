import { useAgentSessions } from '../../components/sidebar/agentSessions'
import { FullHistoryDialog } from '../../components/sidebar/full-history-dialog'

import type { WorkspaceController } from './useWorkspaceController'

/** This pane's full history, opened from ⌘K or the View menu. */
export function WorkspaceHistory({ ws }: { ws: WorkspaceController }) {
  return ws.scope ? <TeamHistory ws={ws} teamId={ws.scope.teamId} /> : null
}

function TeamHistory({ ws, teamId }: { ws: WorkspaceController; teamId: string }) {
  const chats = useAgentSessions(teamId).data

  return (
    <FullHistoryDialog
      open={ws.historyOpen}
      onOpenChange={ws.setHistoryOpen}
      history={{
        entries: ws.surfaceHistory,
        index: ws.surfaceHistoryIndex,
        onJump: ws.workspaceActions.goToSurface,
      }}
      chatOf={(id) => chats?.find((chat) => chat.sessionId === id)}
    />
  )
}
