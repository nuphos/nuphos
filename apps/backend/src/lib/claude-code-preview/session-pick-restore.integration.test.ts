import { afterAll, expect, spyOn, test } from 'bun:test'

import { savedPick } from '@/lib/agent/db/settings-history'
import { agentConversations } from '@/lib/agent/db/shared'
import { useDb } from '@/lib/test/doubles/db'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'
import { OpenAbAcpClient } from './openab-acp-client'

import type { AcpSocket } from './openab-acp-session'

/** Sessions that fell back from `sol` to `astra` after a refusal (#9592), over a real WebSocket. */
type Frame = { id?: number; method?: string; params?: Record<string, any> }

const TEAM = '64b000000000000000000001'
const lost = new Set<string>()
const startedOn: Record<string, unknown> = {}
const replacedOn: Record<string, unknown> = {}
const resumedWith: Record<string, unknown> = {}
const running: Record<string, string> = {}
const options = (model: string) => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: model,
    options: ['sol', 'astra', 'vega'].map((value) => ({ value, name: value })),
  },
]
const gateway = Bun.serve({
  port: 0,
  fetch: (req, server) => (server.upgrade(req) ? undefined : new Response(null, { status: 400 })),
  websocket: {
    message(ws, raw) {
      const frame = JSON.parse(String(raw)) as Frame
      const send = (body: Record<string, unknown>) => {
        ws.send(JSON.stringify({ jsonrpc: '2.0', ...body }))
      }
      const reply = (result: Record<string, unknown>) => send({ id: frame.id, result })
      const sessionId = String(frame.params?.sessionId ?? '')

      if (typeof frame.id !== 'number') return
      if (frame.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: {} })
      if (frame.method === 'session/resume') {
        resumedWith[sessionId] = frame.params?._meta?.['ai.nuphos/replacementDefaults']

        return reply(lost.has(sessionId) ? { _meta: { 'dev.openab/sessionAlive': false } } : {})
      }
      if (frame.method === '_openab/session/config_options')
        return reply({ configOptions: options(running[sessionId] ?? 'astra') })
      if (frame.method !== 'session/prompt')
        return send({ id: frame.id, error: { code: -32601, message: 'Method not found' } })
      const meta = frame.params?._meta?.['dev.openab/sessionMeta']
      const typed = /\/model (\w+)/.exec(JSON.stringify(frame.params?.prompt))?.[1]

      startedOn[sessionId] = meta?.['ai.nuphos/runtimeDefaults']
      replacedOn[sessionId] = meta?.['ai.nuphos/replacementDefaults']
      send({
        method: '_openab/session/prompt_accepted',
        params: { sessionId, requestId: frame.id },
      })
      if (typed) {
        running[sessionId] = typed
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: { sessionUpdate: 'config_option_update', configOptions: options(typed) },
          },
        })
      }
      reply({ stopReason: 'end_turn' })
    },
  },
})
const endpoint = {
  url: `ws://127.0.0.1:${String(gateway.port)}/acp`,
  authKey: 'fixture',
  provider: 'claude-code' as const,
}
const memory = portabilityDb()

useDb({ db: () => memory })
useSessionExecutionState({
  probeExecutionState: async () => ({ schemaVersion: 2, actions: { send: true } }),
})

const client = await OpenAbAcpClient.connect({
  ...endpoint,
  socketFactory: () => new WebSocket(endpoint.url, ['acp.v1']) as unknown as AcpSocket,
})
const acquire = spyOn(registry, 'acquire').mockResolvedValue(client)

afterAll(() => {
  acquire.mockRestore()
  client.close()
  void gateway.stop(true)
  for (const key of [...sessionsByConversation.keys()])
    if (key.startsWith(`${TEAM}:`)) sessionsByConversation.delete(key)
})

const fellBack = (conversationId: string) =>
  agentConversations().insertOne({
    sessionId: conversationId,
    teamId: TEAM,
    userId: 'owner',
    claudeCodePreview: {
      openabSessionId: `sess_${conversationId}`,
      runtimeUrl: endpoint.url,
      runtimeDefaults: { model: 'sol' },
      sessionConfig: [{ ...options('astra')[0], kind: 'model' }],
    },
    settingsHistory: [
      {
        actorId: 'system',
        via: 'runtime_reported',
        at: new Date(),
        model: { from: { value: 'sol' }, to: { value: 'astra' } },
      },
    ],
  } as never)
const send = (conversationId: string, text: string) =>
  runClaudeCodePreviewPrompt({
    teamId: TEAM,
    conversationId,
    userId: 'teammate',
    conversationOwnerUserId: 'owner',
    locale: 'en-US',
    message: '',
    text,
    endpoint,
    signal: new AbortController().signal,
    onTextDelta: () => {},
  })
const stored = async (conversationId: string) =>
  (await agentConversations().findOne({ sessionId: conversationId, teamId: TEAM }))!

test('a session found lost while opening is replaced on the picked model', async () => {
  await fellBack('reopened')
  lost.add('sess_reopened')
  await send('reopened', 'Continue')

  expect(startedOn.sess_reopened).toMatchObject({ model: 'sol' })
})

test('a session found lost by the turn itself is replaced on the picked model', async () => {
  await fellBack('open')
  await send('open', 'Continue')
  lost.add('sess_open')
  const session = sessionsByConversation.get(`${TEAM}:open`)!

  session.contextDeliveredAt = 0
  await send('open', 'Continue')

  expect(startedOn.sess_open).toMatchObject({ model: 'sol' })
})

// OpenAB may find the session unloadable only after it resumed as alive (#9607).
test('a resume and a prompt name the pick for a session that replaces a fallen-back one', async () => {
  await fellBack('suspended')
  await send('suspended', 'Continue')

  expect(resumedWith.sess_suspended).toMatchObject({ model: 'sol' })
  expect(startedOn.sess_suspended).toMatchObject({ model: 'astra' })
  expect(replacedOn.sess_suspended).toMatchObject({ model: 'sol' })

  await send('suspended', '/model vega')
  await send('suspended', 'Continue')

  expect(replacedOn.sess_suspended).toMatchObject({ model: 'vega' })
})

test('a model typed with /model is the pick of the person who sent it', async () => {
  await fellBack('typed')
  await send('typed', '/model vega')
  const conversation = await stored('typed')

  expect(savedPick(conversation).model).toBe('vega')
  expect(conversation.settingsHistory?.at(-1)).toMatchObject({
    actorId: 'teammate',
    via: 'picker',
  })
})
