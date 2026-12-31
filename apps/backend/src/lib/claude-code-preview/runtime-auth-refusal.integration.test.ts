import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'

import { recordDeviceAgents } from '@/lib/agent/devices/agent-registry-store'
import { forgetOwnSignIn } from '@/lib/agent/devices/agent-sign-ins'
import * as presenceAlerts from '@/lib/agent/devices/presence-alerts'
import { nudgeDeps } from '@/lib/agent/sign-in-request'
import { unavailableReason } from '@/lib/agent/thread-runtime'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'
import { cliSignedIn } from './local-agent-access'
import { OpenAbAcpClient } from './openab-acp-client'
import {
  authRefusedRuntimes,
  forgetAuthRefusal,
  signInRefusedRuntimes,
} from './runtime-auth-refusal'

import type { AcpSocket } from './openab-acp-session'
import type { ConversationPreviewAttachment } from '@/lib/agent/db/shared'

type Frame = { id?: number; method?: string; params?: Record<string, unknown> }
type WireError = { code: number; message: string; data?: { code: number; message: string } }

// The errors a runtime from v0.1.50 on sends, the adapter's own error under the gateway's -32603.
const wrapped = (code: number, message: string, notice = ''): WireError => ({
  code: -32603,
  message: [
    `**Internal Error** (code: ${String(code)})`,
    message,
    ...(notice ? [`> ${notice}`] : []),
  ].join('\n'),
  data: { code, message },
})
const AUTH_REQUIRED = wrapped(-32000, 'Authentication required')
const CODEX_REFRESH_EXPIRED = wrapped(
  -32603,
  'Internal error',
  'Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.',
)

/** A made-up runtime over a real WebSocket: `refuse` names the method that fails, and how. */
let refuse: { method: string; error: WireError } | null = null
const refused: string[] = []
const gateway = Bun.serve({
  port: 0,
  fetch: (req, server) => (server.upgrade(req) ? undefined : new Response(null, { status: 400 })),
  websocket: {
    message(ws, raw) {
      const frame = JSON.parse(String(raw)) as Frame
      const reply = (body: Record<string, unknown>) => {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, ...body }))
      }

      if (typeof frame.id !== 'number') return
      if (frame.method === 'initialize')
        return reply({ result: { protocolVersion: 1, agentCapabilities: {} } })
      if (refuse && refuse.method === frame.method) {
        refused.push(refuse.method)

        return reply({ error: refuse.error })
      }
      if (frame.method === 'session/new') return reply({ result: { sessionId: 'sess_test' } })
      if (frame.method === 'session/resume') return reply({ result: {} })
      if (frame.method === 'session/prompt') return reply({ result: { stopReason: 'end_turn' } })
      reply({ error: { code: -32601, message: 'Method not found' } })
    },
  },
})

afterAll(() => gateway.stop(true))

const TEAM = 'team-test'
const RUNTIME = 'local_user-test_device-test_codex'
const OTHER = 'local_user-test_device-test'
const endpoint = {
  url: `ws://127.0.0.1:${String(gateway.port)}/acp`,
  authKey: 'fixture',
  provider: 'codex' as const,
  runtimeId: RUNTIME,
}
let stored: ConversationPreviewAttachment | null = null

useAgentDb({
  getConversationPreviewAttachment: async () => stored,
  setConversationPreviewAttachment: async (_id: string, _team: string, next) => {
    stored = next
  },
  forgetConversationPreviewSession: async () => {
    stored = null
  },
  consumeConversationRetracted: async () => false,
  consumeConversationWorkLost: async () => null,
  markConversationWorkLost: async () => {},
})

/** The agent in the computer's registry, when a test needs one there. */
let registered: { provider: string; signedIn: boolean } | null = null

type Row = { teamId: string; runtimeId: string; signedOut?: boolean }
type Filter = { teamId?: string; runtimeId?: string | { $in: string[] }; signedOut?: boolean }
const refusals: Row[] = []
const matching = (filter: Filter) => (row: Row) =>
  (filter.teamId === undefined || row.teamId === filter.teamId) &&
  (filter.signedOut === undefined || row.signedOut === filter.signedOut) &&
  (filter.runtimeId === undefined ||
    (typeof filter.runtimeId === 'string'
      ? row.runtimeId === filter.runtimeId
      : filter.runtimeId.$in.includes(row.runtimeId)))
const refusalCollection = {
  findOneAndUpdate: async (filter: Row, update: { $set: Partial<Row> }) => {
    const row = refusals.find(matching(filter))

    if (!row) refusals.push({ ...filter, ...update.$set })
    const before = row ? { ...row } : null

    if (row) Object.assign(row, update.$set)

    return before
  },
  deleteMany: async (filter: Filter) => {
    refusals.splice(0, refusals.length, ...refusals.filter((row) => !matching(filter)(row)))
  },
  find: (filter: Filter) => ({ toArray: async () => refusals.filter(matching(filter)) }),
}

useDb({
  db: () => ({
    collection: (name: string) =>
      name === 'runtime_auth_refusals'
        ? refusalCollection
        : {
            findOne: async () => (registered ? { agents: [registered] } : null),
            findOneAndUpdate: async () => (registered ? { agents: [registered] } : null),
            updateOne: async () => ({ matchedCount: 1 }),
            countDocuments: async () => 0,
          },
  }),
})
useSessionExecutionState({
  probeExecutionState: async () => ({ schemaVersion: 2, actions: { send: true } }),
})

const client = await OpenAbAcpClient.connect({
  ...endpoint,
  socketFactory: () => new WebSocket(endpoint.url, ['acp.v1']),
})

spyOn(registry, 'acquire').mockResolvedValue(client)
afterAll(() => {
  client.close()
  sessionsByConversation.delete(`${TEAM}:conversation`)
})

// Context delivered long ago makes an open session load again (session/resume).
const send = (teamId = TEAM) => {
  const open = sessionsByConversation.get(`${teamId}:conversation`)

  if (open) open.contextDeliveredAt = 0

  return runClaudeCodePreviewPrompt({
    teamId,
    conversationId: 'conversation',
    userId: 'user-test',
    locale: 'en-US',
    message: '',
    text: 'hello',
    endpoint,
    signal: new AbortController().signal,
    onTextDelta: () => {},
  })
}
const signedInComputer = (provider: 'codex' | 'claude-code') => ({
  provider,
  local: {
    ownerUserId: 'user-test',
    deviceId: 'device-test',
    deviceLabel: 'Test computer',
    online: true,
    signedIn: true,
  },
})
const ready = async (runtimeId: string, provider: 'codex' | 'claude-code') =>
  !unavailableReason(signedInComputer(provider), (await authRefusedRuntimes(TEAM)).has(runtimeId))

const signedOutAlert = spyOn(presenceAlerts, 'agentSignedOut').mockResolvedValue()

afterAll(() => signedOutAlert.mockRestore())

beforeEach(() => {
  refuse = null
  registered = null
  refusals.length = 0
  signedOutAlert.mockClear()
})

const stages = [
  ['session/new', 'opening the session', AUTH_REQUIRED],
  ['session/resume', 'loading the session', AUTH_REQUIRED],
  ['session/prompt', 'the prompt', CODEX_REFRESH_EXPIRED],
] as const

for (const [method, stage, error] of stages)
  test(`a refused sign-in at ${stage} marks only that agent, and a turn that runs clears it`, async () => {
    // session/resume needs a session already open; session/new needs none.
    if (method === 'session/new') {
      stored = null
      sessionsByConversation.delete(`${TEAM}:conversation`)
    } else await send()
    expect(await ready(RUNTIME, 'codex')).toBe(true)

    refuse = { method, error }
    await expect(send()).rejects.toThrow()
    expect(refused.at(-1)).toBe(method)
    expect(await ready(RUNTIME, 'codex')).toBe(false)
    expect(await ready(OTHER, 'claude-code')).toBe(true)
    expect(await nudgeDeps.signedIn(TEAM, RUNTIME, 'user-test')).toBe(false)

    refuse = null
    expect(await send()).toMatchObject({ stopReason: 'end_turn' })
    expect(await ready(RUNTIME, 'codex')).toBe(true)
  })

test('a completed sign-in clears it without a turn', async () => {
  refuse = { method: 'session/prompt', error: CODEX_REFRESH_EXPIRED }
  await expect(send()).rejects.toThrow()
  expect(await ready(RUNTIME, 'codex')).toBe(false)

  await forgetAuthRefusal(RUNTIME)
  expect(await ready(RUNTIME, 'codex')).toBe(true)
})

test('a generic -32000 or a usage limit from the runtime marks nothing', async () => {
  for (const error of [
    wrapped(-32000, 'Internal server error'),
    wrapped(-32603, 'Internal error', 'You’ve hit your usage limit.'),
  ]) {
    refuse = { method: 'session/prompt', error }
    await expect(send()).rejects.toThrow()
  }

  expect(refusals).toEqual([])
})

const readsSignedOut = async () => (await signInRefusedRuntimes([RUNTIME])).has(RUNTIME)

test('a refused sign-in reads signed out and alerts its owner once, until it signs in', async () => {
  refuse = { method: 'session/prompt', error: CODEX_REFRESH_EXPIRED }
  await expect(send()).rejects.toThrow()
  await expect(send()).rejects.toThrow()

  expect(await readsSignedOut()).toBe(true)
  expect(signedOutAlert).toHaveBeenCalledTimes(1)
  expect(signedOutAlert.mock.calls[0]?.slice(0, 3)).toMatchObject([
    'user-test',
    'device-test',
    { runtimeId: RUNTIME, label: 'Codex' },
  ])

  await forgetAuthRefusal(RUNTIME)
  expect(await readsSignedOut()).toBe(false)
})

test('a lapsed plan is not a sign-out', async () => {
  refuse = {
    method: 'session/prompt',
    error: wrapped(
      -32603,
      'Internal error: Claude Code can’t use your Claude subscription. Pay or renew at https://example.com/billing',
    ),
  }
  await expect(send()).rejects.toThrow()

  expect(await ready(RUNTIME, 'codex')).toBe(false)
  expect(await readsSignedOut()).toBe(false)
  expect(signedOutAlert).not.toHaveBeenCalled()
})

const refuseSignIn = async () => {
  refuse = { method: 'session/prompt', error: CODEX_REFRESH_EXPIRED }
  await expect(send()).rejects.toThrow()
}

test('its status reads signed out while the CLI still reports the sign-in', async () => {
  const ref = { userId: 'user-test', deviceId: 'device-test', provider: 'codex' as const }
  const ended = async () => false

  expect(await cliSignedIn(ref, true, { ended })).toBe(true)
  await refuseSignIn()
  expect(await cliSignedIn(ref, true)).toBe(false)
})

test('the computer signing the CLI in again clears it, a report still signed in does not', async () => {
  const report = () =>
    recordDeviceAgents('user-test', 'device-test', {
      agents: { codex: { cli: { installed: true, loggedIn: true } } },
    })

  await refuseSignIn()
  registered = { provider: 'codex', signedIn: true }
  await report()
  expect(await readsSignedOut()).toBe(true)

  registered = { provider: 'codex', signedIn: false }
  await report()
  expect(await readsSignedOut()).toBe(false)
})

test('a sign-in with the CLI itself, as Desktop reports it, clears it', async () => {
  await refuseSignIn()
  await forgetOwnSignIn('user-test', 'device-test', 'codex')
  expect(await readsSignedOut()).toBe(false)
})

test('an agent its computer already reports signed out is not alerted twice', async () => {
  registered = { provider: 'codex', signedIn: false }
  await refuseSignIn()
  expect(signedOutAlert).not.toHaveBeenCalled()
})

test('a computer that reports the sign-out after a refused turn alerts no second time', async () => {
  await refuseSignIn()
  registered = { provider: 'codex', signedIn: true }
  const signedOut = { codex: { cli: { installed: true, loggedIn: false } } }

  await recordDeviceAgents('user-test', 'device-test', { agents: signedOut })
  expect(signedOutAlert).toHaveBeenCalledTimes(1)
})

test('a second team, or a lapsed plan in between, neither alerts again nor signs it in', async () => {
  await refuseSignIn()
  await expect(send('team-other')).rejects.toThrow()

  refuse = {
    method: 'session/prompt',
    error: wrapped(-32603, 'Internal error: Claude Code can’t use your Claude subscription.'),
  }
  await expect(send()).rejects.toThrow()
  expect(await readsSignedOut()).toBe(true)
  await refuseSignIn()

  expect(signedOutAlert).toHaveBeenCalledTimes(1)
})
