// The mode a new conversation starts in, as `POST /agent/chat` sets it on the
// first turn. Full Access is its person's to give: an agent run or an agent token
// that starts a conversation starts it without. So is its credential selection:
// such a caller can only ask for less than the conversation gets by default.
import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { options } from '@/lib/test/credential-options-fixture'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useChatConversation } from '@/lib/test/doubles/chat-conversation'
import { useChatPreviewResume } from '@/lib/test/doubles/chat-preview-resume'
import { useChatPreviewTurn } from '@/lib/test/doubles/chat-preview-turn'
import { useChatSlackBound } from '@/lib/test/doubles/chat-slack-bound'
import { useChatValidate } from '@/lib/test/doubles/chat-validate'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useSessionQueueSignIn } from '@/lib/test/doubles/session-queue-sign-in'
import { useSessionQueueTurn } from '@/lib/test/doubles/session-queue-turn'
import { useTeamScope } from '@/lib/test/doubles/team-scope'
import { signIn } from '@/lib/test/sign-in'

import type { AgentConversation } from '@/lib/agent/db'

const USER = '64b5f1c2e4b0a1d2c3e4f5a6'
// What the auth middleware sets besides the user: how the request was signed in.
let caller: Record<string, unknown>
// Full Access as each new conversation was given it.
let modes: boolean[]
let prompted: number
// The credential selection each turn was stored with.
let selections: unknown[]
// The one it is stored with only when it creates the conversation.
let startSelections: unknown[]
// The one that would wait in the queue with the message.
let queued: unknown[]
// The conversation the request continues; null when it starts one.
let existing: AgentConversation | null

useAuthMiddleware({
  requireAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('principal', signIn(USER, caller.cliToken))
    for (const [key, value] of Object.entries(caller)) c.set(key, value)
    await next()
  },
})
useAutoModeStore({
  startMode: async (_session, _user, start) => {
    modes.push(start !== 'ask')

    return start !== 'ask'
  },
})
useTeamScope({ resolveVerifiedTeamId: () => Promise.resolve('team-1') })
useChatConversation({ resolveChatConversation: () => Promise.resolve(existing) })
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
  admitQueueableChat: (chat) => {
    queued.push(chat.credentialAccess)

    return Promise.resolve({ mode: 'run', release: () => {}, item: undefined })
  },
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
useAgentTranscript({
  persistAcceptedConversationTurn: async (turn) => {
    selections.push(turn.credentialAccess)
    startSelections.push(turn.initialCredentialAccess)

    return { isNew: true }
  },
})
useCredentialOptions({ getAgentCredentialOptions: () => Promise.resolve(options) })

await import('./routes-chat-post')
const { agent } = await import('./router')

const app = new Hono().route('/agent', agent).onError(errorHandler)

async function start(
  id: string,
  permissionMode: 'auto' | 'bypass',
  extra: Record<string, unknown> = {},
) {
  const response = await app.request('/agent/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      streamId: `stream-${id}`,
      teamId: 'team-1',
      permissionMode,
      ...extra,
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
  selections = []
  startSelections = []
  queued = []
  existing = null
})

test('an agent token starts a new conversation without Full Access, even when it asks for it', async () => {
  caller = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }
  await start('agent-token', 'bypass')

  expect(modes).toEqual([false])
})

test.each([
  ['the person', {}],
  ['a personal token', { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } }],
])('%s starts one with Full Access when they ask for it', async (_who, as) => {
  caller = as
  await start(`person-${Object.keys(as).length}`, 'bypass')

  expect(modes).toEqual([true])
})

test('an agent token still starts one in Auto Mode', async () => {
  caller = { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }
  await start('agent-auto', 'auto')

  expect(modes).toEqual([false])
})

// What the conversation picker sends: everything the person may use, computers included.
const everything = { allCredentials: true, allDevices: true }
const agents: [string, Record<string, unknown>][] = [
  ['an agent token', { cliToken: { id: 'k1', kind: 'agent', name: 'Deploy' } }],
]

test.each(agents)('%s cannot ask for more than the default', async (_who, as) => {
  caller = as
  await start(`agent-credentials-${String(Object.keys(as)[0])}`, 'auto', {
    credentialAccess: everything,
  })

  expect([...selections, ...startSelections]).toEqual([undefined, undefined])
})

test.each([
  ['the person', {}],
  ['a personal token', { cliToken: { id: 'k2', kind: 'personal', name: 'Laptop' } }],
])('%s chooses the credentials a conversation uses', async (_who, as) => {
  caller = as
  await start(`person-credentials-${Object.keys(as).length}`, 'auto', {
    credentialAccess: everything,
  })

  expect(selections).toEqual([expect.objectContaining({ ...everything, updatedBy: USER })])
})

test.each(agents)('%s can start a conversation with fewer connections', async (_who, as) => {
  caller = as
  await start(`agent-fewer-${String(Object.keys(as)[0])}`, 'auto', {
    credentialAccess: { githubInstallationIds: [], deviceIds: ['mac'], allDevices: true },
  })

  // The computer it also asked for is not given.
  expect(startSelections).toEqual([
    expect.objectContaining({ githubInstallationIds: [], deviceIds: [], updatedBy: USER }),
  ])
  expect(startSelections[0]).not.toHaveProperty('allDevices')
  // One created by its person meanwhile keeps what they chose, also when the message is queued.
  expect([...selections, ...queued]).toEqual([undefined, undefined])
})

test.each(agents)('%s leaves the selection of an existing conversation alone', async (_who, as) => {
  caller = as
  existing = { sessionId: 'c1', userId: USER, teamId: 'team-1' } as AgentConversation
  await start(`agent-existing-${String(Object.keys(as)[0])}`, 'auto', {
    credentialAccess: { githubInstallationIds: [] },
  })

  expect([...selections, ...startSelections]).toEqual([undefined, undefined])
})
