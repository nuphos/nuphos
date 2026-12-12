import { afterEach, describe, expect, test } from 'bun:test'

import { agentConfig } from './agent'

const keys = [
  'NODE_ENV',
  'NUPHOS_LOCAL_STACK',
  'NUPHOS_TURN_OFFLINE_GRACE_MS',
  'NUPHOS_SESSION_REATTACH_DELAYS_MS',
  'NUPHOS_TUNNEL_HEARTBEAT_MS',
  'NUPHOS_TUNNEL_IDLE_TIMEOUT_MS',
] as const
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of keys) {
    const value = previous[key]

    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const shortened = (nodeEnv: string) => {
  process.env.NODE_ENV = nodeEnv
  process.env.NUPHOS_LOCAL_STACK = 'true'
  process.env.NUPHOS_TURN_OFFLINE_GRACE_MS = '20000'
  process.env.NUPHOS_SESSION_REATTACH_DELAYS_MS = '0,1000,2000'

  return agentConfig()
}

describe('agent host away timers', () => {
  test('a local stack may shorten them', () => {
    const config = shortened('development')

    expect(config.turnOfflineGraceMs).toBe(20_000)
    expect(config.sessionReattachDelaysMs).toEqual([0, 1_000, 2_000])
  })

  test('production keeps the defaults', () => {
    const config = shortened('production')

    expect(config.turnOfflineGraceMs).toBe(60_000)
    expect(config.sessionReattachDelaysMs).toEqual([0, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000])
  })

  test('a malformed delay list keeps the default', () => {
    shortened('development')
    process.env.NUPHOS_SESSION_REATTACH_DELAYS_MS = '0,soon,2000'

    expect(agentConfig().sessionReattachDelaysMs).toEqual([
      0, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000,
    ])
  })
})

describe('runtime tunnel timers', () => {
  const set = (nodeEnv: string) => {
    process.env.NODE_ENV = nodeEnv
    process.env.NUPHOS_LOCAL_STACK = 'true'
    process.env.NUPHOS_TUNNEL_HEARTBEAT_MS = '1000'
    process.env.NUPHOS_TUNNEL_IDLE_TIMEOUT_MS = '5000'

    return agentConfig()
  }

  test('a local stack may shorten them', () => {
    const config = set('development')

    expect(config.tunnelHeartbeatMs).toBe(1_000)
    expect(config.tunnelIdleTimeoutMs).toBe(5_000)
  })

  test('production leaves them to the tunnel', () => {
    const config = set('production')

    expect(config.tunnelHeartbeatMs).toBeUndefined()
    expect(config.tunnelIdleTimeoutMs).toBeUndefined()
  })

  for (const localStack of [undefined, 'false'])
    test(`development without a local stack (${String(localStack)}) leaves them to the tunnel`, () => {
      set('development')
      if (localStack) process.env.NUPHOS_LOCAL_STACK = localStack
      else delete process.env.NUPHOS_LOCAL_STACK

      const config = agentConfig()

      expect(config.tunnelHeartbeatMs).toBeUndefined()
      expect(config.tunnelIdleTimeoutMs).toBeUndefined()
    })

  test('a local stack refuses a value out of bounds at startup', () => {
    set('development')
    process.env.NUPHOS_TUNNEL_HEARTBEAT_MS = '0'

    expect(() => agentConfig()).toThrow()
  })

  test('unset leaves them to the tunnel', () => {
    set('development')
    delete process.env.NUPHOS_TUNNEL_HEARTBEAT_MS

    expect(agentConfig().tunnelHeartbeatMs).toBeUndefined()
  })
})
