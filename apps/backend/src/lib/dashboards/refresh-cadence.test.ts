import { describe, expect, test } from 'bun:test'

import { nextScheduledRefresh } from './refresh-cadence'

describe('nextScheduledRefresh', () => {
  const after = new Date('2026-09-23T10:00:00Z')

  test('fires at 00:00 UTC', () => {
    expect(nextScheduledRefresh('daily', after).toISOString()).toBe('2026-09-24T00:00:00.000Z')
    expect(nextScheduledRefresh('weekly', after).toISOString()).toBe('2026-09-28T00:00:00.000Z')
    expect(nextScheduledRefresh('monthly', after).toISOString()).toBe('2026-10-01T00:00:00.000Z')
  })
})
