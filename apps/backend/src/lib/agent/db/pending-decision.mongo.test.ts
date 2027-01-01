// #3753: who may withdraw or correct a question, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Collection } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { decisionVersion, resolveInputRequestIfVersion } from '../decision-version'
import {
  findInputRequest,
  resolvePlanInputRequests,
  updateInputRequest,
  withdrawExpiredInputRequests,
  withdrawInputRequest,
} from './pending-decision'
import { markDesktopTakenOver } from './desktop-takeover'
import { agentConversations } from './shared'

import type { InputRequest } from './pending-decision'

describe.skipIf(!process.env.TEST_MONGODB_URI)('withdrawing a question on a real database', () => {
  beforeAll(async () => {
    await connectDb()
  })
  afterAll(async () => {
    await closeDb()
  })

  test('the asker and the conversation it is about may withdraw it; only the asker corrects it', async () => {
    const [owner, stranger] = [randomUUID(), randomUUID()]
    const [asker, about, unrelated, strangers] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ]
    const id = `nuphos-${randomUUID()}`

    await agentConversations().insertMany([
      {
        sessionId: asker,
        userId: owner,
        inputRequests: [
          {
            id,
            category: 'approval',
            question: 'Approve the plan?',
            about: [about],
            askedAt: new Date(),
            status: 'open',
          },
        ],
      },
      { sessionId: about, userId: owner },
      { sessionId: unrelated, userId: owner },
      { sessionId: strangers, userId: stranger },
    ] as never[])

    expect(await updateInputRequest(about, owner, id, { question: 'Approve the new plan?' })).toBe(
      false,
    )
    expect(await withdrawInputRequest(unrelated, owner, id)).toBe(false)
    expect(await withdrawInputRequest(about, stranger, id)).toBe(false)
    expect(await withdrawInputRequest(strangers, stranger, id)).toBe(false)
    expect((await findInputRequest(asker, owner, id))?.question).toBe('Approve the plan?')

    expect(await withdrawInputRequest(about, owner, id)).toBe(true)
    expect(await findInputRequest(asker, owner, id)).toBeUndefined()
    expect(await withdrawInputRequest(about, owner, id)).toBe(false)

    await agentConversations().deleteMany({
      sessionId: { $in: [asker, about, unrelated, strangers] },
    })
  })

  test('the asker corrects its own card, but not a connector card the server wrote', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const request = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      category: 'approval',
      question: 'Delete the connector?',
      askedAt: new Date(),
      status: 'open',
      ...extra,
    })

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [request('mine'), request('server', { connectorChange: 'a'.repeat(64) })],
    } as never)

    expect(await updateInputRequest(session, owner, 'mine', { question: 'Delete it?' })).toBe(true)
    expect(await updateInputRequest(session, owner, 'server', { question: 'Rename it?' })).toBe(
      false,
    )
    expect((await findInputRequest(session, owner, 'mine'))?.question).toBe('Delete it?')
    expect((await findInputRequest(session, owner, 'server'))?.question).toBe(
      'Delete the connector?',
    )

    await agentConversations().deleteMany({ sessionId: session })
  })

  test('a takeover is stamped once, on the open computer card for that display only', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const request = (id: string, display: number, category = 'computer', deviceId = 'dev-1') => ({
      id,
      category,
      question: 'Sign in',
      desktop: { deviceId, display, title: 'Box · :1' },
      askedAt: new Date(),
      status: 'open',
    })

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [
        request('a', 1),
        request('b', 2),
        request('c', 1, 'approval'),
        request('d', 1, 'computer', 'mac-1'),
      ],
    } as never)

    await markDesktopTakenOver(session, 'dev-1', 1, new Date(1_000))
    await markDesktopTakenOver(session, 'dev-1', 1, new Date(9_000))
    const taken = (id: string) => findInputRequest(session, owner, id).then((r) => r?.takenOverAt)

    expect(await taken('a')).toEqual(new Date(1_000))
    expect(await taken('b')).toBeUndefined()
    expect(await taken('c')).toBeUndefined()
    // The same display number on another computer is another desktop.
    expect(await taken('d')).toBeUndefined()

    await agentConversations().deleteMany({ sessionId: session })
  })

  test('a question past its expiresAt is withdrawn; one still open or without it stays', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const now = new Date('2026-12-12T10:00:00Z')
    const request = (id: string, expiresAt?: Date) => ({
      id,
      category: 'approval',
      question: 'Join the call?',
      askedAt: new Date('2026-12-12T09:00:00Z'),
      status: 'open',
      ...(expiresAt ? { expiresAt } : {}),
    })

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [
        request('past', new Date(now.getTime() - 1)),
        request('later', new Date(now.getTime() + 60_000)),
        request('never'),
      ],
    } as never)

    await withdrawExpiredInputRequests(now)
    const conversation = await agentConversations().findOne({ sessionId: session })

    expect(conversation?.inputRequests?.map((r) => r.id)).toEqual(['later', 'never'])
    // A link to it still reads.
    expect(conversation?.closedInputRequests).toEqual([
      { id: 'past', question: 'Join the call?', outcome: 'withdrawn' },
    ])

    await agentConversations().deleteMany({ sessionId: session })
  })

  test('a decided plan’s question is closed as answered', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const request = (id: string, planId: string) => ({
      id,
      category: 'approval',
      question: `Approve plan #${planId}?`,
      planId,
      askedAt: new Date(),
      status: 'open',
    })

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [request('a', '7'), request('b', '8')],
    } as never)

    await resolvePlanInputRequests(session, '7')
    const conversation = await agentConversations().findOne({ sessionId: session })

    expect(conversation?.inputRequests?.map((r) => r.id)).toEqual(['b'])
    expect(conversation?.closedInputRequests).toEqual([
      { id: 'a', question: 'Approve plan #7?', outcome: 'answered' },
    ])

    await agentConversations().deleteMany({ sessionId: session })
  })

  test('a versioned answer matches requests with missing optional fields and multiSelect absent or false', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const absent = {
      id: 'absent',
      category: 'preference',
      question: 'Which region?',
      askedAt: new Date('2026-01-01T00:00:00Z'),
      status: 'open',
    } as InputRequest
    const falseMulti = {
      ...absent,
      id: 'false-multi',
      multiSelect: false,
    } as InputRequest

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [absent, falseMulti],
    } as never)

    expect(
      await resolveInputRequestIfVersion(session, owner, 'absent', decisionVersion(absent)),
    ).toBe('resolved')
    expect(
      await resolveInputRequestIfVersion(
        session,
        owner,
        'false-multi',
        decisionVersion(falseMulti),
      ),
    ).toBe('resolved')
    const stored = await agentConversations().findOne({ sessionId: session })

    expect(stored?.inputRequests).toEqual([])
    expect(stored?.closedInputRequests?.map((request) => request.id)).toEqual([
      'absent',
      'false-multi',
    ])
    await agentConversations().deleteMany({ sessionId: session })
  })

  test('a versioned answer matches a question with nested questions', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const nested = {
      id: 'nested',
      category: 'preference',
      question: 'Which deploy?',
      body: 'Pick the region and zone.',
      options: ['us', 'eu'],
      questions: [
        { question: 'Which zone?', options: ['a', 'b'] },
        {
          question: 'Which window?',
          options: ['now', 'later'],
          body: 'A nested body.',
        },
      ],
      multiSelect: true,
      files: ['group-1'],
      askedAt: new Date('2026-01-01T00:00:00Z'),
      status: 'open',
    } as InputRequest

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [nested],
    } as never)

    expect(
      await resolveInputRequestIfVersion(session, owner, 'nested', decisionVersion(nested)),
    ).toBe('resolved')
    const stored = await agentConversations().findOne({ sessionId: session })

    expect(stored?.inputRequests).toEqual([])
    expect(stored?.closedInputRequests).toEqual([
      { id: 'nested', question: 'Which deploy?', outcome: 'answered' },
    ])
    await agentConversations().deleteMany({ sessionId: session })
  })

  test('a change between read and write leaves the question open and reports changed', async () => {
    const [owner, session] = [randomUUID(), randomUUID()]
    const id = 'race'
    const request = {
      id,
      category: 'preference',
      question: 'Which region?',
      options: ['us', 'eu'],
      multiSelect: false,
      askedAt: new Date('2026-01-01T00:00:00Z'),
      status: 'open',
    } as InputRequest
    const version = decisionVersion(request)

    await agentConversations().insertOne({
      sessionId: session,
      userId: owner,
      inputRequests: [request],
    } as never)
    const originalUpdateOne = Reflect.get(Collection.prototype, 'updateOne') as (
      ...args: unknown[]
    ) => Promise<unknown>
    let interleaved = false
    const spy = spyOn(Collection.prototype, 'updateOne').mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      const [filter] = args as [Record<string, unknown>]

      if (!interleaved && filter && filter.sessionId === session) {
        interleaved = true
        await originalUpdateOne.call(
          this,
          { sessionId: session, userId: owner },
          { $set: { 'inputRequests.0.question': 'Changed mid-answer?' } },
        )
      }

      return originalUpdateOne.apply(this, args)
    } as never)

    try {
      expect(await resolveInputRequestIfVersion(session, owner, id, version)).toBe('changed')
      expect(interleaved).toBe(true)
      const stored = await agentConversations().findOne({ sessionId: session })

      expect(stored?.inputRequests).toHaveLength(1)
      expect(stored?.inputRequests?.[0]?.question).toBe('Changed mid-answer?')
      expect(stored?.closedInputRequests).toBeUndefined()
    } finally {
      spy.mockRestore()
      await agentConversations().deleteMany({ sessionId: session })
    }
  })
})
