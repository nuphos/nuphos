import { randomUUID } from 'node:crypto'

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'

import { noteReplyFailed } from '@/lib/agent/reply-failed'
import { agentConversations } from '@/lib/agent/db/shared'
import { closeDb, connectDb } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePendingQueue } from '@/lib/test/doubles/pending-queue'
import { useRedis } from '@/lib/test/doubles/redis'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useRuntimeModels } from '@/lib/test/doubles/runtime-models'

import { moveConversationRuntime } from './conversation-runtime-move'

const owner = randomUUID()
const team = randomUUID()
let turns: string[] = []

useRedis({ redisEnabled: () => true })
useAgentRunStore({
  getActiveAgentRunForSession: async () => null,
  reserveActiveAgentRunForSession: async () => async () => {},
})
usePendingQueue({
  hasQueuedTranscriptMessage: async () => false,
  listPendingUserMessages: async () => [],
})
useIdentity({ getTeamMembership: async () => ({ role: 'member' }) as never })
useConversationTurn({
  startConversationTurn: (async (request: { targetSessionId: string }) => {
    turns.push(request.targetSessionId)

    return { status: 'started', run: Promise.resolve() }
  }) as never,
})
useRuntimeModels({
  runtimeModelCatalog: async () => ({ models: [], controls: { modelId: 'default' } }) as never,
})
// The endpoint of the runtime the move just looked up, as the catalog resolves it for a computer.
let requested = ''
const reachable = ['offline-mac', 'online-mac']

useRuntimeCatalog({
  requireRuntimeInstance: async (_teamId: string, id: string) => {
    requested = id

    return {
      id,
      provider: 'claude-code',
      label: id,
      status: 'active',
      kind: 'development',
      createdAt: '',
    } as never
  },
  developmentRuntimeEndpoint: () =>
    reachable.includes(requested)
      ? { runtimeId: requested, url: `wss://${requested}/acp`, authKey: 'key' }
      : (undefined as never),
})

const insert = async (fields: Record<string, unknown>) => {
  const sessionId = randomUUID()
  const now = new Date()

  await agentConversations().insertOne({
    sessionId,
    userId: owner,
    teamId: team,
    title: 'Fixture',
    firstMessage: '',
    messageCount: 0,
    createdAt: now,
    lastActiveAt: now,
    agentRuntime: 'claude-code',
    ...fields,
  })

  return sessionId
}
// A Bot on a computer that is offline, in a chat where it could not reply.
const botInFailedChat = async () => {
  const bot = await insert({ title: 'Release notes', runtimeId: 'offline-mac' })
  const chat = await insert({ kind: 'channel', agentSessionIds: [bot] })

  await noteReplyFailed(
    chat,
    bot,
    new AppError(503, 'local_runtime_unavailable', 'The computer is offline.'),
  )

  return { bot, chat }
}
const move = async (sessionId: string) => {
  const row = await agentConversations().findOne({ sessionId })

  if (!row) throw new Error('missing fixture')
  await moveConversationRuntime(row, 'online-mac', owner)
  // The wake runs after the move returns.
  await Bun.sleep(200)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('a move after a Bot could not reply', () => {
  beforeAll(connectDb)
  afterEach(() => {
    turns = []
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: team })
    await closeDb()
  })

  test('the Bot answers in the chat where its reply failed, on the new computer', async () => {
    const { bot, chat } = await botInFailedChat()
    const line = (await agentConversations().findOne({ sessionId: chat }))?.timelineEvents?.at(-1)

    expect(line).toMatchObject({ kind: 'agent_reply_failed', agentId: bot })
    await move(bot)

    expect(turns).toEqual([bot])
  })

  test('a Bot that has nothing to answer is not woken', async () => {
    const bot = await insert({ runtimeId: 'offline-mac' })

    await insert({ kind: 'channel', agentSessionIds: [bot] })
    await move(bot)

    expect(turns).toEqual([])
  })
})
