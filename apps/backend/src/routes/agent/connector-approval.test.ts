import '@/routes/agent'

import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import * as sameScreen from '@/lib/agent/decision-same-screen'
import * as grants from '@/lib/byos/connector-grants'
import { AppError, errorHandler } from '@/lib/errors'
import * as stepUp from '@/lib/identity/step-up'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { agent } from './router'

import type { AgentConversation } from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

// Run with: cd apps/backend && bun test src/routes/agent/connector-approval.test.ts

// Approve on a manage_connector card records a one-time grant only for a team
// Admin who verified recently, and only through this route.

const TEAM = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const OWNER = '111111111111111111111111'
const TEAMMATE = '222222222222222222222222'
const CHANGE = 'c'.repeat(64)
let viewer = OWNER
let role = 'ADMINISTRATOR'
let auth: Record<string, unknown> = { sessionId: 'sign-in-1' }
let memory = portabilityDb()
let conversation: AgentConversation

useIdentity({
  authenticateToken: async () => ({ user: { id: viewer }, ...auth }) as never,
  getTeamMembership: async () => ({ role }) as never,
})
useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useAgentDb({
  getReadableConversation: async (id, _viewer, team) =>
    id === 'session' && team === TEAM ? conversation : null,
})

const told: string[] = []

useConversationTurn({
  startConversationTurn: async (_data, _target, text) => {
    told.push(text)

    return { status: 'started' as const, run: Promise.resolve(undefined) }
  },
})

const app = new Hono().route('/agent', agent)

app.onError(errorHandler)

let granted: unknown[][]
let revoked: string[]
let verified: unknown[][]
let verify: () => Promise<void>
const spies: { mockRestore: () => void }[] = []

beforeEach(() => {
  told.length = 0
  granted = []
  revoked = []
  verified = []
  verify = async () => {}
  viewer = OWNER
  role = 'ADMINISTRATOR'
  auth = { sessionId: 'sign-in-1' }
  memory = portabilityDb()
  conversation = {
    sessionId: 'session',
    userId: OWNER,
    teamId: TEAM,
    title: 'Connectors',
    firstMessage: 'Remove the old MCP server',
    messageCount: 2,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    participantIds: [TEAMMATE],
    inputRequests: [
      {
        id: 'connector-1',
        category: 'approval',
        question: 'Delete the mcp-servers connector “Docs MCP”?',
        options: ['Approve', 'Cancel'],
        connectorChange: CHANGE,
        askedAt: new Date(),
        status: 'open',
      },
      {
        id: 'plain-1',
        category: 'approval',
        question: 'Go ahead?',
        options: ['Approve', 'Cancel'],
        askedAt: new Date(),
        status: 'open',
      },
    ],
  }
  memory.rows('agent_conversations').push(conversation)
  spies.push(
    spyOn(grants, 'grantConnectorChange').mockImplementation(async (...args) => {
      granted.push(args)
    }),
    spyOn(grants, 'revokeConnectorChange').mockImplementation(async (id) => {
      revoked.push(id)
    }),
    spyOn(stepUp, 'requireRecentVerification').mockImplementation(async (...args) => {
      verified.push(args)
      await verify()
    }),
  )
})
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

const answer = (id: string, body: unknown) =>
  app.request(`/agent/conversations/session/decisions/${id}/answer?teamId=${TEAM}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const statusOf = (id: string) => conversation.inputRequests?.find((r) => r.id === id)?.status

test('an Admin who verified recently approves once, for the owner’s conversation', async () => {
  viewer = TEAMMATE
  conversation.generalAccess = 'reply'
  const response = await answer('connector-1', { choices: ['Approve'] })

  expect(response.status).toBe(200)
  expect(verified).toEqual([[TEAMMATE, 'sign-in-1']])
  expect(granted).toEqual([
    [{ teamId: TEAM, sessionId: 'session', userId: OWNER }, 'connector-1', CHANGE],
  ])
  expect(statusOf('connector-1')).toBeUndefined()
  expect(told).toHaveLength(1)
})

test('Cancel, a typed answer, or Approve on an ordinary card grants nothing', async () => {
  expect((await answer('connector-1', { choices: ['Cancel'] })).status).toBe(200)
  conversation.inputRequests!.unshift({
    id: 'connector-2',
    category: 'approval',
    question: 'Delete it?',
    options: ['Approve', 'Cancel'],
    connectorChange: CHANGE,
    askedAt: new Date(),
    status: 'open',
  })
  expect((await answer('connector-2', { text: 'Approve' })).status).toBe(200)
  expect((await answer('plain-1', { choices: ['Approve'] })).status).toBe(200)
  expect(granted).toEqual([])
  expect(verified).toEqual([])
})

test('a member who is not an Admin cannot approve, and the card stays open', async () => {
  role = 'MEMBER'
  const response = await answer('connector-1', { choices: ['Approve'] })

  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({ error: { code: 'forbidden' } })
  expect(granted).toEqual([])
  expect(statusOf('connector-1')).toBe('open')
  expect(told).toEqual([])
})

test('without a recent verification the app is asked to re-verify first', async () => {
  verify = async () => {
    throw new AppError(403, 'reauth_required', 'Verify it’s you to continue')
  }
  const response = await answer('connector-1', { choices: ['Approve'] })

  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({ error: { code: 'reauth_required' } })
  expect(granted).toEqual([])
  expect(statusOf('connector-1')).toBe('open')
})

test('a personal CLI token skips the step-up its minting already took', async () => {
  auth = { cliToken: { kind: 'personal', id: 'cli-1' } }

  expect((await answer('connector-1', { choices: ['Approve'] })).status).toBe(200)
  expect(verified).toEqual([])
  expect(granted).toHaveLength(1)
})

test('an agent token cannot answer the card at all', async () => {
  auth = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }

  expect((await answer('connector-1', { choices: ['Approve'] })).status).toBe(403)
  expect(granted).toEqual([])
  expect(statusOf('connector-1')).toBe('open')
})

test('a grant is revoked when the answer itself fails', async () => {
  const failing = spyOn(sameScreen, 'answerWithSameScreen').mockRejectedValue(
    new AppError(409, 'decision_already_answered', 'This question is no longer open'),
  )

  spies.push(failing)
  expect((await answer('connector-1', { choices: ['Approve'] })).status).toBe(409)
  expect(granted).toHaveLength(1)
  expect(revoked).toEqual(['connector-1'])
})
