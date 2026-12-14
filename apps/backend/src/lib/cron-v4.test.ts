import { readFileSync } from 'node:fs'

import { describe, expect, setDefaultTimeout, test } from 'bun:test'

import { isValidCronExpression, nextCronRuns } from './cron'
import { parseV4CronExpression } from './cron-v4'

type Runs = {
  next: string[]
  prev: string[]
}

type Fixture = {
  expression: string
  /** What `isValidCronExpression` returned on cron-parser 4.9.0. */
  valid: boolean
  /** Runs by time zone, when 4.9.0 could parse the expression at all. */
  runs?: Record<string, Runs>
}

// An expression 4.9.0 gave up on walks 10,000 days per run before it throws,
// which can take over 4s on a busy CI runner.
setDefaultTimeout(30_000)

const fixtures = JSON.parse(
  readFileSync(new URL('cron-v4.fixtures.json', import.meta.url), 'utf8'),
) as {
  from: string
  cases: Fixture[]
}

/** The same walk the fixtures were recorded with on cron-parser 4.9.0. */
function runs(
  expression: string,
  timeZone: string,
  direction: 'next' | 'prev',
  count: number,
): string[] {
  const interval = parseV4CronExpression(expression, {
    currentDate: new Date(fixtures.from),
    tz: timeZone,
  })
  const result: string[] = []

  for (let index = 0; index < count; index++) {
    try {
      result.push(interval[direction]().toDate().toISOString())
    } catch {
      result.push('error')
      break
    }
  }

  return result
}

describe('cron-parser 4.9.0 compatibility', () => {
  for (const fixture of fixtures.cases) {
    test(`${JSON.stringify(fixture.expression)} is read as 4.9.0 read it`, () => {
      expect(isValidCronExpression(fixture.expression)).toBe(fixture.valid)
      if (!fixture.runs) {
        expect(() => parseV4CronExpression(fixture.expression)).toThrow()

        return
      }
      for (const [timeZone, expected] of Object.entries(fixture.runs)) {
        expect(runs(fixture.expression, timeZone, 'next', expected.next.length)).toEqual(
          expected.next,
        )
        expect(runs(fixture.expression, timeZone, 'prev', expected.prev.length)).toEqual(
          expected.prev,
        )
      }
    })
  }

  test('previews schedules cron-parser 5 would reject as duplicates', () => {
    expect(nextCronRuns('0 0 * * 0,7', 2)).toHaveLength(2)
    expect(nextCronRuns('0 9 * * 1-5,1', 2)).toHaveLength(2)
    expect(nextCronRuns('0 9 * * MON,1L,1L', 2)).toHaveLength(2)
    expect(nextCronRuns('0 9 L * 5L,5L', 2)).toHaveLength(2)
    expect(nextCronRuns('0 9 * * 0L,7L', 2)).toHaveLength(2)
  })

  test('rejects ? outside the day fields, which the scheduler cannot fire', () => {
    expect(isValidCronExpression('0 0 * ? *')).toBe(false)
    expect(isValidCronExpression('? 0 * * *')).toBe(false)
    expect(isValidCronExpression('0 ? * * *')).toBe(false)
    expect(isValidCronExpression('0 0 ? * MON')).toBe(true)
  })
})
