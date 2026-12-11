import { useState } from 'react'

import { useAgentSessions } from '../../components/sidebar/agentSessions'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { useTeamMemberList } from '../../hooks/useTeamMemberList'
import { t } from '../../i18n'
import { useTeamBoardFolders, useTeamBoards } from '../useTeamBoards'

import { createTeamBoardFolder, moveTeamBoardToFolder } from './teamBoardActions'
import { TeamBoardFolderRow } from './TeamBoardFolderRow'
import { teamBoardHref } from './teamBoardLinks'
import { TeamBoardMenus } from './TeamBoardMenus'
import { TeamBoardSidebarHeader } from './TeamBoardSidebarHeader'
import { TeamBoardSidebarRow } from './TeamBoardSidebarRow'
import {
  rememberTeamBoard,
  toggleTeamBoardFolderFold,
  useFoldedTeamBoardFolders,
  useSelectedTeamBoard,
} from './teamBoardView'

import type { TeamBoardMenuRequest } from './TeamBoardMenus'
import type { TeamBoardSummary } from '../../api/team-board-types'

/** "New folder", or the first "New folder N" no folder is called yet. */
function freshFolderName(taken: readonly string[]) {
  const base = t('New folder')
  const names = new Set(taken.map((name) => name.toLowerCase()))
  let n = 1
  let name = base

  while (names.has(name.toLowerCase())) {
    n += 1
    name = `${base} ${String(n)}`
  }

  return name
}

/**
 * The team's Boards in the sidebar: folders first, then the boards in none. The
 * folders and where each board sits are the team's, kept by the Boards API; a
 * board opens in the main pane.
 */
export function SidebarTeamBoardsPanel({
  teamId,
  onOpenPath,
}: {
  teamId: string
  onOpenPath?: (href: string, label: string, newTab: boolean) => void
}) {
  const { data, error, isPending, refetch } = useTeamBoards(teamId)
  const folders = useTeamBoardFolders(teamId).data ?? []
  // The Bot a board was made for, by the name the team's chats list it under.
  const bots = useAgentSessions(teamId).data
  const viewerId = useCurrentUser()?.id
  const role = useTeamMemberList(teamId)?.find((member) => member.id === viewerId)?.role
  const canEdit = role === 'ADMINISTRATOR' || role === 'EDITOR'
  const selected = useSelectedTeamBoard(teamId)
  const folded = useFoldedTeamBoardFolders(teamId)
  const [menu, setMenu] = useState<TeamBoardMenuRequest | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null)
  const boards = data ?? []
  const known = new Set(folders.map((folder) => folder.id))
  const open = (board: { id: string; title: string }, newTab: boolean) => {
    rememberTeamBoard(teamId, board.id)
    onOpenPath?.(teamBoardHref(teamId, board.id), board.title, newTab)
  }
  const addFolder = async (boardId?: string) => {
    const folder = await createTeamBoardFolder(
      teamId,
      freshFolderName(folders.map((item) => item.name)),
    )

    if (!folder) return
    if (boardId) void moveTeamBoardToFolder(teamId, boardId, folder.id)
    // Made under a working name, then named where it stands.
    setRenamingFolder(folder.id)
  }
  const row = (board: TeamBoardSummary) => (
    <TeamBoardSidebarRow
      key={board.id}
      teamId={teamId}
      board={board}
      botTitle={bots?.find((bot) => bot.sessionId === board.botId)?.title ?? null}
      selected={selected === board.id}
      renaming={renaming === board.id}
      onOpen={(event) => open(board, event.metaKey)}
      onMenu={(x, y) => setMenu({ kind: 'board', board, x, y })}
      onRenameEnd={() => setRenaming(null)}
    />
  )

  return (
    <div data-team-boards-page className="flex h-full min-h-0 flex-col">
      <TeamBoardSidebarHeader
        teamId={teamId}
        canEdit={canEdit}
        onNewFolder={() => void addFolder()}
        onCreated={(board) => open(board, false)}
      />
      <nav
        aria-label={t('Boards')}
        aria-busy={isPending || undefined}
        onContextMenu={(event) => {
          // The space around the list offers what belongs to all of it.
          if (event.target !== event.currentTarget) return
          event.preventDefault()
          setMenu({ kind: 'folder', folder: null, x: event.clientX, y: event.clientY })
        }}
        className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2.5 pb-2 scrollbar-thin scrollbar-overlay"
      >
        {folders.map((folder) => {
          const inside = boards.filter((board) => board.folderId === folder.id)

          return (
            <TeamBoardFolderRow
              key={folder.id}
              teamId={teamId}
              folder={folder}
              count={inside.length}
              folded={folded.includes(folder.id)}
              renaming={renamingFolder === folder.id}
              onToggle={() => toggleTeamBoardFolderFold(teamId, folder.id)}
              onMenu={canEdit ? (x, y) => setMenu({ kind: 'folder', folder, x, y }) : undefined}
              onRename={() => setRenamingFolder(folder.id)}
              onRenameEnd={() => setRenamingFolder(null)}
            >
              <div className="flex flex-col gap-px">{inside.map(row)}</div>
            </TeamBoardFolderRow>
          )
        })}
        {boards.filter((board) => !board.folderId || !known.has(board.folderId)).map(row)}
        {!isPending && (Boolean(error) || boards.length === 0) && (
          <TeamBoardsEmpty failed={Boolean(error)} onReload={() => void refetch()} />
        )}
      </nav>
      {menu && (
        <TeamBoardMenus
          teamId={teamId}
          menu={menu}
          folders={folders}
          boards={boards}
          canEdit={canEdit}
          onMenu={setMenu}
          onRenameBoard={setRenaming}
          onRenameFolder={setRenamingFolder}
          onNewFolder={(boardId) => void addFolder(boardId)}
          onReload={() => void refetch()}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

/** Either the team has no boards yet, or the list could not be loaded. */
function TeamBoardsEmpty({ failed, onReload }: { failed: boolean; onReload: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
      <p className="text-[12px] text-tertiary">
        {failed ? t('Could not load Boards.') : t('No Boards yet')}
      </p>
      {failed && (
        <button
          type="button"
          onClick={onReload}
          className="rounded-lg px-2 py-1 text-[12px] text-secondary hover:bg-state-hover hover:text-main"
        >
          {t('Try again')}
        </button>
      )}
    </div>
  )
}
