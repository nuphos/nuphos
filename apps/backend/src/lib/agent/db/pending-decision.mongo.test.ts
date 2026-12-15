// #3753: who may withdraw or correct a question, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { closeDb, connectDb } from '@/lib/db'

import {
  findInputRequest,
  resolvePlanInputRequests,
  updateInputRequest,
  withdrawExpiredInputRequests,
  withdrawInputRequest,
} from './pending-decision'
import { markDesktopTakenOver } from './desktop-takeover'
import { agentConversations } from './shared'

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
})
