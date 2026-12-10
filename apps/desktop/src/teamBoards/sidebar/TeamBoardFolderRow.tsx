import clsx from 'clsx'
import { ChevronRight, Folder, FolderOpen, MoreHorizontal } from 'lucide-react'
import { useRef } from 'react'

import { t } from '../../i18n'

import { renameTeamBoardFolder } from './teamBoardActions'
import { TeamBoardNameField } from './TeamBoardNameField'

import type { TeamBoardFolder } from '../../api/team-board-types'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'

// Lettered like a Task folder's heading (SIDEBAR_GROUP_TITLE_CLASS): quieter than the boards in it.
const TITLE_ROW =
  'group/folder flex h-7 cursor-default select-none items-center gap-1.5 rounded-lg px-1.5 text-[13px] font-medium text-tertiary hover:bg-[var(--sidebar-overlay-hover)] hover:text-secondary has-[button:focus-visible]:bg-[var(--sidebar-overlay-hover)]'

/**
 * One folder of the team's Boards: a row that folds, and the boards it holds on
 * an indent rail under it. Folding is this window's; the name is the team's.
 */
export function TeamBoardFolderRow({
  teamId,
  folder,
  count,
  folded,
  renaming,
  onToggle,
  onMenu,
  onRename,
  onRenameEnd,
  children,
}: {
  teamId: string
  folder: TeamBoardFolder
  count: number
  folded: boolean
  renaming: boolean
  onToggle: () => void
  /** Absent for a viewer, who can fold a folder but not change it. */
  onMenu?: (x: number, y: number) => void
  onRename: () => void
  onRenameEnd: () => void
  children: ReactNode
}) {
  const Glyph = folded ? Folder : FolderOpen
  const title = useRef<HTMLButtonElement>(null)

  return (
    <section data-team-board-folder={folder.id} className="relative rounded-lg transition-colors">
      <div
        {...folderHandlers({ renaming, onToggle, onMenu, onRename })}
        className={clsx(TITLE_ROW, renaming && 'bg-[var(--sidebar-overlay-hover)]')}
      >
        <button
          ref={title}
          type="button"
          aria-expanded={!folded}
          aria-label={folder.name}
          onClick={(event) => {
            // The row folds on a click too; without this the chevron would fold twice.
            event.stopPropagation()
            onToggle()
          }}
          className="flex shrink-0 items-center gap-1.5 self-stretch outline-none focus-visible:shadow-none"
        >
          <ChevronRight
            aria-hidden
            strokeWidth={2}
            className={clsx(
              'size-3 shrink-0 text-tertiary transition-transform',
              !folded && 'rotate-90',
            )}
          />
          <Glyph aria-hidden strokeWidth={1.8} className="size-3.5 shrink-0 text-tertiary" />
        </button>
        {renaming ? (
          <TeamBoardNameField
            inline
            name={folder.name}
            label={t('Folder name')}
            mark={{ 'data-team-board-folder-rename': true }}
            onDone={(name, how) => {
              onRenameEnd()
              if (name?.trim() && name.trim() !== folder.name)
                void renameTeamBoardFolder(teamId, folder.id, name)
              // From the keyboard, the title keeps focus so the next key still works here.
              if (how !== 'blur') requestAnimationFrame(() => title.current?.focus())
            }}
          />
        ) : (
          <span data-team-board-folder-name className="min-w-0 flex-1 truncate">
            {folder.name}
          </span>
        )}
        <span className="relative flex size-5 shrink-0 items-center justify-center">
          <span
            className={clsx(
              'text-[11px] tabular-nums text-tertiary transition-opacity',
              onMenu && 'group-hover/folder:opacity-0',
            )}
          >
            {count}
          </span>
          {onMenu && (
            <button
              type="button"
              aria-label={t('More actions')}
              data-team-board-folder-menu
              onClick={(event) => {
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()

                onMenu(rect.left, rect.bottom + 4)
              }}
              className="absolute inset-0 inline-flex items-center justify-center rounded-md text-tertiary opacity-0 hover:bg-state-hover hover:text-main focus-visible:opacity-100 group-hover/folder:opacity-100"
            >
              <MoreHorizontal aria-hidden strokeWidth={1.8} className="size-3.5" />
            </button>
          )}
        </span>
      </div>
      {!folded && (
        <div className="ml-[13px] border-l border-line-control/70 pb-1 pl-1.5">
          {count === 0 ? (
            <p className="rounded-lg border border-dashed border-line-control px-2 py-1.5 text-[12px] text-tertiary">
              {t('This folder is empty')}
            </p>
          ) : (
            children
          )}
        </div>
      )}
    </section>
  )
}

/**
 * Clicking the row folds it; F2 renames; the menu key or ⇧F10 opens its menu.
 */
function folderHandlers({
  renaming,
  onToggle,
  onMenu,
  onRename,
}: {
  renaming: boolean
  onToggle: () => void
  onMenu?: (x: number, y: number) => void
  onRename: () => void
}) {
  return {
    onClick: () => {
      if (!renaming) onToggle()
    },
    onContextMenu: (event: MouseEvent) => {
      if (!onMenu) return
      event.preventDefault()
      onMenu(event.clientX, event.clientY)
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!onMenu) return
      if (event.key === 'F2') {
        event.preventDefault()
        onRename()

        return
      }
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()

      onMenu(rect.left + 24, rect.bottom)
    },
  }
}
