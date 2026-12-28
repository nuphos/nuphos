// The audit listing and the evidence export read the same date range, against a real MongoDB.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { JOURNAL_COLLECTION } from '@/lib/journal'
import { registerAgentJournalExportRoute } from '@/routes/agent-journal/export'
import { registerAgentJournalListRoute } from '@/routes/agent-journal/list'
import { createRouter } from '@/routes/registry/router'

import type { AuthVariables } from '@/middleware/auth'

const USER = new ObjectId().toHexString()
const SESSION = `audit-range-${new ObjectId().toHexString()}`
const EVENT_TS = '2026-01-15T12:00:00.500Z'

const router = createRouter('/agent-journal', new Hono<{ Variables: AuthVariables }>())

router.use(async (c, next) => {
  c.set('userId', USER)
  await next()
})
registerAgentJournalListRoute(router)
registerAgentJournalExportRoute(router)

const app = router.mount()

app.onError(errorHandler)

async function read<T>(path: string) {
  return (await (await app.request(path)).json()) as T
}

/** The sessions each of the three reads returns for the same query. */
async function sessionsFor(range: Record<string, string>) {
  const query = new URLSearchParams(range).toString()
  const conversations = await read<{ conversations: { sessionId: string }[] }>(`/?${query}`)
  const events = await read<{ events: { sessionId: string }[] }>(`/?view=events&${query}`)
  const exported = await read<{ sessions: { sessionId: string }[] }>(`/export?${query}`)

  return {
    conversations: conversations.conversations.map((row) => row.sessionId),
    events: events.events.map((event) => event.sessionId),
    export: exported.sessions.map((session) => session.sessionId),
  }
}

const ALL_THREE = { conversations: [SESSION], events: [SESSION], export: [SESSION] }

describe.skipIf(!process.env.TEST_MONGODB_URI)('audit date range on a real database', () => {
  beforeAll(async () => {
    await connectDb()
    await db()
      .collection(JOURNAL_COLLECTION)
      .insertOne({
        v: 1,
        eventId: new ObjectId().toHexString(),
        sessionId: SESSION,
        seq: 1,
        ts: EVENT_TS,
        type: 'approval_decision',
        actor: { userId: USER, teamId: null },
        session: {
          conversationId: SESSION,
          requestId: null,
          streamId: null,
          toolCallId: null,
          modelId: null,
        },
        payload: { decision: 'approved' },
        payloadHash: 'fixture',
        prevHash: 'fixture',
        entryHash: 'fixture',
      })
  })
  afterAll(async () => {
    await db().collection(JOURNAL_COLLECTION).deleteMany({ sessionId: SESSION })
    await closeDb()
  })

  test('an upper bound written with an offset keeps the event', async () => {
    // 09:00:00.500-03:00 is the same instant as the event.
    expect(await sessionsFor({ from: EVENT_TS, to: '2026-01-15T09:00:00.500-03:00' })).toEqual(
      ALL_THREE,
    )
  })

  test('a lower bound written without milliseconds keeps the event', async () => {
    expect(await sessionsFor({ from: '2026-01-15T12:00:00Z' })).toEqual(ALL_THREE)
  })

  test.each([
    ['an unreadable bound', 'from=yesterday'],
    ['a reversed range', 'from=2026-01-16T00:00:00Z&to=2026-01-15T00:00:00Z'],
  ])('the listing and the export both reject %s', async (_label, query) => {
    for (const path of [`/?${query}`, `/?view=events&${query}`, `/export?${query}`]) {
      expect((await app.request(path)).status).toBe(400)
    }
  })
})
