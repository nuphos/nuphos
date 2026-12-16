import { clsx } from 'clsx'

import { BotTaskMode } from './BotTaskMode'
import { WorkspaceDockPanels } from './WorkspaceDockPanels'
import { WorkspaceMainPage } from './WorkspaceMainPage'
import { WorkspaceSessionPane } from './WorkspaceSessionPane'

import type { UserInfo } from '../../types'
import type { WorkspaceController } from './useWorkspaceController'

/**
 * The conversation column, or the management page in its place, with the dock
 * beside either. Temporary Bot work covers the column; the dock stays usable.
 */
export function WorkspaceConversationSurface({
  ws,
  user,
}: {
  ws: WorkspaceController
  user: UserInfo
}) {
  const taskSessionId = ws.botTaskSessionId
  const taskOpen = Boolean(taskSessionId) && !ws.mainPageOpen

  return (
    <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
      <div className="relative flex flex-1 min-h-0 min-w-0 overflow-hidden">
        <div
          className={clsx('min-h-0 min-w-0 flex-1', ws.mainPageTab ? 'hidden' : 'flex')}
          inert={taskOpen}
        >
          <WorkspaceSessionPane
            ws={ws}
            user={user}
            workspaceExpanded={ws.workspaceDockExpanded || ws.mainPageOpen}
            onOpenTask={ws.workspaceActions.openBotTask}
          />
        </div>
        {ws.mainPageTab && (
          <WorkspaceMainPage key={ws.mainPageTab.id} ws={ws} user={user} tab={ws.mainPageTab} />
        )}
        {taskOpen && taskSessionId && ws.scope?.teamId && (
          <BotTaskMode
            ws={ws}
            user={user}
            teamId={ws.scope.teamId}
            sessionId={taskSessionId}
            onSessionChange={ws.workspaceActions.openBotTask}
            onBack={() => ws.workspaceActions.openBotTask(null)}
          />
        )}
      </div>
      <WorkspaceDockPanels ws={ws} user={user} />
    </div>
  )
}
