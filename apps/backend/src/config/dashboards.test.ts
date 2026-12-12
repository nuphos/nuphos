import { afterEach, describe, expect, test } from 'bun:test'

import { dashboardsConfig } from './dashboards'

const keys = ['NODE_ENV', 'NUPHOS_LOCAL_STACK', 'NUPHOS_DASHBOARD_SCHEDULE_SWEEP_MS'] as const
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
  process.env.NUPHOS_DASHBOARD_SCHEDULE_SWEEP_MS = '2000'

  return dashboardsConfig()
}

describe('dashboard schedule sweep', () => {
  test('a local stack may sweep more often', () => {
    expect(set('development').scheduleSweepMs).toBe(2_000)
  })

  test('production sweeps once a minute', () => {
    expect(set('production').scheduleSweepMs).toBe(60_000)
  })

  for (const localStack of [undefined, 'false'])
    test(`development without a local stack (${String(localStack)}) sweeps once a minute`, () => {
      set('development')
      if (localStack) process.env.NUPHOS_LOCAL_STACK = localStack
      else delete process.env.NUPHOS_LOCAL_STACK

      expect(dashboardsConfig().scheduleSweepMs).toBe(60_000)
    })

  test('a local stack refuses a value out of bounds at startup', () => {
    set('development')
    for (const value of ['999', '60001']) {
      process.env.NUPHOS_DASHBOARD_SCHEDULE_SWEEP_MS = value

      expect(() => dashboardsConfig()).toThrow()
    }
  })

  test('unset sweeps once a minute', () => {
    set('development')
    delete process.env.NUPHOS_DASHBOARD_SCHEDULE_SWEEP_MS

    expect(dashboardsConfig().scheduleSweepMs).toBe(60_000)
  })
})
