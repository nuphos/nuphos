import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'

import { config } from '@/config'
import { useObservability } from '@/lib/test/doubles/observability'
import { useRedis } from '@/lib/test/doubles/redis'

import { IDLE_PAUSE_MS, assertFreeAllowance, monthStart, vcpuHours } from './box-free'
import { deleteUnstartedFreeBoxes, sweepFreeBoxes } from './box-free-sweep'

import type { FreeDeleteDeps, FreeSweepDeps } from './box-free-sweep'

const events: string[] = []

useObservability({
  logEvent: (_level, event) => {
    events.push(event)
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
const now = Date.parse('2026-11-18T12:00:00Z')
const at = (iso: string) => new Date(`2026-11-${iso}Z`)

beforeEach(() => {
  events.length = 0
  claimed.clear()
  config.box.instabox = { apiKey: 'ibk_test' }
  config.box.defaultVcpuLimit = 2
  config.box.defaultMonthlyHours = 50
})

afterEach(() => {
  Object.assign(config.box, saved)
  delete config.box.defaultMonthlyHours
})

describe('free Box hours', () => {
  test('the month starts at midnight UTC on the first', () => {
    expect(new Date(monthStart(now)).toISOString()).toBe('2026-11-01T00:00:00.000Z')
  })

  test('the reading before the window holds until the first sample in it', () => {
    const from = at('18T00:00:00').getTime()
    const rows = [
      { usedVcpus: 0, at: at('18T01:00:00') },
      { usedVcpus: 4, at: at('18T03:00:00') },
    ]

    // 2 vCPU for 1 h, nothing for 2 h, 4 vCPU for 1 h.
    expect(
      vcpuHours({ usedVcpus: 2, at: at('17T00:00:00') }, rows, from, from + 4 * 3_600_000),
    ).toBe(6)
    expect(vcpuHours(null, [], from, from + 3_600_000)).toBe(0)
  })
})

const used = (hours: number) => () => Promise.resolve(hours)

describe('free Box allowance', () => {
  test('a second Box is refused, a start within the hours is not', async () => {
    await expect(assertFreeAllowance('t1', 1, true, now, used(0))).rejects.toMatchObject({
      status: 402,
      code: 'box_vcpu_limit',
    })
    await assertFreeAllowance('t1', 0, true, now, used(99))
    await assertFreeAllowance('t1', 1, false, now, used(99))
  })

  test('a start after the month’s hours is refused until the next month', async () => {
    const refused = assertFreeAllowance('t1', 1, false, now, used(100))

    await expect(refused).rejects.toMatchObject({ status: 402, code: 'box_vcpu_limit' })
    await expect(refused).rejects.toThrow(/50 hours this month.*2026-12-01/)
  })

  test('a blocked owner is refused even with hours left', async () => {
    const blocked = () => Promise.resolve(true)

    await expect(assertFreeAllowance('t1', 0, true, now, used(0), blocked)).rejects.toMatchObject({
      status: 403,
      code: 'free_box_blocked',
    })
  })

  test('without the setting nothing is refused', async () => {
    delete config.box.defaultMonthlyHours
    await assertFreeAllowance('t1', 3, true, now, used(1_000))
  })
})

function deps(over: Partial<FreeSweepDeps> = {}) {
  const paused: string[] = []
  const noted: string[] = []

  return {
    paused,
    noted,
    deps: {
      running: () =>
        Promise.resolve([
          { teamId: 'free', userId: 'u1', deviceId: 'idle' },
          { teamId: 'free', userId: 'u1', deviceId: 'recent' },
          { teamId: 'free', userId: 'u1', deviceId: 'silent-turn' },
          { teamId: 'free', userId: 'u1', deviceId: 'unjoined' },
          { teamId: 'paid', userId: 'u2', deviceId: 'paid-idle' },
        ]),
      subscribed: () => Promise.resolve(new Set(['paid'])),
      monthVcpuHours: () => Promise.resolve(10),
      usedAt: (_userId: string, deviceId: string) =>
        Promise.resolve(
          (
            {
              idle: now - IDLE_PAUSE_MS,
              recent: now - 60_000,
              'silent-turn': now - 2 * IDLE_PAUSE_MS,
              'paid-idle': 0,
            } as Record<string, number | undefined>
          )[deviceId],
        ),
      // An agent mid-turn whose tool has printed nothing for longer than the idle time.
      busy: (_teamId: string, _userId: string, deviceId: string) =>
        Promise.resolve(deviceId === 'silent-turn'),
      pause: (_userId: string, deviceId: string) => {
        paused.push(deviceId)

        return Promise.resolve()
      },
      noteUsage: (teamId: string) => {
        noted.push(teamId)
      },
      ...over,
    } satisfies FreeSweepDeps,
  }
}

describe('free Box sweep', () => {
  test('pauses a free Box nobody used for the idle time, and none with an agent mid-turn', async () => {
    const { deps: d, paused, noted } = deps()

    await sweepFreeBoxes(now, d)
    expect(paused).toEqual(['idle'])
    expect(noted).toEqual(['free'])
    expect(events).toEqual(['agent.box.free_paused'])
  })

  test('pauses every running free Box once the hours are used', async () => {
    const { deps: d, paused } = deps({ monthVcpuHours: () => Promise.resolve(100) })

    await sweepFreeBoxes(now, d)
    expect(paused).toEqual(['idle', 'recent', 'silent-turn', 'unjoined'])
  })

  test('two replicas sweeping at once pause an idle Box once and note its usage once', async () => {
    const { deps: d, paused, noted } = deps()

    await Promise.all([sweepFreeBoxes(now, d), sweepFreeBoxes(now, d)])
    expect(paused).toEqual(['idle'])
    expect(noted).toEqual(['free'])
  })

  test('does nothing without the setting', async () => {
    delete config.box.defaultMonthlyHours
    const { deps: d, paused } = deps()

    await sweepFreeBoxes(now, d)
    expect(paused).toEqual([])
  })
})

function deleteDeps(over: Partial<FreeDeleteDeps> = {}) {
  const deleted: string[] = []
  const windows: [string, number, number][] = []
  const recorded: [string, string, number][] = []

  return {
    deleted,
    recorded,
    windows,
    deps: {
      created: () =>
        Promise.resolve([
          { teamId: 'unused', userId: 'u1', deviceId: 'unused-box' },
          { teamId: 'ran', userId: 'u2', deviceId: 'ran-box' },
          { teamId: 'paid', userId: 'u3', deviceId: 'paid-box' },
          { teamId: 'starting', userId: 'u4', deviceId: 'starting-box' },
        ]),
      subscribed: () => Promise.resolve(new Set(['paid'])),
      // Started on its own outside Nuphos, so no sample shows it yet.
      running: () =>
        Promise.resolve([{ teamId: 'starting', userId: 'u4', deviceId: 'starting-box' }]),
      ranVcpuHours: (teamId: string, from: number, to: number) => {
        windows.push([teamId, from, to])

        return Promise.resolve(teamId === 'ran' ? 0.5 : 0)
      },
      teamRunning: () => Promise.resolve(false),
      lease: (_teamId, fn) => fn(),
      kill: () => Promise.resolve(),
      retireVaultKeys: async (_userId: string, _deviceId: string, kill: () => Promise<void>) => {
        await kill()

        return true
      },
      delete: (_userId: string, deviceId: string) => {
        deleted.push(deviceId)

        return Promise.resolve()
      },
      record: (teamId: string, deviceId: string, at: Date) => {
        recorded.push([teamId, deviceId, at.getTime()])

        return Promise.resolve()
      },
      ...over,
    } satisfies FreeDeleteDeps,
  }
}

describe('free Box deletion', () => {
  beforeEach(() => {
    config.box.freeDeleteAfterDays = 7
  })

  afterEach(() => {
    delete config.box.freeDeleteAfterDays
  })

  test('deletes only a free Box that has not run in the window and is not running', async () => {
    const { deps: d, deleted, recorded, windows } = deleteDeps()

    await deleteUnstartedFreeBoxes(now, d)
    expect(deleted).toEqual(['unused-box'])
    // The team keeps which Box went and when, for the Tasks that were on it.
    expect(recorded).toEqual([['unused', 'unused-box', now]])
    expect(events).toEqual(['agent.box.free_deleted'])
    // The unused team is read again under its start lease.
    expect(windows).toEqual([
      ['unused', now - 7 * 86_400_000, now],
      ['unused', now - 7 * 86_400_000, now],
      ['ran', now - 7 * 86_400_000, now],
    ])
  })

  test('lists only Boxes created before the window', async () => {
    let before: Date | undefined
    const { deps: d } = deleteDeps({
      created: (cutoff) => {
        before = cutoff

        return Promise.resolve([])
      },
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(before?.toISOString()).toBe('2026-11-11T12:00:00.000Z')
  })

  test('deletes at most 10 Boxes a run, in the order listed', async () => {
    const boxes = Array.from({ length: 12 }, (_, i) => ({
      teamId: `t${String(i)}`,
      userId: 'u',
      deviceId: `box-${String(i)}`,
    }))
    const { deps: d, deleted } = deleteDeps({
      created: () => Promise.resolve(boxes),
      ranVcpuHours: () => Promise.resolve(0),
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(deleted).toEqual(boxes.slice(0, 10).map((box) => box.deviceId))
  })

  test('keeps a Box holding the only key to a Vault item, unkilled and uncounted', async () => {
    const boxes = Array.from({ length: 11 }, (_, i) => ({
      teamId: `t${String(i)}`,
      userId: 'u',
      deviceId: `box-${String(i)}`,
    }))
    const killed: string[] = []
    const { deps: d, deleted } = deleteDeps({
      created: () => Promise.resolve(boxes),
      ranVcpuHours: () => Promise.resolve(0),
      kill: (_userId: string, deviceId: string) => {
        killed.push(deviceId)

        return Promise.resolve()
      },
      retireVaultKeys: async (_userId: string, deviceId: string, kill: () => Promise<void>) => {
        if (deviceId === 'box-0') return false
        await kill()

        return true
      },
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(killed).not.toContain('box-0')
    expect(deleted).toEqual(boxes.slice(1).map((box) => box.deviceId))
  })

  test('two replicas at once delete a Box once', async () => {
    const { deps: d, deleted } = deleteDeps()

    await Promise.all([deleteUnstartedFreeBoxes(now, d), deleteUnstartedFreeBoxes(now, d)])
    expect(deleted).toEqual(['unused-box'])
  })

  test('deletes nothing unless the deployment sets the days', async () => {
    delete config.box.freeDeleteAfterDays
    const { deps: d, deleted } = deleteDeps()

    await deleteUnstartedFreeBoxes(now, d)
    expect(deleted).toEqual([])
  })

  test('a failed delete is logged and the rest go on', async () => {
    const { deps: d } = deleteDeps({
      created: () =>
        Promise.resolve([
          { teamId: 'a', userId: 'u1', deviceId: 'a-box' },
          { teamId: 'b', userId: 'u2', deviceId: 'b-box' },
        ]),
      subscribed: () => Promise.resolve(new Set()),
      running: () => Promise.resolve([]),
      delete: (_userId: string, deviceId: string) =>
        deviceId === 'a-box' ? Promise.reject(new Error('still pausing')) : Promise.resolve(),
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(events).toEqual(['agent.box.free_delete_failed', 'agent.box.free_deleted'])
  })

  test('a Box whose machine instabox would not kill keeps its row for the next run', async () => {
    const { deps: d, deleted } = deleteDeps({
      created: () =>
        Promise.resolve([
          { teamId: 'a', userId: 'u1', deviceId: 'a-box' },
          { teamId: 'b', userId: 'u2', deviceId: 'b-box' },
        ]),
      subscribed: () => Promise.resolve(new Set()),
      running: () => Promise.resolve([]),
      kill: (_userId: string, deviceId: string) =>
        deviceId === 'a-box' ? Promise.reject(new Error('API key expired')) : Promise.resolve(),
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(deleted).toEqual(['b-box'])
    expect(events).toEqual(['agent.box.free_delete_failed', 'agent.box.free_deleted'])
  })

  test('a Box resumed after the run read its team is not deleted', async () => {
    const { deps: d, deleted } = deleteDeps({
      // Not running when the run listed the Boxes; running when it checks under the lease.
      teamRunning: (teamId: string) => Promise.resolve(teamId === 'unused'),
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(deleted).toEqual([])
    expect(events).toEqual([])
  })

  test('a team whose start lease is held keeps its Boxes, and the rest go on', async () => {
    const { deps: d, deleted } = deleteDeps({
      created: () =>
        Promise.resolve([
          { teamId: 'a', userId: 'u1', deviceId: 'a-box' },
          { teamId: 'b', userId: 'u2', deviceId: 'b-box' },
        ]),
      subscribed: () => Promise.resolve(new Set()),
      running: () => Promise.resolve([]),
      ranVcpuHours: () => Promise.resolve(0),
      lease: (teamId, fn) =>
        teamId === 'a' ? Promise.reject(new Error('Another computer is starting')) : fn(),
    })

    await deleteUnstartedFreeBoxes(now, d)
    expect(deleted).toEqual(['b-box'])
    expect(events).toEqual(['agent.box.free_delete_failed', 'agent.box.free_deleted'])
  })

  test('stops starting deletions once the start lease is half gone', async () => {
    const { deps: d, deleted } = deleteDeps({
      created: () =>
        Promise.resolve([
          { teamId: 'a', userId: 'u1', deviceId: 'a-1' },
          { teamId: 'a', userId: 'u1', deviceId: 'a-2' },
        ]),
      subscribed: () => Promise.resolve(new Set()),
      running: () => Promise.resolve([]),
      kill: () => {
        setSystemTime(new Date(Date.now() + 31_000))

        return Promise.resolve()
      },
    })

    try {
      await deleteUnstartedFreeBoxes(now, d)
    } finally {
      setSystemTime()
    }
    expect(deleted).toEqual(['a-1'])
  })
})
