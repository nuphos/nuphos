import '@/routes/agent'

import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { Redis } from 'ioredis'

import { config } from '@/config'
import { buildPendingUserMessage, enqueuePendingUserMessage } from '@/lib/agent/pending-messages'
import {
  listPendingUserMessages,
  queueHead,
  takePendingUserMessages,
} from '@/lib/agent/pending-queue'
import { startQueuedTurn } from '@/lib/agent/queued-turn'
import { installQueuedTurnStarter, sessionReleased } from '@/lib/agent/session-released'
import { AppError, errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useConversationComputer } from '@/lib/test/doubles/conversation-computer'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useRedis } from '@/lib/test/doubles/redis'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { agent } from './router'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const userId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const conversation = { sessionId: 'flow-1', userId, teamId, title: 'Chat' }
// With TEST_REDIS_URL (CI sets it) the queue runs on its real Redis Lua scripts.
const redis = process.env.TEST_REDIS_URL ? new Redis(process.env.TEST_REDIS_URL) : null
const redisWasEnabled = config.redis.enabled
const queueKey = `atlas:agentrun-pending:${userId}:flow-1`
const started: string[] = []
let turnRunning = true
const steered: string[] = []

useRedis({
  withRedis: (async (op: (client: unknown) => unknown) => (redis ? op(redis) : null)) as never,
  claimRun: async () => true,
})
// No team record, so the team is not end-to-end encrypted.
useDb({ db: () => ({ collection: () => ({ findOne: async () => null }) }) })
useIdentity({
  authenticateToken: async () => ({ user: { id: userId } }),
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
useAgentDb({ getReadableConversation: async () => conversation })
useConversationComputer({ canReplyIn: async () => true })
// The backend's record of the running turn, which the sender started.
useAgentRunStore({
  getActiveAgentRunForSession: async () => ({
    streamId: 'running',
    startedAt: null,
    actorUserId: userId,
    runtimeOwned: false,
  }),
})
useSessionExecutionState({
  conversationExecutionState: async () => ({ state: 'active', actions: { steer: true } }),
  steerConversationRuntime: async (_conversation: unknown, steer: { text: string }) => {
    if (!turnRunning) throw new AppError(409, 'runtime_steering_unavailable', 'No running turn')
    steered.push(steer.text)

    return steer.text
  },
})

beforeAll(async () => {
  config.redis.enabled = redis !== null
  await redis?.del(queueKey)
  // The next turn takes what waits at the queue's head, as a turn does.
  installQueuedTurnStarter(async (owner, sessionId) => {
    const head = queueHead(await listPendingUserMessages(owner, sessionId), owner)

    for (const message of await takePendingUserMessages(owner, sessionId, head))
      started.push(message.renderedText)
  })
})

afterAll(async () => {
  installQueuedTurnStarter(startQueuedTurn)
  config.redis.enabled = redisWasEnabled
  await redis?.del(queueKey)
  redis?.disconnect()
})

const app = new Hono().route('/agent', agent).onError(errorHandler)
const sendNow = (text: string, queuedId: string) =>
  app.request(`/agent/conversations/flow-1/steer?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ text, queuedId }),
  })
const wait = async (text: string) => {
  const message = buildPendingUserMessage({
    renderedText: text,
    source: 'app',
    actorUserId: userId,
  })

  await enqueuePendingUserMessage(userId, 'flow-1', message)

  return message.id
}
const waiting = async () =>
  (await listPendingUserMessages(userId, 'flow-1')).map((message) => message.renderedText)

// The real route, queue and pending-message store; only the runtime's answer is staged.
test('send now during a running turn steers once and leaves the queue', async () => {
  const id = await wait('during the turn')

  expect((await sendNow('during the turn', id)).status).toBe(200)
  expect(steered).toEqual(['during the turn'])
  expect(await waiting()).toEqual([])
})

test('send now after the turn ended is refused and the message stays queued once', async () => {
  turnRunning = false
  const id = await wait('after the turn')
  const res = await sendNow('after the turn', id)

  expect(res.status).toBe(409)
  expect(steered).toEqual(['during the turn'])
  expect(await waiting()).toEqual(['after the turn'])
  // The turn's release starts it as the next turn; a second release finds nothing left.
  sessionReleased(userId, 'flow-1')
  const deadline = Date.now() + 5_000

  while (started.length === 0 && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 10))
  sessionReleased(userId, 'flow-1')
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(started).toEqual(['after the turn'])
  expect(await waiting()).toEqual([])
})
