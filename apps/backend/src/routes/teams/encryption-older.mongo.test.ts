// The sealed copies of what a team wrote before it turned encryption on, through Hono against a
// real MongoDB: each member is handed their own records, and the records themselves stay as they are.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { reminders } from '@/lib/agent/reminders'
import { taskReports } from '@/lib/agent/task-reports'
import { todos } from '@/lib/agent/todos'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { sealedCopies } from '@/lib/older-text'
import { requireTeamMember } from '@/middleware/auth'

import { registerTeamEncryptionRoutes } from './encryption'

import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const MEMBER = new ObjectId().toHexString()
const OTHER = new ObjectId().toHexString()
const teamId = TEAM.toHexString()
const before = new Date('2026-01-01T00:00:00Z')
const since = new Date('2026-06-01T00:00:00Z')
const after = new Date('2026-07-01T00:00:00Z')
const envelope = (letter = 'A') => `e2e1.1.${letter.repeat(80)}`

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? '')
  await next()
})
scoped.use('*', requireTeamMember())
registerTeamEncryptionRoutes(scoped)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

type Listed = {
  conversations: number
  records: {
    id: string
    for: string
    revision: string
    texts: string[]
    copy?: { id: string; sealed: string[] }
  }[]
}

const older = (init?: RequestInit, user = MEMBER, query = '') =>
  app.request(`/teams/${teamId}/encryption/older${query}`, {
    ...init,
    headers: { 'x-test-user': user },
  })
const next = async (user = MEMBER) => (await (await older(undefined, user)).json()) as Listed
const nextRecord = async () => {
  const [record] = (await next()).records

  if (!record) throw new Error('no record was given')

  return record
}
const post = (records: unknown[], user = MEMBER) =>
  older({ method: 'POST', body: JSON.stringify({ records }) }, user)
const saved = async (records: unknown[], user = MEMBER) =>
  ((await (await post(records, user)).json()) as { saved: number }).saved
const sealedFor = ({ id, revision, texts }: Listed['records'][number]) => ({
  id,
  revision,
  sealed: texts.map(() => envelope()),
})

/** What an app does until nothing is left, or for `rounds` answers. Returns every text it was given. */
async function work(user = MEMBER, rounds = 100) {
  const seen: string[] = []

  for (let round = 0; round < rounds; round++) {
    const { records, conversations } = await next(user)

    if (!records.length && !conversations) return seen
    if (!records.length) continue
    seen.push(...records.filter((one) => !one.copy).flatMap((one) => one.texts))
    await saved(records.map(answerTo), user)
  }

  return seen
}

const text = (words: string) => ({ type: 'text', text: words })
const message = (sessionId: string, index: number, words: string, createdAt = before) => ({
  _id: new ObjectId(),
  sessionId,
  userId: MEMBER,
  messageId: `${sessionId}-${index}`,
  index,
  role: 'user' as const,
  parts: [text(words)],
  createdAt,
})

async function conversation(sessionId: string, userId = MEMBER, more: object = {}) {
  await agentConversations().insertOne({
    sessionId,
    teamId,
    userId,
    title: `title of ${sessionId}`,
    createdAt: before,
    updatedAt: before,
    ...more,
  } as never)
}

const answerTo = (one: Listed['records'][number]) =>
  one.copy ? { id: one.id, revision: one.revision, checked: one.copy.id } : sealedFor(one)

/** The places of the messages whose copy was not checked, once nothing is left to do. */
async function unchecked(sessionId: string) {
  await work()
  const copies = await sealedCopies()
    .find({ sessionId, checkedAt: { $exists: true } })
    .toArray()
  const places = new Set(copies.map((one) => one.index))

  expect(await agentConversations().findOne({ sessionId })).toHaveProperty('olderSealedAt')

  return (await agentMessages().find({ sessionId }).toArray())
    .map((one) => one.index)
    .filter((index) => !places.has(index))
}

const live = async () =>
  JSON.stringify([
    await agentConversations()
      .find({ teamId }, { projection: { olderSealedAt: 0 } })
      .toArray(),
    await agentMessages().find().sort({ _id: 1 }).toArray(),
    await todos().find().toArray(),
    await reminders().find().toArray(),
    await taskReports().find().toArray(),
  ])

describe.skipIf(!process.env.TEST_MONGODB_URI)('sealed copies of older text on MongoDB', () => {
  beforeAll(connectDb)
  beforeEach(async () => {
    await teams().replaceOne(
      { _id: TEAM },
      {
        name: 'Acme test team',
        ownerID: new ObjectId(MEMBER),
        members: [MEMBER, OTHER].map((id) => ({
          userId: new ObjectId(id),
          role: 'EDITOR',
          joinedAt: before,
        })),
        encryption: { state: 'enabling', since },
        createdAt: before,
        updatedAt: before,
      } as never,
      { upsert: true },
    )
    for (const each of [
      agentConversations(),
      agentMessages(),
      todos(),
      reminders(),
      taskReports(),
      sealedCopies(),
    ])
      await each.deleteMany({})
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await agentMessages().deleteMany({ userId: MEMBER })
    await sealedCopies().deleteMany({ teamId })
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('hands a member every older text of theirs once, and changes no record', async () => {
    await conversation('mine', MEMBER, {
      parentSessionId: 'parent',
      firstMessage: 'the first words',
      instructions: 'be brief',
      taskReport: { summary: 'last report' },
    })
    await conversation('theirs', OTHER)
    await conversation('later', MEMBER, { createdAt: after })
    await agentMessages().insertMany([
      message('mine', 0, 'hello'),
      { ...message('mine', 1, envelope()), parts: [text(envelope()), text('beside it')] },
      message('mine', 2, 'written later', after),
      message('theirs', 0, 'not yours'),
    ] as never)
    await todos().insertOne({
      teamId,
      userId: MEMBER,
      taskId: 'mine',
      title: 'a note',
      createdAt: before,
    } as never)
    await reminders().insertOne({
      teamId,
      userId: MEMBER,
      sessionId: 'mine',
      text: 'a reminder',
      dedupeKey: 'one',
      createdAt: before,
    } as never)
    await taskReports().insertOne({
      _id: 'mine:r1',
      teamId,
      userId: MEMBER,
      sessionId: 'mine',
      parentSessionId: 'parent',
      summary: 'a report',
      createdAt: before,
    } as never)
    const held = await live()
    const { records } = await next()

    expect(Object.fromEntries(records.map((one) => [one.id.split(':')[0], one.for]))).toEqual({
      conversation: 'mine',
      latestReport: 'parent',
      todo: 'mine',
      reminder: 'mine',
      report: 'parent',
      message: 'mine',
    })
    expect(await work()).toEqual([
      'title of mine',
      'the first words',
      'be brief',
      'last report',
      'a note',
      'a reminder',
      'a report',
      'hello',
      'beside it',
    ])
    expect(await live()).toBe(held)
    expect(await work(OTHER)).toEqual(['title of theirs', 'not yours'])
  })

  test('goes on where an app stopped, and finishes a conversation longer than one answer', async () => {
    await conversation('long')
    await agentMessages().insertMany(
      Array.from({ length: 120 }, (_, index) => message('long', index, `word ${index}`)) as never,
    )
    const first = await work(MEMBER, 3)
    const rest = await work()

    expect(first.length).toBeGreaterThan(0)
    expect([...first, ...rest]).toEqual([
      'title of long',
      ...Array.from({ length: 120 }, (_, index) => `word ${index}`),
    ])
    expect(await sealedCopies().countDocuments({ checkedAt: { $exists: true } })).toBe(121)
  })

  test('a record that changed meanwhile keeps no copy of its older words', async () => {
    await conversation('edited')
    const given = await nextRecord()

    await agentConversations().updateOne({ sessionId: 'edited' }, { $set: { title: 'renamed' } })
    expect(await saved([sealedFor(given)])).toBe(0)
    expect(await sealedCopies().countDocuments()).toBe(0)

    const again = await nextRecord()

    expect(again.texts).toEqual(['renamed'])
    expect(await saved([sealedFor(again)])).toBe(1)
    await agentConversations().updateOne({ sessionId: 'edited' }, { $set: { title: 'once more' } })
    const changed = await nextRecord()

    expect(changed).toMatchObject({ texts: ['once more'] })
    expect(changed.copy).toBeUndefined()
  })

  test('a copy counts only once the app that read it names what is stored', async () => {
    await conversation('checked')
    const given = await nextRecord()

    await saved([sealedFor(given)])
    const { id, revision, copy } = await nextRecord()

    expect(copy?.sealed).toEqual([envelope()])
    await saved([{ id, revision, sealed: [envelope('B')] }])
    expect(await saved([{ id, revision, checked: copy?.id }])).toBe(0)
    const stored = (await nextRecord()).copy

    expect(stored?.sealed).toEqual([envelope('B')])
    expect(await saved([{ id, revision, checked: stored?.id }])).toBe(1)
    expect(await next()).toEqual({ records: [], conversations: 0 })
  })

  test('takes only sealed texts, one for each, for a record of the member’s own', async () => {
    await conversation('strict', MEMBER, { instructions: 'two texts' })
    const given = await nextRecord()

    for (const sealed of [['plain', envelope()], [envelope()], []])
      expect((await post([{ ...sealedFor(given), sealed }])).status).toBe(400)
    expect((await post([])).status).toBe(400)
    expect(await saved([sealedFor(given)], OTHER)).toBe(0)
    for (const id of ['conversation:none', 'message:none', 'other:x', `todo:${new ObjectId()}`])
      expect(await saved([{ ...sealedFor(given), id }])).toBe(0)
    expect(await sealedCopies().countDocuments()).toBe(0)
  })

  test('passes over a record too large to copy, and keeps large ones in answers of their own', async () => {
    await conversation('large')
    await agentMessages().insertMany([
      message('large', 0, 'x'.repeat(10_000_000)),
      message('large', 1, 'y'.repeat(1_200_000)),
      message('large', 2, 'z'.repeat(1_200_000)),
    ] as never)
    const sizes: number[] = []

    for (let answer = await next(); answer.records.length; answer = await next()) {
      sizes.push(answer.records.filter((one) => !one.copy).length)
      await saved(answer.records.map(answerTo))
    }
    expect(sizes.reduce((sum, one) => sum + one, 0)).toBe(3)
    expect(Math.max(...sizes)).toBe(2)
    expect((await sealedCopies().findOne({ index: 0 }))?.sealed).toBeUndefined()
  })

  const long = 'x'.repeat(10_000_000)

  test.each([0, 1])(
    'finishes only with every message checked, a large one among them (%p)',
    async (stops) => {
      await conversation('mixed')
      await agentMessages().insertMany([
        message('mixed', 0, 'small'),
        message('mixed', 1, long),
        message('mixed', 2, 'small too'),
      ] as never)
      // An app that stops after its first answer.
      if (stops) await next()
      expect(await unchecked('mixed')).toEqual([])
    },
  )

  test('finishes only with the words a message has now', async () => {
    await conversation('reworded')
    await agentMessages().insertMany(
      [0, 1, 2].map((index) => message('reworded', index, `word ${index}`)) as never,
    )
    const { records } = await next()

    await agentMessages().updateOne(
      { messageId: 'reworded-1' },
      { $set: { parts: [text('other words')] as never } },
    )
    expect(await saved(records.map(answerTo))).toBe(records.length - 1)
    expect(await unchecked('reworded')).toEqual([])
  })

  test('copies a message again whose words changed after its copy was checked', async () => {
    await conversation('later words')
    await agentMessages().insertOne(message('later words', 0, 'one') as never)
    await work(MEMBER, 2)
    expect(await sealedCopies().countDocuments({ checkedAt: { $exists: true } })).toBe(2)
    await agentMessages().updateOne(
      { sessionId: 'later words' },
      { $set: { parts: [text('one'), text('two')] as never } },
    )
    expect(await unchecked('later words')).toEqual([])
    expect((await sealedCopies().findOne({ index: 0 }))?.sealed).toHaveLength(2)
  })

  test('keeps a checked copy when another app gives its own late', async () => {
    await conversation('shared')
    await agentMessages().insertMany(
      Array.from({ length: 120 }, (_, index) => message('shared', index, `word ${index}`)) as never,
    )
    const late = (await next()).records

    await work(MEMBER, 2)
    const checked = await sealedCopies()
      .find({ checkedAt: { $exists: true } })
      .toArray()

    expect(checked).toHaveLength(50)
    await saved(late.map(sealedFor))
    expect(
      await sealedCopies()
        .find({ checkedAt: { $exists: true } })
        .toArray(),
    ).toEqual(checked)
    expect(await unchecked('shared')).toEqual([])
  })

  test('goes on without the records an app names, and leaves their conversation unfinished', async () => {
    await conversation('first')
    await conversation('second')
    await agentMessages().insertOne(message('first', 0, 'hello') as never)
    const without = async () =>
      (await (
        await older(undefined, MEMBER, `?skip=${encodeURIComponent('conversation:first')}`)
      ).json()) as Listed

    for (const id of ['message:', 'conversation:second'])
      for (const stored of [false, true]) {
        const { records } = await without()

        expect(records.map((one) => one.id.startsWith(id))).toEqual([true])
        expect(Boolean(records[0]?.copy)).toBe(stored)
        await saved(records.map(answerTo))
      }
    expect(await without()).toEqual({ records: [], conversations: 1 })
    expect((await next()).records.map((one) => one.id)).toEqual(['conversation:first'])
  })

  test('a team that is not encrypted has none to make', async () => {
    await teams().updateOne({ _id: TEAM }, { $unset: { encryption: '' } })
    await conversation('not sealed')
    expect(await next()).toEqual({ records: [], conversations: 0 })
    expect(
      (
        await post([
          { id: 'conversation:not sealed', revision: 'a'.repeat(64), sealed: [envelope()] },
        ])
      ).status,
    ).toBe(409)
  })
})
