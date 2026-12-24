import { Dialog } from '@base-ui/react/dialog'
import { useState } from 'react'

import { Avatar } from '../components/Avatar'
import { Button } from '../components/ui/button'
import { AppSelect } from '../components/ui/select'
import { t } from '../i18n'
import { memberDisplayName, useTeamMembers } from '../lib/bindingAccess'

import type { TeamBoardAccess, TeamBoardMember } from '../api/team-board-types'

type Props = {
  teamId: string
  currentUserId: string
  /** The members the board is shared with now. */
  members: TeamBoardMember[]
  saving: boolean
  onClose: () => void
  onSave: (members: TeamBoardMember[]) => Promise<void>
}

// The access list of each row opens on the floating layer, above this dialog (lib/layers.ts).
const POPUP =
  'fixed left-1/2 top-1/2 z-modal flex max-h-[calc(100vh-64px)] w-[440px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl border border-line-control bg-surface-sheet p-6 text-main shadow-2xl shadow-black/30 outline-none'

/** Picks the members a board is shared with, and whether each may edit it. */
export function TeamBoardMembersDialog({
  teamId,
  currentUserId,
  members,
  saving,
  onClose,
  onSave,
}: Props) {
  const [draft, setDraft] = useState<Partial<Record<string, TeamBoardAccess>>>(() =>
    Object.fromEntries(members.map((member) => [member.userId, member.access])),
  )
  const team = useTeamMembers(teamId).filter(
    (member) => member.id !== currentUserId && !member.removedAt,
  )
  // A member who left the team since is dropped: the backend refuses one who is not in it.
  const chosen = team.flatMap((member) => {
    const access = draft[member.id]

    return access ? [{ userId: member.id, access }] : []
  })
  const setAccess = (userId: string, access: string) =>
    setDraft((current) => ({
      ...Object.fromEntries(Object.entries(current).filter(([id]) => id !== userId)),
      ...(access === 'view' || access === 'edit' ? { [userId]: access } : {}),
    }))
  const options = [
    { value: '', label: t('No access') },
    { value: 'view', label: t('Can view') },
    { value: 'edit', label: t('Can edit') },
  ]

  return (
    <Dialog.Root open onOpenChange={(next) => !next && !saving && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-modal bg-black/40" />
        <Dialog.Popup className={POPUP}>
          <div>
            <Dialog.Title className="text-[16px] font-semibold">
              {t('Share with specific members')}
            </Dialog.Title>
            <Dialog.Description className="mt-1 text-[13px] text-secondary">
              {t('Only you and the members you pick can see this Board.')}
            </Dialog.Description>
          </div>
          {team.length > 0 ? (
            <ul className="-mx-2 flex min-h-0 flex-col gap-px overflow-y-auto">
              {team.map((member) => (
                <li key={member.id} className="flex min-h-10 items-center gap-2.5 px-2">
                  <Avatar src={member.avatarURL} name={memberDisplayName(member)} size={24} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">
                    {memberDisplayName(member)}
                  </span>
                  <AppSelect
                    ariaLabel={t('Access for {name}', { name: memberDisplayName(member) })}
                    size="sm"
                    disabled={saving}
                    value={draft[member.id] ?? ''}
                    onValueChange={(access) => setAccess(member.id, access)}
                    className="w-28 shrink-0"
                    options={options}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-secondary">
              {t('There is no one else in this team yet.')}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="secondary" disabled={saving} onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button
              size="sm"
              disabled={saving || chosen.length === 0}
              onClick={() => void onSave(chosen)}
            >
              {t('Save')}
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
