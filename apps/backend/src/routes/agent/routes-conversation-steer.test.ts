import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useConversationComputer } from '@/lib/test/doubles/conversation-computer'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePendingMessages } from '@/lib/test/doubles/pending-messages'
import { usePosthog } from '@/lib/test/doubles/posthog'
import { usePendingQueue } from '@/lib/test/doubles/pending-queue'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { AppError, errorHandler } from '@/lib/errors'

import { agent } from './router'

import type * as dbActual from '@/lib/db'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const userId = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const conversation = { sessionId: 'steer-1', userId, teamId, title: 'Chat' }
let waiting: Record<string, unknown>[] = []
const removed: string[] = []
let refuse = false
let fromAgent = false
let encryption: { state: 'on' } | undefined
const forwarded: string[] = []
let events: { event: string; distinctId?: string | null; properties?: unknown }[] = []
const pulled: unknown[] = []

useIdentity({
  authenticateToken: async () => ({
    user: { id: userId },
    ...(fromAgent ? { cliToken: { id: 'k1', kind: 'agent', name: 'Run' } } : {}),
  }),
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
usePosthog({
  capture: (event, options) => {
    events.push({ event, distinctId: options?.distinctId, properties: options?.properties })
  },
})
useAgentDb({ getReadableConversation: async () => conversation })
useConversationComputer({ canReplyIn: async () => true })
useAgentRunStore({ getActiveAgentRunForSession: async () => null })
useSessionExecutionState({
  conversationExecutionState: async () => ({ state: 'active', actions: { steer: true } }),
  steerConversationRuntime: async (_conversation, steer) => {
    if (refuse) throw new AppError(409, 'runtime_steering_unavailable', 'No running turn')
    forwarded.push(steer.text)

    return { text: steer.text }
  },
})
usePendingQueue({ listPendingUserMessages: async () => waiting })
usePendingMessages({
  removePendingUserMessage: async (_userId, _sessionId, id) => {
    removed.push(id)

    return true
  },
})
useDb({
  db: () => ({
    collection: () => ({
      // The open request, read before it is closed.
      findOne: async (filter: Record<string, unknown>) => ({
        inputRequests: [{ id: filter['inputRequests.id'], question: 'Q' }],
        encryption,
      }),
      updateOne: async (_filter: unknown, update: { $pull?: { inputRequests?: unknown } }) => {
        pulled.push(update.$pull?.inputRequests)

        return { matchedCount: 1 }
      },
    }),
  }),
})

const app = new Hono().route('/agent', agent).onError(errorHandler)
const steer = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  app.request(`/agent/conversations/steer-1/steer?teamId=${teamId}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

beforeEach(() => {
  waiting = []
  pulled.length = 0
  removed.length = 0
  refuse = false
  fromAgent = false
  encryption = undefined
  forwarded.length = 0
  events = []
})

test('a waiting decision answer steered in resolves its request', async () => {
  waiting = [
    { id: 'q1', source: 'app', actorUserId: userId, chat: { decisionReplyTo: 'decision-1' } },
  ]
  const res = await steer({ text: 'yes', queuedId: 'q1' })

  expect(res.status).toBe(200)
  expect(pulled).toEqual([{ id: 'decision-1' }])
})

test('a task or agent token cannot steer in a person’s waiting answer', async () => {
  waiting = [
    { id: 'q1', source: 'app', actorUserId: userId, chat: { decisionReplyTo: 'decision-1' } },
  ]
  fromAgent = true
  const res = await steer({ text: 'no', queuedId: 'q1' })

  expect(res.status).toBe(403)
  expect(pulled).toEqual([])
  expect(removed).toEqual([])
})

test('a waiting message that answers nothing resolves no request', async () => {
  waiting = [{ id: 'q1', source: 'app', actorUserId: userId }]
  const res = await steer({ text: 'also this', queuedId: 'q1' })

  expect(res.status).toBe(200)
  expect(pulled).toEqual([])
})

test('a steer typed straight in, not taken from the queue, resolves no request', async () => {
  const res = await steer({ text: 'also this' })

  expect(res.status).toBe(200)
  expect(pulled).toEqual([])
})

test('a waiting message leaves the queue once its steer is accepted', async () => {
  waiting = [{ id: 'q1', source: 'app', actorUserId: userId }]
  await steer({ text: 'also this', queuedId: 'q1' })

  expect(removed).toEqual(['q1'])
})

test('a refused steer leaves the waiting message queued', async () => {
  waiting = [{ id: 'q1', source: 'app', actorUserId: userId }]
  refuse = true
  const res = await steer({ text: 'also this', queuedId: 'q1' })

  expect(res.status).toBe(409)
  expect(removed).toEqual([])
})

test('a message a person steers into a running turn is captured as a chat message', async () => {
  expect((await steer({ text: 'also this' }, { 'x-atlas-client': 'nuphos-ios/3.0' })).status).toBe(
    200,
  )
  expect(events).toEqual([
    {
      event: 'user_interaction',
      distinctId: userId,
      properties: { surface: 'chat', platform: 'ios', team_id: teamId },
    },
  ])
})

test('a waiting message was captured when it queued, and is not captured again as a steer', async () => {
  waiting = [{ id: 'q1', source: 'app', actorUserId: userId }]
  await steer({ text: 'also this', queuedId: 'q1' })

  expect(events).toEqual([])
})

test('a refused steer and an agent’s steer are not captured', async () => {
  refuse = true
  expect((await steer({ text: 'also this' })).status).toBe(409)
  refuse = false
  fromAgent = true
  expect((await steer({ text: 'also this' })).status).toBe(200)
  expect(events).toEqual([])
})

test('an end-to-end encrypted team takes a steer only with sealed text', async () => {
  encryption = { state: 'on' }
  const res = await steer({ text: 'also this' })

  expect(res.status).toBe(409)
  expect(await res.json()).toMatchObject({ error: { code: 'team_end_to_end_encrypted' } })
  expect(forwarded).toEqual([])
  const sealed = `e2e1.1.${'A'.repeat(59)}`

  expect((await steer({ text: sealed })).status).toBe(200)
  expect(forwarded).toEqual([sealed])
})
