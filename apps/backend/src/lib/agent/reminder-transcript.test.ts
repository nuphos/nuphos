import { beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'

import { pushOwner } from './reminder-transcript'

import type { Reminder } from './reminders'
import type * as dbActual from '@/lib/db'

type Doc = Record<string, unknown>

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    const actual = doc[key]

    if (Array.isArray(value)) return JSON.stringify(actual) === JSON.stringify(value)
    if (value && typeof value === 'object') {
      const op = value as { $exists?: boolean }

      if (op.$exists !== undefined) return (actual !== undefined) === op.$exists
    }

    return actual === value
  })
}

class FakeConversations {
  docs: Doc[] = []
  async findOne(filter: Doc) {
    return this.docs.find((doc) => matches(doc, filter)) ?? null
  }
  find(filter: Doc) {
    return { toArray: async () => this.docs.filter((doc) => matches(doc, filter)) }
  }
}

const conversations = new FakeConversations()

useDb({ db: (() => ({ collection: () => conversations })) as unknown as typeof dbActual.db })

function reminderFor(sessionId: string): Reminder {
  return {
    _id: new ObjectId(),
    userId: 'owner-1',
    teamId: 'team-1',
    sessionId,
    text: 'Check the release',
    dueAt: new Date(),
    timeZone: 'UTC',
    status: 'delivered',
    attempts: 1,
    nextAttemptAt: new Date(),
    createdAt: new Date(),
  }
}

beforeEach(() => {
  conversations.docs = [
    { sessionId: 'bot-with-chat', userId: 'owner-1', teamId: 'team-1', avatar: '07-ada' },
    {
      sessionId: 'bot-chat-1',
      userId: 'owner-1',
      teamId: 'team-1',
      kind: 'channel',
      agentSessionIds: ['bot-with-chat'],
      generalAccess: 'none',
    },
    {
      sessionId: 'sub-1',
      userId: 'owner-1',
      teamId: 'team-1',
      parentSessionId: 'bot-with-chat',
    },
    {
      sessionId: 'sub-2',
      userId: 'owner-1',
      teamId: 'team-1',
      parentSessionId: 'sub-1',
    },
    { sessionId: 'bot-no-chat', userId: 'owner-1', teamId: 'team-1', avatar: '02-leonardo' },
    {
      sessionId: 'sub-no-chat',
      userId: 'owner-1',
      teamId: 'team-1',
      parentSessionId: 'bot-no-chat',
    },
    { sessionId: 'plain-task', userId: 'owner-1', teamId: 'team-1' },
  ]
})

describe('pushOwner reminder routing (#7276)', () => {
  test('routes reminders from Bot sub-tasks to the ancestor Bot 1:1 chat, falling back to the Bot', async () => {
    const sent: { userIds: string[]; sessionId: string; title: string; body: string }[] = []
    const notify = (
      userIds: string[],
      push: { sessionId: string; title: string; body: string },
    ) => {
      sent.push({ userIds, sessionId: push.sessionId, title: push.title, body: push.body })
    }

    await pushOwner(notify, reminderFor('sub-1'), 'Reminder', 'Check the release')
    await pushOwner(notify, reminderFor('sub-2'), 'Reminder', 'Check the release')
    await pushOwner(notify, reminderFor('sub-no-chat'), 'Reminder', 'Check the release')
    await pushOwner(notify, reminderFor('plain-task'), 'Reminder', 'Check the release')

    expect(sent.map((entry) => entry.sessionId)).toEqual([
      'bot-chat-1',
      'bot-chat-1',
      'bot-no-chat',
      'plain-task',
    ])
  })
})
