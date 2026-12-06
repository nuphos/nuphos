import '@/routes/agent'

import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { buildPendingUserMessage, enqueuePendingUserMessage } from '@/lib/agent/pending-messages'
import { listPendingUserMessages } from '@/lib/agent/pending-queue'
import { AppError, errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useConversationComputer } from '@/lib/test/doubles/conversation-computer'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { agent } from './router'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const userId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const conversation = { sessionId: 'flow-1', userId, teamId, title: 'Chat' }
let turnRunning = true
const steered: string[] = []

useIdentity({
  authenticateToken: async () => ({ user: { id: userId } }),
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
useAgentDb({ getReadableConversation: async () => conversation })
useConversationComputer({ canReplyIn: async () => true })
useAgentRunStore({ getActiveAgentRunForSession: async () => null })
useSessionExecutionState({
  conversationExecutionState: async () => ({ state: 'active', actions: { steer: true } }),
  steerConversationRuntime: async (_conversation: unknown, steer: { text: string }) => {
    if (!turnRunning) throw new AppError(409, 'runtime_steering_unavailable', 'No running turn')
    steered.push(steer.text)

    return steer.text
  },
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
})
