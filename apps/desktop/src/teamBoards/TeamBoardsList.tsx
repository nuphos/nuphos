import { Bot, LayoutDashboard, RefreshCw } from 'lucide-react'
import { createPortal } from 'react-dom'

import { relativeTimeFromNow } from '../components/agent/panel/textUtils'
import { EmptyState } from '../components/EmptyState'
import { Button } from '../components/ui/button'
import { IconButton } from '../components/ui/icon-button'
import { useToolbarSlot } from '../hooks/useToolbarControls'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'

import { isBoardsAccessDenied, useTeamBoards } from './useTeamBoards'

import type { TeamBoardSummary } from '../api/team-board-types'

/** A board's own date, spelled out beside the relative time of its last change. */
function boardDate(value: string, locale?: string): string {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return ''

  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })
}

const changedAt = (board: TeamBoardSummary) => Date.parse(board.updatedAt) || 0

/**
 * The team's boards, newest change first; one opens in place. Folders, and
 * what is done to them, live in the sidebar, so this page is one flat list.
 */
export function TeamBoardsList({
  teamId,
  onOpenBoard,
}: {
  teamId: string
  onOpenBoard: (boardId: string) => void
}) {
  const { data: boards, error, isFetching, isPending, refetch } = useTeamBoards(teamId)
  // The page's title and actions belong to the host toolbar's top row, as a chat's do; its
  // right end keeps clear of the dock toggle floating over the window's corner. See
  // boardsToolbarGuard.
  const { isActive } = useWorkspaceTab()
  const titleSlot = useToolbarSlot('left', isActive)
  const actionsSlot = useToolbarSlot('right', isActive)

  if (isPending) return <div className="flex-1" aria-busy />
  if (error && (!boards || isBoardsAccessDenied(error)))
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-[13px] text-secondary">{t('Could not load Boards.')}</p>
        <Button variant="secondary" size="sm" onClick={() => void refetch()}>
          {t('Try again')}
        </Button>
      </div>
    )

  const ordered = [...boards].sort((a, b) => changedAt(b) - changedAt(a))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {titleSlot &&
        createPortal(
          // Lettered as a chat's title is in its title bar (WorkspaceAgentPane).
          <span className="flex min-w-0 items-center gap-2 pl-1 text-[13px] font-medium text-secondary">
            <span className="truncate">{t('Boards')}</span>
            {ordered.length > 0 && (
              <span className="shrink-0 text-[12px] font-normal text-tertiary">
                {ordered.length === 1
                  ? t('1 Board')
                  : t('{n} Boards', { n: String(ordered.length) })}
              </span>
            )}
          </span>,
          titleSlot,
        )}
      {actionsSlot &&
        createPortal(
          <IconButton
            label={t('Reload')}
            icon={<RefreshCw className={isFetching ? 'animate-spin' : undefined} />}
            onClick={() => void refetch()}
          />,
          actionsSlot,
        )}
      {ordered.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title={t('Boards')}
          description={t('Ask in a chat for a Board for your team. It shows up here.')}
        />
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-3">
          {ordered.map((board) => (
            <li key={board.id}>
              <BoardRow board={board} onOpen={() => onOpenBoard(board.id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** One board: its name, who it belongs to, when it was made and last changed. */
function BoardRow({ board, onOpen }: { board: TeamBoardSummary; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-team-boards-list-row={board.id}
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-state-hover"
    >
      <LayoutDashboard className="size-4 shrink-0 text-tertiary" strokeWidth={1.8} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] text-main">{board.title}</span>
        <span className="flex items-center gap-1.5 truncate text-[12px] text-tertiary">
          {board.botId && <Bot className="size-3 shrink-0" strokeWidth={1.8} />}
          <span className="truncate">{board.botId ? t('A Bot') : t('The team')}</span>
          <span aria-hidden>·</span>
          <span className="shrink-0">{t('Made {date}', { date: boardDate(board.createdAt) })}</span>
        </span>
      </span>
      <span className="shrink-0 text-[12px] text-tertiary">
        {t('Changed {when}', { when: relativeTimeFromNow(board.updatedAt) })}
      </span>
    </button>
  )
}
