import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import {
  renameConversation,
  updateBotSelf,
  updateConversationTitle,
} from '@/lib/agent/db/maintenance'
import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { slackAgentThreads } from '@/lib/slack/agent-bot/collections'
import { appendSlackThreadMessage } from '@/lib/slack/agent-bot/threads'

const KEY = `ghp_${'A1b2C3d4E'.repeat(4)}`
const TEXT = `token ${KEY} end`
const SHOWN = 'token [REDACTED:github-token] end'

describe.skipIf(!process.env.TEST_MONGODB_URI)('stored titles and thread lines', () => {
  const userId = randomUUID()

  const conversation = async (extra: object = {}) => {
    const sessionId = randomUUID()

    await agentConversations().insertOne({ sessionId, userId, title: 'before', ...extra } as never)

    return sessionId
  }
  const titleOf = async (sessionId: string) =>
    (await agentConversations().findOne({ sessionId }))?.title

  beforeAll(() => connectDb())
  afterAll(async () => {
    await agentConversations().deleteMany({ userId })
    await slackAgentThreads().deleteMany({ agentUserId: userId })
    await closeDb()
  })

  test('a generated name', async () => {
    const id = await conversation()

    await updateConversationTitle(id, userId, undefined, TEXT)

    expect(await titleOf(id)).toBe(SHOWN)
  })

  test('a rename', async () => {
    const id = await conversation()

    await renameConversation(id, userId, undefined, TEXT)

    expect(await titleOf(id)).toBe(SHOWN)
  })

  test('a Bot naming itself', async () => {
    const id = await conversation({ avatar: '07-ada' })

    await updateBotSelf(id, userId, undefined, { title: TEXT })

    expect(await titleOf(id)).toBe(SHOWN)
  })

  test('a Slack thread line', async () => {
    const key = { slackWorkspaceId: 'T1', slackChannelId: 'C1', slackThreadTs: randomUUID() }

    await slackAgentThreads().insertOne({
      ...key,
      agentUserId: userId,
      sessionId: randomUUID(),
    } as never)
    await appendSlackThreadMessage(key, { ts: '1', authorName: 'a', text: TEXT, fromBot: false })

    expect((await slackAgentThreads().findOne(key))?.recentMessages?.[0]?.text).toBe(SHOWN)
  })
})
