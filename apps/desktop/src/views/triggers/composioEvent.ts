import { t } from '../../i18n/index.ts'

import type { AgentTriggerComposio } from '../../api/agent-trigger-types.ts'

const EVENT_SUMMARIES: Partial<Record<string, () => string>> = {
  'gmail.new_message': () => t('Runs when a new email arrives'),
  'google-calendar.event_starting_soon': () => t('Runs when a calendar event is about to start'),
  'google-calendar.event_created': () => t('Runs when a calendar event is created'),
  'google-calendar.event_updated': () => t('Runs when a calendar event changes'),
  'google-calendar.event_canceled': () => t('Runs when a calendar event is canceled'),
}

export const isKnownComposioEvent = (event: string) => Object.hasOwn(EVENT_SUMMARIES, event)

/**
 * How an email or calendar Trigger (one that wakes on an event of a connected
 * account) reads in place of a schedule. An event this build does not know is
 * still described, so a newer backend never shows a webhook's text.
 */
export function composioEventSummary(
  composio: Pick<AgentTriggerComposio, 'event' | 'config'> | undefined,
): string {
  const minutes = composio?.config?.minutesBeforeStart

  if (composio?.event === 'google-calendar.event_starting_soon' && typeof minutes === 'number') {
    return t('Runs {minutes} min before a calendar event starts', { minutes: String(minutes) })
  }
  const summary = EVENT_SUMMARIES[composio?.event ?? '']

  return summary ? summary() : t('Runs when its connected account has an event')
}

type PayloadFilter = { path: string; in?: string[]; notIn?: string[] }

const CONFIG_LINES: Partial<Record<string, (value: string) => string>> = {
  query: (query) => t('Only mail matching {query}', { query }),
  labelIds: (labels) => t('Only mail labeled {labels}', { labels }),
  calendarId: (calendar) => t('Only events on calendar {calendar}', { calendar }),
}

const FILTER_LINES: Partial<
  Record<string, { in: (values: string) => string; notIn: (values: string) => string }>
> = {
  sender_email: {
    in: (senders) => t('Only from {senders}', { senders }),
    notIn: (senders) => t('Not from {senders}', { senders }),
  },
  organizer_email: {
    in: (people) => t('Only events organized by {people}', { people }),
    notIn: (people) => t('Except events organized by {people}', { people }),
  },
}

/**
 * What narrows an email or calendar Trigger, one line each: every config field and payload
 * filter it carries. A field or path this build does not know still gets a plain line, so a
 * narrowed Trigger never reads as one that runs on every event.
 */
export function composioConditions(
  composio: AgentTriggerComposio | undefined,
  payloadFilters: PayloadFilter[] | undefined,
): string[] {
  return [
    ...Object.entries(composio?.config ?? {}).flatMap(([field, value]) => configLine(field, value)),
    ...(payloadFilters ?? []).flatMap(filterLines),
  ]
}

function configLine(field: string, raw: string | number | undefined): string[] {
  // The summary line already names the lead time.
  if (field === 'minutesBeforeStart' || raw === undefined || raw === '') return []
  const value = String(raw)
  const line = CONFIG_LINES[field]

  return [line ? line(value) : `${field}: ${value}`]
}

function filterLines(rule: PayloadFilter): string[] {
  const known = FILTER_LINES[rule.path]
  const field = rule.path
  const lines: string[] = []

  if (rule.in?.length) {
    const values = rule.in.join(', ')

    lines.push(known ? known.in(values) : t('Only when {field} is {values}', { field, values }))
  }
  if (rule.notIn?.length) {
    const values = rule.notIn.join(', ')

    lines.push(
      known ? known.notIn(values) : t('Except when {field} is {values}', { field, values }),
    )
  }

  return lines
}
