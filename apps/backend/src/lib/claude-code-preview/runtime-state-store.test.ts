import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from 'bun:test'
import Redis from 'ioredis'

import { useRedis } from '@/lib/test/doubles/redis'

import {
  forgetRuntimeState,
  holdRuntimeState,
  readRuntimeStates,
  rememberPushedRuntimeState,
  rememberRuntimeState,
} from './runtime-state-store'

// The conversation list reads each session's runtime status from what the
// runtime last pushed, instead of opening a runtime connection per row. The
// compare-and-set script needs a real Redis; set TEST_REDIS_URL to run those
// cases (CI runs the in-memory store, which applies the same rule).
const redisUrl = process.env.TEST_REDIS_URL
const real = redisUrl ? new Redis(redisUrl) : null
let redisOn = false

useRedis({
  redisEnabled: () => redisOn,
  withRedis: (op) => (real ? op(real as never) : Promise.resolve(null)),
})

afterAll(() => real?.disconnect())

const connection = {}
const intruder = {}
// Fictional.
const KEY = `ghp_${'abcDEF123456'.repeat(3)}`

beforeEach(async () => {
  redisOn = false
  await real?.flushdb()
  for (const team of ['team-a', 'team-b'])
    for (const id of ['sess-a', 'sess-b']) forgetRuntimeState(team, id)
})

const snapshot = {
  state: 'idle',
  schemaVersion: 2,
  phase: 'background_tools',
  label: 'Background tools running',
  actions: { send: true, cancel: false, steer: false },
  tools: [],
  epoch: 'runtime-1',
  revision: 7,
}

function push(from: object, sessionId: string, value: Record<string, unknown>) {
  rememberPushedRuntimeState(from, {
    sessionId,
    update: { sessionUpdate: 'runtime_state', snapshot: value },
  })
}

// Redis writes are fire-and-forget; let them land before reading.
const settle = () => Bun.sleep(real && redisOn ? 20 : 0)

function cases() {
  test('a held session’s push is what the list reads back, epoch and revision intact', async () => {
    const release = holdRuntimeState(connection, 'team-a', 'sess-a', 'conv-a')

    push(connection, 'sess-a', snapshot)
    await settle()
    release()

    expect(await readRuntimeStates('team-a', ['sess-a', undefined, 'sess-b'])).toEqual([
      snapshot as never,
      null,
      null,
    ])
  })

  test('another connection, or a session nobody here opened, cannot store state', async () => {
    const release = holdRuntimeState(connection, 'team-a', 'sess-a', 'conv-a')

    push(intruder, 'sess-a', snapshot)
    push(connection, 'sess-b', snapshot)
    await settle()
    release()
    push(connection, 'sess-a', snapshot)
    await settle()

    expect(await readRuntimeStates('team-a', ['sess-a', 'sess-b'])).toEqual([null, null])
  })

  test('another runtime reusing a held session id does not displace its holder', async () => {
    const release = holdRuntimeState(connection, 'team-a', 'sess-a', 'conv-a')
    const releaseOther = holdRuntimeState(intruder, 'team-b', 'sess-a', 'conv-a')

    push(connection, 'sess-a', snapshot)
    push(intruder, 'sess-a', { ...snapshot, state: 'active', revision: 8 })
    await settle()
    releaseOther()
    push(connection, 'sess-a', { ...snapshot, revision: 9 })
    await settle()
    release()

    expect((await readRuntimeStates('team-a', ['sess-a']))[0]?.revision).toBe(9)
    expect((await readRuntimeStates('team-b', ['sess-a']))[0]?.state).toBe('active')
  })

  test('the key is per team: another team reading the same session id sees nothing', async () => {
    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    await settle()

    expect(await readRuntimeStates('team-b', ['sess-a'])).toEqual([null])
  })

  test('an older revision of the same epoch never replaces a newer one', async () => {
    rememberRuntimeState('team-a', 'sess-a', { ...snapshot, revision: 9 } as never, 'conv-a')
    await settle()
    rememberRuntimeState(
      'team-a',
      'sess-a',
      { ...snapshot, state: 'active', revision: 8 } as never,
      'conv-a',
    )
    rememberRuntimeState(
      'team-a',
      'sess-a',
      { ...snapshot, state: 'active', revision: 9 } as never,
      'conv-a',
    )
    await settle()

    expect((await readRuntimeStates('team-a', ['sess-a']))[0]?.revision).toBe(9)
    expect((await readRuntimeStates('team-a', ['sess-a']))[0]?.state).toBe('idle')

    rememberRuntimeState('team-a', 'sess-a', { ...snapshot, revision: 10 } as never, 'conv-a')
    await settle()
    expect((await readRuntimeStates('team-a', ['sess-a']))[0]?.revision).toBe(10)
  })

  test('a new runtime epoch replaces the old one whatever its revision', async () => {
    rememberRuntimeState('team-a', 'sess-a', { ...snapshot, revision: 50 } as never, 'conv-a')
    await settle()
    rememberRuntimeState(
      'team-a',
      'sess-a',
      {
        ...snapshot,
        epoch: 'runtime-2',
        revision: 1,
      } as never,
      'conv-a',
    )
    await settle()

    expect((await readRuntimeStates('team-a', ['sess-a']))[0]?.epoch).toBe('runtime-2')
  })

  test('a lost transport clears the entry, so the list stops reporting the old state', async () => {
    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    await settle()
    forgetRuntimeState('team-a', 'sess-a')
    await settle()

    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([null])
  })

  test('a pushed snapshot is stored with the keys its tools show redacted', async () => {
    const release = holdRuntimeState(connection, 'team-a', 'sess-a', 'conv-a')

    push(connection, 'sess-a', {
      ...snapshot,
      tools: [
        {
          id: 'shell',
          status: 'in_progress',
          title: `watch --token ${KEY}`,
          terminal: {
            terminalId: 'term-1',
            status: 'running',
            command: `watch --token ${KEY}`,
            output: `signed in with\n${KEY}\nwatching`,
          },
        },
      ],
    })
    await settle()
    release()

    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([
      {
        ...snapshot,
        tools: [
          {
            id: 'shell',
            status: 'in_progress',
            title: 'watch --token [REDACTED:github-token]',
            terminal: {
              terminalId: 'term-1',
              status: 'running',
              command: 'watch --token [REDACTED:github-token]',
              output: 'signed in with\n[REDACTED:github-token]\nwatching',
            },
          },
        ],
      } as never,
    ])
  })

  test('an invalid snapshot is not stored', async () => {
    const release = holdRuntimeState(connection, 'team-a', 'sess-a', 'conv-a')

    push(connection, 'sess-a', { state: 'idle' })
    await settle()
    release()

    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([null])
  })
}

describe('in memory (one self-hosted backend, no Redis)', () => {
  cases()

  afterEach(() => setSystemTime())

  test('an open tab probing an unchanged session keeps its entry past the TTL', async () => {
    const start = Date.now()

    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    for (let minute = 1; minute <= 25; minute++) {
      setSystemTime(start + minute * 60_000)
      rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    }
    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([snapshot as never])

    // Once nobody probes, it lapses.
    setSystemTime(start + 36 * 60_000)
    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([null])
  })

  test('an older revision does not extend the entry', async () => {
    const start = Date.now()

    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    setSystemTime(start + 9 * 60_000)
    rememberRuntimeState('team-a', 'sess-a', { ...snapshot, revision: 6 } as never, 'conv-a')
    setSystemTime(start + 11 * 60_000)

    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([null])
  })
})

describe.skipIf(!real)('Redis compare-and-set', () => {
  beforeEach(() => {
    redisOn = true
  })
  cases()

  test('an open tab probing an unchanged session keeps its entry past the TTL', async () => {
    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    await settle()
    const stored = 'agent:runtime-state:v2:team-a:sess-a'

    // Stand in for most of the TTL having passed: one second left.
    await real?.expire(stored, 1)
    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    await settle()
    await Bun.sleep(1_200)

    expect(await real?.ttl(stored)).toBeGreaterThan(590)
    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([snapshot as never])

    // An older revision neither replaces nor extends it.
    await real?.expire(stored, 1)
    rememberRuntimeState('team-a', 'sess-a', { ...snapshot, revision: 6 } as never, 'conv-a')
    await settle()
    await Bun.sleep(1_200)

    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([null])
  })

  test('an entry an older backend stored is not read, whoever keeps the session open', async () => {
    const old = { ...snapshot, label: `watch --token ${KEY}` }

    await real?.set('agent:runtime-state:team-a:sess-a', JSON.stringify(old), 'EX', 600)
    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([null])

    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    await settle()
    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([snapshot as never])
  })
})

test('a very large snapshot is logged by its size, once per quiet period', () => {
  redisOn = true
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const large = { ...snapshot, label: 'x'.repeat(300_000) } as never

  try {
    rememberRuntimeState('team-a', 'sess-a', snapshot as never, 'conv-a')
    rememberRuntimeState('team-a', 'sess-a', large, 'conv-a')
    rememberRuntimeState('team-a', 'sess-a', large, 'conv-a')
    const lines = warn.mock.calls.map(([line]) => String(line))

    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toMatchObject({
      event: 'agent.runtime_state.large',
      conversation_id: 'conv-a',
    })
    expect(JSON.parse(lines[0]!).bytes).toBeGreaterThan(300_000)
    expect(lines[0]).not.toContain('xxxx')
  } finally {
    warn.mockRestore()
  }
})

test('a pushed snapshot too large to take leaves the previous one, and is logged', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const release = holdRuntimeState(connection, 'team-a', 'sess-a', 'conv-a')
  const report = (value: unknown) =>
    rememberPushedRuntimeState(connection, {
      sessionId: 'sess-a',
      update: { sessionUpdate: 'runtime_state', snapshot: value },
    })

  // Past the quiet period an earlier test started.
  setSystemTime(new Date(Date.now() + 60_000))
  const clock = spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)

  try {
    report(snapshot)
    report({ ...snapshot, revision: 8, label: 'x'.repeat(600_000) })

    expect(await readRuntimeStates('team-a', ['sess-a'])).toEqual([snapshot as never])
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toMatchObject([
      { event: 'agent.runtime_state.large', conversation_id: 'conv-a' },
    ])
  } finally {
    release()
    clock.mockRestore()
    warn.mockRestore()
    setSystemTime()
  }
})
