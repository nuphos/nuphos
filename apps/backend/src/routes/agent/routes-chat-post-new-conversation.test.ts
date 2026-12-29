// A new conversation is stored before its run is accepted: the app takes the
// run's first frame to mean the chat exists and reads it from then on (#2168).
import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { AppError, errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useChatConversation } from '@/lib/test/doubles/chat-conversation'
import { useChatPreviewResume } from '@/lib/test/doubles/chat-preview-resume'
import { useChatPreviewTurn } from '@/lib/test/doubles/chat-preview-turn'
import { useChatSlackBound } from '@/lib/test/doubles/chat-slack-bound'
import { useChatValidate } from '@/lib/test/doubles/chat-validate'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'
import { useSessionQueueSignIn } from '@/lib/test/doubles/session-queue-sign-in'
import { useSessionQueueTurn } from '@/lib/test/doubles/session-queue-turn'
import { useTeamScope } from '@/lib/test/doubles/team-scope'
import { real as frame, useTurnStartFrame } from '@/lib/test/doubles/turn-start-frame'

const USER = '64b5f1c2e4b0a1d2c3e4f5a6'
const order: string[] = []
const state = {
  conversation: null as unknown,
  teamId: 'team-1' as string | undefined,
  persistFails: false,
  staleTail: false,
  answered: false,
  released: 0,
}

useAgentDb({ hasBeenAnswered: () => Promise.resolve(state.answered) })
useAuthMiddleware({
  requireAuth: async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    await next()
  },
})
useTeamScope({ resolveVerifiedTeamId: () => Promise.resolve(state.teamId) })
useChatConversation({ resolveChatConversation: () => Promise.resolve(state.conversation) })
useChatValidate({
  validateChatBody: () => {},
  acceptClientTail: (body) =>
    state.staleTail
      ? Promise.reject(
          new AppError(409, 'transcript_out_of_sync', 'Stored transcript has 1 messages'),
        )
      : Promise.resolve(body.messages),
})
useSessionQueueSignIn({ queueForSignIn: () => Promise.resolve(null) })
useClaudeCodePreviewRuntime({
  resolveConversationChatRuntime: () =>
    Promise.resolve({ runtime: 'claude-code', endpoint: { url: 'ws://runtime', authKey: 'k' } }),
})
const installPreviewResume = useChatPreviewResume({
  resolvePreviewWaitFromChat: () => Promise.resolve(null),
})
const installRunStore = useAgentRunStore({})
const installExecutionState = useSessionExecutionState({})
const installQueueTurn = useSessionQueueTurn({
  admitQueueableChat: () =>
    Promise.resolve({
      mode: 'run',
      release: () => {
        state.released++
      },
      item: undefined,
    }),
})

useChatSlackBound({
  // A later tick, so a client tail that fails meanwhile is not yet awaited.
  findSlackBoundThread: () => Bun.sleep(5).then(() => null),
  buildSlackBoundTurnPlan: () => Promise.resolve(null),
})
useTurnStartFrame({
  acceptAgentRun: (...args) => {
    order.push('accept')
    frame.acceptAgentRun(...args)
  },
})
useChatPreviewTurn({
  runClaudeCodePreviewChatTurn: () => {
    order.push('prompt')

    return Promise.resolve()
  },
})
const installTranscript = useAgentTranscript({})

await import('./routes-chat-post')
const { agent } = await import('./router')
const { agentRunKey, agentRuns } = await import('./run-registry')

const app = new Hono().route('/agent', agent).onError(errorHandler)

function post(id: string) {
  return app.request('/agent/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      streamId: `stream-${id}`,
      teamId: 'team-1',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    }),
  })
}

async function settled(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100 && !predicate(); attempt++) await Bun.sleep(2)
  expect(predicate()).toBe(true)
}

beforeEach(() => {
  order.length = 0
  state.conversation = null
  state.teamId = 'team-1'
  state.persistFails = false
  state.staleTail = false
  state.answered = false
  state.released = 0
  installTranscript({
    persistAcceptedConversationTurn: async () => {
      order.push('persist')
      // Resolve on a later tick, so an accept that did not wait would come first.
      await Bun.sleep(5)
      if (state.persistFails) throw new Error('database unavailable')

      return { isNew: true }
    },
  })
})

test('a new conversation is stored once, before its run is accepted', async () => {
  const response = await post('new-1')

  expect(response.status).toBe(200)
  void response.body?.cancel().catch(() => {})
  await settled(() => order.includes('prompt'))
  expect(order).toEqual(['persist', 'accept', 'prompt'])
})

test('a store that fails is the request error: no run, no frame, the claim released', async () => {
  state.persistFails = true
  const response = await post('new-fail')

  expect(response.status).toBeGreaterThanOrEqual(500)
  expect(order).toEqual(['persist'])
  expect(agentRuns.get(agentRunKey(USER, 'stream-new-fail'))).toBeUndefined()
  expect(state.released).toBe(1)
})

test('an existing conversation is accepted first and stored by the turn, as before', async () => {
  state.conversation = { sessionId: 'old-1', userId: USER, teamId: 'team-1' }
  const response = await post('old-1')

  void response.body?.cancel().catch(() => {})
  await settled(() => order.includes('prompt'))
  expect(order).toEqual(['accept', 'persist', 'prompt'])
})

test('a new conversation without a team is refused before anything is written', async () => {
  state.teamId = undefined
  const response = await post('new-no-team')

  expect(response.status).toBe(400)
  expect(order).toEqual([])
  expect(state.released).toBe(1)
})

test('a new message to a runtime that does not answer queues without asking it for its waits', async () => {
  state.conversation = { sessionId: 'old-2', userId: USER, teamId: 'team-1', claudeCodePreview: {} }
  installExecutionState({ conversationExecutionState: async () => ({ state: 'disconnected' }) })
  // The runtime owns the waits, so asking fails the same way its status read did.
  installPreviewResume({
    resolvePreviewWaitFromChat: () => Promise.reject(new Error('Failed to connect to OpenAB')),
  })
  installQueueTurn({ admitQueueableChat: () => Promise.resolve({ mode: 'queued' }) })
  const response = await post('old-2')

  expect(response.status).toBe(200)
  expect(await response.text()).toContain('atlas-stream-done')
  expect(order).toEqual([])
})

test('a stale client tail during the Slack lookup is the 409 reply, not an unhandled rejection', async () => {
  state.conversation = { sessionId: 'old-3', userId: USER, teamId: 'team-1' }
  state.staleTail = true
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)

  process.on('unhandledRejection', onUnhandled)
  try {
    const response = await post('old-3')

    expect(response.status).toBe(409)
    await Bun.sleep(10)
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
  expect(unhandled).toEqual([])
  expect(order).toEqual([])
})

test('a resolved preview wait hands the owner stream to awaitAdoptedPreviewRun and attaches via Redis', async () => {
  const adoptedArgs: { userId: string; sessionId: string; streamId: string }[] = []

  state.conversation = {
    sessionId: 'preview-shared',
    userId: 'owner-other',
    teamId: 'team-1',
    claudeCodePreview: {},
  }
  installExecutionState({
    conversationExecutionState: () =>
      Promise.resolve({
        state: 'active',
        schemaVersion: 2,
        requests: [{ waitId: 'w-1', kind: 'agent-permission', createdAt: 1 }],
      }),
  })
  installPreviewResume({
    resolvePreviewWaitFromChat: () =>
      Promise.resolve({
        waitId: 'w-1',
        userId: USER,
        sessionId: 'preview-shared',
        kind: 'agent-permission',
        createdAt: 1,
      }),
    awaitAdoptedPreviewRun: (userId: string, sessionId: string, streamId: string) => {
      adoptedArgs.push({ userId, sessionId, streamId })

      return Promise.resolve(null)
    },
  })
  installRunStore({
    streamAgentRunFromRedis: (userId: string, streamId: string) =>
      Promise.resolve(
        new Response(
          `data: ${JSON.stringify({ type: 'atlas-stream-done', userId, streamId })}\n\n`,
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        ),
      ),
  })

  const response = await post('preview-shared')

  expect(response.status).toBe(200)
  expect(adoptedArgs).toEqual([
    { userId: 'owner-other', sessionId: 'preview-shared', streamId: 'stream-preview-shared' },
  ])
  expect(await response.text()).toContain('owner-other')
})

test('a fresh POST advertises adopting during preflight, keeps on accept, and clears on error', async () => {
  const calls: { userId: string; streamId: string; kept: boolean }[] = []

  installRunStore({
    withAdoptingStream: async <T>(
      userId: string,
      streamId: string,
      fn: (keep: () => void) => Promise<T>,
    ): Promise<T> => {
      const entry = { userId, streamId, kept: false }

      calls.push(entry)

      return await fn(() => {
        entry.kept = true
      })
    },
  })

  const ok = await post('adopting-ok')

  expect(ok.status).toBe(200)
  void ok.body?.cancel().catch(() => {})
  await settled(() => order.includes('prompt'))

  state.persistFails = true
  const failed = await post('adopting-fail')

  expect(failed.status).toBeGreaterThanOrEqual(500)

  const resume = await app.request('/agent/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'adopting-resume',
      streamId: 'stream-adopting-resume',
      teamId: 'team-1',
      resume: true,
      messages: [],
    }),
  })

  expect(resume.status).toBe(409)
  expect(calls).toEqual([
    { userId: USER, streamId: 'stream-adopting-ok', kept: true },
    { userId: USER, streamId: 'stream-adopting-fail', kept: false },
  ])
})

test('an answered message sent again is taken and starts nothing, the claim released', async () => {
  state.conversation = { userId: USER, sessionId: 'resent-1', teamId: 'team-1' }
  state.answered = true

  const response = await post('resent-1')

  const reader = response.body!.getReader()
  const first = new TextDecoder().decode((await reader.read()).value)

  void reader.cancel().catch(() => {})
  expect(first).toContain('atlas-stream-done')
  expect(state.released).toBe(1)
  expect(order).toEqual([])
})
