import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { useObservability } from '@/lib/test/doubles/observability'
import { useRedis } from '@/lib/test/doubles/redis'

import { reissueFreeBox } from './box-first-team'

import type { ReissueDeps } from './box-first-team'
import type { NuphosTeam } from '@/lib/identity'

const events: string[] = []
const levels: string[] = []

useObservability({
  logEvent: (level, event) => {
    events.push(event)
    levels.push(level)
  },
})

// One claim store for every replica, as Redis is: the first claim of a key wins until reset.
const claimed = new Set<string>()

useRedis({
  claimRun: (key: string) => {
    if (claimed.has(key)) return Promise.resolve(false)
    claimed.add(key)

    return Promise.resolve(true)
  },
})

const saved = { ...config.box }
const savedBackendUrl = config.agent.publicBackendUrl
const USER = 'u1'
const team = (id: string, ownerID: string) => ({ id, ownerID }) as NuphosTeam

/** Deps with no plan and no computer; `started` records each start. */
function deps(over: Partial<ReissueDeps> = {}) {
  const started: string[] = []

  return {
    started,
    deps: {
      ownPlan: () => Promise.resolve(false),
      computers: () => Promise.resolve(0),
      // Exactly these arguments: no option, so no OpenRouter key comes with the Box.
      create: (...args: Parameters<ReissueDeps['create']>) => {
        started.push(JSON.stringify(args))

        return Promise.resolve()
      },
      ...over,
    } satisfies ReissueDeps,
  }
}

beforeEach(() => {
  events.length = 0
  levels.length = 0
  claimed.clear()
  config.box.instabox = { apiKey: 'ibk_test' }
  config.box.defaultVcpuLimit = 2
  config.box.defaultMonthlyHours = 50
  config.agent.publicBackendUrl = 'https://backend.test'
})

afterEach(() => {
  Object.assign(config.box, saved)
  config.agent.publicBackendUrl = savedBackendUrl
  delete config.box.defaultMonthlyHours
})

describe('free Box reissue', () => {
  test('a user with no computer gets the free Box of the one team they own', async () => {
    const { started, deps: d } = deps()

    await reissueFreeBox(USER, [team('t1', USER), team('t2', 'someone else')], d)
    expect(started).toEqual([JSON.stringify(['u1', 't1', 'Computer 1'])])
    expect(events).toEqual(['agent.box.free_reissued'])
  })

  test('a user with a computer, or a team with a Box, gets none', async () => {
    const { started, deps: d } = deps({ computers: () => Promise.resolve(1) })

    await reissueFreeBox(USER, [team('t1', USER)], d)
    expect(started).toEqual([])
  })

  test('a team with a plan of its own gets none', async () => {
    const { started, deps: d } = deps({ ownPlan: () => Promise.resolve(true) })

    await reissueFreeBox(USER, [team('t1', USER)], d)
    expect(started).toEqual([])
  })

  test('a user owning no team or two teams gets none', async () => {
    const { started, deps: d } = deps()

    await reissueFreeBox(USER, [team('t2', 'someone else')], d)
    await reissueFreeBox(USER, [team('t1', USER), team('t3', USER)], d)
    expect(started).toEqual([])
  })

  test('without the free allowance nothing starts', async () => {
    delete config.box.defaultMonthlyHours
    const { started, deps: d } = deps()

    await reissueFreeBox(USER, [team('t1', USER)], d)
    expect(started).toEqual([])
  })

  test('apps listing teams at once start one Box, tried once an hour', async () => {
    const { started, deps: d } = deps()

    await Promise.all([1, 2, 3].map(() => reissueFreeBox(USER, [team('t1', USER)], d)))
    expect(started).toEqual([JSON.stringify(['u1', 't1', 'Computer 1'])])
  })

  test('a failed check is logged, never thrown', async () => {
    const { started, deps: d } = deps({ computers: () => Promise.reject(new Error('db down')) })

    await reissueFreeBox(USER, [team('t1', USER)], d)
    expect(started).toEqual([])
    expect(events).toEqual(['agent.box.free_reissue_failed'])
    expect(levels).toEqual(['error'])
  })

  test('a plan that refuses the start is logged as info, not as an error', async () => {
    const refusal = new AppError(402, 'box_vcpu_limit', 'hours used')
    const { deps: d } = deps({ create: () => Promise.reject(refusal) })

    await reissueFreeBox(USER, [team('t1', USER)], d)
    expect(events).toEqual(['agent.box.free_reissue_failed'])
    expect(levels).toEqual(['info'])
  })
})
