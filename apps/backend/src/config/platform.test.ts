import { afterEach, describe, expect, test } from 'bun:test'

import { platformConfig } from './platform'

const keys = ['ATLAS_REDIS_ENABLED', 'ATLAS_REDIS_URL', 'ATLAS_REDIS_SENTINELS'] as const
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of keys) {
    const value = previous[key]

    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function redisWith(env: Partial<Record<(typeof keys)[number], string>>) {
  for (const key of keys) delete process.env[key]
  Object.assign(process.env, env)

  return platformConfig().redis
}

describe('Redis settings', () => {
  test('are off without a URL or Sentinels', () => {
    expect(redisWith({}).enabled).toBe(false)
    expect(redisWith({ ATLAS_REDIS_URL: '', ATLAS_REDIS_SENTINELS: ' , ' }).enabled).toBe(false)
  })

  test('a URL alone turns Redis on', () => {
    const redis = redisWith({ ATLAS_REDIS_URL: 'redis://valkey:6379' })

    expect(redis.enabled).toBe(true)
    expect(redis.url).toBe('redis://valkey:6379')
  })

  test('Sentinels alone turn Redis on', () => {
    expect(redisWith({ ATLAS_REDIS_SENTINELS: 'sentinel:26379' }).enabled).toBe(true)
  })

  test('the removed ATLAS_REDIS_ENABLED switch is ignored', () => {
    expect(
      redisWith({ ATLAS_REDIS_URL: 'redis://valkey', ATLAS_REDIS_ENABLED: 'false' }).enabled,
    ).toBe(true)
    expect(redisWith({ ATLAS_REDIS_ENABLED: 'true' }).enabled).toBe(false)
  })

  test('the Sentinel settings are unchanged without a URL', () => {
    const redis = redisWith({ ATLAS_REDIS_SENTINELS: 'a:26379,b:26379' })

    expect(redis.url).toBeUndefined()
    expect(redis.sentinels).toEqual(['a:26379', 'b:26379'])
  })
})
