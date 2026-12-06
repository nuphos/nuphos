import { Monitor } from 'lucide-react'

import { t } from '../../i18n'
import { listedAgents } from '../../lib/agentName'
import { agentDisplayName } from '../../views/settings/agentPresentation'
import { pausedBoxLabel } from '../agent/panel/runtimeControlSignOut'
import { useNewConversationRuntime } from '../agent/panel/useNewConversationRuntime'
import { StatusDot } from '../ui/status-dot'

/**
 * Where a new Bot will run, as a card, and whether there is nowhere at all. A paused or offline
 * computer still takes the Bot: its first message wakes it, so only having none blocks.
 */
export function useBotRuntimeCard(teamId: string) {
  const {
    newConversationRuntime,
    runtimeInstances,
    runtimeInstancesLoading,
    runtimeInstancesError,
  } = useNewConversationRuntime(teamId)
  const runtime = newConversationRuntime ?? listedAgents(runtimeInstances)[0]

  if (runtimeInstancesLoading) return { blocked: true, card: null }
  if (!runtime) {
    if (runtimeInstancesError) return { blocked: false, card: null }

    return {
      blocked: true,
      card: (
        <section
          role="status"
          className="space-y-1 rounded-lg border border-status-warning p-3 text-sm"
        >
          <p className="font-medium">{t('No runtime yet')}</p>
          <p className="text-secondary">
            {t('A Bot needs a runtime to run on. Add a computer in Settings › Computers first.')}
          </p>
        </section>
      ),
    }
  }
  const { local } = runtime
  const paused = pausedBoxLabel(local) !== null
  const status = paused
    ? { label: t('Paused'), tone: 'warning' as const }
    : local?.online === false
      ? { label: t('Offline'), tone: 'warning' as const }
      : { label: t('Ready'), tone: 'running' as const }

  return {
    blocked: false,
    card: (
      <section className="flex items-center gap-3 rounded-lg border border-line-control p-3 text-sm">
        <Monitor className="size-4 shrink-0 text-secondary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-tertiary">{t('Runs on')}</p>
          <p className="truncate font-medium">
            {local
              ? t('{runtime} on {computer}', {
                  runtime: agentDisplayName({
                    provider: runtime.provider,
                    label: runtime.label,
                    local,
                  }),
                  computer: local.deviceLabel,
                })
              : runtime.label}
          </p>
          {paused && (
            <p className="text-xs text-secondary">{t('Starts when you send the first message')}</p>
          )}
        </div>
        <span className="flex items-center gap-1.5 text-xs text-secondary">
          <StatusDot tone={status.tone} label={status.label} />
          {status.label}
        </span>
      </section>
    ),
  }
}
