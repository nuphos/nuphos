// What the objects a message points to are now, for the viewer (#6602), against a real MongoDB:
// who may see each is a query, and a fake collection would only echo it.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import {
  reopenInputRequest,
  resolveInputRequest,
  withdrawInputRequest,
} from './db/pending-decision'
import { agentConversations } from './db/shared'
import { resolveEntityRefs } from './entity-refs'
import { reminders } from './reminders'
import { todos } from './todos'
import { agentTriggers } from './trigger-db'

const team = new ObjectId()
const otherTeam = new ObjectId()
const owner = new ObjectId()
const mate = new ObjectId()
const teamId = team.toHexString()
const viewer = { userId: owner.toHexString(), teamId }
const task = `refs-task-${teamId}`
const matesTask = `refs-mates-${teamId}`
const otherTeamsTask = `refs-other-${teamId}`
const matesPublicBot = `refs-public-bot-${teamId}`
const matesArchivedBot = `refs-archived-bot-${teamId}`
const matesPrivateBot = `refs-private-bot-${teamId}`
const otherTeamsPublicBot = `refs-other-bot-${teamId}`
const sealedTask = `refs-sealed-${teamId}`
const SEALED = `sealed-for:name:e2e1.1.${'A'.repeat(300)}`
const open = new ObjectId()
const done = new ObjectId()
const matesTodo = new ObjectId()
const active = new ObjectId()
const paused = new ObjectId()
const expired = new ObjectId()
const matesTrigger = new ObjectId()
const dueAt = new Date('2030-01-02T03:04:05Z')
const request = (id: string, question: string, snoozedUntil?: Date) => ({
  id,
  category: 'approval',
  question,
  askedAt: new Date(),
  status: 'open',
  ...(snoozedUntil ? { snoozedUntil } : {}),
})
const conversation = (
  sessionId: string,
  userId: ObjectId,
  extra: Record<string, unknown> = {},
) => ({
  sessionId,
  teamId,
  userId: userId.toHexString(),
  title: sessionId,
  firstMessage: 'hi',
  messageCount: 0,
  createdAt: new Date(),
  lastActiveAt: new Date(),
  generalAccess: 'none',
  ...extra,
})
const trigger = (_id: ObjectId, userId: ObjectId, extra: Record<string, unknown>) => ({
  _id,
  teamId,
  userId: userId.toHexString(),
  targetSessionId: userId.equals(owner) ? task : matesTask,
  name: `Trigger ${_id.toHexString()}`,
  triggerType: 'cron',
  cronExpression: '0 9 * * 1-5',
  timeZone: 'UTC',
  enabled: true,
  createdAt: new Date(),
  ...extra,
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('resolving entity refs', () => {
  beforeAll(async () => {
    await connectDb()
    const members = [owner, mate].map((userId) => ({
      userId,
      role: 'EDITOR',
      joinedAt: new Date(),
    }))

    await teams().insertMany([
      { _id: team, name: 'refs', ownerID: owner, createdAt: new Date(), members },
      { _id: otherTeam, name: 'refs-other', ownerID: owner, createdAt: new Date(), members },
    ] as never[])
    await agentConversations().insertMany([
      conversation(task, owner, {
        inputRequests: [
          request('ask-pending', 'Ship it?'),
          request('ask-snoozed', 'Later?', new Date(Date.now() + 3_600_000)),
          request('ask-answered', 'Approve?'),
          request('ask-withdrawn', 'Still needed?'),
        ],
      }),
      conversation(matesTask, mate, { inputRequests: [request('ask-mates', 'Mine?')] }),
      conversation(otherTeamsTask, owner, { teamId: otherTeam.toHexString() }),
      conversation(matesPublicBot, mate, { avatar: 'dog', public: true }),
      conversation(matesArchivedBot, mate, {
        avatar: 'owl',
        public: true,
        archivedAt: new Date(),
      }),
      conversation(matesPrivateBot, mate, { avatar: 'cat' }),
      conversation(sealedTask, owner, { title: SEALED }),
      conversation(otherTeamsPublicBot, mate, {
        teamId: otherTeam.toHexString(),
        avatar: 'fox',
        public: true,
      }),
    ] as never[])
    await todos().insertMany([
      { _id: open, ...viewer, taskId: task, title: 'x'.repeat(200), createdAt: new Date() },
      {
        _id: done,
        ...viewer,
        taskId: task,
        title: 'Done',
        createdAt: new Date(),
        doneAt: new Date(),
      },
      {
        _id: matesTodo,
        userId: mate.toHexString(),
        teamId,
        taskId: matesTask,
        title: 'Theirs',
        createdAt: new Date(),
      },
    ])
    await reminders().insertMany(
      [open, done].map((id) => ({
        ...viewer,
        sessionId: task,
        dedupeKey: `todo-${id.toHexString()}`,
        dueAt,
      })) as never[],
    )
    await agentTriggers().insertMany([
      trigger(active, owner, {}),
      trigger(paused, owner, { enabled: false }),
      trigger(expired, owner, { expiresAt: new Date(Date.now() - 60_000) }),
      trigger(matesTrigger, mate, {}),
    ] as never[])
  })

  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [team, otherTeam] } })
    await agentConversations().deleteMany({
      sessionId: {
        $in: [
          task,
          matesTask,
          otherTeamsTask,
          matesPublicBot,
          matesArchivedBot,
          matesPrivateBot,
          otherTeamsPublicBot,
          sealedTask,
        ],
      },
    })
    await todos().deleteMany({ teamId })
    await reminders().deleteMany({ teamId })
    await agentTriggers().deleteMany({ teamId })
    await closeDb()
  })

  test('a to-do reads as its writer sees it, with its alarm as its due time while open', async () => {
    const [first, second] = await resolveEntityRefs(
      [open, done].map((id) => ({ kind: 'todo', id: id.toHexString() })),
      viewer,
    )

    expect(first).toMatchObject({
      accessible: true,
      status: 'open',
      dueAt: dueAt.toISOString(),
      target: { sessionId: task },
    })
    expect(first?.title).toHaveLength(120)
    expect(second).toMatchObject({
      accessible: true,
      status: 'done',
      title: 'Done',
      doneAt: expect.any(String),
    })
    expect(second).not.toHaveProperty('dueAt')
  })

  test('an Inbox card keeps reading once answered or withdrawn, and reopened is pending again', async () => {
    await resolveInputRequest(task, viewer.userId, 'ask-answered')
    await withdrawInputRequest(task, viewer.userId, 'ask-withdrawn')
    const ids = ['ask-pending', 'ask-snoozed', 'ask-answered', 'ask-withdrawn']
    const statuses = async () =>
      (
        await resolveEntityRefs(
          ids.map((id) => ({ kind: 'decision', id })),
          viewer,
        )
      ).map((ref) => ref.status)

    expect(await statuses()).toEqual(['pending', 'snoozed', 'answered', 'withdrawn'])
    expect(
      (await resolveEntityRefs([{ kind: 'decision', id: 'ask-answered' }], viewer))[0],
    ).toMatchObject({
      title: 'Approve?',
      target: { sessionId: task },
    })

    await reopenInputRequest(task, viewer.userId, request('ask-answered', 'Approve?') as never)
    expect(await statuses()).toEqual(['pending', 'snoozed', 'pending', 'withdrawn'])
  })

  test('a Trigger reads active, paused or expired, with its schedule', async () => {
    const resolved = await resolveEntityRefs(
      [active, paused, expired].map((id) => ({ kind: 'trigger', id: id.toHexString() })),
      viewer,
    )

    expect(resolved.map((ref) => ref.status)).toEqual(['active', 'paused', 'expired'])
    expect(resolved[0]).toMatchObject({
      scheduleLabel: 'Weekdays at 09:00 UTC',
      target: { sessionId: task },
    })
    expect(resolved[0]).toHaveProperty('nextRunAt')
    expect(resolved[1]).not.toHaveProperty('nextRunAt')
  })

  test('a sealed title is kept whole, as part of it opens nowhere', async () => {
    const [ref] = await resolveEntityRefs([{ kind: 'thread', id: sealedTask }], viewer)

    expect(ref?.title).toBe(SEALED)
  })

  test('a Task reads as its conversation does', async () => {
    const [thread] = await resolveEntityRefs([{ kind: 'thread', id: task }], viewer)

    expect(thread).toMatchObject({
      accessible: true,
      title: task,
      // Its Inbox card is still open.
      status: 'waiting',
      bot: false,
      target: { sessionId: task },
    })
  })

  test('a teammate’s public Bot the viewer cannot open is still named', async () => {
    const asked = [matesPublicBot, matesPrivateBot, otherTeamsPublicBot, matesArchivedBot].map(
      (id) => ({
        kind: 'thread' as const,
        id,
      }),
    )

    expect(await resolveEntityRefs(asked, viewer)).toEqual([
      { kind: 'thread', id: matesPublicBot, accessible: false, bot: true, name: matesPublicBot },
      { kind: 'thread', id: matesPrivateBot, accessible: false },
      { kind: 'thread', id: otherTeamsPublicBot, accessible: false },
      { kind: 'thread', id: matesArchivedBot, accessible: false },
    ])
  })

  test('missing, a teammate’s private, another team’s and malformed all read the same', async () => {
    const asked = [
      { kind: 'todo', id: matesTodo.toHexString() },
      { kind: 'todo', id: 'not-an-id' },
      { kind: 'decision', id: 'ask-mates' },
      { kind: 'decision', id: 'ask-missing' },
      { kind: 'trigger', id: matesTrigger.toHexString() },
      { kind: 'trigger', id: 'not-an-id' },
      { kind: 'thread', id: matesTask },
      { kind: 'thread', id: otherTeamsTask },
    ] as const

    expect(await resolveEntityRefs([...asked], viewer)).toEqual(
      asked.map((ref) => ({ ...ref, accessible: false })),
    )
  })

  test('a ref asked twice is answered once, in the order asked', async () => {
    const id = done.toHexString()
    const resolved = await resolveEntityRefs(
      [
        { kind: 'thread', id: 'missing' },
        { kind: 'todo', id },
        { kind: 'thread', id: 'missing' },
      ],
      viewer,
    )

    expect(resolved.map((ref) => ref.kind)).toEqual(['thread', 'todo'])
  })
})
