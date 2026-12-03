import { expect, test } from 'bun:test'

import { expireWindows, usageFromRateLimit } from './runtime-rate-limit'

test('Claude Code limits become the usage API shape', () => {
  expect(
    usageFromRateLimit({
      unifiedWindows: {
        five_hour: { utilization: 0.55, resetsAt: 1_800_000_000, status: 'allowed' },
        seven_day: { utilization: 0.43, resetsAt: 1_800_500_000 },
      },
    }),
  ).toEqual({
    five_hour: { utilization: 55, resets_at: '2027-01-15T08:00:00.000Z' },
    seven_day: { utilization: 43, resets_at: '2027-01-21T02:53:20.000Z' },
  })
})

test('a window the account does not have is left out', () => {
  expect(usageFromRateLimit({ unifiedWindows: { seven_day: { utilization: 0.02 } } })).toEqual({
    seven_day: { utilization: 2, resets_at: null },
  })
  expect(usageFromRateLimit({ status: 'allowed' })).toEqual({})
})

test('a window that has reset since the report reads as unused', () => {
  const usage = {
    five_hour: { utilization: 55, resets_at: '2026-12-03T10:00:00.000Z' },
    seven_day: { utilization: 43, resets_at: '2026-12-08T10:00:00.000Z' },
  }

  expect(expireWindows(usage, Date.parse('2026-12-03T11:00:00.000Z'))).toEqual({
    five_hour: { utilization: 0, resets_at: null },
    seven_day: usage.seven_day,
  })
})
