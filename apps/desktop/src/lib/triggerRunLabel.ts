import { t } from '../i18n/index.ts'

import type { AgentConversationTriggerRun, AgentTriggerRunKind } from '../api'

const KIND_LABELS: Record<AgentTriggerRunKind, { label: string; description: string }> = {
  scheduled: { label: t('Scheduled'), description: t('Fired by this trigger schedule') },
  webhook: { label: t('Webhook'), description: t('Fired by an external webhook') },
  event: { label: t('Event'), description: t('Fired by an email or calendar event') },
  manual: { label: t('Manual'), description: t('Fired by hand from Nuphos') },
}

export type TriggerRunLabel = { label: string; description: string }

/**
 * What to show beside a run in a Trigger's run list.
 *
 * Runs of one trigger share their owner, and usually their title too, so how
 * the run started is the thing that tells them apart. Returns null when there
 * is nothing to say — a conversation that is not a run, or a run stamped
 * before the kind was recorded, where naming a kind would be a guess.
 */
export function triggerRunLabel(
  run: AgentConversationTriggerRun | undefined,
): TriggerRunLabel | null {
  // A legacy stamp may carry a kind this table no longer names.
  const label = run?.kind ? (KIND_LABELS[run.kind] as TriggerRunLabel | undefined) : undefined

  return label ?? null
}
