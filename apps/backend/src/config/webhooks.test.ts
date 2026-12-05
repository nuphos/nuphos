import { afterEach, describe, expect, test } from 'bun:test'

import { webhooksConfig } from './webhooks'

const keys = ['NODE_ENV', 'NUPHOS_LOCAL_STACK', 'NUPHOS_WEBHOOK_FIRST_RETRY_MS'] as const
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of keys) {
    const value = previous[key]

    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const set = (nodeEnv: string) => {
  process.env.NODE_ENV = nodeEnv
  process.env.NUPHOS_LOCAL_STACK = 'true'
  process.env.NUPHOS_WEBHOOK_FIRST_RETRY_MS = '1000'

  return webhooksConfig()
}

describe('webhook first retry', () => {
  test('a local stack may retry sooner', () => {
    expect(set('development').firstRetryMs).toBe(1_000)
  })

  test('production waits 10 s', () => {
    expect(set('production').firstRetryMs).toBe(10_000)
  })

  for (const localStack of [undefined, 'false'])
    test(`development without a local stack (${String(localStack)}) waits 10 s`, () => {
      set('development')
      if (localStack) process.env.NUPHOS_LOCAL_STACK = localStack
      else delete process.env.NUPHOS_LOCAL_STACK

      expect(webhooksConfig().firstRetryMs).toBe(10_000)
    })

  test('a local stack refuses a value out of bounds at startup', () => {
    set('development')
    for (const value of ['499', '10001']) {
      process.env.NUPHOS_WEBHOOK_FIRST_RETRY_MS = value

      expect(() => webhooksConfig()).toThrow()
    }
  })

  test('unset waits 10 s', () => {
    set('development')
    delete process.env.NUPHOS_WEBHOOK_FIRST_RETRY_MS

    expect(webhooksConfig().firstRetryMs).toBe(10_000)
  })
})
