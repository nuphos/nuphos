// The replica that adopts a handed-off session carries the rest of the turn:
// its output streams on a run clients can attach to and lands in the transcript.
import '@/routes/agent'

import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'

import { agentRuns, getLocalActiveAgentRun } from '@/lib/agent/run-admission'
import { localRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { RunHandoff } from '@/lib/lifecycle'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'
import { autonomous } from '@/routes/agent/chat-preview-autonomous-runs'
import { createAgentRun, registerAgentRun } from '@/routes/agent/run-registry'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { setClaudeCodeAutonomousUpdateHandler } from './agent-chat-runtime'
import {
  adoptRuntimeHandoff,
  adoptRuntimeHandoffs,
  publishRuntimeHandoffs,
} from './runtime-handoff'
import {
  HANDOFF_CLAIM_MS,
  HANDOFF_MAX_AGE_MS,
  HANDOFF_SETTLE_MS,
  claimRuntimeHandoffs,
} from './runtime-handoff-claim'
import { noteAdoptedTriggerTurn, takeAdoptedTriggerTurn } from './runtime-handoff-store'

import type { OpenAbSessionUpdate } from './openab-acp-client'
import type { RuntimeHandoff } from './runtime-handoff'
import type { TeamPreviewClient, TeamSession } from './team-openab-runtime'
import type { BackgroundWorkLoss } from '@/lib/agent/db/shared'

const endpoint = {
  url: 'wss://runtime.invalid/acp',
  authKey: 'k',
  provider: 'claude-code' as const,
}
const attachment = { openabSessionId: 'sess_live', runtimeUrl: endpoint.url }
const noop = () => {}
const stored = new Map<string, string>()
const loads: { session: string; servers: unknown }[] = []
const persisted: { sessionId: string; userId: string; parts: unknown[] }[] = []
const workLost: { sessionId: string; reason: BackgroundWorkLoss }[] = []
let replay: OpenAbSessionUpdate[] = []
let hasAttachment = true
let attachedRuntimeUrl = endpoint.url
let activeStream: string | null = null
let activeSince = 0
let sharedStore = false
/** The guard a run opened here fills when no other run holds it. */
const ownGuard = new Map<string, string>()
let lastUserMessageAt = 0
let stateRequestFails = false
let duringStateRequest: (() => void) | undefined
let runtimePhase: string | undefined
let restoredOwner = false
let runtimeState = 'active'
let emit: (update: OpenAbSessionUpdate) => void = noop
let acquire: ReturnType<typeof spyOn>

const client = {
  loadSession: async (session: string, _cwd: string, servers: unknown) => {
    loads.push({ session, servers })
    for (const update of replay) emit(update)

    return { alive: true }
  },
  getSessionExecutionState: async () => {
    duringStateRequest?.()
    if (stateRequestFails) throw new Error('state request timed out')

    return { ...snapshot, state: runtimeState, phase: runtimePhase ?? runtimeState }
  },
  cancel: noop,
  onSessionUpdate: (_session: string, handler: (update: OpenAbSessionUpdate) => void) => {
    emit = handler

    return noop
  },
  onSessionPermission: () => noop,
  onClosed: () => noop,
  onRetired: () => noop,
} as unknown as TeamPreviewClient

/** A run's own Redis writes: only what it puts in a free guard is read back. */
const batch: unknown = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (name === 'exec') return async () => []

      return (_key: string, field: string, value: string) => {
        if (name === 'hsetnx' && !ownGuard.has(field)) ownGuard.set(field, value)

        return batch
      }
    },
  },
)

useRedis({
  redisEnabled: () => sharedStore || activeStream !== null,
  getSubscriber: () =>
    ({ subscribe: async () => 1, unsubscribe: async () => 0, on: noop, off: noop }) as never,
  withRedis: (op) =>
    op({
      multi: () => batch,
      pipeline: () => batch,
      xadd: async () => '1-0',
      expire: async () => 1,
      hgetall: async () => Object.fromEntries(stored),
      hmget: async (_key: string, ...fields: string[]) =>
        activeStream
          ? [activeStream, String(activeSince), 'actor']
          : fields.map((field) => ownGuard.get(field) ?? null),
      get: async (key: string) =>
        !key.endsWith(':cancel') && (activeStream || restoredOwner || ownGuard.size > 0)
          ? 'live-replica'
          : null,
      set: async () => 'OK',
      eval: async (_script: string, _count: number, _key: string, ...args: string[]) => {
        const [field = '', raw, next] = args

        if (stored.get(field) !== raw) return 0
        if (next) stored.set(field, next)
        else stored.delete(field)

        return 1
      },
      hset: async (_key: string, fields: Record<string, string>) => {
        for (const [field, value] of Object.entries(fields)) stored.set(field, value)

        return Object.keys(fields).length
      },
    } as never),
})
useDb({
  db: () => ({ collection: () => ({ findOne: async () => null, updateOne: async () => ({}) }) }),
})
useAgentDb({
  getConversationBySessionId: async (sessionId: string) => ({
    sessionId,
    teamId: 'team',
    userId: 'owner',
    claudeCodePreview: hasAttachment
      ? { ...attachment, runtimeUrl: attachedRuntimeUrl }
      : undefined,
  }),
  getConversationPreviewAttachment: async () => attachment,
  hasUserMessageSince: async (_sessionId: string, since: Date) =>
    lastUserMessageAt > since.getTime(),
  appendAutonomousConversationTurn: async (data: {
    sessionId: string
    userId: string
    message: { parts: unknown[] }
  }) => {
    persisted.push({ sessionId: data.sessionId, userId: data.userId, parts: data.message.parts })
  },
  markConversationWorkLost: async (
    sessionId: string,
    _teamId: string,
    reason: BackgroundWorkLoss,
  ) => {
    workLost.push({ sessionId, reason })
  },
})
useConversationChatRoute({
  resolveConversationChatRuntime: async () => ({ endpoint }),
})

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(5)
}

const handoff = (at: number): RuntimeHandoff => ({
  teamId: 'team',
  conversationId: 'conv',
  ownerUserId: 'owner',
  actorUserId: 'actor',
  locale: 'en-US',
  at,
})

beforeEach(() => {
  stored.clear()
  replay = []
  hasAttachment = true
  attachedRuntimeUrl = endpoint.url
  activeStream = null
  activeSince = 0
  sharedStore = false
  ownGuard.clear()
  lastUserMessageAt = 0
  stateRequestFails = false
  duringStateRequest = undefined
  runtimePhase = undefined
  restoredOwner = false
  runtimeState = 'active'
  loads.length = 0
  persisted.length = 0
  workLost.length = 0
  emit = noop
  setClaudeCodeAutonomousUpdateHandler(autonomous.update)
  acquire = spyOn(registry, 'acquire').mockResolvedValue(client)
})
afterEach(() => {
  acquire.mockRestore()
  sessionsByConversation.get('team:conv')?.stopObserving?.()
  sessionsByConversation.clear()
})

/** A session this replica holds while no turn of it runs here. */
function hold(conversationId: string, state: Promise<Record<string, unknown>>) {
  const closed: string[] = []

  sessionsByConversation.set(`team:${conversationId}`, {
    teamId: 'team',
    conversationId,
    userId: 'actor',
    conversationOwnerUserId: 'owner',
    locale: 'en-US',
    openabSessionId: `sess_${conversationId}`,
    endpoint,
    client: {
      getSessionExecutionState: () => state,
      close: () => closed.push(conversationId),
    } as unknown as TeamPreviewClient,
  } as TeamSession)

  return closed
}

const snapshot = {
  schemaVersion: 2,
  epoch: 'e',
  revision: 0,
  label: '',
  tools: [],
  actions: { send: false, cancel: false, steer: false },
}

const claim = (now: number) => Array.fromAsync(claimRuntimeHandoffs(now))
const withClaim = (from: RuntimeHandoff) => ({ ...from, retryAfter: expect.any(Number) })
const published = () => [...stored.keys()].sort((a, b) => a.localeCompare(b))

test('exactly one replica claims a handoff, and only once the old connection had time to go', async () => {
  const now = Date.now()

  stored.set('team:conv', JSON.stringify(handoff(now)))
  expect(await claim(now)).toEqual([])

  const later = now + HANDOFF_SETTLE_MS
  const [first, second] = await Promise.all([claim(later), claim(later)])

  expect([...first, ...second]).toEqual([withClaim(handoff(now))])
})

test('each claimed handoff is adopted once', async () => {
  const adopted: string[] = []

  stored.set('team:conv', JSON.stringify(handoff(Date.now() - HANDOFF_SETTLE_MS)))
  await adoptRuntimeHandoffs(async (claimed) => {
    adopted.push(claimed.conversationId)
  })
  await adoptRuntimeHandoffs(async (claimed) => {
    adopted.push(claimed.conversationId)
  })

  expect(adopted).toEqual(['conv'])
})

test('a handoff inside the window is still adopted, and its turn resumes', async () => {
  stored.set('team:conv', JSON.stringify(handoff(Date.now() - 60_000)))

  await adoptRuntimeHandoffs()

  expect(loads).toEqual([{ session: 'sess_live', servers: expect.any(Array) }])
  expect(workLost).toEqual([])
})

test('a failed adoption is retried a bounded number of times, never dropped silently', async () => {
  let tries = 0

  stored.set('team:conv', JSON.stringify(handoff(Date.now() - HANDOFF_SETTLE_MS)))
  for (let round = 0; round < 7; round++) {
    await adoptRuntimeHandoffs(async () => {
      tries++
      throw new Error('runtime lookup failed')
    })
  }

  expect(tries).toBe(5)
  expect(stored.size).toBe(0)
})

test('a handoff for an offline computer waits for it inside the window, and is adopted once it is back', async () => {
  // Each 2 s tick used to spend an attempt on a computer that could not answer,
  // so a computer offline at deploy time lost its session for good. It is still
  // waited for, but only while the handed-off turn is still current.
  const computer = { userId: 'owner', deviceId: 'laptop', provider: 'claude-code' as const }
  const tries: string[] = []
  const adopt = async (claimed: RuntimeHandoff) => {
    tries.push(claimed.conversationId)
  }

  attachedRuntimeUrl = localRuntimeUrl(computer, 'team')
  stored.set(
    'team:conv',
    JSON.stringify({
      ...handoff(Date.now() - HANDOFF_MAX_AGE_MS + 60_000),
      runtimeUrl: localRuntimeUrl(computer, 'team'),
    }),
  )
  for (let round = 0; round < 7; round++) await adoptRuntimeHandoffs(adopt)

  expect(tries).toEqual([])
  expect(stored.has('team:conv')).toBe(true)

  await runtimePresenceStore().claim(computer.userId, computer.deviceId, 'tunnel')
  await runtimePresenceStore().put(computer.userId, computer.deviceId, {
    conn: 'tunnel',
    seenAt: Date.now(),
  })
  try {
    await adoptRuntimeHandoffs(adopt)
  } finally {
    await runtimePresenceStore().clear(computer.userId, computer.deviceId, 'tunnel')
  }

  expect(tries).toEqual(['conv'])
  expect(stored.size).toBe(0)
})

test('a handoff older than the window is refused when its computer comes back, and the turn is not run', async () => {
  // The issue's scenario: a deploy hands off a teammate's turn while their
  // computer is offline, and it comes back hours later. Resuming it then would
  // run that turn again unattended, as the teammate, with nobody watching.
  const computer = { userId: 'owner', deviceId: 'laptop', provider: 'claude-code' as const }

  attachedRuntimeUrl = localRuntimeUrl(computer, 'team')
  stored.set(
    'team:conv',
    JSON.stringify({
      ...handoff(Date.now() - HANDOFF_MAX_AGE_MS - 60 * 60_000),
      runtimeUrl: localRuntimeUrl(computer, 'team'),
    }),
  )
  await adoptRuntimeHandoffs()

  // Removed at the first sweep, not kept waiting for the computer.
  expect(stored.size).toBe(0)

  await runtimePresenceStore().claim(computer.userId, computer.deviceId, 'tunnel')
  await runtimePresenceStore().put(computer.userId, computer.deviceId, {
    conn: 'tunnel',
    seenAt: Date.now(),
  })
  try {
    await adoptRuntimeHandoffs()
  } finally {
    await runtimePresenceStore().clear(computer.userId, computer.deviceId, 'tunnel')
  }

  expect(loads).toEqual([])
  expect(workLost).toEqual([{ sessionId: 'conv', reason: 'unreachable' }])
})

test('claims a handoff up to the window and refuses it at the window', async () => {
  const now = Date.now()
  const inside = handoff(now - HANDOFF_MAX_AGE_MS + 1)

  stored.set('team:conv', JSON.stringify(inside))
  expect(await claim(now)).toEqual([withClaim(inside)])
  expect(workLost).toEqual([])

  stored.set('team:conv', JSON.stringify(handoff(now - HANDOFF_MAX_AGE_MS)))
  expect(await claim(now)).toEqual([])
  expect(workLost).toEqual([{ sessionId: 'conv', reason: 'unreachable' }])
})

test('a stale handoff is refused once, even when two replicas sweep it together', async () => {
  const now = Date.now()

  stored.set('team:conv', JSON.stringify(handoff(now - HANDOFF_MAX_AGE_MS)))

  const [first, second] = await Promise.all([claim(now), claim(now)])

  expect([...first, ...second]).toEqual([])
  expect(workLost).toEqual([{ sessionId: 'conv', reason: 'unreachable' }])
})

test('a handoff for an offline computer is dropped once the conversation has moved off it', async () => {
  // Keyed on a computer the conversation no longer uses, it would otherwise
  // wait for that computer forever.
  const computer = { userId: 'owner', deviceId: 'laptop', provider: 'claude-code' as const }
  const tries: string[] = []

  stored.set(
    'team:conv',
    JSON.stringify({
      ...handoff(Date.now() - HANDOFF_SETTLE_MS),
      runtimeUrl: localRuntimeUrl(computer, 'team'),
    }),
  )
  await adoptRuntimeHandoffs(async (claimed) => {
    tries.push(claimed.conversationId)
  })

  expect(tries).toEqual([])
  expect(stored.size).toBe(0)
})

test('the adopting replica streams and saves the rest of the turn', async () => {
  await adoptRuntimeHandoff(handoff(Date.now()))

  expect(loads).toEqual([{ session: 'sess_live', servers: expect.any(Array) }])
  emit({
    kind: 'agent',
    update: {
      kind: 'runtime-state',
      snapshot: { schemaVersion: 2, state: 'active', phase: 'working' },
    },
  })
  emit({ kind: 'text', text: 'Project created.' })
  await until(() => getLocalActiveAgentRun('owner', 'conv') !== null)

  expect(getLocalActiveAgentRun('owner', 'conv')).not.toBeNull()

  emit({
    kind: 'agent',
    update: { kind: 'runtime-state', snapshot: { schemaVersion: 2, state: 'idle', phase: 'idle' } },
  })
  await until(() => persisted.length > 0)

  expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
  expect(persisted).toEqual([
    { sessionId: 'conv', userId: 'owner', parts: [{ type: 'text', text: 'Project created.' }] },
  ])
})

test('crash adoption saves output replayed inside session/resume, under the durable owner', async () => {
  replay = [
    {
      kind: 'agent',
      update: {
        kind: 'runtime-state',
        snapshot: {
          schemaVersion: 2,
          state: 'active',
          phase: 'working',
        },
      },
    },
    { kind: 'text', text: 'Recovered final result.' },
    {
      kind: 'agent',
      update: {
        kind: 'runtime-state',
        snapshot: {
          schemaVersion: 2,
          state: 'idle',
          phase: 'idle',
        },
      },
    },
  ]
  runtimeState = 'idle'
  await adoptRuntimeHandoff({ ...handoff(Date.now()), abandonedStreamId: 'dead-stream' })
  await until(() => persisted.length > 0)
  expect(persisted).toEqual([
    {
      sessionId: 'conv',
      userId: 'owner',
      parts: [{ type: 'text', text: 'Recovered final result.' }],
    },
  ])
  expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
})

test('a replica that dies while adopting leaves the handoff to the next one', async () => {
  const now = Date.now()

  stored.set('team:conv', JSON.stringify(handoff(now - HANDOFF_SETTLE_MS)))
  // Claimed and never settled: the claiming replica is gone.
  expect(await claim(now)).toHaveLength(1)
  expect(await claim(now + HANDOFF_CLAIM_MS / 2)).toEqual([])
  expect(await claim(now + 2 * HANDOFF_CLAIM_MS)).toHaveLength(1)
})

test('one adoption at a time is claimed, so a replica that dies holds up no other handoff', async () => {
  stored.set(
    'team:a',
    JSON.stringify({ ...handoff(0), conversationId: 'a', at: Date.now() - 5_000 }),
  )
  stored.set(
    'team:b',
    JSON.stringify({ ...handoff(0), conversationId: 'b', at: Date.now() - 5_000 }),
  )
  const waiting: boolean[] = []

  await adoptRuntimeHandoffs(async () => {
    waiting.push([...stored.values()].some((raw) => !JSON.parse(raw).retryAfter))
  })

  expect(waiting).toEqual([true, false])
  expect(stored.size).toBe(0)
})

for (const record of [{ abandonedStreamId: 'dead-stream' }, { turnOpen: true }]) {
  const kind = Object.keys(record)[0]

  test(`an adopted turn that has said nothing yet is carried from the start (${kind})`, async () => {
    await adoptRuntimeHandoff({ ...handoff(Date.now()), ...record })

    // Its run holds the lease a crash is noticed by, and the open transcript is
    // what shutdown hands on.
    expect(getLocalActiveAgentRun('owner', 'conv')).not.toBeNull()
    expect(sessionsByConversation.get('team:conv')?.autonomousTranscriptOpen).toBe(true)

    emit({
      kind: 'agent',
      update: {
        kind: 'runtime-state',
        snapshot: { schemaVersion: 2, state: 'idle', phase: 'idle' },
      },
    })
    await until(() => getLocalActiveAgentRun('owner', 'conv') === null)

    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
    expect(persisted).toEqual([])
  })

  test(`a turn that ended while no replica was attached tells the conversation (${kind})`, async () => {
    runtimeState = 'idle'
    await adoptRuntimeHandoff({ ...handoff(Date.now()), ...record })
    await until(() => persisted.length > 0)

    expect(persisted).toEqual([
      {
        sessionId: 'conv',
        userId: 'owner',
        parts: [
          expect.objectContaining({
            type: 'turn-interrupted',
            message: expect.stringContaining('the end of its reply is missing'),
          }),
        ],
      },
    ])
    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
  })
}

const runtimeSays = (state: 'active' | 'idle'): OpenAbSessionUpdate => ({
  kind: 'agent',
  update: { kind: 'runtime-state', snapshot: { schemaVersion: 2, state, phase: state } },
})

for (const record of [{ abandonedStreamId: 'dead-stream' }, { turnOpen: true }]) {
  const kind = Object.keys(record)[0]

  test(`the run that carries the turn is not taken for a newer one (${kind})`, async () => {
    sharedStore = true
    await adoptRuntimeHandoff({ ...handoff(Date.now() - HANDOFF_SETTLE_MS), ...record })

    expect(ownGuard.get('runtimeOwned')).toBe('1')
    expect(getLocalActiveAgentRun('owner', 'conv')).not.toBeNull()
    expect(sessionsByConversation.get('team:conv')?.autonomousTranscriptOpen).toBe(true)

    emit(runtimeSays('idle'))
    await until(() => getLocalActiveAgentRun('owner', 'conv') === null)
  })

  test(`a newer turn that starts elsewhere during adoption keeps its output (${kind})`, async () => {
    const from = { ...handoff(Date.now() - HANDOFF_SETTLE_MS), ...record }

    acquire.mockImplementation(async () => {
      activeStream = 'newer-stream'
      activeSince = Date.now()

      return client
    })
    await adoptRuntimeHandoff(from)

    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
    expect(sessionsByConversation.get('team:conv')?.autonomousTranscriptOpen).toBeUndefined()
    expect(persisted).toEqual([])
  })

  test(`a newer turn that has already finished gets no notice below its answer (${kind})`, async () => {
    runtimeState = 'idle'
    lastUserMessageAt = Date.now()
    await adoptRuntimeHandoff({ ...handoff(Date.now() - HANDOFF_SETTLE_MS), ...record })
    await Bun.sleep(20)

    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
    expect(persisted).toEqual([])
  })

  test(`a failed state request leaves a turn the runtime called active running (${kind})`, async () => {
    replay = [runtimeSays('active')]
    stateRequestFails = true
    await adoptRuntimeHandoff({ ...handoff(Date.now()), ...record })
    emit({ kind: 'text', text: 'The rest of the answer.' })
    emit(runtimeSays('idle'))
    await until(() => persisted.length > 0)

    expect(persisted.map((turn) => turn.parts)).toEqual([
      [{ type: 'text', text: 'The rest of the answer.' }],
    ])
    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
  })
}

for (const newer of ['message', 'run'] as const)
  test(`a turn still running keeps its text when a newer ${newer} took no turn`, async () => {
    // A reminder is stored without a turn; a delivery to a busy runtime is refused and queued again.
    replay = [runtimeSays('active')]
    duringStateRequest = () => {
      if (newer === 'message') lastUserMessageAt = Date.now()
      else {
        activeStream = 'refused-stream'
        activeSince = Date.now()
      }
    }
    await adoptRuntimeHandoff({ ...handoff(Date.now() - HANDOFF_SETTLE_MS), turnOpen: true })
    // Nothing says whose turn is active, so no run is left open waiting for one.
    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()

    activeStream = null
    emit({ kind: 'text', text: 'The rest of the answer.' })
    emit(runtimeSays('idle'))
    await until(() => persisted.length > 0)

    expect(persisted.map((turn) => turn.parts)).toEqual([
      [{ type: 'text', text: 'The rest of the answer.' }],
    ])
    expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
  })

test('a turn its person stopped while no replica was attached gets no notice', async () => {
  runtimeState = 'idle'
  runtimePhase = 'cancelled'
  await adoptRuntimeHandoff({ ...handoff(Date.now()), turnOpen: true })
  await Bun.sleep(20)

  expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
  expect(persisted).toEqual([])
})

test('the guard its own replica has not released yet is no newer turn', async () => {
  activeStream = 'old-stream'
  activeSince = Date.now() - 60_000
  await adoptRuntimeHandoff({ ...handoff(Date.now()), turnOpen: true })

  expect(getLocalActiveAgentRun('owner', 'conv')).not.toBeNull()
  emit(runtimeSays('idle'))
  await until(() => getLocalActiveAgentRun('owner', 'conv') === null)
})

test('an adopted session with no open turn, only background work, opens none', async () => {
  runtimeState = 'idle'
  await adoptRuntimeHandoff({ ...handoff(Date.now()), turnOpen: false })

  expect(getLocalActiveAgentRun('owner', 'conv')).toBeNull()
  expect(persisted).toEqual([])
})

test('crash adoption skips a conversation moved away from its attachment', async () => {
  hasAttachment = false
  await adoptRuntimeHandoff({ ...handoff(Date.now()), abandonedStreamId: 'dead-stream' })
  expect(loads).toEqual([])
})

test('crash adoption never takes output from a newer live run', async () => {
  activeStream = 'new-stream'
  await adoptRuntimeHandoff({ ...handoff(Date.now()), abandonedStreamId: 'dead-stream' })
  expect(loads).toEqual([])
})

test('crash adoption skips an owner restored after failover without its active guard', async () => {
  restoredOwner = true
  await adoptRuntimeHandoff({ ...handoff(Date.now()), abandonedStreamId: 'dead-stream' })
  expect(loads).toEqual([])
  expect(acquire).not.toHaveBeenCalled()
})

test('shutdown hands on a session whose runtime still owns work, and leaves idle ones and user turns', async () => {
  hold(
    'parked',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'resume_disconnected',
    }),
  )
  hold(
    'continuing',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'resuming',
    }),
  )
  hold(
    'waiting',
    Promise.resolve({
      ...snapshot,
      state: 'idle',
      phase: 'background_tools',
    }),
  )
  hold('idle', Promise.resolve({ ...snapshot, state: 'idle', phase: 'idle' }))
  hold(
    'dormant',
    Promise.resolve({
      ...snapshot,
      state: 'dormant',
      phase: 'dormant',
    }),
  )
  hold(
    'turn-elsewhere',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'working',
    }),
  )
  hold('gone', Promise.reject(new Error('connection closed')))

  expect(await publishRuntimeHandoffs()).toBe(3)
  expect(published()).toEqual(['team:continuing', 'team:parked', 'team:waiting'])
  expect(JSON.parse(stored.get('team:parked')!)).toMatchObject({
    ownerUserId: 'owner',
    actorUserId: 'actor',
    locale: 'en-US',
    runtimeUrl: endpoint.url,
  })
})

test('shutdown hands on a runtime-started turn this replica carries, even mid-turn', async () => {
  // A wakeup or background-task continuation is still running (here waiting on
  // a deploy) when the drain ends. It has no turn route to hand it on, so the
  // open transcript is what says this replica owns its output.
  hold(
    'carried',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'running_tools',
    }),
  )
  sessionsByConversation.get('team:carried')!.autonomousTranscriptOpen = true
  hold(
    'turn-elsewhere',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'running_tools',
    }),
  )

  expect(await publishRuntimeHandoffs()).toBe(1)
  expect(published()).toEqual(['team:carried'])
})

test('shutdown hands on a force-paused turn still running here, and closes its connection', async () => {
  // The drain let go of the turn, but the runtime keeps running it and sends
  // its output to this replica's connection until that connection closes.
  const closed = hold(
    'force-paused',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'running_tools',
    }),
  )

  sessionsByConversation.get('team:force-paused')!.activeTurn = { cancelled: false }
  hold('stopped', Promise.resolve({ ...snapshot, state: 'active', phase: 'cancelling' }))
  sessionsByConversation.get('team:stopped')!.activeTurn = { cancelled: true }

  expect(await publishRuntimeHandoffs()).toBe(1)
  expect(published()).toEqual(['team:force-paused'])
  expect(closed).toEqual(['force-paused'])
  expect(JSON.parse(stored.get('team:force-paused')!)).toMatchObject({
    ownerUserId: 'owner',
    actorUserId: 'actor',
  })
})

test('shutdown lets go of an idle session too, so a transport it loses later reaches no observer', async () => {
  // Nothing hands an idle session on. Were it still observed, a computer that
  // leaves another draining replica after storage closed would run its reattach
  // against a closed database (#4866).
  const closed = hold('idle', Promise.resolve({ ...snapshot, state: 'idle', phase: 'idle' }))
  const stopObserving = mock(() => {})

  sessionsByConversation.get('team:idle')!.stopObserving = stopObserving

  expect(await publishRuntimeHandoffs()).toBe(0)
  expect(stopObserving).toHaveBeenCalledTimes(1)
  expect(closed).toEqual(['idle'])
})

test('a runtime that never answers does not hold up shutdown', async () => {
  hold('hung', new Promise(() => {}))
  const started = Date.now()

  expect(await publishRuntimeHandoffs()).toBe(0)
  expect(Date.now() - started).toBeLessThan(2_000)
})

test('concurrent resumes of a handed-off session load it once', async () => {
  await Promise.all([
    adoptRuntimeHandoff(handoff(Date.now())),
    adoptRuntimeHandoff(handoff(Date.now())),
  ])

  expect(loads).toEqual([{ session: 'sess_live', servers: expect.any(Array) }])
})

test('an adopter that held the session before resumes it instead of reusing the stale entry', async () => {
  hold(
    'conv',
    Promise.resolve({
      ...snapshot,
      state: 'active',
      phase: 'resume_disconnected',
    }),
  )
  await adoptRuntimeHandoff(handoff(Date.now()))

  expect(loads).toEqual([{ session: 'sess_live', servers: expect.any(Array) }])
})

test('a transient offline failure does not exhaust a local handoff before its age limit', async () => {
  const { AppError } = await import('@/lib/errors')
  const computer = { userId: 'owner', deviceId: 'laptop', provider: 'claude-code' as const }
  let now = Date.now()
  const clock = spyOn(Date, 'now').mockImplementation(() => now)

  attachedRuntimeUrl = localRuntimeUrl(computer, 'team')
  stored.set(
    'team:conv',
    JSON.stringify({ ...handoff(now - HANDOFF_SETTLE_MS), runtimeUrl: attachedRuntimeUrl }),
  )
  await runtimePresenceStore().claim(computer.userId, computer.deviceId, 'tunnel')
  await runtimePresenceStore().put(computer.userId, computer.deviceId, {
    conn: 'tunnel',
    seenAt: Date.now(),
  })
  try {
    let tries = 0

    for (let i = 0; i < 6; i++) {
      await runtimePresenceStore().put(computer.userId, computer.deviceId, {
        conn: 'tunnel',
        seenAt: now,
      })
      await adoptRuntimeHandoffs(async () => {
        tries++
        throw new AppError(409, 'runtime_offline', 'offline')
      })
      await adoptRuntimeHandoffs(async () => {
        tries++
      })
      expect(tries).toBe(i + 1)
      now += 10_000
    }
    await runtimePresenceStore().put(computer.userId, computer.deviceId, {
      conn: 'tunnel',
      seenAt: now,
    })
    expect(stored.has('team:conv')).toBe(true)
    expect(tries).toBeGreaterThan(0)
    const adopted: string[] = []

    await adoptRuntimeHandoffs(async (claimed) => {
      adopted.push(claimed.conversationId)
    })
    expect(adopted).toEqual(['conv'])
  } finally {
    clock.mockRestore()
    await runtimePresenceStore().clear(computer.userId, computer.deviceId, 'tunnel')
  }
})

test('a handoff retained after an offline failure is refused at the age limit', async () => {
  const { AppError } = await import('@/lib/errors')
  const now = Date.now()

  stored.set('team:conv', JSON.stringify(handoff(now - HANDOFF_SETTLE_MS)))
  await adoptRuntimeHandoffs(async () => {
    throw new AppError(409, 'runtime_offline', 'offline')
  })
  expect(stored.has('team:conv')).toBe(true)
  expect(await claim(now + HANDOFF_MAX_AGE_MS)).toEqual([])
  expect(stored.has('team:conv')).toBe(false)
  expect(workLost).toEqual([{ sessionId: 'conv', reason: 'unreachable' }])
})

test('an offline adoption failure logs which offline condition refused it', async () => {
  const { AppError } = await import('@/lib/errors')
  const logged = spyOn(console, 'error')

  try {
    for (const cause of ['no_presence', 'agent_unreported']) {
      stored.set('team:conv', JSON.stringify(handoff(Date.now() - HANDOFF_SETTLE_MS)))
      logged.mockClear()
      await adoptRuntimeHandoffs(async () => {
        throw new AppError(409, 'runtime_offline', 'offline', { cause })
      })
      const failure = logged.mock.calls
        .map(([line]) => JSON.parse(String(line)))
        .find((entry) => entry.event === 'agent.runtime_handoff.adopt_failed')

      expect(failure).toMatchObject({ offline_cause: cause, retry: true })
      stored.delete('team:conv')
    }
  } finally {
    logged.mockRestore()
  }
})

test('shutdown hands on a Trigger-only turn it let go of, with when that turn began', async () => {
  const parked = Promise.resolve({ ...snapshot, state: 'active', phase: 'resume_disconnected' })

  hold('trigger', parked)
  hold('ended', parked)
  hold('person', parked)
  const letGo = createAgentRun('owner', 'trigger', 'st-trigger', undefined, { triggerWoken: true })
  const ended = createAgentRun('owner', 'ended', 'st-ended', undefined, { triggerWoken: true })
  const person = createAgentRun('owner', 'person', 'st-person')

  letGo.turnStartedAt = 1000
  for (const run of [letGo, ended, person]) registerAgentRun(run)
  letGo.abortController.abort(new RunHandoff('backend shutdown'))
  letGo.done = true
  // A Trigger turn that finished before the drain says nothing about what runs next.
  ended.done = true

  expect(await publishRuntimeHandoffs()).toBe(3)
  expect(JSON.parse(stored.get('team:trigger')!).triggerTurnSince).toBe(1000)
  expect(JSON.parse(stored.get('team:ended')!).triggerTurnSince).toBeUndefined()
  expect(JSON.parse(stored.get('team:person')!).triggerTurnSince).toBeUndefined()
  for (const run of [letGo, ended, person]) {
    run.releaseOwnership()
    agentRuns.delete(run.key)
  }
})

test('shutdown hands on a Trigger-only turn its reattached session has not carried on yet', async () => {
  hold(
    'reattached',
    Promise.resolve({ ...snapshot, state: 'active', phase: 'resume_disconnected' }),
  )
  // The run its dropped connection closed; the rest of the turn has not spoken yet.
  const lost = createAgentRun('owner', 'reattached', 'st-reattached', undefined, {
    triggerWoken: true,
  })

  registerAgentRun(lost)
  lost.done = true
  noteAdoptedTriggerTurn({ conversationId: 'reattached', triggerTurnSince: 1000 })

  expect(await publishRuntimeHandoffs()).toBe(1)
  expect(JSON.parse(stored.get('team:reattached')!).triggerTurnSince).toBe(1000)
  takeAdoptedTriggerTurn('reattached')
  lost.releaseOwnership()
  agentRuns.delete(lost.key)
})

test('the adopting replica carries a Trigger-only turn on quietly, until someone steers into it', async () => {
  await adoptRuntimeHandoff({ ...handoff(Date.now()), triggerTurnSince: 1000 })
  const carried = () => [...agentRuns.values()].find((run) => run.sessionId === 'conv' && !run.done)

  emit({
    kind: 'agent',
    update: {
      kind: 'runtime-state',
      snapshot: { schemaVersion: 2, state: 'active', phase: 'working' },
    },
  })
  emit({ kind: 'text', text: 'Checked.' })
  await until(() => carried() !== undefined)

  expect(carried()).toMatchObject({ runtimeOwned: true, triggerWoken: true, turnStartedAt: 1000 })

  emit({ kind: 'agent', update: { kind: 'steering', id: 'steer-1', text: 'Check B too' } })
  await until(() => carried()?.triggerWoken === undefined)

  expect(carried()?.triggerWoken).toBeUndefined()

  emit({
    kind: 'agent',
    update: { kind: 'runtime-state', snapshot: { schemaVersion: 2, state: 'idle', phase: 'idle' } },
  })
  await until(() => persisted.length > 0)
})

test('a new turn drops a handed-over Trigger turn the adopted session never carried on', () => {
  noteAdoptedTriggerTurn({ ...handoff(Date.now()), triggerTurnSince: 1000 })
  const run = createAgentRun('owner', 'conv', 'st-new-turn')

  registerAgentRun(run)

  expect(takeAdoptedTriggerTurn('conv')).toBeUndefined()

  run.releaseOwnership()
  agentRuns.delete(run.key)
})
