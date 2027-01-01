// The admin feeds page over tied sort times: no row falls between two pages, none repeats.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { getAdminConversations } from './admin'
import { getAdminFeedback } from './admin-feedback'
import { agentConversations, agentMessages } from './shared'

const TEAM = new ObjectId().toHexString()
const ME = new ObjectId().toHexString()
// Later than anything another test writes, so these rows lead the instance-wide feedback feed.
const TIED = new Date('2999-01-01T00:00:00Z')
const NAMES = ['a', 'b', 'c']
const sessionId = (name: string) => `${TEAM}-${name}`

async function walk(page: (cursor?: string) => Promise<{ ids: string[]; next: string | null }>) {
  const seen: string[] = []
  let cursor: string | undefined

  for (const _ of NAMES) {
    const result = await page(cursor)

    seen.push(...result.ids)
    if (!result.next) break
    cursor = result.next
  }

  return seen
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('admin paging over tied sort times', () => {
  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertMany(
      NAMES.map((name) => ({
        sessionId: sessionId(name),
        teamId: TEAM,
        userId: ME,
        createdAt: TIED,
        lastActiveAt: TIED,
      })) as never,
    )
    await agentMessages().insertMany(
      NAMES.map((name) => ({
        sessionId: sessionId(name),
        userId: ME,
        messageId: name,
        index: 0,
        role: 'assistant',
        parts: [],
        feedback: { rating: 'up', userId: ME, updatedAt: TIED },
      })) as never,
    )
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: TEAM })
    await agentMessages().deleteMany({ userId: ME })
    await closeDb()
  })

  test('the feedback feed lists every tied vote once', async () => {
    const seen = await walk(async (cursor) => {
      const page = await getAdminFeedback({ limit: 1, cursor })

      return { ids: page.feedback.map((f) => f.messageId), next: page.nextCursor }
    })

    expect(seen.toSorted((a, b) => a.localeCompare(b))).toEqual(NAMES)
  })

  test('the conversation list lists every tied conversation once', async () => {
    const seen = await walk(async (cursor) => {
      const page = await getAdminConversations({ limit: 1, teamId: TEAM, cursor })

      return { ids: page.conversations.map((c) => c.sessionId), next: page.nextCursor }
    })

    expect(seen.toSorted((a, b) => a.localeCompare(b))).toEqual(NAMES.map(sessionId))
  })

  test('a cursor of the time alone still pages', async () => {
    const cursor = new Date(TIED.getTime() + 1).toISOString()
    const feedback = await getAdminFeedback({ limit: 3, cursor })
    const list = await getAdminConversations({ limit: 3, teamId: TEAM, cursor })

    expect(feedback.feedback).toHaveLength(3)
    expect(list.conversations).toHaveLength(3)
  })
})
