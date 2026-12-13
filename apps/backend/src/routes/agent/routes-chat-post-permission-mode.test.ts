// The mode a new conversation starts in, as `POST /agent/chat` sets it on the
// first turn. Full Access is its person's to give: an agent run or an agent token
// that starts a conversation starts it without.
import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useChatConversation } from '@/lib/test/doubles/chat-conversation'
import { useChatPreviewResume } from '@/lib/test/doubles/chat-preview-resume'
import { useChatPreviewTurn } from '@/lib/test/doubles/chat-preview-turn'
import { useChatSlackBound } from '@/lib/test/doubles/chat-slack-bound'
import { useChatValidate } from '@/lib/test/doubles/chat-validate'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useSessionQueueSignIn } from '@/lib/test/doubles/session-queue-sign-in'
import { useSessionQueueTurn } from '@/lib/test/doubles/session-queue-turn'
import { useTeamScope } from '@/lib/test/doubles/team-scope'

const USER = '64b5f1c2e4b0a1d2c3e4f5a6'
// What the auth middleware sets besides the user: how the request was signed in.
let caller: Record<string, unknown>
// Full Access as each new conversation was given it.
let modes: boolean[]
let prompted: number

useAuthMiddleware({
  requireAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    for (const [key, value] of Object.entries(caller)) c.set(key, value)
    await next()
  },
})
useAutoModeStore({
  initializeSessionBypass: async (_session, _user, enabled) => {
    modes.push(enabled)
  },
})
useTeamScope({ resolveVerifiedTeamId: () => Promise.resolve('team-1') })
useChatConversation({ resolveChatConversation: () => Promise.resolve(null) })
useChatValidate({
  validateChatBody: () => {},
  acceptClientTail: (body) => Promise.resolve(body.messages),
})
useSessionQueueSignIn({ queueForSignIn: () => Promise.resolve(null) })
useClaudeCodePreviewRuntime({
  resolveConversationChatRuntime: () =>
    Promise.resolve({ runtime: 'claude-code', endpoint: { url: 'ws://runtime', authKey: 'k' } }),
})
useChatPreviewResume({ resolvePreviewWaitFromChat: () => Promise.resolve(null) })
useSessionQueueTurn({
  admitQueueableChat: () => Promise.resolve({ mode: 'run', release: () => {}, item: undefined }),
})
useChatSlackBound({
  findSlackBoundThread: () => Promise.resolve(null),
  buildSlackBoundTurnPlan: () => Promise.resolve(null),
})
useChatPreviewTurn({
  runClaudeCodePreviewChatTurn: () => {
    prompted++

    return Promise.resolve()
  },
})
useAgentTranscript({ persistAcceptedConversationTurn: async () => ({ isNew: true }) })

await import('./routes-chat-post')
const { agent } = await import('./router')

const app = new Hono().route('/agent', agent).onError(errorHandler)

async function start(id: string, permissionMode: 'auto' | 'bypass') {
  const response = await app.request('/agent/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      streamId: `stream-${id}`,
      teamId: 'team-1',
      permissionMode,
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    }),
  })

  expect(response.status).toBe(200)
  void response.body?.cancel().catch(() => {})
  await settled(() => prompted === 1)
}

async function settled(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100 && !predicate(); attempt++) await Bun.sleep(2)
  expect(predicate()).toBe(true)
}

beforeEach(() => {
  caller = {}
  modes = []
  prompted = 0
})

test.each([
  ['an agent run', { agentRun: true }],
  ['an agent token', { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }],
])(
  '%s starts a new conversation without Full Access, even when it asks for it',
  async (_who, as) => {
    caller = as
    await start(`agent-${String(Object.keys(as)[0])}`, 'bypass')

    expect(modes).toEqual([false])
  },
)

test.each([
  ['the person', {}],
  ['a personal token', { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } }],
])('%s starts one with Full Access when they ask for it', async (_who, as) => {
  caller = as
  await start(`person-${Object.keys(as).length}`, 'bypass')

  expect(modes).toEqual([true])
})

test('an agent run still starts one in Auto Mode', async () => {
  caller = { agentRun: true }
  await start('agent-auto', 'auto')

  expect(modes).toEqual([false])
})
