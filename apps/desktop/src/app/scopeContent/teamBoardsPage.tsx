import { LayoutDashboard } from 'lucide-react'

import { t } from '../../i18n'
import { TeamBoardsPage } from '../../teamBoards/TeamBoardsPage'

import type { ScopeRenderContext } from './context'

/** Boards (#5413): the list, or the board the filter names. */
export function renderTeamBoardsPage(ctx: ScopeRenderContext, teamId: string) {
  return ctx.renderPage(
    'team.boards',
    t('Boards'),
    <LayoutDashboard className="w-3.5 h-3.5 text-tertiary" strokeWidth={1.8} />,
    <TeamBoardsPage
      key={teamId}
      teamId={teamId}
      currentUserId={ctx.currentUserId}
      boardId={ctx.filter}
      onOpenBoard={ctx.onFilterChange}
      onOpenConversation={ctx.onOpenConversation}
    />,
  )
}
