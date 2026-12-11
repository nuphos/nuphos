import {
  Check,
  ExternalLink,
  Folder,
  FolderInput,
  FolderOutput,
  FolderPlus,
  Link2,
  Pencil,
  RefreshCw,
  Trash2,
} from 'lucide-react'

import { api } from '../../api'
import { ContextMenu } from '../../components/ContextMenu'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { copyLinkWithFeedback } from '../../lib/copyLink'
import { toAbsoluteAtlasUrl } from '../../lib/webBaseUrl'

import { deleteTeamBoard, deleteTeamBoardFolder, moveTeamBoardToFolder } from './teamBoardActions'
import { teamBoardHref } from './teamBoardLinks'

import type { TeamBoardFolder, TeamBoardSummary } from '../../api/team-board-types'
import type { ContextMenuItem } from '../../components/ContextMenu'

type At = { x: number; y: number }

/** A right-click in the list: on a board, on its folder picker, on a folder, or on the space around. */
export type TeamBoardMenuRequest =
  | ({ kind: 'board' | 'move'; board: TeamBoardSummary } & At)
  | ({ kind: 'folder'; folder: TeamBoardFolder | null } & At)

type Props = {
  teamId: string
  menu: TeamBoardMenuRequest
  folders: readonly TeamBoardFolder[]
  boards: readonly TeamBoardSummary[]
  /** Viewers copy and open links; only Editors and Administrators change anything. */
  canEdit: boolean
  onMenu: (menu: TeamBoardMenuRequest) => void
  onRenameBoard: (boardId: string) => void
  onRenameFolder: (folderId: string) => void
  onNewFolder: (boardId?: string) => void
  onReload: () => void
  onClose: () => void
}

function copyBoardLink(href: string) {
  void copyLinkWithFeedback(href, (text) => navigator.clipboard.writeText(text), {
    onSuccess: () => toast.success(t('Link copied'), undefined, { timeoutMs: 1200, dedupe: false }),
    onError: () => toast.error(t('Could not copy link'), t('Clipboard was blocked.')),
  })
}

function boardItems(props: Props, board: TeamBoardSummary, at: At): ContextMenuItem[] {
  const { teamId, canEdit } = props
  const href = toAbsoluteAtlasUrl(teamBoardHref(teamId, board.id))
  const links: ContextMenuItem[] = [
    { key: 'copy-link', label: t('Copy link'), icon: Link2, onSelect: () => copyBoardLink(href) },
    {
      key: 'open-browser',
      label: t('Open in browser'),
      icon: ExternalLink,
      onSelect: () => void api.appOpenExternal(href),
    },
  ]

  if (!canEdit) return links

  return [
    {
      key: 'move-to-folder',
      label: t('Move to folder…'),
      icon: FolderInput,
      // Once this menu has closed: its closing would take the picker with it.
      onSelect: () => {
        setTimeout(() => props.onMenu({ kind: 'move', board, ...at }))
      },
    },
    {
      key: 'rename',
      label: t('Rename'),
      icon: Pencil,
      onSelect: () => props.onRenameBoard(board.id),
    },
    ...links,
    { key: 'sep', separator: true },
    {
      key: 'delete',
      label: t('Delete Board'),
      icon: Trash2,
      destructive: true,
      confirm: t('"{title}" and its items are removed for everyone in the team.', {
        title: board.title,
      }),
      onSelect: () => void deleteTeamBoard(teamId, board.id),
    },
  ]
}

/** Where a board sits: one of the folders, none of them, or a folder made now. */
function moveItems(props: Props, board: TeamBoardSummary): ContextMenuItem[] {
  const current = board.folderId ?? null
  const move = (folderId: string | null) =>
    void moveTeamBoardToFolder(props.teamId, board.id, folderId)
  const items: ContextMenuItem[] = [
    { key: 'title', header: true, label: t('Move to folder') },
    ...props.folders.map((folder) => ({
      key: `folder-${folder.id}`,
      label: folder.name,
      icon: folder.id === current ? Check : Folder,
      onSelect: () => move(folder.id),
    })),
  ]

  if (current !== null)
    items.push(
      { key: 'sep-out', separator: true },
      {
        key: 'move-out',
        label: t('Move out of folder'),
        icon: FolderOutput,
        onSelect: () => move(null),
      },
    )
  items.push(
    { key: 'sep-new', separator: true },
    {
      key: 'new-folder',
      label: t('New folder'),
      icon: FolderPlus,
      onSelect: () => props.onNewFolder(board.id),
    },
  )

  return items
}

/** A folder's own menu, or — on the space around the list — a new folder and Reload. */
function folderItems(props: Props, folder: TeamBoardFolder | null): ContextMenuItem[] {
  const reload: ContextMenuItem = {
    key: 'reload',
    label: t('Reload'),
    icon: RefreshCw,
    onSelect: props.onReload,
  }

  if (!props.canEdit) return [reload]
  const newFolder: ContextMenuItem = {
    key: 'new-folder',
    label: t('New folder'),
    icon: FolderPlus,
    onSelect: () => props.onNewFolder(),
  }

  if (!folder) return [newFolder, { key: 'sep-reload', separator: true }, reload]
  const count = props.boards.filter((board) => board.folderId === folder.id).length

  return [
    {
      key: 'rename',
      label: t('Rename'),
      icon: Pencil,
      // Once this menu has closed and handed focus back, or the field would lose it at once.
      onSelect: () => {
        setTimeout(() => props.onRenameFolder(folder.id))
      },
    },
    newFolder,
    { key: 'sep', separator: true },
    // The Boards API keeps a folder that still holds boards, so say so before asking it.
    count > 0
      ? {
          key: 'delete-folder',
          label: t('Delete folder'),
          icon: Trash2,
          destructive: true,
          onSelect: () => {
            toast.error(
              t('Could not delete folder'),
              t('Move the boards out before deleting this folder.'),
            )
          },
        }
      : {
          key: 'delete-folder',
          label: t('Delete folder'),
          icon: Trash2,
          destructive: true,
          confirm: t('"{name}" will be removed.', { name: folder.name }),
          onSelect: () => void deleteTeamBoardFolder(props.teamId, folder.id),
        },
  ]
}

/** Whichever of the list's menus was asked for, where it was asked for. */
export function TeamBoardMenus(props: Props) {
  const { menu } = props
  const at = { x: menu.x, y: menu.y }
  const items =
    menu.kind === 'folder'
      ? folderItems(props, menu.folder)
      : menu.kind === 'move'
        ? moveItems(props, menu.board)
        : boardItems(props, menu.board, at)

  return <ContextMenu {...at} onClose={props.onClose} items={items} />
}
