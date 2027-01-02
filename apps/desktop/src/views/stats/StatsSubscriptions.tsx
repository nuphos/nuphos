import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { useRuntimeInstances } from '../../hooks/useRuntimeInstances'
import { useRuntimeQuotas } from '../../hooks/useRuntimeQuotas'
import { useThisComputer } from '../../hooks/useThisComputer'
import { t } from '../../i18n'
import { signedOutHere } from '../../lib/agentName'
import {
  quotaLeftPercent,
  quotaNote,
  quotaWindowLine,
  quotaWindowTone,
} from '../../lib/runtimeQuota'
import { agentName, agentRunsOn } from '../settings/agentPresentation'
import { QUOTA_FILL_CLASS, QUOTA_LABEL_CLASS } from '../settings/runtimePresentation'
import { ResetsIn } from '../settings/RuntimeUsageBar'

export function StatsSubscriptions({ teamId }: { teamId: string }) {
  const catalog = useRuntimeInstances(teamId)
  const quotas = useRuntimeQuotas(teamId)
  const computer = useThisComputer()
  const instances = catalog.instances.filter((instance) => !signedOutHere(instance))

  if (catalog.loading) return <p className="text-sm text-tertiary">{t('Loading...')}</p>
  if (catalog.error) return <p className="text-sm text-tertiary">{t('Could not load runtimes')}</p>
  if (!instances.length) return <p className="text-sm text-tertiary">{t('No runtimes yet.')}</p>

  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] items-start gap-4">
      {instances.map((instance) => {
        const quota = quotas.get(instance.id)
        const windows = quota?.available ? quota.windows : []

        return (
          <section key={instance.id} className="rounded-xl border border-line-control p-4">
            <div className="mb-1 flex items-center gap-2 text-sm font-medium text-main">
              <AgentProviderIcon provider={instance.provider} className="size-4" />
              {agentName(instance)}
            </div>
            <p className="mb-4 text-xs text-tertiary">
              {agentRunsOn(instance, computer, quota)}
              {quota?.plan ? ` · ${quota.plan}` : ''}
            </p>
            {!windows.length && (
              <p className="text-xs text-tertiary">{quotaNote(quota) ?? t('No data yet')}</p>
            )}
            <div className="space-y-4">
              {windows.map((window) => {
                const left = Math.max(0, Math.min(100, 100 - window.usedPercent))
                const tone = quotaWindowTone(window)

                return (
                  <div key={window.id} title={quotaWindowLine(window, new Date())}>
                    <div className="mb-2 flex items-center justify-between gap-4 text-xs text-secondary">
                      <span>{window.label}</span>
                      <span className={QUOTA_LABEL_CLASS[tone]}>
                        {tone === 'exhausted'
                          ? t('Limit')
                          : t('{percent}% left', { percent: quotaLeftPercent(window) })}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div
                        role="progressbar"
                        aria-label={`${agentName(instance)} · ${window.label}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={left}
                        className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-sunken"
                      >
                        <div
                          className={`h-full rounded-full ${tone === 'ok' ? 'bg-action-primary' : QUOTA_FILL_CLASS[tone]}`}
                          style={{ width: `${String(left)}%` }}
                        />
                      </div>
                      <ResetsIn resetsAt={window.resetsAt} />
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
