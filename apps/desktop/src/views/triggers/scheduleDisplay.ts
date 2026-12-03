import {
  describesLocalRecurrence,
  triggerSchedule,
} from '../../components/agent/panel/triggerSchedule.ts'
import { locale, t } from '../../i18n/index.ts'

import { nextOccurrencesAfter } from './calendar/occurrences.ts'
import { scheduleSummary } from './cron.ts'
import { utcOffsetLabel, viewerTimeZone } from './cronTime.ts'

import type { AgentTriggerComposio, AgentTriggerType } from '../../api/agent-trigger-types.ts'

export type DisplaySchedule = {
  triggerType?: AgentTriggerType
  cronExpression?: string
  timeZone?: string
  /** What an email or calendar Trigger waits for, which its own summary names. */
  composio?: AgentTriggerComposio
  /** Undefined denotes an unsaved schedule preview, not a paused trigger. */
  enabled?: boolean
}

/**
 * The actual local calendar date of a run, including DST: "12/31/2025, 8:00 PM".
 * The zone is named once above the list, so a line repeats an offset only where it has
 * left `zoneOffset` — a daylight saving change between now and that run, which the
 * dates alone would not explain.
 */
export function formatViewerRun(
  instant: Date,
  timeZone = viewerTimeZone(),
  zoneOffset?: string,
): string {
  const at = instant.toLocaleString(locale, {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  const offset = utcOffsetLabel(instant, timeZone)

  return zoneOffset && offset !== zoneOffset ? `${at} (${offset})` : at
}

/** The same run short enough to end a one-line summary: "Dec 31, 8:00 PM". */
function nextRunDate(instant: Date, timeZone: string): string {
  return instant.toLocaleString(locale, {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export type ViewerSchedule = {
  /** The line under a trigger's name. */
  text: string
  /** That line without the date, for a row that pins the date beside it instead of truncating it. */
  rule: string
  /** The next run's date, set only where the rule itself does not say when it runs. */
  nextRun?: string
}

/**
 * How a trigger's schedule reads to whoever is looking at it.
 *
 * A rule that keeps one wall clock leads with its recurrence on the viewer's clock —
 * "Weekdays at 9:00 AM your time (14:00 UTC)" — because repeating is what the trigger
 * does. A rule whose local date moves with the offset, a day of the month or several
 * hours in one field, has no such local recurrence: describing one would name a date it
 * never runs on, so it keeps its source rule and names its next run after it.
 *
 * No user timezone preference exists yet; callers can provide a viewing zone,
 * otherwise viewerTimeZone() follows the device's Intl setting.
 */
export function viewerSchedule(
  trigger: DisplaySchedule,
  timeZone = viewerTimeZone(),
  now = new Date(),
): ViewerSchedule {
  const expression = trigger.cronExpression?.trim()
  // The recurrence on the viewer's clock, or the rule in its own zone when it has none.
  const rule = triggerSchedule(trigger, timeZone, now)

  if (
    trigger.enabled === false ||
    trigger.triggerType !== 'cron' ||
    !expression ||
    describesLocalRecurrence(expression)
  )
    return { text: rule, rule }
  // A rule with no run left, such as a February 30th, keeps its rule and promises nothing.
  const next = nextOccurrencesAfter(expression, now, 1, trigger.timeZone || 'UTC').at(0)

  if (!next) return { text: rule, rule }
  const nextRun = nextRunDate(next, timeZone)

  return { text: `${rule} · ${t('Next: {time}', { time: nextRun })}`, rule, nextRun }
}

export function sourceScheduleRule(trigger: DisplaySchedule): string {
  return t('Source rule: {rule}', { rule: scheduleSummary(trigger, 'UTC') })
}
