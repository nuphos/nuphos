import { expect, test } from 'bun:test'

import { config } from '@/config'

import { redisQuota } from './device-login-quota'

test('the limit is counted without Redis', async () => {
  const enabled = config.redis.enabled

  config.redis.enabled = false
  try {
    for (let i = 0; i < 20; i++) expect(await redisQuota('quota-test', 20, 3600)).toBe(true)
    expect(await redisQuota('quota-test', 20, 3600)).toBe(false)
  } finally {
    config.redis.enabled = enabled
  }
})
