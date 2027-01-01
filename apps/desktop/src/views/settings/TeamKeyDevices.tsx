import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { CountBadge } from '../../components/ui/count-badge'
import { toast } from '../../components/ui/toast'
import { useTeamMemberList } from '../../hooks/useTeamMemberList'
import { t } from '../../i18n'

import { badge, inputClasses } from './styles'
import { vaultCard } from './VaultDevices'

import type { TeamKeyRecipient, TeamKeyStatus, VaultStatus } from '../../types/vault'
import type { ReactNode } from 'react'

type Confirming = { target: TeamKeyRecipient; action: 'approve' | 'remove' }

/** The team key's requests and holders, and this person's vault devices that have not asked. */
export function TeamKeyDevices({
  teamId,
  userId,
  isAdmin,
  vault,
  status,
  onChanged,
}: {
  teamId: string
  userId: string
  isAdmin: boolean
  vault: VaultStatus
  status: TeamKeyStatus
  onChanged: () => Promise<void>
}) {
  const members = useTeamMemberList(teamId)
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  const [code, setCode] = useState('')
  const run = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: onChanged,
    onError: (err) => toast.apiError(t('Could not update the team key'), err),
  })

  const devices = status.recipients.filter((r) => r.kind !== 'recovery')
  const requests = devices.filter((r) => r.state === 'pending')
  const holders = devices.filter((r) => r.state === 'approved')
  // A recipient carries no Vault device id here; the key both were made from is the same.
  const asked = new Set(devices.map((r) => r.fingerprint))
  const notAsked = vault.devices.filter((d) => d.state === 'enrolled' && !asked.has(d.fingerprint))
  const target = confirming?.target
  const name = target?.name ?? ''

  function confirm(next: Confirming) {
    setCode('')
    setConfirming(next)
  }

  const row = (r: TeamKeyRecipient, actions: ReactNode) => (
    <Row
      key={r.id}
      name={r.name}
      badges={[
        r.id === status.thisRecipientId && t('This device'),
        r.kind === 'computer' && t('Computer'),
      ]}
      detail={
        <>
          {members?.find((m) => m.id === r.userId)?.name ?? t('Unknown member')} ·{' '}
          <span className="whitespace-nowrap font-mono">{r.fingerprint}</span>
        </>
      }
    >
      {actions}
    </Row>
  )

  return (
    <>
      {notAsked.length > 0 && (
        <List title={t('Your devices without the team key')}>
          {notAsked.map((d) => (
            <Row
              key={d.id}
              name={d.name}
              badges={[d.id === vault.thisDeviceId && t('This device')]}
              detail={<span className="font-mono">{d.fingerprint}</span>}
            >
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={run.isPending}
                onClick={() => run.mutate(() => api.vaultTeamJoin(teamId, d.id))}
              >
                {t('Request access')}
              </Button>
            </Row>
          ))}
        </List>
      )}
      {requests.length > 0 && (
        <List
          title={t('Access requests')}
          count={isAdmin ? requests.length : undefined}
          note={t(
            'Only a team administrator can approve, on a device that holds the team key. Nuphos never receives the key in readable form.',
          )}
        >
          {requests.map((r) =>
            row(
              r,
              <>
                {isAdmin && status.holds && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={run.isPending}
                    onClick={() => confirm({ target: r, action: 'approve' })}
                  >
                    {t('Approve…')}
                  </Button>
                )}
                {(isAdmin || r.userId === userId) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={run.isPending}
                    onClick={() => run.mutate(() => api.vaultTeamRemove(teamId, r.id))}
                  >
                    {r.userId === userId ? t('Cancel request') : t('Decline')}
                  </Button>
                )}
              </>,
            ),
          )}
        </List>
      )}
      {holders.length > 0 && (
        <List title={t('Devices with the team key')}>
          {holders.map((r) =>
            row(
              r,
              (isAdmin || r.userId === userId) && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={run.isPending}
                  onClick={() => confirm({ target: r, action: 'remove' })}
                >
                  {t('Remove')}
                </Button>
              ),
            ),
          )}
        </List>
      )}
      <ConfirmDialog
        open={confirming !== null}
        {...(confirming?.action === 'approve'
          ? {
              title: t('Approve {name}?', { name }),
              description: (
                <>
                  {t(
                    'Type the code {name} shows while it waits. Read it on that device, or over your own SSH connection: a code from a message does not count. Approving gives it the team key, so it can read all end-to-end encrypted content in this team.',
                    { name },
                  )}
                  {target?.kind === 'computer' && (
                    <span className="mt-3 block">
                      {t('On a computer without the desktop app, this command shows it:')}
                      <code className="mt-1 block select-all break-all rounded-md border border-line-control bg-surface-sheet px-2.5 py-2 font-mono text-[12px] text-main">
                        nuphos vault team code --team {teamId} --user {target.userId}
                      </code>
                    </span>
                  )}
                  <input
                    aria-label={t('Code shown on {name}', { name })}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    className={`${inputClasses} mt-3 font-mono`}
                  />
                  <span className="mt-3 block text-[12.5px] text-tertiary">
                    {t(
                      'You cannot undo what a device has already read. Removing it later stops future access only.',
                    )}
                  </span>
                </>
              ),
              confirmLabel: t('Approve'),
              confirmDisabled: !code.trim(),
            }
          : {
              title: t('Remove {name}?', { name }),
              description:
                holders.length === 1 && !status.backup.recoveryVerifiedAt
                  ? t(
                      'This is the only device that holds the team key, and there is no confirmed recovery code. Without it, nobody can open the team key again.',
                    )
                  : status.holds && target && target.id !== status.thisRecipientId
                    ? t(
                        'The team key gets a new version right away, without it. What it already read stays readable to it.',
                      )
                    : t(
                        'It gets no later version of the team key. Rotate the key afterwards so that new content is closed to it. What it already read stays readable to it.',
                      ),
              confirmLabel: t('Remove'),
              destructive: true,
            })}
        onConfirm={async () => {
          if (!target) return
          try {
            if (confirming.action === 'approve') await api.vaultTeamApprove(teamId, target.id, code)
            else await api.vaultTeamRemove(teamId, target.id)
          } finally {
            // Also after a failure: a device can be gone without the new version.
            await onChanged()
          }
        }}
        onClose={() => setConfirming(null)}
      />
    </>
  )
}

function List({
  title,
  count,
  note,
  children,
}: {
  title: string
  count?: number
  note?: string
  children: ReactNode
}) {
  return (
    <section className="mb-8">
      <h2 className="mb-2 flex items-center gap-2 text-[13.5px] font-medium text-main">
        {title}
        {count !== undefined && <CountBadge count={count} />}
      </h2>
      <div className="space-y-2">{children}</div>
      {note && <p className="mt-2 text-[12px] text-tertiary">{note}</p>}
    </section>
  )
}

function Row({
  name,
  badges,
  detail,
  children,
}: {
  name: string
  badges: (string | false)[]
  detail: ReactNode
  children: ReactNode
}) {
  return (
    <div className={`${vaultCard} flex items-center gap-2`}>
      <div className="mr-2 min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13.5px] font-medium text-main">
          <span className="truncate">{name}</span>
          {badges.map(
            (label) =>
              label && (
                <span key={label} className={badge}>
                  {label}
                </span>
              ),
          )}
        </div>
        <p className="mt-0.5 break-words text-[12px] text-tertiary">{detail}</p>
      </div>
      {children}
    </div>
  )
}
