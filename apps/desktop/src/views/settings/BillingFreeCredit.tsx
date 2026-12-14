import clsx from 'clsx'
import { AlertCircle, AlertTriangle, Lock } from 'lucide-react'

import {
  GIFT_MODEL_NAME,
  GIFT_USD,
  creditBoxes,
  creditLeftPercent,
  creditTone,
  formatCredit,
} from '../../components/agent/panel/creditNotice'
import { usePickerFixes } from '../../components/agent/panel/usePickerFixes'
import { Button } from '../../components/ui/button'
import { useRuntimeInstances } from '../../hooks/useRuntimeInstances'
import { useRuntimeQuotas } from '../../hooks/useRuntimeQuotas'
import { useTeamMemberList } from '../../hooks/useTeamMemberList'
import { t } from '../../i18n'

import { canManage } from './agentPresentation'
import { CARD } from './BillingParts'
import { computerOwner, ownerName } from './computerOwner'
import { QUOTA_FILL_CLASS, QUOTA_LABEL_CLASS } from './runtimePresentation'
import { useAgentDevices } from './useAgentDevices'

import type { AgentDevice } from '../../api/device-types'
import type { FreeCredit } from '../../components/agent/panel/creditNotice'
import type { TeamMember } from '../../types/team'

/** Who may connect a model on the Box: the viewer, someone named, or those who manage it. */
export type CreditConnect = { kind: 'can'; run: () => void } | { kind: 'ask'; owner: string | null }

/**
 * The free model credit a team's first Box came with, one card per Box that reports it. Those
 * who cannot see that Box's OpenCode get no reading of it, so they see nothing; nor does anyone
 * until the reading lands.
 */
export function FreeCreditCards({ teamId, isAdmin }: { teamId: string; isAdmin: boolean }) {
  const { instances } = useRuntimeInstances(teamId)
  const quotas = useRuntimeQuotas(teamId)
  const boxes = creditBoxes(instances, quotas)
  const { list } = useAgentDevices(() => 0, `credit:${teamId}`, {
    teamId,
    enabled: boxes.length > 0,
  })
  const members = useTeamMemberList(teamId, boxes.length > 0)
  // The composer banner's own Connect a model: the Box OpenCode's sign-in.
  const { fixes, dialogs } = usePickerFixes({ teamId, isTeamAdmin: isAdmin, open: false })

  if (boxes.length === 0) return null

  return (
    <>
      {boxes.map(({ instance, box, credit }) => {
        const device = list?.devices.find(({ deviceId }) => deviceId === instance.local?.deviceId)
        const connect = creditConnect(device, members, () =>
          fixes.run({ kind: 'signIn', instance }),
        )

        return <FreeCreditCard key={instance.id} box={box} credit={credit} connect={connect} />
      })}
      {dialogs}
    </>
  )
}

/** As the banner gates it: only those who manage the Box sign its agent in. */
function creditConnect(
  device: AgentDevice | undefined,
  members: readonly TeamMember[] | null,
  run: () => void,
): CreditConnect | null {
  if (!device) return null
  if (canManage(device)) return { kind: 'can', run }
  const owner = computerOwner(device)

  return { kind: 'ask', owner: owner ? ownerName(owner, members) : null }
}

export function FreeCreditCard({
  box,
  credit,
  connect,
}: {
  box: string
  credit: FreeCredit
  /** Null until the viewer's say over the Box is known. */
  connect: CreditConnect | null
}) {
  const tone = creditTone(credit)
  const left = creditLeftPercent(credit)
  const amount = formatCredit(credit.remainingUsd)

  return (
    <section className={CARD} aria-label={t('Free model credit')}>
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="font-semibold text-main">{t('Free model credit')}</h2>
        <span className="ml-auto tabular-nums text-tertiary">
          <span className={clsx('font-semibold', QUOTA_LABEL_CLASS[tone] || 'text-main')}>
            {amount}
          </span>{' '}
          {t('of {total} left', { total: formatCredit(credit.limitUsd ?? GIFT_USD) })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={t('Free credit remaining')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-valuetext={t('{amount} left', { amount })}
        // The card is sunken already: the track takes the canvas, or the red of a spent credit.
        className={clsx(
          'h-1.5 overflow-hidden rounded-full',
          tone === 'exhausted' ? 'bg-error/30' : 'bg-surface-canvas',
        )}
      >
        <div
          className={clsx('h-full rounded-full', QUOTA_FILL_CLASS[tone])}
          style={{ width: `${String(left)}%` }}
        />
      </div>
      {tone === 'warning' && (
        <p className="flex items-center gap-2 text-warning">
          <AlertTriangle size={14} className="shrink-0" />
          {t('Running low. Connect a model of your own to keep the computer’s OpenCode answering.')}
        </p>
      )}
      {tone === 'exhausted' && (
        <p className="flex items-center gap-2 text-error">
          <AlertCircle size={14} className="shrink-0" />
          {t('Used up. {box}’s free model can’t answer anymore.', { box })}
        </p>
      )}
      <p className="text-[12px] text-tertiary">
        {t('A one-time credit for OpenCode on {box}, using {model}. It doesn’t reset.', {
          box,
          model: GIFT_MODEL_NAME,
        })}
      </p>
      {tone !== 'ok' && connect?.kind === 'can' && (
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            size="sm"
            variant={tone === 'exhausted' ? 'primary' : 'secondary'}
            onClick={connect.run}
          >
            {t('Connect a model')}
          </Button>
          <span className="text-[12px] text-tertiary">
            {t('Opens OpenCode’s sign-in on {box}.', { box })}
          </span>
        </div>
      )}
      {tone !== 'ok' && connect?.kind === 'ask' && (
        <p className="flex items-center gap-2 text-[12px] text-tertiary">
          <Lock size={13} className="shrink-0" />
          {connect.owner
            ? t('Only {name} can connect a model on {box}.', { name: connect.owner, box })
            : t('Only those who manage {box} can connect a model on it.', { box })}
        </p>
      )}
    </section>
  )
}
