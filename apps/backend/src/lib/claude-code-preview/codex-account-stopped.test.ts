import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'
import { OpenAbRpcError } from './openab-acp-errors'

import type { TeamPreviewClient } from './team-openab-runtime'

const endpoint = {
  url: 'wss://runtime.invalid/acp',
  authKey: 'transport-fixture',
  provider: 'codex' as const,
}
const noop = () => {}
const unchecked = (how = 'failed') =>
  new OpenAbRpcError(`Internal error: workspace routing discovery ${how}`, -32603)

/** What each prompt does, in order; a prompt past the list is answered. */
let attempts: ((onTextDelta: (text: string) => void) => void)[] = []
let sends = 0
let stop: AbortController
let revocation: () => boolean
const client = {
  loadSession: async () => ({ alive: true }),
  prompt: async (_session: string, _text: string, onTextDelta: (text: string) => void) => {
    attempts[sends++]?.(onTextDelta)

    return { stopReason: 'end_turn' }
  },
  cancel: noop,
  onSessionUpdate: () => noop,
  onSessionPermission: () => noop,
  onClosed: () => noop,
  onRetired: () => noop,
} as unknown as TeamPreviewClient
let acquire: ReturnType<typeof spyOn>

useAgentDb({
  getConversationPreviewAttachment: async () => ({
    openabSessionId: 'session',
    runtimeUrl: endpoint.url,
  }),
  consumeConversationRetracted: async () => false,
  consumeConversationWorkLost: async () => null,
  isTurnRevoked: async () => revocation(),
})
useDb({ db: () => ({ collection: () => ({ findOne: async () => null }) }) })
useSessionExecutionState({
  probeExecutionState: async () => ({ schemaVersion: 2, actions: { send: true } }),
})
beforeEach(() => {
  attempts = []
  sends = 0
  stop = new AbortController()
  revocation = () => false
  sessionsByConversation.set('team:conversation', {
    teamId: 'team',
    conversationId: 'conversation',
    userId: 'user',
    locale: 'en-US',
    openabSessionId: 'session',
    endpoint,
    client,
    mcpServers: [],
    contextDeliveredAt: Date.now(),
  })
  acquire = spyOn(registry, 'acquire').mockResolvedValue(client)
})
afterEach(() => {
  acquire.mockRestore()
  sessionsByConversation.delete('team:conversation')
})

const run = () =>
  runClaudeCodePreviewPrompt({
    teamId: 'team',
    conversationId: 'conversation',
    userId: 'user',
    locale: 'en-US',
    message: '',
    text: 'Continue',
    endpoint,
    signal: stop.signal,
    onTextDelta: noop,
  })
const fail = (error: Error) => () => {
  throw error
}

test.each([
  ['stopped', () => stop.abort()],
  [
    'revoked',
    () => {
      revocation = () => true
    },
  ],
])(
  'a turn %s while its account lookup failed ends cancelled, not queued',
  async (_name, during) => {
    attempts = [
      () => {
        during()
        throw unchecked()
      },
    ]

    // A failed turn is what the queue runs again; a cancelled one is not.
    expect(await run()).toMatchObject({ stopReason: 'cancelled' })
    expect(sends).toBe(1)
  },
)

test('a lookup failure nobody stopped is left to the queue', async () => {
  attempts = [fail(unchecked('timed out'))]

  await expect(run()).rejects.toThrow('workspace routing discovery timed out')
  expect(sends).toBe(1)
})
