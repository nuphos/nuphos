import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useState } from 'react'

import { api } from '../api'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../components/ui/menu'
import { toast } from '../components/ui/toast'
import { t } from '../i18n'
import { queryKeys } from '../lib/query/keys'

import { boardVisibility, SHARING_ICON, sharingLabel, sharingTitle } from './teamBoardAccess'
import { TeamBoardMembersDialog } from './TeamBoardMembersDialog'

import type { TeamBoardSummary, TeamBoardUpdate } from '../api/team-board-types'

type Props = {
  teamId: string
  board: TeamBoardSummary
  currentUserId: string
  /** An Editor or Administrator: sharing a board with the whole team takes one. */
  teamWriter: boolean
}

// Sized like the visibility label in a dashboard's toolbar.
const CHIP =
  'flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-line-control bg-surface-sheet px-2 text-[12.5px] text-main outline-none'

/**
 * Who sees the open board: the team, only its holder, or the members the holder names.
 * The holder changes it from here; everyone else sees the label only.
 */
export function TeamBoardShareMenu({ teamId, board, currentUserId, teamWriter }: Props) {
  const client = useQueryClient()
  const [saving, setSaving] = useState(false)
  const [picking, setPicking] = useState(false)
  const visibility = boardVisibility(board)
  const Icon = SHARING_ICON[visibility]
  const title = sharingTitle(board, currentUserId)

  if (!board.canShare) {
    return (
      <span title={title} className={CHIP}>
        <Icon className="h-3.5 w-3.5 text-tertiary" />
        {sharingLabel(visibility)}
      </span>
    )
  }

  const save = async (input: TeamBoardUpdate) => {
    setSaving(true)
    try {
      const saved = await api.teamBoardUpdate(teamId, board.id, input)

      client.setQueryData(queryKeys.teamBoard(teamId, board.id), saved)
      void client.invalidateQueries({ queryKey: queryKeys.teamBoards(teamId), exact: true })

      return true
    } catch (error) {
      toast.apiError(t('Could not change who sees this Board'), error)

      return false
    } finally {
      setSaving(false)
    }
  }
  const move = (to: 'private' | 'team') => {
    if (to !== visibility) void save({ visibility: to })
  }

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              title={title}
              aria-label={t('Who can see this Board')}
              disabled={saving}
              className={`${CHIP} hover:bg-state-hover focus:border-line-focus disabled:opacity-50`}
            >
              <Icon className="h-3.5 w-3.5 text-tertiary" />
              {sharingLabel(visibility)}
              <ChevronDown className="h-3.5 w-3.5 text-tertiary" />
            </button>
          }
        />
        <MenuContent align="end">
          <MenuItem selected={visibility === 'private'} onClick={() => move('private')}>
            {t('Private')}
          </MenuItem>
          <MenuItem
            selected={visibility === 'team'}
            disabled={!teamWriter && visibility !== 'team'}
            title={
              teamWriter ? undefined : t('Sharing with the team takes an Editor or Administrator.')
            }
            onClick={() => move('team')}
          >
            {t('Team')}
          </MenuItem>
          <MenuItem selected={visibility === 'members'} onClick={() => setPicking(true)}>
            {t('Specific members…')}
          </MenuItem>
        </MenuContent>
      </Menu>
      {picking && (
        <TeamBoardMembersDialog
          teamId={teamId}
          currentUserId={currentUserId}
          members={visibility === 'members' ? (board.members ?? []) : []}
          saving={saving}
          onClose={() => setPicking(false)}
          onSave={async (members) => {
            if (await save({ visibility: 'members', members })) setPicking(false)
          }}
        />
      )}
    </>
  )
}
