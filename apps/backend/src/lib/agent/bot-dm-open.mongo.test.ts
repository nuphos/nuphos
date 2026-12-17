// #7440 against a real MongoDB: two Bots of one owner asked for at once, from either side, share
// one Bot DM with both in it. Runs when TEST_MONGODB_URI is set.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { closeDb, connectDb } from '@/lib/db'

import { openBotDmOf } from './bot-dm-open'
import { agentConversations } from './db/shared'

const teamId = randomUUID()
const owner = randomUUID()
const bot = async () => {
  const sessionId = randomUUID()

  await agentConversations().insertOne({
    sessionId,
    teamId,
    userId: owner,
    title: 'bot',
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    avatar: '01-ada',
  } as never)

  return sessionId
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('opening a Bot DM of two own Bots', () => {
  beforeAll(async () => {
    await connectDb()
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await closeDb()
  })

  test('calls from both sides at once give one chat with both Bots in it', async () => {
    const [a, b] = [await bot(), await bot()]
    const opened = await Promise.all([
      openBotDmOf(teamId, owner, [a, b], 'ab'),
      openBotDmOf(teamId, owner, [b, a], 'ba'),
      openBotDmOf(teamId, owner, [a, b], 'ab'),
    ])

    expect(new Set(opened).size).toBe(1)
    const chat = await agentConversations().findOne({ sessionId: opened[0] })

    expect(chat).toMatchObject({ kind: 'channel', botToBot: true })
    expect(chat?.agentSessionIds?.toSorted((x, y) => x.localeCompare(y))).toEqual(
      [a, b].toSorted((x, y) => x.localeCompare(y)),
    )
    expect(chat?.guestAgentIds ?? []).toEqual([])
    expect(await openBotDmOf(teamId, owner, [b, a], 'ba')).toBe(opened[0])
  })
})
