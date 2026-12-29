import clsx from 'clsx'
import { useRef } from 'react'

import { t } from '../../i18n'
import {
  formatManagedMinutes,
  formatManagedResetDate,
  meetingUsageBreakdown,
} from '../../lib/managedConnectorFormat'
import { usageTone } from '../../lib/runtimeQuota'
import { CATALOG } from '../addIntegrationCatalog'
import { QUOTA_FILL_CLASS } from '../settings/runtimePresentation'

import { ConnectorInfoHeader } from './ConnectorInfoPage'
import { GoogleMeetAutoJoinSection } from './GoogleMeetAutoJoinSection'
import { useEscapeToExit } from './useEscapeToExit'

import type { GoogleMeetManagedConnectorView } from '../../types'

export function GoogleMeetInfoView({
  teamId,
  connector,
  onExit,
  onOpenCalendarConnector,
}: {
  teamId: string
  connector?: GoogleMeetManagedConnectorView
  onExit?: () => void
  onOpenCalendarConnector: () => void
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEscapeToExit(onExit, rootRef)

  const resolved: GoogleMeetManagedConnectorView = connector ?? {
    id: 'google-meet',
    name: 'Google Meet',
    status: 'not_configured',
  }
  const catalogItem = CATALOG.flatMap((category) => category.items).find(
    (item) => item.key === 'google-meet',
  )
  const badge =
    resolved.status === 'included' || resolved.status === 'exhausted' ? t('Included') : undefined
  const description =
    catalogItem?.description ??
    t('Join live Google Meet calls with your Bots and auto-join from your calendar.')

  return (
    <div
      ref={rootRef}
      data-connector-detail
      className="connector-quiet-focus flex-1 min-h-0 overflow-y-auto scrollbar-thin selectable"
    >
      <div className="w-full px-8 pb-8 pt-2">
        <ConnectorInfoHeader
          provider="google-meet"
          providerLabel={resolved.name}
          description={description}
          badge={badge}
        />
        <GoogleMeetUsageSection connector={resolved} />
        {resolved.status !== 'not_configured' && (
          <GoogleMeetAutoJoinSection
            teamId={teamId}
            onOpenCalendarConnector={onOpenCalendarConnector}
          />
        )}
      </div>
    </div>
  )
}

function GoogleMeetUsageSection({ connector }: { connector: GoogleMeetManagedConnectorView }) {
  const { status, meetingUsage } = connector

  if ((status === 'included' || status === 'exhausted') && meetingUsage) {
    const { capped, usedPct, remainingMinutes } = meetingUsageBreakdown(meetingUsage)
    const usedText = formatManagedMinutes(meetingUsage.usedMinutes)
    const budgetText = capped ? formatManagedMinutes(meetingUsage.includedMinutes ?? 0) : ''
    const resetDate = formatManagedResetDate(meetingUsage.resetsAt)
    const exhausted = status === 'exhausted'
    const tone = exhausted ? 'exhausted' : usageTone(usedPct)

    return (
      <section className="mt-8 space-y-4">
        <div className="rounded-xl border border-line-control/70 bg-surface p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12.5px]">
            <span className="font-medium tabular-nums text-main">
              {capped
                ? t('{used} of {budget} min used', { used: usedText, budget: budgetText })
                : t('{used} min used this month', { used: usedText })}
            </span>
            <span className="text-[12px] text-tertiary">
              {t('Resets {date} (UTC)', { date: resetDate })}
            </span>
          </div>

          {capped && (
            <div
              role="progressbar"
              aria-valuenow={Math.round(usedPct)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="mt-2.5 flex h-1 w-full overflow-hidden rounded-full bg-surface-sunken"
            >
              {usedPct > 0 && (
                <div
                  style={{ width: `${String(usedPct)}%` }}
                  className={clsx(
                    'h-full transition-all',
                    tone === 'ok' ? 'bg-[rgb(var(--color-text-primary))]' : QUOTA_FILL_CLASS[tone],
                  )}
                />
              )}
            </div>
          )}

          <dl className="mt-5 space-y-3 border-t border-line-control/55 pt-4">
            <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Status')}</dt>
              <dd className="flex items-center gap-1.5 text-[12.5px] leading-5 text-main">
                <span
                  className={clsx(
                    'h-1.5 w-1.5 flex-none rounded-full',
                    exhausted ? QUOTA_FILL_CLASS.exhausted : 'bg-success',
                  )}
                />
                {exhausted ? t('Monthly limit reached') : t('Included')}
              </dd>
            </div>
            {capped && (
              <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
                <dt className="text-[12px] leading-5 text-tertiary">{t('Remaining')}</dt>
                <dd className="text-[12.5px] leading-5 tabular-nums text-main">
                  {t('{minutes} min', { minutes: formatManagedMinutes(remainingMinutes) })}
                </dd>
              </div>
            )}
            <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-4">
              <dt className="text-[12px] leading-5 text-tertiary">{t('Access')}</dt>
              <dd className="text-[12.5px] leading-5 text-main">
                {t('Included · no API key needed')}
              </dd>
            </div>
          </dl>
        </div>

        {exhausted && (
          <p className="text-[12.5px] leading-relaxed text-secondary">
            {t('Your included meeting minutes are used up. Usage resets on {date} (UTC).', {
              date: resetDate,
            })}
          </p>
        )}
      </section>
    )
  }

  return (
    <section className="mt-8">
      <div className="rounded-xl border border-line-control/70 bg-surface p-5 text-[12.5px] leading-relaxed text-secondary">
        <p>
          {t(
            'Set RECALL_API_KEY and RECALL_WEBHOOK_SECRET on your server to let Bots join Google Meet calls.',
          )}
        </p>
      </div>
    </section>
  )
}
