// The unanswered-post reminder against a real MongoDB: its per-Bot, per-post cap is a
// compare-and-set on the channel (#6346). Runs when TEST_MONGODB_URI is set.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { MAX_REMINDERS, remindUnanswered } from './channel-unanswered'
import { agentConversations, agentMessages } from './db/shared'
import { channelNoticeSender } from './channel-wake'
import { channelNotice } from './db/channel-notes'

import type { AgentConversation } from './db'

const run = new ObjectId().toHexString()
const bots = [`a-${run}`, `b-${run}`]
const owner = `owner-${run}`
const sender = { type: 'user', id: 'person', displayName: 'Person' }
const chat = (id: string) => `chan-${run}-${id}`

let started: { to: string; text: string }[] = []

// The turn runner: each Bot's reminder turn ends silent, so its end is checked again, as a real turn's is.
async function silentTurnsFrom(
  agent: AgentConversation,
  woke: Parameters<typeof remindUnanswered>[1],
) {
  const queue = [{ agent, woke }]

  for (let item = queue.shift(); item; item = queue.shift()) {
    await remindUnanswered(
      item.agent,
      item.woke,
      'stop',
      async (_data, target, text, source, metadata) => {
        started.push({ to: target.sessionId, text })
        queue.push({
          agent: target,
          woke: [{ id: `r${String(started.length)}`, source, metadata }],
        })

        return { run: Promise.resolve() }
      },
    )
  }
}

async function say(channelId: string, text: string, index: number) {
  await agentMessages().insertOne({
    sessionId: channelId,
    userId: owner,
    index,
    messageId: `m${String(index)}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    metadata: { version: 1, sender, source: 'nuphos', sentAt: new Date().toISOString() },
  } as never)
  await agentConversations().updateOne(
    { sessionId: channelId },
    { $set: { messageCount: index + 1 } },
  )
}

const wakeNotice = async (channelId: string) => {
  const channel = (await agentConversations().findOne({ sessionId: channelId }))!

  return {
    id: 'w',
    source: 'agent.resource' as const,
    metadata: channelNoticeSender('team', channel, 'chan'),
    renderedText: channelNotice(channel),
  }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('reminders against a real MongoDB', () => {
  const channels = [chat('one'), chat('group')]

  beforeAll(async () => {
    await connectDb()
    const base = {
      userId: owner,
      teamId: 'team',
      firstMessage: '',
      messageCount: 0,
      createdAt: new Date(),
      lastActiveAt: new Date(),
    }

    await agentConversations().insertMany([
      ...bots.map((sessionId) => ({ ...base, sessionId, title: sessionId })),
      {
        ...base,
        sessionId: channels[0],
        title: 'one',
        kind: 'channel',
        agentSessionIds: [bots[0]],
        agentReadIndex: { [bots[0]!]: 5 },
      },
      {
        ...base,
        sessionId: channels[1],
        title: 'group',
        kind: 'channel',
        agentSessionIds: bots,
        agentReadIndex: { [bots[0]!]: 5, [bots[1]!]: 5 },
      },
    ] as never)
  })

  afterAll(async () => {
    await agentMessages().deleteMany({ sessionId: { $in: channels } })
    await agentConversations().deleteMany({ sessionId: { $in: [...channels, ...bots] } })
    await closeDb()
  })

  test('1:1: an ignored post is reminded MAX_REMINDERS times, then no more; a new post starts over', async () => {
    started = []
    await say(channels[0]!, 'Is the deploy done?', 0)
    const bot = (await agentConversations().findOne({ sessionId: bots[0] }))!

    await silentTurnsFrom(bot, [await wakeNotice(channels[0]!)])
    expect(started).toHaveLength(MAX_REMINDERS)
    expect(started.every((s) => s.text.includes('Is the deploy done?'))).toBe(true)
    await say(channels[0]!, 'Hello?', 1)
    started = []
    await silentTurnsFrom(bot, [await wakeNotice(channels[0]!)])
    expect(started).toHaveLength(MAX_REMINDERS)
  })

  test('two concurrent turn ends claim each reminder once: the cap holds across them', async () => {
    started = []
    await say(channels[0]!, 'Still there?', 2)
    const bot = (await agentConversations().findOne({ sessionId: bots[0] }))!
    const notice = await wakeNotice(channels[0]!)

    await Promise.all([silentTurnsFrom(bot, [notice]), silentTurnsFrom(bot, [notice])])
    expect(started).toHaveLength(MAX_REMINDERS)
    const stored = (await agentConversations().findOne({ sessionId: channels[0] }))!

    expect(stored.agentReminders?.[bots[0]!]).toEqual({ index: 2, count: MAX_REMINDERS })
  })

  test('lead-less group: every silent Bot is reminded, up to the cap, independently', async () => {
    started = []
    await say(channels[1]!, 'Anyone?', 0)
    for (const id of bots)
      await silentTurnsFrom((await agentConversations().findOne({ sessionId: id }))!, [
        await wakeNotice(channels[1]!),
      ])
    for (const id of bots) expect(started.filter((s) => s.to === id)).toHaveLength(MAX_REMINDERS)
  })

  test('lead-less group: once a Bot answers, nobody is reminded', async () => {
    started = []
    await say(channels[1]!, 'Anyone else?', 1)
    await agentMessages().insertOne({
      sessionId: channels[1],
      userId: owner,
      index: 2,
      messageId: 'ans',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Yes.' }],
      metadata: {
        version: 1,
        sender: { type: 'agent', id: bots[0], displayName: 'A' },
        source: 'agent.thread',
        sentAt: new Date().toISOString(),
      },
    } as never)
    await agentConversations().updateOne({ sessionId: channels[1] }, { $set: { messageCount: 3 } })
    for (const id of bots)
      await silentTurnsFrom((await agentConversations().findOne({ sessionId: id }))!, [
        await wakeNotice(channels[1]!),
      ])
    expect(started).toEqual([])
  })
})
