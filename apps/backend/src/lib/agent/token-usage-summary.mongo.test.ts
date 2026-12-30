import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb, db } from '@/lib/db'

import { agentTokenUsage, setupTokenUsageIndexes } from './token-usage-db'
import {
  addToConversationTokenUsageSummary,
  refreshConversationTokenUsageSummary,
} from './token-usage-summary'
import { writeRuntimeTurnUsage } from './turn-usage-record'

const RUN = `usage-summary-${String(Date.now())}`
const [userId, teamId, sessionId] = [`${RUN}-user`, `${RUN}-team`, `${RUN}-session`]

const turn = (model: string) =>
  writeRuntimeTurnUsage({
    sessionId,
    userId,
    teamId,
    provider: 'claude-code',
    usage: {},
    quota: {
      model_usage: [
        { model, token_count: { inputTokens: 10, cachedInputTokens: 5, outputTokens: 3 } },
      ],
    },
  })

async function stored() {
  const conversation = await agentConversations().findOne({ sessionId })
  const summary = conversation!.tokenUsage!

  return {
    ...summary,
    providers: summary.providers.toSorted((a, b) => a.modelId.localeCompare(b.modelId)),
  }
}

/** Usage rows MongoDB fetched while `run` ran. */
async function fetched(run: () => Promise<unknown>) {
  await db().command({ profile: 0 })
  await db().collection('system.profile').drop()
  await db().command({ profile: 2 })
  await run()
  await db().command({ profile: 0 })
  const reads = await db()
    .collection('system.profile')
    .find({ ns: `${db().databaseName}.agent_token_usage`, op: { $ne: 'insert' } })
    .toArray()

  return reads.reduce((sum, read) => sum + Number(read.docsExamined), 0)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('conversation token usage summary', () => {
  beforeAll(async () => {
    await connectDb()
    await setupTokenUsageIndexes()
    await agentConversations().insertOne({ sessionId, userId, teamId } as never)
    for (let i = 0; i < 100; i++) await turn('claude-opus-4-1')
  })

  afterAll(async () => {
    await Promise.all([
      agentConversations().deleteMany({ userId }),
      agentTokenUsage().deleteMany({ userId }),
    ])
    await closeDb()
  })

  test('a turn reads only its own rows and matches a full sum', async () => {
    // One turn is three rows: step_total, input and output.
    expect(await fetched(() => turn('claude-sonnet-4-5'))).toBe(3)
    expect(await fetched(() => turn('claude-opus-4-1'))).toBe(3)
    const added = await stored()

    await refreshConversationTokenUsageSummary(sessionId, userId, teamId)
    expect(added).toEqual(await stored())
  })

  test('a summary that missed rows is summed again', async () => {
    await agentConversations().updateOne({ sessionId }, { $inc: { 'tokenUsage.recordCount': -3 } })
    await turn('claude-opus-4-1')

    expect((await stored()).recordCount).toBe(await agentTokenUsage().countDocuments({ userId }))
  })

  // Turns overlap: another turn's full sum already holds this turn's rows but
  // not a third turn's, so the row count alone still looks right.
  test('rows the summary already holds are not added again', async () => {
    await turn('claude-opus-4-1')
    const rows = await agentTokenUsage().find({ userId }).sort({ createdAt: -1 }).limit(3).toArray()

    await agentTokenUsage().insertMany(
      rows.map(({ _id, ...row }) => ({ ...row, recordId: `${row.recordId}-x`, modelId: 'other' })),
    )
    await addToConversationTokenUsageSummary(
      sessionId,
      userId,
      teamId,
      rows.map((row) => row.recordId),
    )
    const added = await stored()

    await refreshConversationTokenUsageSummary(sessionId, userId, teamId)
    expect(added).toEqual(await stored())
  })
})
