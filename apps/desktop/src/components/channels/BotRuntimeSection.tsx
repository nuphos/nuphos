import { t } from '../../i18n'
import { RuntimeUsageRows } from '../../views/settings/RuntimeUsageBar'
import { AgentProviderIcon } from '../agent/panel/icons'
import { ModelSelector } from '../agent/panel/ModelSelector'
import { threadRuntimeName } from '../agent/panel/threadBadges'
import { useSessionConfig } from '../agent/panel/useSessionConfig'
import { SummaryRow, SummarySection } from '../agent/summary/ChatSummaryRows'

import type { AgentProvider } from '../../types/runtime'
import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

/**
 * Where a Bot runs and the model it answers with, in its details: the pickers its chat's composer
 * had, each opening under its row. Only the owner changes them; anyone else reads them.
 */
export function BotRuntimeSection({
  teamId,
  bot,
  runtime,
  listed,
  owned,
  readable,
}: {
  teamId: string
  bot: string
  /** The owner's control of the Bot's runtime; undefined for anyone else, or until it loads. */
  runtime: RuntimeControl | undefined
  /** The sidebar's row of the Bot, for what a teammate reads. */
  listed: { agentRuntime?: AgentProvider; runtimeId?: string; runtimeLabel?: string } | undefined
  owned: boolean
  /** Whether the viewer may read the Bot's own settings; the server hides them from other group members. */
  readable: boolean
}) {
  const model = useSessionConfig(
    readable
      ? { sessionId: bot, teamId, runtimeId: runtime?.value?.id ?? listed?.runtimeId }
      : undefined,
    false,
  )
  const provider = runtime?.value?.provider ?? listed?.agentRuntime

  if (owned && !runtime) return null

  return (
    <SummarySection title={t('Runtime')}>
      {/* The owner changes it in Edit Bot; here it is read like anyone's. */}
      <SummaryRow
        icon={<AgentProviderIcon provider={provider} className="size-3.5" />}
        label={t('Runtime')}
        note={
          [
            threadRuntimeName(provider, runtime?.value?.label ?? listed?.runtimeLabel),
            runtime?.unavailable && t('Unavailable'),
          ]
            .filter(Boolean)
            .join(' · ') || null
        }
      />
      {usage(runtime)}
      <ModelSelector
        control={model}
        disabled={!owned}
        disabledHint={owned ? undefined : t('Only the owner can change model settings.')}
        asRow
      />
    </SummarySection>
  )
}

/** #3252: what is left of each usage window, as the Task composer's runtime menu shows it, under
 *  the Runtime row. */
function usage(runtime: RuntimeControl | undefined) {
  const id = runtime?.value?.id
  const quota = id ? runtime?.quotas?.get(id) : undefined

  return (
    quota && (
      <span className="block min-w-0 pb-2">
        <RuntimeUsageRows quota={quota} fluid />
      </span>
    )
  )
}
