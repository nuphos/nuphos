// A person's accepted chat turn is one product event; agents, continuations and
// refused requests are not.
import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { sentContentHash } from '@/lib/agent/sent-content-hash'
import { AppError, errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useChatConversation } from '@/lib/test/doubles/chat-conversation'
import { useChatPreviewResume } from '@/lib/test/doubles/chat-preview-resume'
import { useChatPreviewTurn } from '@/lib/test/doubles/chat-preview-turn'
import { useChatSlackBound } from '@/lib/test/doubles/chat-slack-bound'
import { useChatValidate } from '@/lib/test/doubles/chat-validate'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { usePosthog } from '@/lib/test/doubles/posthog'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { useSessionQueueSignIn } from '@/lib/test/doubles/session-queue-sign-in'
import { useSessionQueueTurn } from '@/lib/test/doubles/session-queue-turn'
import { useTeamScope } from '@/lib/test/doubles/team-scope'

import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'

const USER = '64b5f1c2e4b0a1d2c3e4f5a6'
const state = {
  token: undefined as CliTokenPrincipal | undefined,
  queued: false,
  staleTail: false,
  storedText: undefined as string | undefined,
}
let events: { event: string; distinctId?: string | null; properties?: unknown }[] = []
let started = 0
let answered: unknown[] = []
let sentByAgent: (boolean | undefined)[] = []
let hashes: (string | undefined)[] = []

usePosthog({
  capture: (event, options) => {
    events.push({ event, distinctId: options?.distinctId, properties: options?.properties })
  },
})
useAgentDb({ hasBeenAnswered: () => Promise.resolve(false) })
useAuthMiddleware({
  requireAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    if (state.token) c.set('cliToken', state.token)
    await next()
  },
})
useTeamScope({ resolveVerifiedTeamId: () => Promise.resolve('team-1') })
useChatConversation({
  resolveChatConversation: () =>
    Promise.resolve({ sessionId: 'chat-1', userId: USER, teamId: 'team-1' }),
})
useChatValidate({
  validateChatBody: () => {},
  acceptClientTail: (body) => {
    if (state.staleTail)
      return Promise.reject(
        new AppError(409, 'transcript_out_of_sync', 'Stored transcript is ahead'),
      )
    // As for an id already stored: the stored parts take the sent ones' place.
    if (state.storedText) body.messages.at(-1)!.parts = [{ type: 'text', text: state.storedText }]

    return Promise.resolve(body.messages)
  },
})
useSessionQueueSignIn({ queueForSignIn: () => Promise.resolve(null) })
useClaudeCodePreviewRuntime({
  resolveConversationChatRuntime: () =>
    Promise.resolve({ runtime: 'claude-code', endpoint: { url: 'ws://runtime', authKey: 'k' } }),
})
useChatPreviewResume({ resolvePreviewWaitFromChat: () => Promise.resolve(null) })
useSessionExecutionState({})
const installQueueTurn = useSessionQueueTurn({})

useChatSlackBound({
  findSlackBoundThread: () => Promise.resolve(null),
  buildSlackBoundTurnPlan: () => Promise.resolve(null),
})
useChatPreviewTurn({
  runClaudeCodePreviewChatTurn: (args) => {
    started++
    answered.push(args.decisionReplyTo)

    return Promise.resolve()
  },
})
useAgentTranscript({
  persistAcceptedConversationTurn: async () => ({ isNew: false }),
})

await import('./routes-chat-post')
const { agent } = await import('./router')

const app = new Hono().route('/agent', agent).onError(errorHandler)

let streams = 0

async function post(extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const response = await app.request('/agent/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      id: 'chat-1',
      streamId: `stream-${String(++streams)}`,
      teamId: 'team-1',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'private words' }] }],
      ...extra,
    }),
  })

  void response.body?.cancel().catch(() => {})

  return response
}

// The turn's run starts after the response, so wait for it before looking at what it captured.
async function runsStarted(count: number) {
  const reached = () => started >= count

  for (let attempt = 0; attempt < 100 && !reached(); attempt++) await Bun.sleep(2)
}

beforeEach(() => {
  events = []
  started = 0
  answered = []
  sentByAgent = []
  hashes = []
  state.storedText = undefined
  Object.assign(state, { token: undefined, queued: false })
  state.staleTail = false
  installQueueTurn({
    admitQueueableChat: ({ context, byAgent, contentHash }) => {
      hashes.push(contentHash)
      answered.push(context.decisionReplyTo)
      sentByAgent.push(byAgent)

      return Promise.resolve(
        state.queued
          ? { mode: 'queued' as const }
          : { mode: 'run' as const, release: () => {}, item: undefined },
      )
    },
  })
})

test('a person’s accepted turn is captured once, with the app that sent it and no content', async () => {
  const response = await post({}, { 'x-atlas-client': 'nuphos-desktop/1.9.0' })

  expect(response.status).toBe(200)
  await runsStarted(1)
  expect(events).toEqual([
    {
      event: 'user_interaction',
      distinctId: USER,
      properties: { surface: 'chat', platform: 'desktop', team_id: 'team-1' },
    },
  ])
})

test('a message that waits in the queue for its computer is captured as well', async () => {
  state.queued = true

  expect((await post({}, { 'x-atlas-client': 'nuphos-ios/3.0' })).status).toBe(200)
  expect(events).toEqual([
    {
      event: 'user_interaction',
      distinctId: USER,
      properties: { surface: 'chat', platform: 'ios', team_id: 'team-1' },
    },
  ])
})

test('a personal CLI token is a person on the CLI platform', async () => {
  state.token = { id: 't', kind: 'personal', name: 'laptop' }
  await post({}, { 'x-atlas-client': 'nuphos-cli/0.4.0' })

  expect(events[0]?.properties).toMatchObject({ surface: 'chat', platform: 'cli' })
})

test('an agent token starts turns for agents, not people', async () => {
  state.token = { id: 'r', kind: 'agent', name: 'Run', teamId: 'team-1' }
  await post()
  state.token = { id: 't', kind: 'agent', name: 'Bot', teamId: 'team-1', botSessionId: 'bot-a' }
  await post()
  await runsStarted(2)

  expect(started).toBe(2)
  expect(events).toEqual([])
})

test('continuations of a turn are not new messages', async () => {
  await post({ continueAfterInterruption: true })
  await post({ resumeReason: 'permission-decision' })
  await post({ resume: true })
  await runsStarted(2)

  expect(events).toEqual([])
})

test('a turn that fails before it is accepted is not captured', async () => {
  state.staleTail = true

  expect((await post()).status).toBe(409)
  expect(events).toEqual([])
})

test('only a person’s message answers the card it names, sent or queued', async () => {
  await post({ decisionReplyTo: 'card-1' })
  await runsStarted(1)
  expect(answered).toEqual(['card-1', 'card-1'])

  answered = []
  started = 0
  state.token = { id: 'r', kind: 'agent', name: 'Run', teamId: 'team-1' }
  await post({ decisionReplyTo: 'card-1' })
  await runsStarted(1)
  expect(answered).toEqual([undefined, undefined])
})

test('a send is queued as its caller’s, a person’s or an agent’s', async () => {
  await post()
  state.token = { id: 'r', kind: 'agent', name: 'Run', teamId: 'team-1' }
  await post()
  await runsStarted(2)

  expect(sentByAgent).toEqual([false, true])
})

test('a queued send is compared by what was sent, not by the stored copy under its id', async () => {
  state.storedText = 'stored words'
  await post()
  await runsStarted(1)

  expect(hashes).toEqual([sentContentHash(USER, [{ type: 'text', text: 'private words' }])])
})
