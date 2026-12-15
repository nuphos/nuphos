import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { AudioLines, Lock } from 'lucide-react'

import { openInApp } from '../../app/workspace/openInApp'
import { Button } from '../../components/ui/button'
import { useTeamRole } from '../../hooks/useTeamRole'
import { t } from '../../i18n'
import { voiceUsageQuery } from '../../lib/query/voice'
import { quotaWindowTone } from '../../lib/runtimeQuota'

import { QUOTA_LABEL_CLASS } from './runtimePresentation'
import { QuotaBar } from './RuntimeUsageBar'

import type { VoiceUsage } from '../../types/voice-call'
import type { ReactNode } from 'react'

/** The month rolls over at midnight UTC, so the date is read in UTC too. */
function resetDate(resetsAt: string) {
  return new Date(resetsAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

/** The month's minutes as a usage window, so the bar drains and colours like every other. */
function voiceWindow(usage: VoiceUsage, limitSeconds: number) {
  return {
    id: 'voice',
    label: t('Voice minutes'),
    usedPercent: limitSeconds > 0 ? (usage.usedSeconds / limitSeconds) * 100 : 100,
    resetsAt: usage.resetsAt,
  }
}

/**
 * The team's live voice minutes this month, under the runtimes' usage. Hidden when the
 * server offers no live voice; without a subscription it stays, so the feature can be found.
 */
export function VoiceMinutesRow({ teamId }: { teamId: string }) {
  const { data: usage } = useQuery(voiceUsageQuery(teamId))
  const isAdmin = useTeamRole(teamId) === 'ADMINISTRATOR'

  if (!usage?.available) return null

  return <VoiceMinutes teamId={teamId} usage={usage} isAdmin={isAdmin} />
}

export function VoiceMinutes({
  teamId,
  usage,
  isAdmin,
}: {
  teamId: string
  usage: VoiceUsage
  isAdmin: boolean
}) {
  // Only an administrator changes the plan, and only where the server bills.
  const canChange = isAdmin && usage.billingUrl !== null
  const openPlan = () => openInApp(`/teams/${encodeURIComponent(teamId)}/settings/billing`)

  if (!usage.subscribed) {
    return (
      <Row
        icon={<Lock className="h-3.5 w-3.5" />}
        title={canChange ? undefined : t('Ask a team administrator to subscribe.')}
      >
        <span className="min-w-0 flex-1 truncate text-tertiary">{t('Needs a subscription')}</span>
        <span className="w-24 text-right text-tertiary">—</span>
        <span className="w-24" />
        <span className="flex w-24 justify-end">
          {canChange && (
            <Button size="xs" onClick={openPlan}>
              {t('Subscribe')}
            </Button>
          )}
        </span>
      </Row>
    )
  }

  if (usage.limitSeconds === null) {
    return (
      <Row icon={<AudioLines className="h-3.5 w-3.5" />}>
        <span className="min-w-0 flex-1 truncate text-tertiary">{t('No monthly limit')}</span>
        <span className="w-24 text-right tabular-nums text-main">
          {t('{used} min used', { used: Math.floor(usage.usedSeconds / 60) })}
        </span>
        <Resets usage={usage} />
        <span className="w-24" />
      </Row>
    )
  }

  const window = voiceWindow(usage, usage.limitSeconds)
  const tone = quotaWindowTone(window)
  const action = { ok: null, warning: t('Manage plan'), exhausted: t('Change plan') }[tone]
  const value = t('{used} / {limit} min', {
    used: Math.floor(usage.usedSeconds / 60),
    limit: Math.floor(usage.limitSeconds / 60),
  })

  return (
    <Row
      icon={<AudioLines className="h-3.5 w-3.5" />}
      title={
        action && !isAdmin && usage.billingUrl !== null
          ? t('Only team administrators can change the plan.')
          : undefined
      }
    >
      <QuotaBar
        window={window}
        label={t('Voice minutes remaining')}
        className="h-1.5 min-w-0 flex-1"
      />
      <span
        className={clsx(
          'w-24 text-right tabular-nums',
          tone === 'ok' ? 'text-main' : QUOTA_LABEL_CLASS[tone],
        )}
      >
        {tone === 'exhausted' ? t('Limit') : value}
      </span>
      <Resets usage={usage} />
      <span className="w-24 text-right">
        {action && canChange && (
          <button type="button" onClick={openPlan} className="text-link hover:underline">
            {action}
          </button>
        )}
      </span>
    </Row>
  )
}

function Resets({ usage }: { usage: VoiceUsage }) {
  return (
    <span className="w-24 whitespace-nowrap text-tertiary">
      {t('Resets {date}', { date: resetDate(usage.resetsAt) })}
    </span>
  )
}

function Row({ icon, title, children }: { icon: ReactNode; title?: string; children: ReactNode }) {
  return (
    <div
      title={title}
      className="flex items-center gap-4 border-t border-line-control/60 px-3 py-2.5 text-[12px]"
    >
      <span className="flex w-40 shrink-0 items-center gap-2 text-[13px] font-medium text-main">
        <span className="text-secondary">{icon}</span>
        {t('Voice minutes')}
      </span>
      {children}
    </div>
  )
}
