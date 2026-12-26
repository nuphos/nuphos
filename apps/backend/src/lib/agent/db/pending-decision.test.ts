import { beforeEach, describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import { getConversations } from './conversations-list'
import {
  addInputRequest,
  attentionInputRequests,
  openInputRequests,
  reopenInputRequest,
  resolveInputRequest,
  updateInputRequest,
} from './pending-decision'

import type { InputRequest } from './pending-decision'

import type * as dbActual from '@/lib/db'

type Doc = Record<string, unknown>

const updates: { filter: Doc; update: Doc }[] = []
let lastQuery: Doc | undefined
// When set, updates apply to these documents the way Mongo would match them.
let stored: Doc[] | null = null

const elementOf = (doc: Doc, filter: Doc) => {
  const wanted = (filter.inputRequests as { $elemMatch?: Doc } | undefined)?.$elemMatch

  return wanted
    ? ((doc.inputRequests ?? []) as Doc[]).find((entry) =>
        Object.entries(wanted).every(([key, value]) => entry[key] === value),
      )
    : undefined
}
const has = (doc: Doc, id: unknown): boolean =>
  id && typeof id === 'object' && '$ne' in id
    ? !has(doc, id.$ne)
    : ((doc.inputRequests ?? []) as Doc[]).some((entry) => entry.id === id)
const matches = (doc: Doc, filter: Doc) =>
  Object.entries(filter).every(([key, value]) =>
    key === 'inputRequests'
      ? elementOf(doc, filter) !== undefined
      : key === 'inputRequests.id'
        ? has(doc, value)
        : doc[key] === value,
  )

const collection = {
  distinct: () => Promise.resolve([]),
  async updateOne(filter: Doc, update: Doc) {
    updates.push({ filter, update })
    if (!stored) return { matchedCount: 1 }
    const doc = stored.find((candidate) => matches(candidate, filter))

    const pushed = (update.$push as { inputRequests?: { $each: Doc[] } } | undefined)?.inputRequests
      ?.$each
    const pulled = (update.$pull as { inputRequests?: { id: string } } | undefined)?.inputRequests
      ?.id

    if (doc && pushed) doc.inputRequests = [...((doc.inputRequests ?? []) as Doc[]), ...pushed]
    if (doc && pulled) {
      doc.inputRequests = (doc.inputRequests as Doc[]).filter((entry) => entry.id !== pulled)

      return { matchedCount: 1 }
    }

    return { matchedCount: doc ? 1 : 0 }
  },
  async findOne(filter: Doc) {
    return stored?.find((candidate) => matches(candidate, filter)) ?? null
  },
  find(query: Doc) {
    lastQuery = query

    return { sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }
  },
}

useDb({ db: (() => ({ collection: () => collection })) as unknown as typeof dbActual.db })

beforeEach(() => {
  updates.length = 0
  lastQuery = undefined
  stored = null
})

const request = {
  id: 'nuphos-1',
  category: 'approval' as const,
  question: 'Merge #468?',
  options: ['Merge', 'Hold'],
  askedAt: new Date('2026-10-19T00:00:00Z'),
}

describe('input requests', () => {
  test('a new question joins the open ones instead of replacing them', async () => {
    await addInputRequest('s1', 'owner', request)

    expect(updates).toEqual([
      {
        filter: { sessionId: 's1', userId: 'owner' },
        update: { $push: { inputRequests: { $each: [{ ...request, status: 'open' }] } } },
      },
    ])
  })

  test('a key in a question is kept as the card shows it, in every part', async () => {
    const key = `ghp_${'aB3dE6gH9jK2'.repeat(3)}`
    const shown = '[REDACTED:github-token]'
    const npmKey = `npm_${'abcDEF123456'.repeat(3)}`
    const asked = (word: string, other: string) => ({
      question: `Rotate ${word}?`,
      body: `Found\n${word} and ${other} in the log.`,
      options: [`Rotate ${word}`, 'Keep it'],
      questions: [{ question: `When does ${word} go?`, options: ['Now', `After ${word}`] }],
      fields: [{ name: 'NEW_KEY', label: `The key after ${word}` }],
      desktop: { deviceId: 'd1', display: 100, title: `Mac ${word}` },
    })

    await addInputRequest('s1', 'owner', { ...request, ...asked(key, npmKey) })
    expect(updates[0]?.update).toEqual({
      $push: {
        inputRequests: {
          $each: [{ ...request, ...asked(shown, '[REDACTED:npm]'), status: 'open' }],
        },
      },
    })

    await updateInputRequest('s1', 'owner', 'nuphos-1', { question: `Drop ${key}?` })
    const set = updates.at(-1)?.update.$set as Doc

    expect(set['inputRequests.$.question']).toBe(`Drop ${shown}?`)
    expect(set).not.toHaveProperty('inputRequests.$.body')
  })

  test('open requests are never dropped, however many there are', async () => {
    const owned: Doc = {
      sessionId: 's1',
      userId: 'owner',
      inputRequests: Array.from({ length: 100 }, (_, n) => ({
        ...request,
        id: `nuphos-${String(n)}`,
        status: 'open',
      })),
    }

    stored = [owned]
    await addInputRequest('s1', 'owner', { ...request, id: 'nuphos-new' })

    expect(owned.inputRequests).toHaveLength(101)
    expect(updates.some((update) => '$pull' in update.update)).toBe(false)
  })

  test('resolving takes exactly that request off the list, and keeps what became of it', async () => {
    stored = [{ sessionId: 's1', userId: 'owner', inputRequests: [{ ...request, status: 'open' }] }]
    expect(await resolveInputRequest('s1', 'owner', 'nuphos-1')).toBe(true)

    expect(updates).toEqual([
      {
        filter: { sessionId: 's1', userId: 'owner', 'inputRequests.id': 'nuphos-1' },
        update: {
          $pull: { inputRequests: { id: 'nuphos-1' } },
          $push: {
            closedInputRequests: {
              $each: [{ id: 'nuphos-1', question: 'Merge #468?', outcome: 'answered' }],
              $slice: -50,
            },
          },
        },
      },
    ])
  })

  test("an answer from another owner's record or with an unknown id resolves nothing", async () => {
    const owned: Doc = {
      sessionId: 's1',
      userId: 'owner',
      inputRequests: [{ ...request, status: 'open' }],
    }

    stored = [owned, { sessionId: 's1', userId: 'intruder' }]

    expect(await resolveInputRequest('s1', 'intruder', 'nuphos-1')).toBe(false)
    expect(await resolveInputRequest('s1', 'owner', 'nuphos-unknown')).toBe(false)
    expect(owned.inputRequests).toHaveLength(1)
    expect(await resolveInputRequest('s1', 'owner', 'nuphos-1')).toBe(true)
    expect(owned.inputRequests).toEqual([])
    expect(await resolveInputRequest('s1', 'owner', 'nuphos-1')).toBe(false)
  })

  test('an answer whose agent could not be told puts the request back once', async () => {
    const owned: Doc = { sessionId: 's1', userId: 'owner', inputRequests: [] }

    stored = [owned]
    await reopenInputRequest('s1', 'owner', { ...request, status: 'open' })

    expect(owned.inputRequests).toEqual([{ ...request, status: 'open' }])
    expect(updates[0]?.filter).toEqual({
      sessionId: 's1',
      userId: 'owner',
      'inputRequests.id': { $ne: 'nuphos-1' },
    })
  })

  // #3470: a card rewritten in place says when, so an old question's new premise is visible.
  test('correcting a question stamps when it was last edited', async () => {
    const before = Date.now()

    expect(await updateInputRequest('s1', 'u1', 'nuphos-1', { question: 'Merge #469?' })).toBe(true)
    const set = updates.at(-1)?.update.$set as Doc

    expect(set['inputRequests.$.question']).toBe('Merge #469?')
    expect((set['inputRequests.$.updatedAt'] as Date).getTime()).toBeGreaterThanOrEqual(before)
  })

  test('open requests are the open ones, oldest first', () => {
    const newer = { ...request, id: 'nuphos-2', askedAt: new Date('2026-10-20T00:00:00Z') }
    const older = { ...request, id: 'nuphos-1' }
    // Kept as history before conversations held only open requests.
    const answered = { ...request, id: 'nuphos-0', status: 'answered' } as unknown as InputRequest
    const open = openInputRequests({
      inputRequests: [{ ...newer, status: 'open' }, answered, { ...older, status: 'open' }],
    })

    expect(open.map((entry) => entry.id)).toEqual(['nuphos-1', 'nuphos-2'])
  })

  test('the Inbox lists conversations with any open request, trigger runs included', async () => {
    await getConversations('642802f4c38340345aa2384d', {
      teamId: '64b5f1c2e4b0a1d2c3e4f5a6',
      pendingDecision: true,
      archived: 'exclude',
      search: 'merge',
    })

    expect(lastQuery).toMatchObject({ archivedAt: { $exists: false } })
    expect(lastQuery).not.toHaveProperty(['metadata.trigger.id'])
    expect(lastQuery).not.toHaveProperty('userId')
    expect((lastQuery as { $and: unknown[] }).$and).toContainEqual({
      $or: [
        {
          'inputRequests.status': 'open',
          $or: [
            { botOnboarding: { $nin: ['pending', 'active'] } },
            { inputRequests: { $elemMatch: { status: 'open', category: { $ne: 'preference' } } } },
          ],
          userId: '642802f4c38340345aa2384d',
        },
        {
          'signInRequest.askedUserIds': '642802f4c38340345aa2384d',
          'signInRequest.askedAt': { $gt: expect.any(Date) },
          $expr: { $eq: ['$signInRequest.runtimeId', '$runtimeId'] },
        },
      ],
    })
  })

  test("the Inbox lists a teammate's conversation that asked the viewer to sign in", async () => {
    await getConversations('642802f4c38340345aa2384d', {
      teamId: '64b5f1c2e4b0a1d2c3e4f5a6',
      pendingDecision: true,
      scope: 'team',
    })
    const and = (lastQuery as { $and: Record<string, unknown>[] }).$and

    // Still only what the viewer may read.
    expect(and[0]).toHaveProperty('$or')
    expect(and[1]).toEqual({
      $or: [
        {
          'inputRequests.status': 'open',
          $or: [
            { botOnboarding: { $nin: ['pending', 'active'] } },
            { inputRequests: { $elemMatch: { status: 'open', category: { $ne: 'preference' } } } },
          ],
        },
        {
          'signInRequest.askedUserIds': '642802f4c38340345aa2384d',
          'signInRequest.askedAt': { $gt: expect.any(Date) },
          $expr: { $eq: ['$signInRequest.runtimeId', '$runtimeId'] },
        },
      ],
    })
  })

  test('narrowing the team Inbox to one member narrows the sign-in asks too', async () => {
    await getConversations('642802f4c38340345aa2384d', {
      teamId: '64b5f1c2e4b0a1d2c3e4f5a6',
      pendingDecision: true,
      scope: 'team',
      ownerId: 'member-1',
    })
    const and = (lastQuery as { $and: Record<string, unknown>[] }).$and

    expect(and[1]).toMatchObject({
      $or: [
        {
          'inputRequests.status': 'open',
          $or: [
            { botOnboarding: { $nin: ['pending', 'active'] } },
            { inputRequests: { $elemMatch: { status: 'open', category: { $ne: 'preference' } } } },
          ],
          userId: 'member-1',
        },
        { userId: 'member-1', 'signInRequest.askedUserIds': '642802f4c38340345aa2384d' },
      ],
    })
  })
})

test('chat listings opt into onboarding without removing the pending-question filter', async () => {
  await getConversations('owner', {
    teamId: 'team',
    pendingDecision: true,
    includeOnboarding: true,
  })
  expect((lastQuery as { $and: unknown[] }).$and).toContainEqual({
    $or: [
      { 'inputRequests.status': 'open', userId: 'owner' },
      {
        'signInRequest.askedUserIds': 'owner',
        'signInRequest.askedAt': { $gt: expect.any(Date) },
        $expr: { $eq: ['$signInRequest.runtimeId', '$runtimeId'] },
      },
    ],
  })
})

test('an introduced Bot keeps its open preference questions as attention', () => {
  const inputRequests = [{ id: 'q', status: 'open', category: 'preference' } as InputRequest]

  expect(attentionInputRequests({ botOnboarding: 'started', inputRequests })).toEqual(inputRequests)
  expect(attentionInputRequests({ botOnboarding: 'active', inputRequests })).toEqual([])
})
