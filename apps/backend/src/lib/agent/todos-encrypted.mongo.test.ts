// A Task's notes and reminders in an end-to-end encrypted team (nuphos/nuphos#7259), against a
// real MongoDB: only a title its computer sealed is stored. Runs when TEST_MONGODB_URI is set.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import { agentConversations } from './db/shared'
import { resolveEntityRefs } from './entity-refs'
import { confirmTask } from './reminder-task'
import { createReminder, reminders } from './reminders'
import { createTodoTools, todos, turnPending } from './todos'

const owner = new ObjectId()
const team = new ObjectId()
const teamId = team.toHexString()
const userId = owner.toHexString()
const taskId = `todo-sealed-${teamId}`
const sealed = (length: number) => `e2e1.1.${'A'.repeat(length)}`
const SEALED = sealed(80)
const dueAt = new Date(Date.now() + 3_600_000).toISOString()

type Run = (input: Record<string, unknown>) => Promise<Record<string, unknown>>
const { todos: tool } = createTodoTools(userId, taskId, teamId) as unknown as {
  todos: { execute: Run; inputSchema: { safeParse: (input: unknown) => { success: boolean } } }
}
const run = (input: Record<string, unknown>) => tool.execute({ label: 'x', ...input })
const takes = (title: string) =>
  tool.inputSchema.safeParse({ label: 'x', action: 'add', title }).success
const encrypt = (state: 'off' | 'on') =>
  teams().updateOne({ _id: team }, { $set: { encryption: { state, since: new Date() } } })

describe.skipIf(!process.env.TEST_MONGODB_URI)('notes in an encrypted team', () => {
  beforeAll(async () => {
    await connectDb()
    await teams().insertOne({
      _id: team,
      name: 'todo-sealed',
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
      userId,
      title: 'todo-sealed',
      firstMessage: 'hi',
      messageCount: 0,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    })
  })
  beforeEach(async () => {
    await todos().deleteMany({ taskId })
    await reminders().deleteMany({ userId })
    await encrypt('on')
  })
  afterAll(async () => {
    await todos().deleteMany({ taskId })
    await reminders().deleteMany({ userId })
    await agentConversations().deleteOne({ sessionId: taskId })
    await teams().deleteOne({ _id: team })
    await closeDb()
  })

  test('a title its computer did not seal is refused, and nothing is stored', async () => {
    await expect(run({ action: 'add', title: 'chase the review' })).rejects.toThrow('not sealed')
    expect(await todos().countDocuments({ taskId })).toBe(0)
    expect(await reminders().countDocuments({ userId })).toBe(0)
  })

  test('a sealed title is stored, listed and named for its Task’s next turn', async () => {
    const { id } = await run({ action: 'add', title: SEALED })

    expect(await run({ action: 'list' })).toMatchObject({ todos: [{ id, title: SEALED }] })
    expect(await turnPending(teamId, taskId)).toBe(
      `Pending: todos 1 (oldest <1h).\n- ${String(id)} (<1h): sealed-for:${taskId}:${SEALED}`,
    )
  })

  test('its alarm names the note by its id alone', async () => {
    const { id } = await run({ action: 'add', title: SEALED })
    const alarm = await reminders().findOne({ dedupeKey: `todo-${String(id)}` })

    expect(alarm?.text).toStartWith(`Alarm for note ${String(id)}. Act on it`)
  })

  test('a card that points to it shows a word, not ciphertext', async () => {
    const { id } = await run({ action: 'add', title: SEALED })
    const [card] = await resolveEntityRefs([{ kind: 'todo', id: String(id) }], { userId, teamId })

    expect(card).toMatchObject({ accessible: true, title: 'Note', status: 'open' })
  })

  test('a title keeps its limit, and a sealed one has room for as much', () => {
    expect([takes('a'.repeat(300)), takes('a'.repeat(301))]).toEqual([true, false])
    // 300 characters of three bytes, with 44 bytes of salt, nonce and tag, in base64url.
    expect([takes(sealed(Math.ceil((944 * 4) / 3))), takes(sealed(1300))]).toEqual([true, false])
  })

  test('a reminder in words is refused, and kept in a team that is not encrypted', async () => {
    const create = () => createReminder({ userId, teamId, sessionId: taskId, text: 'call', dueAt })

    await expect(create()).rejects.toMatchObject({ code: 'team_end_to_end_encrypted' })
    expect(await reminders().countDocuments({ userId })).toBe(0)
    await encrypt('off')
    expect((await create()).reminder.text).toBe('call')
  })

  test('work scheduled before encryption fails without the agent’s words about it', async () => {
    await encrypt('off')
    const { reminder } = await createReminder({
      userId,
      teamId,
      callerSessionId: taskId,
      text: 'ship it',
      dueAt,
      kind: 'task',
    })

    await reminders().updateOne({ _id: reminder._id }, { $set: { status: 'dispatched' } })
    await encrypt('on')
    const id = reminder._id.toHexString()
    const settled = await confirmTask({ userId, sessionId: taskId }, id, 'failed', 'no access')

    expect(settled).toMatchObject({
      status: 'failed',
      failureReason: 'The Bot reported it could not do the work',
    })
  })
})
