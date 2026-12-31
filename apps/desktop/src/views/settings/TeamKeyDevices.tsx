import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { CountBadge } from '../../components/ui/count-badge'
import { toast } from '../../components/ui/toast'
import { useTeamMemberList } from '../../hooks/useTeamMemberList'
import { t } from '../../i18n'

import { badge } from './styles'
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
  const [compared, setCompared] = useState(false)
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
    setCompared(false)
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
                    'Check that it shows this same fingerprint. Approving gives it the team key, so it can read all end-to-end encrypted content in this team.',
                  )}
                  <span className="my-3 block rounded-md border border-line-control bg-surface px-3 py-2 text-center font-mono text-[14px] text-main">
                    {target?.fingerprint}
                  </span>
                  <label className="flex items-start gap-2 text-main">
                    <Checkbox
                      className="mt-0.5"
                      checked={compared}
                      onCheckedChange={(checked) => setCompared(checked)}
                    />
                    {t('I compared it on {name} and it matches.', { name })}
                  </label>
                  <span className="mt-3 block text-[12.5px] text-tertiary">
                    {t(
                      'You cannot undo what a device has already read. Removing it later stops future access only.',
                    )}
                  </span>
                </>
              ),
              confirmLabel: t('Approve'),
              confirmDisabled: !compared,
            }
          : {
              title: t('Remove {name}?', { name }),
              description:
                holders.length === 1 && !status.backup.recoveryVerifiedAt
                  ? t(
                      'This is the only device that holds the team key, and there is no confirmed recovery code. Without it, nobody can open the team key again.',
                    )
                  : t(
                      'It gets no later version of the team key. Rotate the key afterwards so that new content is closed to it. What it already read stays readable to it.',
                    ),
              confirmLabel: t('Remove'),
              destructive: true,
            })}
        onConfirm={async () => {
          if (!target) return
          if (confirming.action === 'approve')
            await api.vaultTeamApprove(teamId, target.id, target.fingerprint)
          else await api.vaultTeamRemove(teamId, target.id)
          await onChanged()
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
