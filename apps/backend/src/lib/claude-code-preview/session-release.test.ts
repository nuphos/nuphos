import { afterEach, beforeEach, expect, test } from 'bun:test'

import { sessionsByConversation } from './agent-chat-registry'
import { sweepHeldSessions } from './session-holder'

import type { TeamPreviewClient, TeamSession } from './team-openab-runtime'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRedis } from '@/lib/test/doubles/redis'

const endpoint = { url: 'wss://runtime.invalid/acp', authKey: 'fixture' }
// The conversations the store reports as archived.
let archived: string[] = []
const closes: string[] = []

useRedis({
  withRedis: (op) =>
    op({
      set: async () => 'OK',
      eval: async () => 0,
    } as never),
})

useAgentDb({
  archivedConversations: async (sessionIds: string[]) =>
    new Set(sessionIds.filter((id) => archived.includes(id))),
})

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
  closes.length = 0
})
afterEach(() => sessionsByConversation.clear())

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

test('releases only the archived conversations among the sessions it holds', async () => {
  held('one')
  held('two')
  held('three')
  archived = ['one', 'three']
  await sweepHeldSessions()

  expect([...sessionsByConversation.keys()]).toEqual(['team:two'])
  expect(closes.toSorted()).toEqual(['sess-one', 'sess-three'])
})
