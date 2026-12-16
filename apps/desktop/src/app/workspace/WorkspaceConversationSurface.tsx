import { clsx } from 'clsx'

import { WorkspaceDockPanels } from './WorkspaceDockPanels'
import { WorkspaceMainPage } from './WorkspaceMainPage'
import { WorkspaceSessionPane } from './WorkspaceSessionPane'

import type { UserInfo } from '../../types'
import type { WorkspaceController } from './useWorkspaceController'

/**
 * The conversation column, or the management page in its place, with the dock
 * beside either.
 */
export function WorkspaceConversationSurface({
  ws,
  user,
}: {
  ws: WorkspaceController
  user: UserInfo
}) {
  return (
    <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
      <div className="relative flex flex-1 min-h-0 min-w-0 overflow-hidden">
        <div className={clsx('min-h-0 min-w-0 flex-1', ws.mainPageTab ? 'hidden' : 'flex')}>
          <WorkspaceSessionPane
            ws={ws}
            user={user}
            workspaceExpanded={ws.workspaceDockExpanded || ws.mainPageOpen}
          />
        </div>
        {ws.mainPageTab && (
          <WorkspaceMainPage key={ws.mainPageTab.id} ws={ws} user={user} tab={ws.mainPageTab} />
        )}
      </div>
      <WorkspaceDockPanels ws={ws} user={user} />
    </div>
  )
}
