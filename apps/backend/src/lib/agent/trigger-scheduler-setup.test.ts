import { expect, test } from 'bun:test'

import { config } from '@/config'

import { buildBullMQConnection } from './trigger-scheduler-setup'

test('BullMQ connects to ATLAS_REDIS_URL instead of the Sentinels', () => {
  const saved = { ...config.redis }

  config.redis.url = 'rediss://queue.example:6390/1'
  // REDIS_PASSWORD belongs to the Sentinels; the URL carries its own credentials.
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- fake fixture, never sent anywhere
  config.redis.password = 'sentinel-only'
  config.redis.sentinels = ['sentinel:26379']

  try {
    expect(buildBullMQConnection()).toEqual({
      host: 'queue.example',
      port: 6390,
      db: 1,
      tls: { servername: 'queue.example' },
    })
  } finally {
    Object.assign(config.redis, saved)
  }
})

test('BullMQ without a URL or Sentinels fails at startup', () => {
  const saved = { ...config.redis }

  config.redis.url = undefined
  config.redis.sentinels = []

  try {
    expect(() => buildBullMQConnection()).toThrow('ATLAS_REDIS_URL')
  } finally {
    Object.assign(config.redis, saved)
  }
})
