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
let queued = 0

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useAgentDb({})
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
const send = (from: string, to: string) => sendAgentThreadMessage(actor(from), to, 'hello')

beforeEach(async () => {
  memory = portabilityDb()
  queued = 0
  logged.length = 0
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => {
      queued += 1

      return { mode: 'queued' }
    },
  })
  await seed('bot-a', { avatar: '01-ada' })
  await seed('bot-b', { avatar: '02-ada' })
  await seed('task', { parentSessionId: 'bot-a' })
  await seed('chat')
})
afterEach(() => resetTurnRunner())

test('a Bot cannot message another Bot by its thread, and is told to use channel_post (#7440)', async () => {
  await expect(send('bot-a', 'bot-b')).rejects.toThrow(/channel_create with "bot-b".*channel_post/)
  expect(queued).toBe(0)
  expect(logged).toMatchObject([
    { event: 'agent.thread.bot_to_bot', properties: { caller_kind: 'bot' } },
  ])
})

test('nor can a Task of a Bot, which is told how to get the answer back', async () => {
  await expect(send('task', 'bot-b')).rejects.toThrow(/channel_post.*sent to thread task\./)
  expect(queued).toBe(0)
  expect(logged).toMatchObject([
    { properties: { caller_kind: 'task', speaker_session_id: 'bot-a' } },
  ])
})

test('Tasks and their parent still message each other, as does a chat with no Bot to speak as', async () => {
  for (const [from, to] of [
    ['bot-a', 'task'],
    ['task', 'bot-a'],
    ['bot-b', 'task'],
    ['chat', 'bot-b'],
  ] as const)
    expect(await send(from, to)).toMatchObject({ status: 'queued', threadId: to })
  expect(queued).toBe(4)
  expect(logged).toEqual([])
})
