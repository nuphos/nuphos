import { t } from '../../i18n/index.ts'

import type { AgentTriggerComposio } from '../../api/agent-trigger-types.ts'

const EVENT_SUMMARIES: Partial<Record<string, () => string>> = {
  'gmail.new_message': () => t('Runs when a new email arrives'),
  'google-calendar.event_starting_soon': () => t('Runs when a calendar event is about to start'),
  'google-calendar.event_created': () => t('Runs when a calendar event is created'),
  'google-calendar.event_updated': () => t('Runs when a calendar event changes'),
  'google-calendar.event_canceled': () => t('Runs when a calendar event is canceled'),
}

/**
 * How an email or calendar Trigger (one that wakes on an event of a connected
 * account) reads in place of a schedule. An event this build does not know is
 * still described, so a newer backend never shows a webhook's text.
 */
export function composioEventSummary(composio: AgentTriggerComposio | undefined): string {
  const minutes = composio?.config?.minutesBeforeStart

  if (composio?.event === 'google-calendar.event_starting_soon' && typeof minutes === 'number') {
    return t('Runs {minutes} min before a calendar event starts', { minutes: String(minutes) })
  }
  const summary = EVENT_SUMMARIES[composio?.event ?? '']

  return summary ? summary() : t('Runs when its connected account has an event')
}
