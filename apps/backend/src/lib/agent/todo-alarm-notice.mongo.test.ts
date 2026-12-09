// Repro: a Bot that does what a ringing todo alarm asks of it is still told it never confirmed.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { agentMessages } from './db'
import { agentConversations } from './db/shared'
import { CONFIRM_WAIT_MS } from './reminder-task'
import { deliverDueReminders } from './reminder-delivery'
import { reminderNoticeId } from './reminder-notice'
import { reminders, setupReminderIndexes } from './reminders'
import { installTurnRunner, resetTurnRunner } from './turn-runner'
import { createTodoTools, setupTodoIndexes, todos } from './todos'

const owner = new ObjectId()
const team = new ObjectId()
const teamId = team.toHexString()
const taskId = `todo-notice-${teamId}`
const run = (input: Record<string, unknown>) =>
  (
    createTodoTools(owner.toHexString(), taskId, teamId) as unknown as {
      todos: { execute: (i: Record<string, unknown>) => Promise<Record<string, unknown>> }
    }
  ).todos.execute({ label: 'x', ...input })

describe.skipIf(!process.env.TEST_MONGODB_URI)('todo alarms that ring together', () => {
  beforeAll(async () => {
    await connectDb()
    await setupTodoIndexes()
    await setupReminderIndexes()
    await teams().insertOne({
      _id: team,
      name: 'n',
      avatarUrl: '',
      ownerID: owner,
      contactEmails: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      members: [{ userId: owner, role: 'ADMIN', joinedAt: new Date() }],
    } as never)
    await agentConversations().insertOne({
      sessionId: taskId,
      teamId,
      userId: owner.toHexString(),
      title: 't',
      firstMessage: 'hi',
      messageCount: 0,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    } as never)
    // The conversation is busy: every alarm is handed over and waits to run in the next merged turn.
    installTurnRunner({
      claimAgentRunOrEnqueue: async () => ({ mode: 'queued' }) as never,
    })
  })
  afterAll(async () => {
    resetTurnRunner()
    await todos().deleteMany({ taskId })
    await reminders().deleteMany({ userId: owner.toHexString() })
    await agentMessages().deleteMany({ sessionId: taskId })
    await agentConversations().deleteMany({ sessionId: taskId })
    await teams().deleteOne({ _id: team })
    await closeDb()
  })

  test('a Bot that crosses each note off, as the alarm says, is not told it never confirmed', async () => {
    const due = new Date(Date.now() + 2_000)
    const ids: string[] = []

    for (const title of ['a', 'b', 'c'])
      ids.push(String((await run({ action: 'add', title, dueAt: due.toISOString() })).id))
    const rung = new Date(due.getTime() + 1_000)

    expect(await deliverDueReminders(rung, () => undefined)).toBe(3)
    // The merged turn: the Bot does what the tool tells it to, and crosses every note off.
    for (const id of ids) await run({ action: 'done', id })
    const later = new Date(rung.getTime() + CONFIRM_WAIT_MS + 60_000)
    const pushes: unknown[] = []

    await deliverDueReminders(later, (...args) => pushes.push(args) as never)
    const alarms = await reminders().find({ userId: owner.toHexString() }).toArray()

    expect(alarms.map((a) => a.status)).not.toContain('unconfirmed')
    expect(pushes).toHaveLength(0)
    expect(
      await agentMessages().countDocuments({
        sessionId: taskId,
        messageId: { $in: alarms.map((a) => reminderNoticeId(a)) },
      }),
    ).toBe(0)
  })
  test('alarms stored as tasks before the alarm kind existed are settled when indexes are set up', async () => {
    const base = {
      userId: owner.toHexString(),
      teamId,
      sessionId: taskId,
      text: 'Alarm for note x',
      dueAt: new Date(),
      timeZone: 'UTC',
      kind: 'task' as const,
      attempts: 1,
      nextAttemptAt: new Date(),
      createdAt: new Date(),
    }
    const legacy = (status: 'pending' | 'dispatched' | 'unconfirmed', key: string) => ({
      _id: new ObjectId(),
      ...base,
      status,
      dedupeKey: key,
    })
    const rows = [
      legacy('pending', 'todo-legacy-1'),
      legacy('dispatched', 'todo-legacy-2'),
      legacy('unconfirmed', 'todo-legacy-3'),
      legacy('unconfirmed', 'other-work'),
    ]

    await reminders().insertMany(rows)
    await setupReminderIndexes()
    const got = await reminders()
      .find({ _id: { $in: rows.map((r) => r._id) } })
      .toArray()

    expect(got.map((r) => [r.kind, r.status])).toEqual([
      ['alarm', 'pending'],
      ['alarm', 'delivered'],
      ['alarm', 'delivered'],
      ['task', 'unconfirmed'],
    ])
  })
})
