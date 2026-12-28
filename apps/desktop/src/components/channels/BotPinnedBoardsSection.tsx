import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutDashboard, PinOff, Plus } from 'lucide-react'
import { useEffect } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { botPinnedBoardsQuery } from '../../lib/query/team'
import { useTeamBoards } from '../../teamBoards/useTeamBoards'
import { SummaryRow, SummarySection } from '../agent/summary/ChatSummaryRows'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { toast } from '../ui/toast'

import { pinCandidates, pinnedBoardHref } from './botPinnedBoards'

import type { BotPinnedBoard } from '../../api/bot-directory-types'

const iconButtonClass =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-tertiary transition-colors hover:bg-state-hover hover:text-main data-[popup-open]:bg-state-selected data-[popup-open]:text-main motion-reduce:transition-none'

/** The owner's "+": the team's Boards not pinned yet, this Bot's own first. */
function PinBoardMenu({
  teamId,
  bot,
  pinned,
  onPin,
}: {
  teamId: string
  bot: string
  pinned: BotPinnedBoard[]
  onPin: (boardId: string) => void
}) {
  const { data: boards } = useTeamBoards(teamId)
  const candidates = pinCandidates(boards ?? [], pinned, bot)

  return (
    <Menu>
      <MenuTrigger aria-label={t('Pin a Board')} className={iconButtonClass}>
        <Plus aria-hidden className="size-3.5" />
      </MenuTrigger>
      <MenuContent align="end" className="max-h-72 w-[240px] overflow-y-auto">
        {candidates.length ? (
          candidates.map((board) => (
            <MenuItem
              key={board.id}
              icon={<LayoutDashboard className="h-3.5 w-3.5" />}
              onClick={() => onPin(board.id)}
            >
              <span className="truncate">{board.title}</span>
            </MenuItem>
          ))
        ) : (
          <p className="px-2 py-1.5 text-[13px] text-tertiary">{t('No other Boards')}</p>
        )}
      </MenuContent>
    </Menu>
  )
}

/**
 * The Boards pinned to a Bot, each one click from opening. Everyone who can open
 * the Bot sees them; only its owner pins or unpins.
 */
export function BotPinnedBoardsSection({
  teamId,
  bot,
  owned,
  onOpenBoard,
}: {
  teamId: string
  bot: string
  owned: boolean
  /** Opens the Board's page. */
  onOpenBoard: (href: string) => void
}) {
  const client = useQueryClient()
  const { data: pinned } = useQuery(botPinnedBoardsQuery(teamId, bot))
  const change = useMutation({
    mutationFn: ({ boardId, pin }: { boardId: string; pin: boolean }) =>
      api.agentSetBotPinnedBoard(bot, teamId, boardId, pin),
    onSuccess: ({ boards }) => client.setQueryData(queryKeys.botPinnedBoards(teamId, bot), boards),
    onError: (error) => toast.apiError(t('Could not change the pinned Boards'), error),
  })

  const any = Boolean(pinned?.length)

  // A pinned Board renamed or deleted while the details are open: read the pins again.
  useEffect(() => {
    if (!any) return

    return api.onTeamBoardChanges((event) => {
      if (event.teamId !== teamId) return
      void client.invalidateQueries({ queryKey: queryKeys.botPinnedBoards(teamId, bot) })
    })
  }, [any, client, teamId, bot])

  if (!pinned || (!pinned.length && !owned)) return null

  return (
    <SummarySection
      title={t('Pinned Boards')}
      action={
        owned && (
          <PinBoardMenu
            teamId={teamId}
            bot={bot}
            pinned={pinned}
            onPin={(boardId) => change.mutate({ boardId, pin: true })}
          />
        )
      }
    >
      {pinned.length ? (
        pinned.map((board) => (
          <div key={board.id} className="flex min-w-0 items-center gap-1">
            <div className="min-w-0 flex-1">
              <SummaryRow
                icon={<LayoutDashboard className="size-3.5" />}
                label={board.title}
                onClick={() => onOpenBoard(pinnedBoardHref(teamId, board.id))}
              />
            </div>
            {owned && (
              <button
                type="button"
                aria-label={t('Unpin {title}', { title: board.title })}
                title={t('Unpin {title}', { title: board.title })}
                className={iconButtonClass}
                disabled={change.isPending}
                onClick={() => change.mutate({ boardId: board.id, pin: false })}
              >
                <PinOff aria-hidden className="size-3.5" />
              </button>
            )}
          </div>
        ))
      ) : (
        <p className="px-1 text-[13px] leading-5 text-tertiary">
          {t('Pin the Boards this Bot works on to open them from here.')}
        </p>
      )}
    </SummarySection>
  )
}
