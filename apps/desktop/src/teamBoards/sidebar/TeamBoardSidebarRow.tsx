import clsx from 'clsx'

import { t } from '../../i18n'

import { renameTeamBoard } from './teamBoardActions'
import { teamBoardCard } from './teamBoardCard'
import { TeamBoardIcon } from './TeamBoardIcon'
import { TeamBoardNameField } from './TeamBoardNameField'

import type { TeamBoardSummary } from '../../api/team-board-types'
import type { KeyboardEvent, MouseEvent } from 'react'

// Two lines tall, an icon in its own box, and the time held at the right. The
// type is a Bot row's (SidebarNavItem, twoLine): the name in ink, the line under
// it and the time quieter, so a board reads like the chats beside it.
const ROW =
  'flex h-12 w-full shrink-0 items-center gap-2.5 rounded-lg px-2 text-left text-[14px] font-[450] text-main transition-colors duration-150 hover:bg-[var(--sidebar-overlay-hover)]'
const ACTIVE = 'bg-[var(--sidebar-overlay-active)]'
const NAME = 'min-w-0 truncate font-medium leading-4'
const KIND = 'truncate text-[13px] font-normal leading-[17px] text-primary/[.52]'
const TIME = 'max-w-[45%] shrink-0 truncate text-[11px] font-normal tabular-nums text-primary/[.28]'

/** Click opens the board; right-click, the menu key or ⇧F10 opens its menu. */
function rowHandlers(onOpen: (event: MouseEvent) => void, onMenu: (x: number, y: number) => void) {
  return {
    onClick: onOpen,
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault()
      onMenu(event.clientX, event.clientY)
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()

      onMenu(rect.left + 24, rect.bottom)
    },
  }
}

/** When the board last changed, as quiet as a chat's time; the word for it is read, not shown. */
function TeamBoardHeadline({ value, label }: { value: string; label: string }) {
  return (
    <span className={TIME} title={label}>
      <span className="sr-only">{label} </span>
      {value}
    </span>
  )
}

/**
 * One team board in the sidebar; while renaming, a field in its place (Enter
 * saves, Esc cancels, leaving it saves). What the row says about the board
 * beyond its name is teamBoardCard's to work out.
 */
export function TeamBoardSidebarRow({
  teamId,
  board,
  botTitle,
  selected,
  renaming,
  onOpen,
  onMenu,
  onRenameEnd,
}: {
  teamId: string
  board: TeamBoardSummary
  /** The Bot's name, when the team's chats know the one this board is for. */
  botTitle: string | null
  selected: boolean
  renaming: boolean
  onOpen: (event: MouseEvent) => void
  onMenu: (x: number, y: number) => void
  onRenameEnd: () => void
}) {
  const card = teamBoardCard(board, botTitle)

  if (renaming)
    return (
      <div className={clsx(ROW, ACTIVE)}>
        <TeamBoardIcon icon={card.icon} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center leading-4">
            <TeamBoardNameField
              name={board.title}
              label={t('Board name')}
              mark={{ 'data-team-board-rename': true }}
              onDone={(title) => {
                onRenameEnd()
                if (title?.trim() && title.trim() !== board.title)
                  void renameTeamBoard(teamId, board.id, title)
              }}
            />
          </span>
          <span className={KIND}>{card.kind}</span>
        </span>
      </div>
    )

  return (
    <button
      type="button"
      data-team-board-row={board.id}
      aria-current={selected ? 'page' : undefined}
      {...rowHandlers(onOpen, onMenu)}
      className={clsx(ROW, selected && ACTIVE)}
    >
      <TeamBoardIcon icon={card.icon} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={NAME}>{board.title}</span>
        <span className={KIND}>{card.kind}</span>
      </span>
      {card.headline && (
        <TeamBoardHeadline value={card.headline.value} label={card.headline.label} />
      )}
    </button>
  )
}
