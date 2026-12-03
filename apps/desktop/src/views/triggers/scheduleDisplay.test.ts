import assert from 'node:assert/strict'
import test from 'node:test'

import { nextOccurrencesAfter } from './calendar/occurrences.ts'
import { formatViewerRun, viewerSchedule } from './scheduleDisplay.ts'

const trigger = (cronExpression: string, timeZone = 'UTC') => ({
  triggerType: 'cron' as const,
  cronExpression,
  timeZone,
})
const now = new Date('2026-01-15T00:00:00Z')
const summary = (value: Parameters<typeof viewerSchedule>[0], zone?: string, at?: Date): string =>
  viewerSchedule(value, zone, at).text

test('a monthly UTC rule keeps that rule and adds the exact Taipei date', () => {
  const shown = viewerSchedule(trigger('0 1 1 * *'), 'Asia/Taipei', now)

  assert.equal(shown.text, 'Runs on day 1 of each month at 01:00 UTC · Next: Feb 1, 9:00 AM')
  assert.equal(shown.rule, 'Runs on day 1 of each month at 01:00 UTC')
  assert.equal(shown.nextRun, 'Feb 1, 9:00 AM', 'a narrow row pins this date beside the rule')
  assert.doesNotMatch(shown.text, /3\/1\/2026|Mar 1/)
  assert.doesNotMatch(shown.text, /Source rule:/)
})

const allTimes = (value: ReturnType<typeof trigger>, zone: string, at: Date) =>
  Array.from({ length: 3 }, () => {
    const text = summary(value, zone, at)
    const [next] = nextOccurrencesAfter(value.cronExpression, at, 1, value.timeZone)

    at = next

    return text
  }).join('; ')

test('negative offsets cross month and year boundaries without inventing day 1', () => {
  const text = allTimes(trigger('0 1 1 * *'), 'America/New_York', new Date('2025-12-15T00:00Z'))

  assert.match(text, /Next: Dec 31, 8:00 PM/)
  assert.match(text, /Next: Jan 31, 8:00 PM/)
  assert.match(text, /Next: Feb 28, 8:00 PM/)
})

test('a daily or weekly rule leads with the recurrence on the viewer clock', () => {
  assert.equal(
    summary(trigger('0 14 * * 1-5'), 'America/New_York', now),
    'Weekdays at 9:00 AM your time (14:00 UTC)',
  )
  assert.equal(
    summary(trigger('0 1 * * 1'), 'America/New_York', new Date('2026-01-16T00:00Z')),
    'Sun at 8:00 PM your time (01:00 UTC)',
    'a rule whose local day shifts names the local day, not the UTC one',
  )
  assert.equal(
    viewerSchedule(trigger('0 9 * * *'), 'Asia/Taipei', now).nextRun,
    undefined,
    'a recurrence leaves the next run to the row, in days',
  )
})

test('a non-UTC source rule is described in its own zone', () => {
  assert.equal(
    summary(trigger('0 9 * * 1', 'America/New_York'), 'Asia/Taipei', now),
    'Mon at 09:00 UTC-5',
  )
  assert.equal(
    summary(trigger('0 9 1 * *', 'America/New_York'), 'Asia/Taipei', now),
    'Runs on day 1 of each month at 09:00 America/New_York · Next: Feb 1, 10:00 PM',
  )
})

test('month-end skips and leap years come from the actual scheduler parser', () => {
  assert.deepEqual(
    nextOccurrencesAfter('0 1 31 * *', now, 3).map((d) => d.toISOString()),
    ['2026-01-31T01:00:00.000Z', '2026-03-31T01:00:00.000Z', '2026-05-31T01:00:00.000Z'],
  )
  assert.equal(
    nextOccurrencesAfter('0 1 29 2 *', now, 1)[0].toISOString(),
    '2028-02-29T01:00:00.000Z',
  )
})

test('unsupported description syntax still gets an exact date; invalid syntax keeps its fallback', () => {
  assert.match(summary(trigger('0 1 1 * 1'), 'Asia/Kolkata', now), /· Next: Jan 19, 6:30 AM$/)
  assert.equal(summary(trigger('nonsense'), 'Asia/Taipei', now), 'Runs on schedule nonsense (UTC)')
  assert.equal(summary({ triggerType: 'webhook' }), 'Runs when its webhook receives a request')
})

test('paused triggers show their rule without suggesting future execution', () => {
  const paused = { ...trigger('0 1 1 * *'), enabled: false }
  const shown = viewerSchedule(paused, 'Asia/Taipei', now)

  assert.equal(shown.text, 'Runs on day 1 of each month at 01:00 UTC')
  assert.equal(shown.nextRun, undefined)
  assert.match(
    summary(trigger('0 1 1 * *'), 'Asia/Taipei', now),
    /· Next: Feb 1, 9:00 AM$/,
    'unsaved previews still show their next occurrence',
  )
})

test('frequent recurrences read the same in any zone and name no date', () => {
  for (const [expression, recurrence] of [
    ['* * * * *', 'Every minute'],
    ['*/5 * * * *', 'Every 5 minutes'],
    ['0 * * * *', 'Every hour'],
    ['15 */2 * * *', 'Every 2 hours at :15'],
  ]) {
    assert.equal(summary(trigger(expression), 'Asia/Taipei', now), recurrence)
  }
  assert.equal(
    summary(trigger('0 9,17 * * *'), 'Asia/Taipei', now),
    'Runs on schedule 0 9,17 * * * (UTC) · Next: Jan 15, 5:00 PM',
    'two clocks in one field have no single local recurrence',
  )
  assert.match(
    summary(trigger('*/7 * * * *'), 'UTC', now),
    /^Runs on schedule \*\/7/,
    'non-divisor steps must not claim a uniform interval',
  )
})

test('run lines carry an offset only where it leaves the one named above them', () => {
  assert.equal(
    formatViewerRun(new Date('2026-01-01T01:00Z'), 'America/New_York'),
    '12/31/2025, 8:00 PM',
  )
  assert.equal(
    formatViewerRun(new Date('2026-03-07T09:00Z'), 'America/Los_Angeles', 'UTC-8'),
    '3/7/2026, 1:00 AM',
  )
  assert.equal(
    formatViewerRun(new Date('2026-03-09T09:00Z'), 'America/Los_Angeles', 'UTC-8'),
    '3/9/2026, 2:00 AM (UTC-7)',
    'a run past a daylight saving change says so',
  )
})
