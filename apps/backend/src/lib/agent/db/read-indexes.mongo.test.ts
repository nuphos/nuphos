import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { remindUnreportedThreads } from '@/lib/agent/thread-unreported'
import { closeDb, connectDb, db } from '@/lib/db'

import { ancestorUserTexts } from './ancestor-user-texts'
import { setupAgentIndexes } from './events'
import { agentConversations, agentMessages } from './shared'

const RUN = `read-indexes-${String(Date.now())}`
const [userId, teamId] = [`${RUN}-user`, `${RUN}-team`]
const [worker, asker, parent, child] = ['worker', 'asker', 'parent', 'child'].map(
  (name) => `${RUN}-${name}`,
) as [string, string, string, string]
const OTHERS = 500

const fromAgent = (sourceSessionId: string) => ({
  version: 1 as const,
  sender: { type: 'agent' as const, id: sourceSessionId, displayName: 'Agent' },
  source: 'agent.thread' as const,
  sourceSessionId,
  sentAt: new Date().toISOString(),
})

const message = (sessionId: string, index: number, fields: Record<string, unknown> = {}) => ({
  sessionId,
  userId,
  index,
  messageId: `${sessionId}-${String(index)}`,
  role: 'user',
  parts: [{ type: 'text', text: 'hello' }],
  createdAt: new Date(Date.now() - 100_000 + index),
  updatedAt: new Date(),
  ...fields,
})

/** Documents (or index keys) MongoDB examined for the reads `run` sends to `collection`. */
async function examined(
  collection: string,
  run: () => Promise<unknown>,
  what: 'docsExamined' | 'keysExamined' = 'docsExamined',
) {
  await db().command({ profile: 0 })
  await db().collection('system.profile').drop()
  await db().command({ profile: 2 })
  await run()
  await db().command({ profile: 0 })
  const reads = await db()
    .collection('system.profile')
    .find({ ns: `${db().databaseName}.${collection}`, op: 'query' })
    .toArray()

  expect(reads.length).toBeGreaterThan(0)

  return reads.reduce((sum, read) => sum + Number(read[what]), 0)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('conversation read indexes', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    // These build behind startup, so wait for them here.
    const built = async (collection: string, count: number) => {
      const names = (await db().collection(collection).listIndexes().toArray()).map((i) => i.name)

      return (
        names.filter((name) => /sourceSessionId|sender|parentSessionId/.test(name)).length >= count
      )
    }

    for (let i = 0; i < 40; i++) {
      if ((await built('agent_messages', 2)) && (await built('agent_task_reports', 1))) break
      await Bun.sleep(50)
    }

    await agentConversations().insertMany(
      [
        { sessionId: worker },
        { sessionId: asker },
        { sessionId: parent },
        { sessionId: child, parentSessionId: parent },
      ].map((conversation) => ({ userId, teamId, ...conversation })) as never,
    )
    const others = Array.from({ length: OTHERS }, (_, i) => i + 1)

    await agentMessages().insertMany([
      ...others.map((i) => message(worker, i, { role: 'assistant' })),
      message(worker, OTHERS + 1, { metadata: fromAgent(asker) }),
      ...others.map((i) => message(asker, i, { role: 'assistant' })),
      message(parent, 0),
      ...others.map((i) => message(parent, i, { metadata: fromAgent(asker) })),
    ] as never)
    await db()
      .collection('agent_task_reports')
      .insertMany(others.map((i) => ({ sessionId: `${RUN}-other-${String(i)}`, userId })))
  })

  afterAll(async () => {
    await Promise.all([
      agentConversations().deleteMany({ userId }),
      agentMessages().deleteMany({ userId }),
      db().collection('agent_task_reports').deleteMany({ userId }),
    ])
    await closeDb()
  })

  const wake = async () => {
    const started: string[] = []

    await remindUnreportedThreads(
      { sessionId: worker, userId, teamId } as never,
      [
        {
          id: `${worker}-${String(OTHERS + 1)}`,
          source: 'agent.thread',
          metadata: fromAgent(asker),
        },
      ],
      async (data) => {
        started.push(data.targetSessionId)

        return { run: Promise.resolve() }
      },
    )
    expect(started).toEqual([worker])
  }

  test('finding who asked whom reads only the pair’s messages', async () => {
    // The wake message itself, twice: by id and as the pair's first.
    expect(await examined('agent_messages', wake)).toBeLessThan(5)
  })

  test('looking for a report reads no other session’s reports', async () => {
    expect(await examined('agent_task_reports', wake)).toBe(0)
  })

  test('an ancestor’s typed words are read without its agent deliveries', async () => {
    const read = () => ancestorUserTexts(child)

    expect(await read()).toEqual(['hello'])
    expect(await examined('agent_messages', read)).toBe(1)
    // Nor their index keys: with many to walk, choosing a plan alone takes seconds.
    expect(await examined('agent_messages', read, 'keysExamined')).toBeLessThan(5)
  })
})
