import { afterEach, describe, expect, test } from 'bun:test'

import {
  isValidCronExpression,
  isValidTimeZone,
  nextCronRun,
  nextCronRuns,
  parseUtcCron,
} from './cron'

const originalTz = process.env.TZ

afterEach(() => {
  process.env.TZ = originalTz
})

describe('cron', () => {
  test('keeps an imported local clock schedule across daylight saving changes', () => {
    const winter = parseUtcCron('0 9 * * *', new Date('2026-01-15T00:00:00Z'), 'Europe/Warsaw')
      .next()
      .toDate()
    const summer = parseUtcCron('0 9 * * *', new Date('2026-07-15T00:00:00Z'), 'Europe/Warsaw')
      .next()
      .toDate()

    expect(winter.toISOString()).toBe('2026-01-15T08:00:00.000Z')
    expect(summer.toISOString()).toBe('2026-07-15T07:00:00.000Z')
    expect(isValidTimeZone('Europe/Warsaw')).toBe(true)
    expect(isValidTimeZone('Invented/Timezone')).toBe(false)
  })
  test('evaluates in UTC whatever the host zone', () => {
    for (const tz of ['UTC', 'Asia/Taipei', 'America/Los_Angeles']) {
      process.env.TZ = tz
      const next = nextCronRun('0 9 * * *', new Date('2026-09-23T10:00:00Z'))

      expect(next.toISOString()).toBe('2026-09-24T09:00:00.000Z')
    }
  })

  test('previews upcoming runs as UTC instants', () => {
    const runs = nextCronRuns('30 1 * * *', 2)

    expect(runs).toHaveLength(2)
    for (const run of runs) expect(run).toMatch(/T01:30:00\.000Z$/)
  })

  test('accepts only the 5-field form', () => {
    expect(isValidCronExpression('0 9 * * 1-5')).toBe(true)
    expect(isValidCronExpression('0 0 9 * * 1-5')).toBe(false)
    expect(isValidCronExpression('0 25 * * *')).toBe(false)
  })

  test('rejects hashed fields the scheduler cannot run', () => {
    for (const expression of ['H 0 * * *', 'H/5 * * * *', '0 H(0-3) * * *', '0 0 H * *']) {
      expect(isValidCronExpression(expression)).toBe(false)
    }
    expect(isValidCronExpression('0 9 * * THU')).toBe(true)
    expect(isValidCronExpression('0 9 * * mon,thu')).toBe(true)
  })

  test('runs the spread schedule at its leading second', () => {
    const next = nextCronRun('17 0 9 * * *', new Date('2026-09-23T10:00:00Z'))

    expect(next.toISOString()).toBe('2026-09-24T09:00:17.000Z')
  })

  test('finds the previous run for missed-run detection', () => {
    const prev = parseUtcCron('0 9 * * 1-5', new Date('2026-09-28T08:00:00Z'), 'Asia/Taipei')
      .prev()
      .toDate()

    expect(prev.toISOString()).toBe('2026-09-28T01:00:00.000Z')
  })

  test('previews upcoming runs in the schedule time zone', () => {
    expect(nextCronRuns('0 9 * * *', 1, 'Asia/Taipei')[0]).toMatch(/T01:00:00\.000Z$/)
    expect(nextCronRuns('not a cron', 3)).toEqual([])
  })
})
