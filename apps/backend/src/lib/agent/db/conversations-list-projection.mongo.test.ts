// The conversation list leaves out fields no list row carries, on every path that reads rows.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { closeDb, connectDb } from '@/lib/db'

import { getConversations } from './conversations-list'
import { agentConversations } from './shared'

const unlisted = {
  initialSessionConfig: { options: [] },
  compactionSummary: 'summary',
  compactionMessageCount: 4,
  conversationTraceParent: 'trace',
  runtimeMigration: { fromRuntimeId: 'old' },
  modelFallback: { from: 'a', to: 'b' },
  archiveLog: [{ at: new Date(), by: 'x' }],
  timelineEvents: [{ kind: 'joined' }],
  claudeCodePreviewContext: { activeTurnKey: 'k' },
  claudeCodePreviewWorkLost: 'session_lost',
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('conversation list projection', () => {
  const teamId = randomUUID().replaceAll('-', '').slice(0, 24)
  const userId = randomUUID().replaceAll('-', '').slice(0, 24)
  const parent = randomUUID()
  const child = randomUUID()
  const row = (sessionId: string, extra: Record<string, unknown> = {}) =>
    ({
      sessionId,
      userId,
      teamId,
      title: sessionId,
      firstMessage: 'hi',
      messageCount: 1,
      createdAt: new Date(),
      lastActiveAt: new Date(),
      ...unlisted,
      ...extra,
    }) as never

  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertMany([
      row(parent, { lastActiveAt: new Date(0) }),
      row(child, { parentSessionId: parent, archivedAt: new Date() }),
    ])
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await closeDb()
  })

  test('the plain list, its parents and the archive carry none of them', async () => {
    const plain = await getConversations(userId, { teamId, withParents: true, limit: 1 })
    const archived = await getConversations(userId, { teamId, sort: 'archived', archived: 'only' })
    const rows = [...plain.conversations, ...plain.parents, ...archived.conversations]

    expect(plain.parents.map((p) => p.sessionId)).toEqual([parent])
    expect(rows.length).toBeGreaterThan(2)
    for (const listed of rows) {
      expect(Object.keys(listed).filter((key) => key in unlisted)).toEqual([])
      expect(listed.title).toBeString()
    }
  })
})
