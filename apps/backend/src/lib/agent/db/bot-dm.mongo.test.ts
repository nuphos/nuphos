// #7440 against a real MongoDB: a pair of Bots has one Bot DM however it is opened, and the
// backfill marks the ones from before the marker. Runs when TEST_MONGODB_URI is set.
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { findLegacyBotDms, markBotDms } from '@/lib/agent/bot-dm-backfill'
import { closeDb, connectDb } from '@/lib/db'

import { findBotDm, openBotDm } from './bot-dm'
import { getConversations } from './conversations-list'
import { countUnreadConversations } from './read-state'
import { agentConversations, agentMessages } from './shared'

const teamId = randomUUID()
const owner = randomUUID()
const pairOf = () => [randomUUID(), randomUUID()] as [string, string]
const seed = (fields: Record<string, unknown> = {}) =>
  agentConversations().insertOne({
    sessionId: randomUUID(),
    teamId,
    userId: owner,
    title: 'chat',
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    kind: 'channel',
    ...fields,
  } as never)
const addBots = (sessionId: string, pair: string[]) =>
  agentConversations().updateOne({ sessionId }, { $set: { agentSessionIds: pair } })

describe.skipIf(!process.env.TEST_MONGODB_URI)('the Bot DM', () => {
  beforeAll(async () => {
    await connectDb()
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await closeDb()
  })

  test('both directions and two owners at once reach one record', async () => {
    const pair = pairOf()
    const opened = await Promise.all([
      openBotDm(teamId, owner, pair, 'ab'),
      openBotDm(teamId, randomUUID(), [pair[1], pair[0]], 'ba'),
      openBotDm(teamId, owner, pair, 'ab'),
    ])

    expect(new Set(opened.map((one) => one.sessionId)).size).toBe(1)
    expect(await agentConversations().countDocuments({ teamId, botToBot: true })).toBeGreaterThan(0)
  })

  test('once the Bots are in, a later open finds that record', async () => {
    const pair = pairOf()
    const { sessionId } = await openBotDm(teamId, owner, pair, 'ab')

    await addBots(sessionId, pair)

    expect(await openBotDm(teamId, owner, [pair[1], pair[0]], 'ba')).toEqual({
      sessionId,
      created: false,
    })
    expect((await findBotDm(teamId, pair))?.sessionId).toBe(sessionId)
  })

  test('after a person joined, the pair gets a new record and the chat stays', async () => {
    const pair = pairOf()
    const { sessionId } = await openBotDm(teamId, owner, pair, 'ab')

    await addBots(sessionId, pair)
    await agentConversations().updateOne(
      { sessionId },
      { $set: { participantIds: [owner, randomUUID()] } },
    )
    const next = await openBotDm(teamId, owner, pair, 'ab')

    expect(next.sessionId).not.toBe(sessionId)
    expect((await agentConversations().findOne({ sessionId }))?.participantIds).toHaveLength(2)
  })

  test('the backfill marks old Bot DMs once, and leaves a chat a person spoke in', async () => {
    const pair = pairOf()
    const oldId = randomUUID()
    const spokenId = randomUUID()

    await seed({ sessionId: oldId, agentSessionIds: pair })
    await seed({ sessionId: spokenId, agentSessionIds: pairOf() })
    await agentMessages().insertOne({
      sessionId: spokenId,
      userId: owner,
      index: 0,
      role: 'user',
      parts: [],
      createdAt: new Date(),
    } as never)
    const found = await findLegacyBotDms()

    expect(found.legacy).toContain(oldId)
    expect(found.legacy).not.toContain(spokenId)
    expect(await markBotDms(found.legacy)).toBeGreaterThanOrEqual(1)
    expect(await markBotDms(found.legacy)).toBe(0)
    expect((await findBotDm(teamId, pair))?.sessionId).toBe(oldId)
    expect((await findLegacyBotDms()).legacy).not.toContain(oldId)
  })

  test('no list or unread count has a Bot DM, until a person joins it', async () => {
    const chatOwner = randomUUID()
    const pair = pairOf()
    const { sessionId } = await openBotDm(teamId, chatOwner, pair, 'ab')

    await addBots(sessionId, pair)
    // As a Bot DM from before the owner was no longer a watcher: it was opened watched.
    await agentConversations().updateOne(
      { sessionId },
      { $set: { watcherIds: [chatOwner], activitySeq: 3 } },
    )
    const listed = async () =>
      (
        await getConversations(chatOwner, { teamId, scope: 'mine', channels: true })
      ).conversations.map((chat) => chat.sessionId)

    expect(await listed()).not.toContain(sessionId)
    expect(await countUnreadConversations(chatOwner, teamId)).toBe(0)

    await agentConversations().updateOne(
      { sessionId },
      { $set: { participantIds: [chatOwner, randomUUID()] } },
    )

    expect(await listed()).toContain(sessionId)
    expect(await countUnreadConversations(chatOwner, teamId)).toBe(1)
  })
})
