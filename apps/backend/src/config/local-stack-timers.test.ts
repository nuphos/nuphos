import { afterEach, describe, expect, test } from 'bun:test'

import { agentConfig } from './agent'
import { dashboardsConfig } from './dashboards'
import { LOCAL_STACK_TIMERS, localStackTimers } from './local-stack-timers'
import { webhooksConfig } from './webhooks'

const keys = ['NODE_ENV', 'NUPHOS_LOCAL_STACK'] as const
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of keys) {
    const value = previous[key]

    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

const env = (nodeEnv: string, localStack: string | undefined) => {
  process.env.NODE_ENV = nodeEnv
  if (localStack === undefined) delete process.env.NUPHOS_LOCAL_STACK
  else process.env.NUPHOS_LOCAL_STACK = localStack
}

describe('local stack timers', () => {
  test('a local stack gets the fast preset', () => {
    env('development', 'true')

    expect(localStackTimers()).toBe(LOCAL_STACK_TIMERS)
    expect(agentConfig().turnOfflineGraceMs).toBe(20_000)
    expect(agentConfig().sessionReattachDelaysMs).toEqual([0, 1_000, 2_000, 5_000, 10_000, 15_000])
    expect(agentConfig().tunnelHeartbeatMs).toBe(2_000)
    expect(agentConfig().tunnelIdleTimeoutMs).toBe(6_000)
    expect(dashboardsConfig().scheduleSweepMs).toBe(2_000)
    expect(webhooksConfig().firstRetryMs).toBe(1_000)
  })

  for (const [nodeEnv, localStack] of [
    ['production', 'true'],
    ['development', undefined],
    ['development', 'false'],
  ] as const)
    test(`${nodeEnv} with NUPHOS_LOCAL_STACK=${String(localStack)} keeps the defaults`, () => {
      env(nodeEnv, localStack)

      expect(localStackTimers()).toBeUndefined()
      expect(agentConfig().turnOfflineGraceMs).toBe(60_000)
      expect(agentConfig().sessionReattachDelaysMs).toEqual([
        0, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000,
      ])
      expect(agentConfig().tunnelHeartbeatMs).toBeUndefined()
      expect(agentConfig().tunnelIdleTimeoutMs).toBeUndefined()
      expect(dashboardsConfig().scheduleSweepMs).toBe(60_000)
      expect(webhooksConfig().firstRetryMs).toBe(10_000)
    })
})
