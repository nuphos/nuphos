import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { openConversationSession } from './open-conversation-session'
import { sweepHeldSessions } from './session-holder'
import { RUNTIME_SESSION_TTL_MS } from './session-release'

import type { TeamPreviewClient, TeamSession } from './team-openab-runtime'

import { replicaId } from '@/lib/redis'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'
import { agentRuns, createAgentRun, registerAgentRun } from '@/routes/agent/run-registry'

const endpoint = { url: 'wss://runtime.invalid/acp', authKey: 'fixture' }
// The conversations the store reports as archived.
let archived: string[] = []
// When the store last saw activity on a conversation; now unless set.
let lastActive: Record<string, number> = {}
// What the holder key says: this replica's id while it still holds the session.
let holder: string | null = replicaId
// The holder keys the sweep wrote, which for a session it releases should be none.
const writes: string[] = []
const closes: string[] = []
const noop = () => {}

useRedis({
  withRedis: (op) =>
    op({
      set: async (key: string) => {
        writes.push(key)

        return 'OK'
      },
      get: async () => holder,
      eval: async (_script: string, _keys: number, key: string) => {
        writes.push(key)

        return 1
      },
    } as never),
})

useAgentDb({
  releasableConversations: async (sessionIds: string[], _teamId: string, idleBefore?: Date) =>
    new Map(
      sessionIds.flatMap((id): [string, 'archived' | 'idle'][] => {
        if (archived.includes(id)) return [[id, 'archived']]
        if (idleBefore && (lastActive[id] ?? Date.now()) < idleBefore.getTime())
          return [[id, 'idle']]

        return []
      }),
    ),
  getConversationPreviewAttachment: async (conversationId: string) => ({
    openabSessionId: `sess-${conversationId}`,
    runtimeUrl: endpoint.url,
  }),
  markConversationWorkLost: async () => {},
})
useDb({ db: () => ({ collection: () => ({ findOne: async () => null }) }) })

const held = (conversationId: string, extra: Partial<TeamSession> = {}): TeamSession => {
  const session: TeamSession = {
    teamId: 'team',
    conversationId,
    userId: 'user',
    locale: 'en-US',
    openabSessionId: `sess-${conversationId}`,
    endpoint,
    client: {
      closeSession: async (sessionId: string) => {
        closes.push(sessionId)

        return {}
      },
    } as unknown as TeamPreviewClient,
    mcpServers: [],
    systemPrompt: 'context',
    ...extra,
  }

  sessionsByConversation.set(`team:${conversationId}`, session)

  return session
}

beforeEach(() => {
  archived = []
  lastActive = {}
  holder = replicaId
  writes.length = 0
  closes.length = 0
})
afterEach(() => {
  sessionsByConversation.clear()
  agentRuns.clear()
})

// #5002: every conversation a replica opened stayed in this map until the backend
// restarted, and the runtime kept a gateway entry and the session's meta — the
// system prompt among it — for a resume that never comes.
test('releases an archived conversation and tells the runtime to free it', async () => {
  let observing = true
  const session = held('archived', {
    stopObserving: () => {
      observing = false
    },
  })

  archived = ['archived']
  await sweepHeldSessions()

  expect(sessionsByConversation.has('team:archived')).toBe(false)
  expect(closes).toEqual([session.openabSessionId])
  expect(observing).toBe(false)
})

test('keeps a conversation that is not archived', async () => {
  held('live')
  await sweepHeldSessions()

  expect(sessionsByConversation.has('team:live')).toBe(true)
  expect(closes).toEqual([])
})

// Archiving a conversation from inside a turn of its own leaves that turn
// running: closing the session under it would take the agent down mid-turn.
for (const [what, working] of [
  ['a turn nobody stopped', { activeTurn: { cancelled: false } }],
  ['an autonomous transcript still open', { autonomousTranscriptOpen: true }],
] as const)
  test(`keeps an archived conversation with ${what}`, async () => {
    held('archived', working)
    archived = ['archived']
    await sweepHeldSessions()

    expect(sessionsByConversation.has('team:archived')).toBe(true)
    expect(closes).toEqual([])
  })

// The runtime sets `activeTurn` at admission, and a turn reaches that only after
// opening the session, loading it and packing its prompt. A sweep in that window
// would close the session the turn is about to prompt, so the registered run is
// what the sweep reads: a turn that unarchived its conversation and is on its way
// to the runtime keeps the session it just took.
test('keeps the session of an archived conversation a turn is starting on', async () => {
  held('archived')
  archived = ['archived']
  registerAgentRun(createAgentRun('user', 'archived', 'run-starting'))
  await sweepHeldSessions()

  expect(sessionsByConversation.has('team:archived')).toBe(true)
  expect(closes).toEqual([])
})

// The registered run only speaks for this replica. A turn that unarchived the
// conversation may have resumed the same session on another one while the read of
// the store ran, and `session/close` would take that turn's session down — the
// holder claim is where that shows. The stale entry stays until a sweep finds the
// claim free again.
test('leaves a session another replica holds the claim on', async () => {
  held('archived')
  archived = ['archived']
  holder = 'other-replica'
  await sweepHeldSessions()

  expect(sessionsByConversation.has('team:archived')).toBe(true)
  expect(closes).toEqual([])
})

// Reading the claim is the whole of what the sweep needs: it is about to let the
// session go, so taking the claim would leave this replica's id on a key nothing
// renews, and the next replica to resume that session would be refused until the
// key expired.
test('does not take the claim of a session it releases', async () => {
  held('archived')
  archived = ['archived']
  holder = null
  await sweepHeldSessions()

  expect(closes).toEqual(['sess-archived'])
  expect(writes).toEqual([])
})

test('releases only the archived conversations among the sessions it holds', async () => {
  held('one')
  held('two')
  held('three')
  archived = ['one', 'three']
  await sweepHeldSessions()

  expect([...sessionsByConversation.keys()]).toEqual(['team:two'])
  expect(closes).toEqual(['sess-one', 'sess-three'])
})

// #7645: a conversation that went quiet without being archived stayed in this map,
// its system prompt and MCP declaration with it, until the backend restarted.
test('lets go of a conversation idle past the runtime session TTL, on this replica only', async () => {
  let observing = true

  held('quiet', {
    stopObserving: () => {
      observing = false
    },
  })
  lastActive = { quiet: Date.now() - RUNTIME_SESSION_TTL_MS - 60_000 }
  await sweepHeldSessions()

  expect(sessionsByConversation.has('team:quiet')).toBe(false)
  expect(observing).toBe(false)
  // A close would purge the agent's own session, which the next prompt resumes.
  expect(closes).toEqual([])
})

// Until the runtime has ended the inner session, the agent may still have work it
// armed — a monitor, a background shell — whose output comes back through this one.
test('keeps a conversation idle for less than the runtime session TTL', async () => {
  held('recent')
  lastActive = { recent: Date.now() - RUNTIME_SESSION_TTL_MS + 60_000 }
  await sweepHeldSessions()

  expect(sessionsByConversation.has('team:recent')).toBe(true)
})

test('the next prompt of a released idle conversation resumes its stored session', async () => {
  const loads: string[] = []
  const creates: number[] = []
  const acquire = spyOn(registry, 'acquire').mockImplementation(
    async () =>
      ({
        loadSession: async (sessionId: string) => {
          loads.push(sessionId)

          return { alive: true }
        },
        createSession: async () => {
          creates.push(1)

          return { sessionId: 'sess-new' }
        },
        onSessionUpdate: () => noop,
        onSessionPermission: () => noop,
        onClosed: () => noop,
        onRetired: () => noop,
      }) as unknown as TeamPreviewClient,
  )

  try {
    held('quiet')
    lastActive = { quiet: Date.now() - RUNTIME_SESSION_TTL_MS - 60_000 }
    await sweepHeldSessions()
    const reopened = await openConversationSession(
      'team',
      'quiet',
      'user',
      'en-US',
      endpoint,
      [],
      'context',
      {},
    )

    expect(reopened.openabSessionId).toBe('sess-quiet')
    expect(sessionsByConversation.get('team:quiet')).toBe(reopened)
    expect(loads).toEqual(['sess-quiet'])
    expect(creates).toEqual([])
    reopened.stopObserving?.()
  } finally {
    acquire.mockRestore()
  }
})
