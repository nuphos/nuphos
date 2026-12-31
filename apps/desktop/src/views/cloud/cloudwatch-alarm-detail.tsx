import { hashKey, useQuery } from '@tanstack/react-query'
import { Copy, Globe } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { api, parseAtlasError } from '../../api'
import { TimeSeriesPanel } from '../../grafana/components/TimeSeriesPanel'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { useRefreshKey } from '../../lib/query/tabQuery'

import { alarmConditionLabel, alarmStateClass, cloudWatchAlarmUrl } from './cloudwatch-alarm-format'
import { formatLogTimestamp } from './metrics-explorer-shared'
import { RangeButtons } from './metrics-explorer-widgets'

import type { DataFrame } from '../../grafana/types'
import type {
  AwsCloudWatchAlarm,
  AwsCloudWatchAlarmHistoryItem,
  AwsCloudWatchMetricData,
} from '../../types'

export function CloudWatchAlarmDetailView({
  scope,
  alarm,
  metricDataLoader,
  historyLoader,
  onCount,
  onLoading,
  refreshKey,
}: {
  /** Names the team, account and role the alarm is read through. */
  scope: string
  alarm: AwsCloudWatchAlarm
  metricDataLoader?: (
    alarm: AwsCloudWatchAlarm,
    rangeMinutes: number,
  ) => Promise<AwsCloudWatchMetricData>
  historyLoader?: (alarm: AwsCloudWatchAlarm) => Promise<AwsCloudWatchAlarmHistoryItem[]>
  onCount: (n: number) => void
  onLoading?: (loading: boolean) => void
  refreshKey: number
}) {
  const [rangeMinutes, setRangeMinutes] = useState(180)
  const canChart = alarm.kind === 'metric' && !!alarm.metricName && !!metricDataLoader
  // An alarm can be retargeted without changing its ARN. Only range changes
  // may reuse datapoints from the same metric configuration.
  const series = hashKey([
    alarm.region,
    alarm.namespace,
    alarm.metricName,
    alarm.dimensions,
    alarm.statistic,
  ])
  const metric = useQuery({
    queryKey: queryKeys.cloudWatchAlarm(scope, alarm.arn, 'metric', series, rangeMinutes),
    queryFn: () => metricDataLoader?.(alarm, rangeMinutes) ?? null,
    enabled: canChart,
    placeholderData: (previous, query) => {
      const key = query?.queryKey

      return key && key[1] === scope && key[2] === alarm.arn && key[4] === series
        ? previous
        : undefined
    },
  })
  const historyQuery = useQuery({
    queryKey: queryKeys.cloudWatchAlarm(scope, alarm.arn, 'history'),
    queryFn: () => historyLoader?.(alarm) ?? [],
    enabled: Boolean(historyLoader),
  })
  const metricData = metric.data ?? null
  const metricLoading = metric.isFetching
  const metricError = metric.error ? parseAtlasError(metric.error).message : null
  const history = historyQuery.data ?? null
  const historyError = historyQuery.error ? parseAtlasError(historyQuery.error).message : null

  useRefreshKey(
    {
      isPending: metricLoading,
      refetch: () =>
        Promise.all([canChart && metric.refetch(), historyQuery.refetch()]).then(() => ({
          error: null,
        })),
    },
    refreshKey,
    onLoading,
  )

  useEffect(() => {
    onCount(1)
  }, [onCount])

  const metricFrame = useMemo<DataFrame | null>(() => {
    if (!metricData) return null

    return {
      refId: 'alarm-metric',
      name: `${String(alarm.metricName)} (${metricData.stat})`,
      fields: [
        {
          name: 'time',
          type: 'time',
          values: metricData.datapoints.map((p) => Date.parse(p.timestamp)),
        },
        {
          name: alarm.metricName ?? 'value',
          type: 'number',
          values: metricData.datapoints.map((p) => p.value),
        },
      ],
    }
  }, [metricData, alarm.metricName])

  const dimensionEntries = Object.entries(alarm.dimensions)

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-2 border-b border-line-control flex items-center gap-3 text-[11.5px]">
        <span className={`shrink-0 font-medium ${alarmStateClass(alarm.state)}`}>
          {alarm.state}
        </span>
        <span className="text-secondary px-1.5 py-0.5 rounded bg-state-selected shrink-0">
          {alarm.region}
        </span>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(alarm.arn)}
            className="inline-flex items-center gap-1 text-tertiary hover:text-main"
            title={t('Copy alarm ARN')}
          >
            <Copy className="w-3.5 h-3.5" strokeWidth={1.8} />
            {t('Copy ARN')}
          </button>
          <button
            type="button"
            onClick={() => void api.appOpenExternal(cloudWatchAlarmUrl(alarm))}
            className="inline-flex items-center gap-1 text-tertiary hover:text-main"
          >
            <Globe className="w-3.5 h-3.5" strokeWidth={1.8} />
            {t('AWS console')}
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto scrollbar-thin px-4 py-3">
        <div className="max-w-4xl flex flex-col gap-4">
          {canChart && (
            <div className="bg-surface-canvas border border-line-control rounded-md p-3">
              <div className="flex items-center gap-2 mb-2">
                <span className="text-[13px] font-medium text-main">
                  {alarm.namespace} · {alarm.metricName}
                </span>
                <span className="text-[11.5px] text-tertiary">{alarmConditionLabel(alarm)}</span>
                <div className="ml-auto flex items-center gap-1">
                  <RangeButtons rangeMinutes={rangeMinutes} setRangeMinutes={setRangeMinutes} />
                </div>
              </div>
              {metricError ? (
                <div className="text-error text-[12px] py-6">{metricError}</div>
              ) : metricLoading && !metricFrame ? (
                <div className="text-tertiary text-[12px] py-6">{t('Loading metric…')}</div>
              ) : metricFrame ? (
                <div className="h-52 relative">
                  <TimeSeriesPanel
                    frames={[metricFrame]}
                    targets={[
                      {
                        refId: 'alarm-metric',
                        legendFormat: `${alarm.statistic ?? ''} ${alarm.metricName ?? ''}`,
                      },
                    ]}
                  />
                </div>
              ) : null}
              {alarm.threshold != null && (
                <div className="mt-1.5 text-[11.5px] text-tertiary">
                  {alarm.evaluationPeriods != null && alarm.periodSec != null
                    ? t('Threshold: {threshold} · evaluated over {periods}×{seconds}s', {
                        threshold: alarm.threshold,
                        periods: alarm.evaluationPeriods,
                        seconds: alarm.periodSec,
                      })
                    : t('Threshold: {threshold}', { threshold: alarm.threshold })}
                </div>
              )}
            </div>
          )}

          <dl className="grid grid-cols-[140px,1fr] gap-x-4 gap-y-1.5 text-[12px]">
            <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
              {t('State reason')}
            </dt>
            <dd className="text-secondary">{alarm.stateReason ?? '—'}</dd>
            <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
              {t('State changed')}
            </dt>
            <dd className="text-secondary">{alarm.stateUpdatedAt ?? '—'}</dd>
            <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
              {t('Condition')}
            </dt>
            <dd className="font-mono text-secondary">{alarmConditionLabel(alarm)}</dd>
            {dimensionEntries.length > 0 && (
              <>
                <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
                  {t('Dimensions')}
                </dt>
                <dd className="font-mono text-secondary">
                  {dimensionEntries.map(([k, v]) => (
                    <div key={k}>
                      {k} = {v}
                    </div>
                  ))}
                </dd>
              </>
            )}
            <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
              {t('Actions')}
            </dt>
            <dd className="text-secondary">
              {alarm.actionsEnabled ? t('Enabled') : t('Disabled')}
            </dd>
            {alarm.description && (
              <>
                <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
                  {t('Description')}
                </dt>
                <dd className="text-secondary">{alarm.description}</dd>
              </>
            )}
            <dt className="text-tertiary uppercase tracking-wider self-baseline text-[11px]">
              ARN
            </dt>
            <dd className="font-mono text-secondary break-all">{alarm.arn}</dd>
          </dl>

          {historyLoader && (
            <div>
              <div className="text-[11px] text-tertiary uppercase tracking-wider mb-1.5">
                {t('History (latest 50)')}
              </div>
              {historyError ? (
                <div className="text-error text-[12px]">{historyError}</div>
              ) : history === null ? (
                <div className="text-tertiary text-[12px]">{t('Loading history…')}</div>
              ) : history.length === 0 ? (
                <div className="text-tertiary text-[12px] italic">{t('No recorded history.')}</div>
              ) : (
                <div className="border border-line-control rounded bg-surface-sheet divide-y divide-line-control">
                  {history.map((h, i) => (
                    <div key={i} className="px-2.5 py-1.5 text-[11.5px] flex gap-3">
                      <span className="text-tertiary shrink-0 tabular-nums">
                        {formatLogTimestamp(h.timestamp)}
                      </span>
                      <span className="text-secondary">
                        {h.summary}
                        {h.type && h.type !== 'StateUpdate' ? (
                          <span className="text-tertiary"> · {h.type}</span>
                        ) : null}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
