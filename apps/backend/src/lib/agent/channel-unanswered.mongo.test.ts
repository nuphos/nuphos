// The unanswered-post reminder against a real MongoDB: its per-Bot, per-post cap is a
// compare-and-set on the channel (#6346). Runs when TEST_MONGODB_URI is set.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { MAX_REMINDERS, remindUnanswered } from './channel-unanswered'
import { agentConversations, agentMessages } from './db/shared'
import { channelNoticeSender } from './channel-wake'
import { channelNotice } from './db/channel-notes'
import { taskReports } from './task-reports'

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

async function say(
  channelId: string,
  text: string,
  index: number,
  requestId?: string,
  askedBy?: string,
) {
  await agentMessages().insertOne({
    sessionId: channelId,
    userId: owner,
    index,
    messageId: `m${String(index)}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    metadata: {
      version: 1,
      sender,
      source: 'nuphos',
      sentAt: new Date().toISOString(),
      requestId,
      askedBy,
    },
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
    await taskReports().deleteMany({ sessionId: { $in: bots } })
    await agentMessages().deleteMany({ sessionId: { $in: [...channels, ...bots] } })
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

  // channel_read leaves out an answer to a card, so pointing there would show the post before it.
  test('a long post is named for channel_read; a long answer to a card is carried whole', async () => {
    const long = 'x'.repeat(30_000)
    const bot = (await agentConversations().findOne({ sessionId: bots[0] }))!

    started = []
    await say(channels[0]!, long, 3)
    await silentTurnsFrom(bot, [await wakeNotice(channels[0]!)])
    expect(started[0]?.text).toContain('call channel_read with before 4 and limit 1')
    expect(started[0]?.text).not.toContain(long)
    started = []
    await say(channels[0]!, long, 4, 'card')
    await silentTurnsFrom(bot, [await wakeNotice(channels[0]!)])
    expect(started[0]?.text).toContain(long)
    expect(started[0]?.text).not.toContain('call channel_read')
  })

  test("an answer to a Task's question neither wakes a reminder nor hides a waiting post", async () => {
    const bot = (await agentConversations().findOne({ sessionId: bots[0] }))!

    started = []
    await say(channels[0]!, 'And the changelog?', 5)
    await say(channels[0]!, 'us-east', 6, 'task-card', 'task-1')
    await silentTurnsFrom(bot, [await wakeNotice(channels[0]!)])
    expect(started).toHaveLength(MAX_REMINDERS)
    expect(started.every((s) => s.text.includes('And the changelog?'))).toBe(true)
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

  test('child Task: failed report_task reminds once, then notifies parent with read_conversation', async () => {
    const [parentId, childId] = bots as [string, string]
    const wakeAt = new Date()

    await agentConversations().updateOne(
      { sessionId: childId },
      { $set: { parentSessionId: parentId } },
    )
    const wakeMetadata = {
      version: 1 as const,
      sender: { type: 'agent' as const, id: parentId, displayName: parentId },
      source: 'agent.thread' as const,
      sourceSessionId: parentId,
      sentAt: wakeAt.toISOString(),
    }

    await agentMessages().insertMany([
      {
        sessionId: childId,
        userId: owner,
        index: 0,
        messageId: 'deleg-1',
        role: 'user',
        parts: [{ type: 'text', text: 'Run task.' }],
        metadata: wakeMetadata,
        createdAt: wakeAt,
      },
      {
        sessionId: childId,
        userId: owner,
        index: 1,
        messageId: 'deleg-1-reply',
        role: 'assistant',
        parts: [
          { type: 'tool-report_task', state: 'output-error', errorText: 'Failed', input: {} },
        ],
        createdAt: new Date(wakeAt.getTime() + 100),
      },
    ] as never)

    started = []
    const child = (await agentConversations().findOne({ sessionId: childId }))!

    await silentTurnsFrom(child, [
      { id: 'deleg-1', source: 'agent.thread', metadata: wakeMetadata },
    ])
    expect(started.map((s) => s.to)).toEqual([childId, parentId])
    expect(started[1]!.text).toContain('read_conversation')

    // Once a TaskReport is persisted in MongoDB at or after wakeAt, neither reminder nor fallback fires.
    await taskReports().insertOne({
      _id: `tr-${run}`,
      userId: owner,
      teamId: 'team',
      sessionId: childId,
      parentSessionId: parentId,
      reportId: 'ok-1',
      status: 'done',
      summary: 'All set.',
      createdAt: new Date(wakeAt.getTime() + 500),
    })
    started = []
    await silentTurnsFrom(child, [
      { id: 'deleg-1', source: 'agent.thread', metadata: wakeMetadata },
    ])
    expect(started).toEqual([])
  })
})
