import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cardSchedule, describesLocalRecurrence, triggerSchedule } from './triggerSchedule.ts'

const NOW = new Date('2026-10-14T12:00:00Z')
const la = (expr: string) => cardSchedule(expr, 'America/Los_Angeles', NOW)

test('a daily-time schedule leads with local time and groups common day sets', () => {
  assert.equal(la('0 16 * * 1-5'), 'Weekdays at 9:00 AM your time (16:00 UTC)')
  assert.equal(la('30 16 * * *'), 'Every day at 9:30 AM your time (16:30 UTC)')
  assert.equal(la('0 16 * * 0,6'), 'Weekends at 9:00 AM your time (16:00 UTC)')
  assert.equal(la('0 16 * * 1,3'), 'Mon, Wed at 9:00 AM your time (16:00 UTC)')
})

test('days follow the local calendar when the UTC time falls on another day', () => {
  assert.equal(la('0 2 * * 2-6'), 'Weekdays at 7:00 PM your time (02:00 UTC)')
})

test('interval schedules read as intervals', () => {
  assert.equal(la('*/30 * * * *'), 'Every 30 minutes')
  assert.equal(la('* * * * *'), 'Every minute')
  assert.equal(la('0 * * * *'), 'Every hour')
  assert.equal(la('15 */2 * * *'), 'Every 2 hours at :15')
})

test('UTC viewers see one time', () => {
  assert.equal(cardSchedule('0 16 * * 1-5', 'UTC', NOW), 'Weekdays at 16:00 UTC')
})

const taipei = (cronExpression: string) =>
  triggerSchedule({ triggerType: 'cron', cronExpression, timeZone: 'Asia/Taipei' }, 'UTC', NOW)

test('a rule kept in its own zone shows its clock as written, with the offset', () => {
  assert.equal(taipei('0 9 * * 1'), 'Mon at 09:00 UTC+8')
  assert.equal(taipei('30 8 * * 1-5'), 'Weekdays at 08:30 UTC+8')
  assert.equal(taipei('*/15 * * * *'), 'Every 15 minutes')
  assert.equal(taipei('0 */2 * * *'), 'Every 2 hours')
})

test('a UTC rule reads as the card always did', () => {
  assert.equal(
    triggerSchedule(
      { triggerType: 'cron', cronExpression: '0 16 * * 1-5' },
      'America/Los_Angeles',
      NOW,
    ),
    'Weekdays at 9:00 AM your time (16:00 UTC)',
  )
})

const zoned = (timeZone: string, now = NOW) =>
  triggerSchedule({ triggerType: 'cron', cronExpression: '0 9 * * 1', timeZone }, 'UTC', now)

test('the offset reads for zones behind UTC and for half-hour zones', () => {
  assert.equal(zoned('America/Los_Angeles'), 'Mon at 09:00 UTC-7')
  assert.equal(zoned('Asia/Kolkata'), 'Mon at 09:00 UTC+5:30')
})

test('a zone with daylight saving shows the offset in effect now', () => {
  assert.equal(zoned('America/New_York'), 'Mon at 09:00 UTC-4')
  assert.equal(zoned('America/New_York', new Date('2026-01-14T12:00:00Z')), 'Mon at 09:00 UTC-5')
})

test('a minute step that does not divide 60 is not called a steady interval', () => {
  assert.equal(cardSchedule('*/15 * * * *', 'UTC'), 'Every 15 minutes')
  assert.doesNotMatch(cardSchedule('*/7 * * * *', 'UTC'), /^Every 7 minutes$/)
})

// The rules these words hold for, so a caller knows when a next date has to stand in for them.
test('only rules with one wall clock are described as a local recurrence', () => {
  for (const expr of ['* * * * *', '*/15 * * * *', '0 * * * *', '0 */2 * * *', '0 16 * * 1-5'])
    assert.equal(describesLocalRecurrence(expr), true, expr)
  for (const expr of ['0 1 1 * *', '0 1 31 * *', '0 9,17 * * *', '*/7 * * * *', 'nonsense'])
    assert.equal(describesLocalRecurrence(expr), false, expr)
})
