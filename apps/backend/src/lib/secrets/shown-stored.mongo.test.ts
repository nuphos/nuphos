import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { setMessageFeedback } from '@/lib/agent/db/conversations'
import {
  renameConversation,
  updateBotSelf,
  updateConversationTitle,
} from '@/lib/agent/db/maintenance'
import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { slackAgentThreads, slackChannelMappings } from '@/lib/slack/agent-bot/collections'
import { appendSlackThreadMessage } from '@/lib/slack/agent-bot/threads'
import { ensureExternalChat } from '@/lib/slack/external-chats'
import { ensureTelegramExternalChat } from '@/lib/telegram/external-chats'
import { telegramChats } from '@/lib/telegram/store'

const KEY = `ghp_${'A1b2C3d4E'.repeat(4)}`
const TEXT = `token ${KEY} end`
const SHOWN = 'token [REDACTED:github-token] end'

describe.skipIf(!process.env.TEST_MONGODB_URI)('stored text', () => {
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
    await agentMessages().deleteMany({ userId })
    await slackChannelMappings().deleteMany({ teamId: 'team' })
    await telegramChats().deleteMany({ teamId: 'team' })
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

  const message = async (sessionId: string) => {
    await agentMessages().insertOne({
      sessionId,
      userId,
      index: 0,
      messageId: 'm',
      role: 'assistant',
      parts: [{ type: 'tool-Bash', toolCallId: 'call-1', state: 'input-available' }],
    } as never)

    return async () => await agentMessages().findOne({ sessionId })
  }

  test('a feedback comment', async () => {
    const sessionId = await conversation()
    const stored = await message(sessionId)

    await setMessageFeedback({
      sessionId,
      ownerUserId: userId,
      messageId: 'm',
      rating: 'down',
      comment: TEXT,
      voterUserId: userId,
    })

    expect(((await stored()) as { feedback?: { comment?: string } }).feedback?.comment).toBe(SHOWN)
  })

  test('a connected Slack channel name', async () => {
    const mapping = { slackWorkspaceId: randomUUID(), slackChannelId: 'C1', teamId: 'team' }

    await slackChannelMappings().insertOne(mapping as never)
    const id = await ensureExternalChat(mapping, userId, TEXT)

    expect(await titleOf(id)).toBe(SHOWN)
  })

  test('a connected Telegram chat name', async () => {
    const chat = { _id: randomUUID(), teamId: 'team', title: TEXT }

    await telegramChats().insertOne(chat as never)
    const id = await ensureTelegramExternalChat(chat as never, userId)

    expect(await titleOf(id)).toBe(SHOWN)
  })
})
