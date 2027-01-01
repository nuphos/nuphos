import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { INLINE_LINK } from '../../components/ui/inline-link'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { teamKeyQuery, vaultStatusQuery } from '../../lib/query/vault'

import { LoadFailed, SectionHeader } from './shared'
import { TeamKeyDevices } from './TeamKeyDevices'
import { Backup, RecoveryCodeDialog, UseRecoveryCodeDialog } from './TeamKeyRecovery'
import { NoTeam } from './TeamPageSections'
import { badge } from './styles'
import { vaultCard } from './VaultDevices'
import { ThisComputer } from './VaultSection'

import type { AtlasTeam } from '../../types'
import type { TeamKeyStatus, VaultStatus } from '../../types/vault'

const TEAM_KEY_DOCS_URL = 'https://docs.nuphos.ai/security/vault#team-key'

/** Settings → Encryption: who holds the team key, and the way back to it. It encrypts nothing itself. */
export function EncryptionSection({
  team,
  userId,
}: {
  team: AtlasTeam | undefined
  userId: string
}) {
  const teamId = team?.id ?? ''
  const vault = useQuery(vaultStatusQuery(userId))
  const teamKey = useQuery({ ...teamKeyQuery(teamId), enabled: Boolean(teamId) })

  if (!team) return <NoTeam />
  // Only a failed first read: one failing later must not unmount an open recovery code, shown once.
  const failed = [vault, teamKey].filter((query) => query.isLoadingError)
  const version = teamKey.data?.version

  return (
    <div>
      <SectionHeader
        title={t('Encryption')}
        description={t('The team key, and the devices and computers that hold it.')}
      />
      <div className={`${vaultCard} mb-6`}>
        <p className="flex items-center gap-2 text-[13px] text-main">
          {t('Team key')}
          {version != null && <span className={badge}>{t('Version {version}', { version })}</span>}
        </p>
        <p className="mt-1 text-[12.5px] text-tertiary">
          {t(
            'Every device and computer that reads end-to-end encrypted content holds a copy of this key, and each one is approved by hand. Setting up the team key does not turn on end-to-end encryption.',
          )}{' '}
          <button
            type="button"
            className={INLINE_LINK}
            onClick={() => void api.appOpenExternal(TEAM_KEY_DOCS_URL)}
          >
            {t('Learn more')}
          </button>
        </p>
      </div>
      {failed.length > 0 ? (
        <LoadFailed
          message={t('Couldn’t load the team key.')}
          onRetry={() => failed.forEach((query) => void query.refetch())}
        />
      ) : vault.data && teamKey.data ? (
        <TeamKey
          key={teamId}
          team={team}
          userId={userId}
          vault={vault.data}
          status={teamKey.data}
        />
      ) : (
        <p className="text-[12.5px] text-tertiary">{t('Loading…')}</p>
      )}
    </div>
  )
}

function TeamKey({
  team,
  userId,
  vault,
  status,
}: {
  team: AtlasTeam
  userId: string
  vault: VaultStatus
  status: TeamKeyStatus
}) {
  const queryClient = useQueryClient()
  const isAdmin = team.role === 'ADMINISTRATOR'
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.teamKey(team.id) })
  const [code, setCode] = useState<string | null>(null)
  const makeCode = async () => setCode(await api.vaultTeamSetRecovery(team.id))
  const run = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSettled: refresh,
    onError: (err) => toast.apiError(t('Could not update the team key'), err),
  })
  const inVault = vault.devices.find((d) => d.id === vault.thisDeviceId)
  const own = status.recipients.find((r) => r.id === status.thisRecipientId)
  const missing = status.version === null

  return (
    <>
      <ThisComputer userId={userId} mine={inVault} first={!vault.devices.length} />
      {missing && (
        <div className={`${vaultCard} mb-6`}>
          <p className="text-[13px] text-main">{t('This team has no team key yet.')}</p>
          <p className="mt-1 text-[12.5px] text-tertiary">
            {isAdmin
              ? t('Create it on a computer in your vault. You save a recovery code right after.')
              : t('A team administrator creates it. You can then request access.')}
          </p>
          {isAdmin && inVault?.state === 'enrolled' && (
            <Button
              type="button"
              size="sm"
              className="mt-3"
              disabled={run.isPending}
              onClick={() =>
                run.mutate(async () => {
                  await api.vaultTeamRotate(team.id)
                  await makeCode()
                })
              }
            >
              {t('Create team key')}
            </Button>
          )}
        </div>
      )}
      {!missing && own?.state === 'pending' && (
        <WaitingForKey
          teamId={team.id}
          recipientId={own.id}
          fingerprint={own.fingerprint}
          withCode={isAdmin && status.recipients.some((r) => r.kind === 'recovery')}
          onApproved={refresh}
        />
      )}
      {!missing && own?.state === 'approved' && !status.holds && (
        <p role="alert" className={`${vaultCard} mb-6 text-[12.5px] text-warning`}>
          {t(
            'This computer was approved but cannot open the team key. Remove it below, then request access again.',
          )}
        </p>
      )}
      {!missing && status.rotationRequired && (
        <div className={`${vaultCard} mb-6`}>
          <p className="text-[13px] text-warning">{t('The team key needs a new version.')}</p>
          <p className="mt-1 text-[12.5px] text-tertiary">
            {t(
              'A device or recovery code that was removed or replaced still has the current one. A new version closes new content to it; what it already read stays readable to it.',
            )}{' '}
            {!status.holds && t('Do this on a device that holds the team key.')}
          </p>
          {status.holds && (
            <Button
              type="button"
              size="sm"
              className="mt-3"
              disabled={run.isPending}
              onClick={() => run.mutate(() => api.vaultTeamRotate(team.id))}
            >
              {t('Rotate key')}
            </Button>
          )}
        </div>
      )}
      {!missing && (
        <TeamKeyDevices
          teamId={team.id}
          userId={userId}
          isAdmin={isAdmin}
          vault={vault}
          status={status}
          onChanged={refresh}
        />
      )}
      {!missing && isAdmin && (
        <Backup status={status} busy={run.isPending} onNewCode={() => run.mutate(makeCode)} />
      )}
      {code !== null && (
        <RecoveryCodeDialog
          teamId={team.id}
          teamName={team.name}
          code={code}
          onClose={() => {
            setCode(null)
            void refresh()
          }}
        />
      )}
    </>
  )
}

/** This computer's own request: the fingerprint to compare, or an administrator's way in by code. */
function WaitingForKey({
  teamId,
  recipientId,
  fingerprint,
  withCode,
  onApproved,
}: {
  teamId: string
  recipientId: string
  fingerprint: string
  withCode: boolean
  onApproved: () => Promise<void>
}) {
  const [entering, setEntering] = useState(false)

  return (
    <div className={`${vaultCard} mb-6`}>
      <p className="text-[13px] text-main">{t('This computer waits for the team key.')}</p>
      <p className="mt-1 text-[12.5px] text-tertiary">
        {t(
          'Ask a team administrator to approve it and to check that they see this same fingerprint:',
        )}
      </p>
      <p className="mt-2 font-mono text-[13px] text-main">{fingerprint}</p>
      {withCode && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="mt-3"
          onClick={() => setEntering(true)}
        >
          {t('Use recovery code…')}
        </Button>
      )}
      {entering && (
        <UseRecoveryCodeDialog
          onClose={() => setEntering(false)}
          onSubmit={async (code) => {
            await api.vaultTeamApproveWithCode(teamId, recipientId, fingerprint, code)
            await onApproved()
          }}
        />
      )}
    </div>
  )
}
