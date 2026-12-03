import { tool } from 'ai'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

import { db } from '@/lib/db'

import { getConversationBySessionId } from './db'
import { attentionInputRequests } from './db/pending-decision'
import { withLabel } from './tools-skilled/labeling'

/** A note a Task (or Bot, which is a Task) keeps so it does not forget something. Open until `doneAt` is set. */
export type Todo = {
  _id: ObjectId
  userId: string
  teamId: string
  taskId: string
  title: string
  createdAt: Date
  doneAt?: Date
}

export const todos = () => db().collection<Todo>('agent_todos')

export async function setupTodoIndexes(): Promise<void> {
  await todos().createIndex(
    { teamId: 1, taskId: 1, doneAt: 1, createdAt: 1 },
    { name: 'todo_task_open' },
  )
}

const openFilter = (teamId: string, taskId: string) => ({
  teamId,
  taskId,
  doneAt: { $exists: false },
})

/** A Task's open to-dos, oldest first, capped so a runaway list stays readable. */
export function openTodos(teamId: string, taskId: string, limit = 100) {
  return todos().find(openFilter(teamId, taskId)).sort({ createdAt: 1 }).limit(limit).toArray()
}

type Waiting = { count: number; oldest?: Date }
type Note = Pick<Todo, '_id' | 'title' | 'createdAt'>

/** How many open notes each turn spells out; the rest are a `todos list` away. */
const SHOWN = 10

/**
 * What the Task still waits on, named on every turn while anything is open so
 * neither its Inbox questions nor its notes are forgotten: the counts, then each
 * of the oldest notes with its id so it can be crossed off. Null when nothing is.
 */
export function pendingLine(
  inbox: Waiting,
  notes: Note[],
  total = notes.length,
  now = new Date(),
): string | null {
  const age = (at: Date) => {
    const hours = Math.floor((now.getTime() - at.getTime()) / 3_600_000)

    return `${hours < 1 ? '<1' : String(hours)}h`
  }
  const parts = [
    inbox.count > 0 && inbox.oldest && `inbox ${String(inbox.count)} (oldest ${age(inbox.oldest)})`,
    notes[0] && `todos ${String(total)} (oldest ${age(notes[0].createdAt)})`,
  ].filter(Boolean)

  if (parts.length === 0) return null

  return [
    `Pending: ${parts.join(', ')}.`,
    ...notes.map(
      (note) =>
        `- ${note._id.toHexString()} (${age(note.createdAt)}): ${note.title.replace(/\s+/g, ' ')}`,
    ),
    ...(total > notes.length ? [`… and ${String(total - notes.length)} more in todos list.`] : []),
  ].join('\n')
}

/** This turn's Pending block for a Task. A reminder only, so a failed read leaves it out. */
export async function turnPending(teamId: string, taskId: string): Promise<string | null> {
  try {
    const [conversation, total, notes] = await Promise.all([
      getConversationBySessionId(taskId),
      todos().countDocuments(openFilter(teamId, taskId)),
      openTodos(teamId, taskId, SHOWN),
    ])
    const inbox = conversation ? attentionInputRequests(conversation) : []

    return pendingLine({ count: inbox.length, oldest: inbox[0]?.askedAt }, notes, total)
  } catch {
    return null
  }
}

const DESCRIPTION =
  'Your notebook for this Task, kept across turns and restarts. Write down anything you would otherwise forget: something you promised, something you are waiting on, something to check later. Cross it off when you no longer need to remember it. ' +
  'Each note you write also gets an alarm: a one-time Trigger (triggers skill) for when you should look at it again, sooner for urgent things and later for things that can wait. ' +
  'When it rings, delete it, then act on the note, cross it off, or set the next alarm. Crossing a note off early deletes its alarm too. ' +
  "Each turn's prompt lists what is still open, oldest first; list shows up to 100."

export function createTodoTools(
  userId: string,
  taskId: string,
  teamId: string | null | undefined,
): Record<string, ReturnType<typeof withLabel>> {
  if (!teamId) return {}
  const shape = {
    action: z.enum(['add', 'done', 'list']),
    title: z.string().trim().min(1).max(300).optional().describe('For add: what needs doing.'),
    id: z.string().length(24).optional().describe('For done: the to-do id from add or list.'),
  }

  return {
    todos: withLabel(
      tool({
        description: DESCRIPTION,
        inputSchema: z.object(shape),
        execute: async ({ action, title, id }) => {
          if (action === 'add') {
            if (!title) throw new Error('add needs a title.')
            const todo: Todo = {
              _id: new ObjectId(),
              userId,
              teamId,
              taskId,
              title,
              createdAt: new Date(),
            }

            await todos().insertOne(todo)

            return { id: todo._id.toHexString() }
          }
          if (action === 'done') {
            if (!id || !ObjectId.isValid(id)) throw new Error('done needs the to-do id.')
            const { matchedCount } = await todos().updateOne(
              { _id: new ObjectId(id), ...openFilter(teamId, taskId) },
              { $set: { doneAt: new Date() } },
            )

            if (matchedCount === 0) throw new Error('No open to-do with that id in this Task.')

            return { done: id }
          }

          return {
            todos: (await openTodos(teamId, taskId)).map((todo) => ({
              id: todo._id.toHexString(),
              title: todo.title,
              createdAt: todo.createdAt.toISOString(),
            })),
          }
        },
      }),
      shape,
    ),
  }
}
