import { afterEach, beforeEach, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useArchiveCleanup } from '@/lib/test/doubles/archive-cleanup'
import { useConversationChatRoute } from '@/lib/test/doubles/conversation-chat-route'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useObservability } from '@/lib/test/doubles/observability'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { installTurnRunner, resetTurnRunner } from './turn-runner'

import type * as dbActual from '@/lib/db'

let memory = portabilityDb()
const logged: { event: string; properties?: Record<string, unknown> }[] = []
let appended: Parameters<typeof import('./db').appendConversationMessages>[0][] = []

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useAgentDb({
  appendConversationMessages: async (data) => {
    appended.push(data)

    return true
  },
})
useObservability({
  logEvent: (_level, event, properties) => {
    logged.push({ event, properties })
  },
  logError: () => {},
})
useArchiveCleanup({ cleanUpArchived: async () => {} })
useConversationChatRoute({
  resolveConversationChatRuntime: async () => ({ runtime: 'claude-code' }),
})
useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) as never })

const { sendAgentThreadMessage } = await import('./thread-bridge')
const { agentConversations } = await import('./db/shared')

const actor = (sessionId: string) => ({ userId: 'owner', teamId: 'team', sessionId, locale: 'en' })
const seed = (sessionId: string, extra: Record<string, unknown> = {}) =>
  agentConversations().insertOne({
    _id: sessionId as never,
    sessionId,
    userId: 'owner',
    teamId: 'team',
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...extra,
  } as never)
const send = async (from: string, to: string, text: string) =>
  (await sendAgentThreadMessage(actor(from), to, text)) as unknown as {
    status: string
    threadId: string
    botDm?: { channelId: string }
    deprecated?: string
  }
const dms = () => agentConversations().find({ kind: 'channel', botToBot: true }).toArray()

beforeEach(async () => {
  memory = portabilityDb()
  appended = []
  installTurnRunner({ claimAgentRunOrEnqueue: async () => ({ mode: 'queued' }) })
  await seed('bot-a', { avatar: '01-ada' })
  await seed('bot-b', { avatar: '02-ada' })
  await seed('task', { parentSessionId: 'bot-a' })
})
afterEach(() => resetTurnRunner())

test('a Bot sending to another Bot of its owner delivers it and keeps it in their Bot DM (#7440)', async () => {
  const sent = await send('bot-a', 'bot-b', 'hello')
  const [dm] = await dms()

  expect(sent).toMatchObject({ status: 'queued', threadId: 'bot-b' })
  expect(sent.deprecated).toContain('channel_create')
  expect(dm?.agentSessionIds?.toSorted((a, b) => a.localeCompare(b))).toEqual(['bot-a', 'bot-b'])
  expect(sent.botDm).toMatchObject({ channelId: dm?.sessionId })

  expect(appended).toHaveLength(1)
  expect(appended[0]).toMatchObject({ sessionId: dm?.sessionId })
  expect(appended[0]?.messages[0]?.metadata?.sender).toMatchObject({ type: 'agent', id: 'bot-a' })
})

test('the record is no news to the owner: the Bot DM is unwatched and its activity is not bumped', async () => {
  await send('bot-a', 'bot-b', 'hello')
  const [dm] = await dms()

  expect(dm?.watcherIds).toEqual([])
  expect(dm?.activitySeq ?? 0).toBe(0)
})

test('the other Bot answering, and a Task of the first Bot, reach the same Bot DM', async () => {
  await send('bot-a', 'bot-b', 'one')
  await send('bot-b', 'bot-a', 'two')
  const viaTask = await send('task', 'bot-b', 'three')
  const all = await dms()

  expect(all).toHaveLength(1)
  expect(viaTask.botDm?.channelId).toBe(all[0]?.sessionId)
  expect(appended).toHaveLength(3)
})

test('a Task, or a Bot to its own Task, is sent as before, with no Bot DM', async () => {
  const toTask = await send('bot-a', 'task', 'work')
  const toParent = await send('task', 'bot-a', 'report')

  expect(toTask).not.toHaveProperty('deprecated')
  expect(toParent).not.toHaveProperty('deprecated')
  expect(await dms()).toHaveLength(0)
})

test('a send to another Bot logs who sent it and as what, and a send to a Task logs nothing (#7440)', async () => {
  logged.length = 0
  await send('bot-a', 'bot-b', 'one')
  await send('task', 'bot-b', 'two')
  await send('bot-a', 'task', 'work')

  expect(logged.map((line) => line.event)).toEqual([
    'agent.thread.bot_to_bot',
    'agent.thread.bot_to_bot',
  ])
  expect(logged.map((line) => line.properties)).toMatchObject([
    { caller_kind: 'bot', caller_session_id: 'bot-a', target_session_id: 'bot-b' },
    { caller_kind: 'task', caller_session_id: 'task', speaker_session_id: 'bot-a' },
  ])
})
