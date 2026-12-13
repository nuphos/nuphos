// /usage/query through the real app, /teams router and its auth middleware: every member gets
// the team's numbers, and only an administrator gets another member's conversation name. The
// database answers with one group in an administrator's conversation.
import { describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { NuphosTeamRole } from '@/lib/identity/types'

const TEAM = '64b5f1c2e4b0a1d2c3e4f5a6'
const ADMIN = '62e6289482f5f9d9408f1a79'
const MEMBER = '62e6289482f5f9d9408f1a7a'
const CHAT = 'admin-chat'

let role: NuphosTeamRole = 'VIEWER'
let caller = MEMBER
let pipeline: unknown[] = []

// What each collection answers: a single usage group, and the conversation it belongs to.
const answers: Record<string, unknown[]> = {
  agent_token_usage_slots: [
    {
      _id: { conversation: CHAT, provider: 'claude-code', modelId: 'claude-opus-5-5' },
      inputTokens: 900,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 100,
      reasoningTokens: 0,
      totalTokens: 1000,
    },
  ],
  agent_conversations: [{ sessionId: CHAT, title: 'Pricing plan', userId: ADMIN }],
}
const answering = (collection: string) => {
  // Honours the two filters the reads here use: which conversations, and private ones only.
  const read = (query?: { generalAccess?: string; sessionId?: { $in: string[] } }) => {
    const all = (answers[collection] ?? []) as { generalAccess?: string; sessionId?: string }[]
    const kept = all.filter(
      (doc) =>
        (!query?.generalAccess || doc.generalAccess === query.generalAccess) &&
        (!query?.sessionId || query.sessionId.$in.includes(doc.sessionId ?? '')),
    )
    const cursor = {
      project: () => cursor,
      map: () => cursor,
      toArray: () => Promise.resolve(kept),
    }

    return cursor
  }

  return {
    find: read,
    // Every slot is summed already, so a read is the one aggregate over them.
    findOne: () => Promise.resolve({ from: new Date(0), to: new Date('2100-01-01') }),
    aggregate: (stages: unknown[]) => {
      pipeline = stages

      return read()
    },
  }
}

useDb({ db: () => ({ collection: answering }) })
useIdentity({
  authenticateToken: () =>
    Promise.resolve({ user: { id: caller, email: 'm@example.com', name: 'Member' } } as never),
  getTeamMembership: () => Promise.resolve({ role, team: { id: TEAM } } as never),
  getTeamMembers: () => Promise.resolve([] as never),
})

const { app } = await import('@/index-app')

const read = async (who: string, teamRole: NuphosTeamRole) => {
  caller = who
  role = teamRole
  const query = new URLSearchParams({
    from: '2026-11-11T00:00:00.000Z',
    to: '2026-11-18T00:00:00.000Z',
    groupBy: 'conversation',
  })
  const response = await app.request(`/teams/${TEAM}/usage/query?${query.toString()}`, {
    headers: { Authorization: 'Bearer session' },
  })

  expect(response.status).toBe(200)

  return (await response.json()) as {
    rows: { keys: { conversation: string }; totalTokens: number }[]
    names: { conversation: Record<string, string | null> }
  }
}

describe('/usage/query', () => {
  test.each(['EDITOR', 'VIEWER'] as const)(
    'a member with %s gets the team’s numbers but not an administrator’s conversation name',
    async (teamRole) => {
      const answer = await read(MEMBER, teamRole)

      expect(answer.rows).toEqual([
        expect.objectContaining({ keys: { conversation: CHAT }, totalTokens: 1000 }),
      ])
      expect(answer.names.conversation).toEqual({ [CHAT]: null })
    },
  )

  test('an administrator gets the name', async () => {
    expect((await read(ADMIN, 'ADMINISTRATOR')).names.conversation).toEqual({
      [CHAT]: 'Pricing plan',
    })
  })

  test('the owner gets their own name, whatever their role', async () => {
    answers.agent_conversations = [{ sessionId: CHAT, title: 'Pricing plan', userId: MEMBER }]
    expect((await read(MEMBER, 'VIEWER')).names.conversation).toEqual({ [CHAT]: 'Pricing plan' })
  })

  // The merge itself runs in the database; usage-query.mongo.test.ts checks it against MongoDB.
  test('the query hides other members’ private conversations from the caller', async () => {
    await read(MEMBER, 'EDITOR')

    expect(JSON.stringify(pipeline)).toContain(
      JSON.stringify({ $ne: ['$conversation.userId', MEMBER] }),
    )
  })
})
