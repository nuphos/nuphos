import { describe, expect, test } from 'bun:test'

import { parseRedisUrl } from './redis-url'

describe('parseRedisUrl', () => {
  test('reads host, port, credentials and database', () => {
    expect(parseRedisUrl('redis://user:p%40ss@valkey.example:6380/2')).toEqual({
      host: 'valkey.example',
      port: 6380,
      db: 2,
      username: 'user',
      password: 'p@ss',
    })
  })

  test('defaults to port 6379 and database 0 without credentials', () => {
    expect(parseRedisUrl('redis://valkey')).toEqual({ host: 'valkey', port: 6379, db: 0 })
  })

  test('takes a password-only URL', () => {
    expect(parseRedisUrl('redis://:secret@valkey/0')).toEqual({
      host: 'valkey',
      port: 6379,
      db: 0,
      password: 'secret',
    })
  })

  test('falls back to REDIS_PASSWORD only when the URL has none', () => {
    expect(parseRedisUrl('redis://valkey', 'fallback').password).toBe('fallback')
    expect(parseRedisUrl('redis://:own@valkey', 'fallback').password).toBe('own')
  })

  test('turns on TLS for rediss://', () => {
    expect(parseRedisUrl('rediss://cache.example:6390').tls).toEqual({
      servername: 'cache.example',
    })
    expect(parseRedisUrl('redis://cache.example').tls).toBeUndefined()
  })

  test('unbrackets an IPv6 host', () => {
    expect(parseRedisUrl('redis://[::1]:6379').host).toBe('::1')
  })

  test('rejects other schemes, bad databases and unparseable values without echoing them', () => {
    expect(() => parseRedisUrl('http://valkey')).toThrow('redis:// or rediss://')
    expect(() => parseRedisUrl('redis://valkey/cache')).toThrow('database number')
    expect(() => parseRedisUrl('not a url :secret')).toThrow('ATLAS_REDIS_URL is not a valid URL')
  })
})
