import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { newTeamBoardInput } from '../newTeamBoard'

import type { TeamBoard, TeamBoardSummary } from '../../api/team-board-types'

const FIELD =
  'h-9 rounded-lg border border-line-control bg-surface-sheet px-3 text-main outline-none focus:border-line-focus'

/** The prompt New board opens: a name is all a blank board needs. */
function NewTeamBoardDialog({
  name,
  pending,
  onName,
  onSubmit,
  onClose,
}: {
  name: string
  pending: boolean
  onName: (name: string) => void
  onSubmit: () => void
  onClose: () => void
}) {
  return (
    <Modal open title={t('New Board')} appearance="prompt" width={440} onClose={onClose}>
      <form
        className="space-y-4 px-5 pb-5"
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
        }}
      >
        <label className="flex flex-col gap-2 text-[13px] text-secondary">
          {t('Board name')}
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => onName(event.target.value)}
            className={FIELD}
          />
        </label>
        <p className="text-[12px] text-tertiary">
          {t('Create a blank Board, then ask a Bot to build it with you.')}
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit" disabled={!name.trim() || pending}>
            {pending ? t('Creating…') : t('Create Board')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** New board, beside New folder. */
export function TeamBoardNewButton({
  teamId,
  onCreated,
}: {
  teamId: string
  onCreated: (board: TeamBoard) => void
}) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: (title: string) =>
      api.teamBoardCreate(
        teamId,
        newTeamBoardInput(title, t('Share this Board with a Bot to add content and controls.')),
      ),
    onSuccess: (board) => {
      // In the list at once, then read again: the board is opened on the spot.
      const key = queryKeys.teamBoards(teamId)
      const before = client.getQueryData<TeamBoardSummary[]>(key)

      if (before)
        client.setQueryData(key, [board, ...before.filter((other) => other.id !== board.id)])
      void client.invalidateQueries({ queryKey: key })
      setOpen(false)
      setName('')
      onCreated(board)
    },
    onError: (error) => toast.apiError(t('Could not create this Board'), error),
  })

  return (
    <>
      <button
        type="button"
        title={t('New Board')}
        aria-label={t('New Board')}
        data-team-boards-new
        onClick={() => setOpen(true)}
        className="flex size-7 items-center justify-center rounded-lg text-tertiary hover:bg-state-hover hover:text-main"
      >
        <Plus aria-hidden strokeWidth={1.8} className="size-4" />
      </button>
      {open && (
        <NewTeamBoardDialog
          name={name}
          pending={create.isPending}
          onName={setName}
          onSubmit={() => {
            if (name.trim() && !create.isPending) create.mutate(name.trim())
          }}
          onClose={() => {
            if (!create.isPending) setOpen(false)
          }}
        />
      )}
    </>
  )
}
