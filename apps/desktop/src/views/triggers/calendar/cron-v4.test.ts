import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { parseV4CronExpression } from './cron-v4.ts'
import { cronOccurrencesInRange, nextOccurrencesAfter } from './occurrences.ts'

type Runs = {
  next: string[]
  prev: string[]
}

type Fixture = {
  expression: string
  valid: boolean
  /** Runs by time zone, when cron-parser 4.9.0 could parse the expression at all. */
  runs?: Record<string, Runs>
}

// The same fixtures as the backend's src/lib/cron-v4.fixtures.json, recorded on cron-parser 4.9.0.
const fixtures = JSON.parse(
  readFileSync(new URL('cron-v4.fixtures.json', import.meta.url), 'utf8'),
) as {
  from: string
  cases: Fixture[]
}
const from = new Date(fixtures.from)

function prevRuns(expression: string, timeZone: string, count: number): string[] {
  const interval = parseV4CronExpression(expression, { currentDate: from, tz: timeZone })
  const result: string[] = []

  for (let index = 0; index < count; index++) {
    try {
      result.push(interval.prev().toDate().toISOString())
    } catch {
      result.push('error')
      break
    }
  }

  return result
}

for (const fixture of fixtures.cases) {
  test(`calendar reads ${JSON.stringify(fixture.expression)} as cron-parser 4.9.0 did`, () => {
    if (!fixture.runs) {
      assert.throws(() => parseV4CronExpression(fixture.expression))
      assert.deepEqual(nextOccurrencesAfter(fixture.expression, from, 3), [])

      return
    }
    for (const [timeZone, expected] of Object.entries(fixture.runs)) {
      const found = !expected.next.includes('error')
      const upcoming = nextOccurrencesAfter(
        fixture.expression,
        from,
        expected.next.length,
        timeZone,
      )

      // The upcoming-runs list is empty when 4.9.0 could not find every run.
      assert.deepEqual(
        upcoming.map((date) => date.toISOString()),
        found ? expected.next : [],
      )
      assert.deepEqual(prevRuns(fixture.expression, timeZone, expected.prev.length), expected.prev)
      if (found) {
        const end = new Date(new Date(expected.next.at(-1) ?? 0).getTime() + 1)
        const inRange = cronOccurrencesInRange(
          fixture.expression,
          new Date(from.getTime() + 1),
          end,
          timeZone,
        )

        assert.deepEqual(
          inRange.map((date) => date.toISOString()),
          expected.next,
        )
      }
    }
  })
}
