// An end-to-end encrypted team's turn names its team and conversation to the computer
// (nuphos/nuphos#7150), which opens the turn and seals the reply for exactly that place.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'
import { promptMeta } from './openab-acp-session'

import type { PromptSessionContext } from './openab-acp-session'
import type { TeamPreviewClient } from './team-openab-runtime'
import type { EncryptionState } from '@/lib/identity/encryption'

const TEAM = new ObjectId().toHexString()
const endpoint = {
  url: 'wss://runtime',
  authKey: 'transport-fixture',
  provider: 'claude-code' as const,
}
const noop = () => {}
let state: EncryptionState = 'off'
let parent: string | undefined
let sent: PromptSessionContext | undefined
const client = {
  loadSession: async () => ({ alive: true }),
  prompt: async (...args: unknown[]) => {
    sent = args[6] as PromptSessionContext

    return { stopReason: 'end_turn' }
  },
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
  consumeConversationWorkLost: async () => false,
  getConversationBySessionId: async () => (parent ? { parentSessionId: parent } : null) as never,
})
useDb({
  db: () => ({ collection: () => ({ findOne: async () => ({ encryption: { state } }) }) }),
})
useSessionExecutionState({
  probeExecutionState: async () => ({ schemaVersion: 2, actions: { send: true } }),
})

beforeEach(() => {
  sent = undefined
  parent = undefined
  acquire = spyOn(registry, 'acquire').mockResolvedValue(client)
})
afterEach(() => {
  acquire.mockRestore()
  sessionsByConversation.delete(`${TEAM}:conversation`)
})

const turn = (extra: { promptId?: string } = {}) =>
  runClaudeCodePreviewPrompt({
    ...extra,
    teamId: TEAM,
    conversationId: 'conversation',
    userId: 'owner',
    locale: 'en-US',
    message: '',
    text: 'e2e1.1.sealed',
    endpoint,
    runtime: { provider: 'claude-code' },
    signal: new AbortController().signal,
    onTextDelta: noop,
  })

test('an encrypted team’s turn names its team and conversation; a plaintext team’s names none', async () => {
  state = 'enabling'
  await turn()
  expect(sent?.e2e).toEqual({ teamId: TEAM, conversationId: 'conversation' })
  // As sent over JSON-RPC.
  expect(JSON.parse(JSON.stringify(promptMeta(false, sent)))).toMatchObject({
    _meta: { 'ai.nuphos/e2e': { teamId: TEAM, conversationId: 'conversation' } },
  })

  state = 'off'
  await turn()
  expect(sent).toBeDefined()
  expect(sent?.e2e).toBeUndefined()
  expect(JSON.stringify(promptMeta(false, sent))).not.toContain('ai.nuphos/e2e')
})

test('a Task’s turn in an encrypted team also names its parent', async () => {
  state = 'on'
  parent = 'parent'
  await turn()
  expect(sent?.e2e).toEqual({ teamId: TEAM, conversationId: 'conversation', parentId: 'parent' })
})

// How a restarted runtime tells whether its agent ever had this send.
test('a turn’s prompt goes out under the name its caller gave it', async () => {
  state = 'off'
  await turn({ promptId: 'prompt-1' })
  expect(promptMeta(false, sent)).toMatchObject({ _meta: { 'ai.nuphos/promptId': 'prompt-1' } })
})
