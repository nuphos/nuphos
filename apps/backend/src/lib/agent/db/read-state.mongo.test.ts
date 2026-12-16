import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'

import { closeDb, connectDb } from '@/lib/db'

import {
  bumpConversationActivity,
  conversationReadState,
  countUnreadConversations,
} from './read-state'
import { agentConversations } from './shared'

const teamId = randomUUID()
const userId = randomUUID()
const id = (name: string) => `${teamId}-${name}`
const seed = (name: string, fields = {}) =>
  agentConversations().insertOne({
    sessionId: id(name),
    teamId,
    userId,
    watcherIds: [userId],
    title: name,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...fields,
  } as never)
const state = async (name: string) =>
  conversationReadState((await agentConversations().findOne({ sessionId: id(name) }))!)

// #3329: a Bot's row showed a second dot for a Task under it.
describe.skipIf(!process.env.TEST_MONGODB_URI)('a Task under a Bot has no unread state', () => {
  beforeAll(async () => {
    await connectDb()
    await seed('bot', { avatar: '07-ada' })
    // Its reply from before this rule is still unread; the next turn reads it too.
    await seed('kid', { parentSessionId: id('bot'), activitySeq: 2, readSeq: 1 })
    // A Task that Task started is the Bot's work too, however deep.
    await seed('grandkid', { parentSessionId: id('kid') })
    await seed('nested-bot', { parentSessionId: id('bot'), avatar: '05-rembrandt' })
    await seed('lead')
    await seed('lead-kid', { parentSessionId: id('lead') })
    // A Bot with a 1:1 chat is listed only as that chat, which is what gets read.
    await seed('chatted-bot', { avatar: '03-hopper', activitySeq: 2 })
    await seed('chat', {
      kind: 'channel',
      agentSessionIds: [id('chatted-bot')],
      avatar: '03-hopper',
    })
    // A Bot only in a group, multi-agent, shared, guest, or external channel still keeps its own row (#7359).
    await seed('group-bot', { avatar: '07-ada', activitySeq: 2 })
    await seed('group-chat', {
      kind: 'channel',
      group: true,
      agentSessionIds: [id('group-bot')],
    })
    await seed('multi-bot', { avatar: '05-rembrandt', activitySeq: 2 })
    await seed('multi-chat', {
      kind: 'channel',
      agentSessionIds: [id('multi-bot'), id('bot')],
    })
    await seed('shared-bot', { avatar: '02-leonardo', activitySeq: 2 })
    await seed('shared-chat', {
      kind: 'channel',
      agentSessionIds: [id('shared-bot')],
      participantIds: ['teammate'],
    })
    await seed('guest-bot', { avatar: '06-vermeer', activitySeq: 2 })
    await seed('guest-chat', {
      userId: 'teammate',
      watcherIds: ['teammate'],
      kind: 'channel',
      agentSessionIds: [id('guest-bot')],
    })
    await seed('external-bot', { avatar: '04-frida', activitySeq: 2 })
    await seed('external-chat', {
      kind: 'channel',
      external: 'slack',
      agentSessionIds: [id('external-bot')],
    })
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await closeDb()
  })

  test("its turns are activity, read as they happen; everyone else's stay unread", async () => {
    for (const name of ['bot', 'kid', 'grandkid', 'nested-bot', 'lead-kid'])
      await bumpConversationActivity(id(name), userId)

    expect(await state('kid')).toEqual({ activitySeq: 3, readSeq: 3, unread: false })
    expect(await state('grandkid')).toEqual({ activitySeq: 1, readSeq: 1, unread: false })
    for (const name of ['bot', 'nested-bot', 'lead-kid'])
      expect((await state(name)).unread).toBe(true)
    // The badge counts the Bot, the Bot it nested, the ordinary Task's Task, and the five
    // Bots that only appear in non-1:1 channels — not the Bot whose 1:1 chat shows its turns.
    expect((await state('chatted-bot')).unread).toBe(true)
    expect(await countUnreadConversations(userId, teamId)).toBe(8)
  })
})
