import { afterAll, describe, expect, setSystemTime, test } from 'bun:test'

import { config } from '@/config'
import { consumePairQuota, consumeQuota } from '@/lib/download-handoff-rate-limit'

// The clock is process-wide: left frozen, every later suite's timers stall.
afterAll(() => setSystemTime())

describe('quotas without Redis', () => {
  test('Redis is disabled in this suite', () => {
    expect(config.redis.enabled).toBe(false)
  })

  test('a single window allows up to its limit, then limits until it resets', async () => {
    setSystemTime(new Date('2026-12-01T00:00:00Z'))
    const window = { key: 'test:single', limit: 3, windowSeconds: 60 }

    for (let i = 0; i < 3; i++) expect(await consumeQuota(window)).toBe('allowed')
    expect(await consumeQuota(window)).toBe('limited')

    setSystemTime(new Date('2026-12-01T00:01:00Z'))
    expect(await consumeQuota(window)).toBe('allowed')
  })

  test('a pair is consumed together, and a limited request spends neither window', async () => {
    setSystemTime(new Date('2026-12-01T00:00:00Z'))
    const ip = { key: 'test:pair:ip', limit: 30, windowSeconds: 3600 }
    const first = { key: 'test:pair:a', limit: 2, windowSeconds: 86_400 }
    const second = { key: 'test:pair:b', limit: 2, windowSeconds: 86_400 }

    expect(await consumePairQuota(ip, first)).toBe('allowed')
    expect(await consumePairQuota(ip, first)).toBe('allowed')
    for (let i = 0; i < 5; i++) expect(await consumePairQuota(ip, first)).toBe('limited')

    // The refused requests above did not count against the shared window.
    for (let i = 0; i < 2; i++) expect(await consumePairQuota(ip, second)).toBe('allowed')
    expect(await consumePairQuota(ip, second)).toBe('limited')
  })

  test('the per-IP window limits requests spread across many addresses', async () => {
    setSystemTime(new Date('2026-12-01T00:00:00Z'))
    const ip = { key: 'test:spread:ip', limit: 30, windowSeconds: 3600 }
    const results = []

    for (let i = 0; i < 36; i++) {
      results.push(
        await consumePairQuota(ip, {
          key: `test:spread:${String(i)}`,
          limit: 10,
          windowSeconds: 86_400,
        }),
      )
    }

    expect(results.filter((result) => result === 'allowed')).toHaveLength(30)
    expect(results.slice(30)).toEqual(Array<string>(6).fill('limited'))
  })

  test('the local dev stack is not limited', async () => {
    const window = { key: 'test:local-stack', limit: 1, windowSeconds: 3600 }

    config.localStack = true
    try {
      for (let i = 0; i < 3; i++) expect(await consumeQuota(window)).toBe('allowed')
    } finally {
      config.localStack = false
    }
    expect(await consumeQuota(window)).toBe('allowed')
    expect(await consumeQuota(window)).toBe('limited')
  })
})
