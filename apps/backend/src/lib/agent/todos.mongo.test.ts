// A Task's to-do list against a real MongoDB: the open filter and the per-Task scope of done are
// query semantics a fake collection would only echo. Runs when TEST_MONGODB_URI is set.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { withPageContext } from '@/lib/claude-code-preview/preview-prompt'
import { closeDb, connectDb } from '@/lib/db'

import { createTodoTools, openTodos, setupTodoIndexes, todos, turnPending } from './todos'

const teamId = new ObjectId().toHexString()
const taskId = `todo-test-${teamId}`
const otherTask = `${taskId}-other`

type Run = (input: Record<string, unknown>) => Promise<Record<string, unknown>>
const tools = (task: string) =>
  createTodoTools('u', task, teamId) as unknown as { todos: { execute: Run } }
const run = (task: string, input: Record<string, unknown>) =>
  tools(task).todos.execute({ label: 'x', ...input })

/** Seeds `count` open notes a minute apart, oldest first, and returns their Pending lines. */
const seed = async (count: number) => {
  await todos().deleteMany({ taskId })
  const base = Date.now() - count * 60_000
  const notes = Array.from({ length: count }, (_, i) => ({
    _id: new ObjectId(),
    userId: 'u',
    teamId,
    taskId,
    title: `note ${String(i)}`,
    createdAt: new Date(base + i * 60_000),
  }))

  await todos().insertMany(notes)

  return notes.map((note) => `- ${note._id.toHexString()} (<1h): ${note.title}`)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('a Task to-do list', () => {
  beforeAll(async () => {
    await connectDb()
    await setupTodoIndexes()
  })

  afterAll(async () => {
    await todos().deleteMany({ taskId: { $in: [taskId, otherTask] } })
    await closeDb()
  })

  test('lists what is open, oldest first, and drops what is done', async () => {
    const first = await run(taskId, { action: 'add', title: 'first' })

    await run(taskId, { action: 'add', title: 'second' })
    await run(taskId, { action: 'done', id: first.id })

    expect((await openTodos(teamId, taskId)).map((todo) => todo.title)).toEqual(['second'])
    expect(await run(taskId, { action: 'list' })).toMatchObject({
      todos: [{ title: 'second' }],
    })
  })

  test("another Task cannot close this one's to-do, and done does not repeat", async () => {
    const { id } = await run(taskId, { action: 'add', title: 'mine' })

    await expect(run(otherTask, { action: 'done', id })).rejects.toThrow('No open to-do')
    await run(taskId, { action: 'done', id })
    await expect(run(taskId, { action: 'done', id })).rejects.toThrow('No open to-do')
  })

  test('a to-do is reached only through its own team', async () => {
    const { id } = await run(taskId, { action: 'add', title: 'scoped' })

    expect(await openTodos(new ObjectId().toHexString(), taskId)).toEqual([])
    await run(taskId, { action: 'done', id })
  })

  test('the turn names open to-dos in its page context, and drops the line when none are', async () => {
    await todos().deleteMany({ taskId })
    expect(await turnPending(teamId, taskId)).toBeNull()
    expect(await withPageContext(undefined, { teamId, sessionId: taskId })).toBeUndefined()

    const { id } = await run(taskId, { action: 'add', title: 'waiting' })

    const block = `Pending: todos 1 (oldest <1h).\n- ${String(id)} (<1h): waiting`

    expect(await turnPending(teamId, taskId)).toBe(block)
    expect(await withPageContext('ctx', { teamId, sessionId: taskId })).toBe(`ctx\n\n${block}`)
    await run(taskId, { action: 'done', id })
  })

  test('the turn spells out the oldest 10 notes, and counts the rest', async () => {
    const lines = await seed(11)

    expect(await turnPending(teamId, taskId)).toBe(
      [
        'Pending: todos 11 (oldest <1h).',
        ...lines.slice(0, 10),
        '… and 1 more in todos list.',
      ].join('\n'),
    )
  })

  test('exactly 10 open notes are all listed, with nothing more to count', async () => {
    const lines = await seed(10)

    expect(await turnPending(teamId, taskId)).toBe(
      ['Pending: todos 10 (oldest <1h).', ...lines].join('\n'),
    )
    await todos().deleteMany({ taskId })
  })
})
