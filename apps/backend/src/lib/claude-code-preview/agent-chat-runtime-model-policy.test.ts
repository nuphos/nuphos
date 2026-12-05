// Run with: cd apps/backend && bun test src/lib/claude-code-preview/agent-chat-runtime-model-policy.test.ts
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'

import type { TeamPreviewClient } from './team-openab-runtime'

const TEAM = '64b000000000000000000001'
const endpoint = {
  url: 'wss://runtime.invalid/acp',
  authKey: 'transport-fixture',
  provider: 'codex' as const,
}
const attachment: Record<string, unknown> = {
  openabSessionId: 'session',
  runtimeUrl: endpoint.url,
}
const ref = { userId: 'user', deviceId: 'mac-1', provider: 'codex' as const }
const runtimeId = localRuntimeId(ref)
const calls: string[] = []
let blockedCodexModels: string[] = []
const noop = () => {}
const replacement = {
  getSessionExecutionState: () => {
    throw new Error('Session is not attached to this connection')
  },
  loadSession: async () => ({ alive: true }),
  prompt: async () => {
    calls.push('prompt')

    return { stopReason: 'end_turn' }
  },
  getSessionConfigOptions: async () => {
    calls.push('read-options')

    return []
  },
  setSessionConfigOption: async () => {
    calls.push('apply-pick')
  },
  onSessionUpdate: () => noop,
  onSessionPermission: () => noop,
  onClosed: () => noop,
  onRetired: () => noop,
} as unknown as TeamPreviewClient
let acquire: ReturnType<typeof spyOn>

useAgentDb({
  getConversationPreviewAttachment: async () => attachment as never,
  consumeConversationRetracted: async () => false,
  consumeConversationWorkLost: async () => null,
})
useRuntimeCatalog({
  requireRuntimeInstance: async () => ({ id: runtimeId, kind: 'local' }) as never,
})
useDb({
  db: () => ({
    collection: () => ({ findOne: async () => ({ blockedCodexModels }) }),
  }),
})
useSessionExecutionState({
  probeExecutionState: async () => ({
    schemaVersion: 2,
    phase: undefined,
    actions: { send: true },
    label: 'Ready',
  }),
})
beforeEach(() => {
  calls.length = 0
  blockedCodexModels = ['blocked-model']
  for (const key of ['runtimeDefaults', 'pendingSessionConfig']) delete attachment[key]
  // A session that is already open: opening it again never reaches the attach path.
  sessionsByConversation.set(`${TEAM}:conversation`, {
    teamId: TEAM,
    conversationId: 'conversation',
    userId: 'user',
    locale: 'en-US',
    openabSessionId: 'session',
    endpoint,
    client: {} as TeamPreviewClient,
    mcpServers: [],
  })
  acquire = spyOn(registry, 'acquire').mockResolvedValue(replacement)
})
afterEach(() => {
  acquire.mockRestore()
  sessionsByConversation.delete(`${TEAM}:conversation`)
})
const run = (target: typeof endpoint & { runtimeId?: string } = endpoint) =>
  runClaudeCodePreviewPrompt({
    teamId: TEAM,
    conversationId: 'conversation',
    userId: 'user',
    locale: 'en-US',
    message: '',
    text: 'Continue',
    endpoint: target,
    signal: new AbortController().signal,
    onTextDelta: noop,
  })

test('an already open session on a model the team then blocked is refused', async () => {
  attachment.runtimeDefaults = { model: 'blocked-model' }
  await expect(run()).rejects.toMatchObject({ status: 403, code: 'model_blocked' })
  expect(calls).toEqual([])
  blockedCodexModels = []
  await run()
  expect(calls).toContain('prompt')
})

test('a queued pick of a blocked model is refused before it is applied', async () => {
  attachment.runtimeDefaults = { model: 'allowed-model' }
  attachment.pendingSessionConfig = { model: 'blocked-model' }
  await expect(run()).rejects.toMatchObject({ status: 403, code: 'model_blocked' })
  expect(calls).toEqual([])
})

test('a turn with no model passes when the runtime has nothing to default to', async () => {
  await run()
  expect(calls).toContain('prompt')
})

test('a turn with no model is refused when the runtime reports a blocked default', async () => {
  const model = { id: 'blocked-model', name: 'Blocked' }

  await runtimePresenceStore().claim(ref.userId, ref.deviceId, 'c1', {
    conn: 'c1',
    seenAt: Date.now(),
    status: {
      agents: {
        codex: {
          cli: { installed: true, loggedIn: true },
          models: { models: [model], defaultModel: model.id, controls: { [model.id]: {} } },
        },
      },
    },
  } as never)
  const session = sessionsByConversation.get(`${TEAM}:conversation`)
  const local = { ...endpoint, runtimeId }

  if (session) session.endpoint = local
  await expect(run(local)).rejects.toMatchObject({ status: 403, code: 'model_blocked' })
  expect(calls).toEqual([])
})
