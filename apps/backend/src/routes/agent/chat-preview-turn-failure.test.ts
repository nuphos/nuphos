import '@/routes/agent'

import { expect, test } from 'bun:test'

import { ACCESS_REMOVED_REASON } from '@/lib/agent/devices/local-runtime/protocol'
import {
  OpenAbConnectionLostError,
  OpenAbRpcError,
} from '@/lib/claude-code-preview/openab-acp-errors'
import { lostBeforePrompt } from '@/lib/claude-code-preview/turn-diagnostics'
import { takeAdoptedTriggerTurn } from '@/lib/claude-code-preview/runtime-handoff-store'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useChatPreviewPrepare } from '@/lib/test/doubles/chat-preview-prepare'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useRedis } from '@/lib/test/doubles/redis'

import { runClaudeCodePreviewChatTurn } from './chat-preview-turn'
import { createAgentRun } from './run-registry'

import type { PendingUserMessage } from '@/lib/agent/pending-messages'

const persisted: { messages: { role: string; parts: unknown[] }[] }[] = []
let cause: string | Error = ''
let cleared = 0
let carried: PendingUserMessage[] = []
/** Set to stop that run before its prompt is sent, as the real prompt reports it. */
let stopBeforeSend: ReturnType<typeof createAgentRun> | null = null
/** Set to have the prompt withheld with no Stop, as when computer access ended. */
let withheld = false
/** Set when computer access was lost for the turn. */
let revoked = false
/** Set to lose the connection before the turn ran any tool. */
let beforeAnyTool = false

useRedis({ redisEnabled: () => false, withRedis: async () => null })
/** Messages a requeue took back out of the transcript. */
const unstored: string[][] = []

useAgentDb({
  isTurnRevoked: () => Promise.resolve(revoked),
  appendTranscriptMessages: (args) => {
    persisted.push({ messages: args.messages })

    return Promise.resolve({ isNew: false, count: args.messages.length })
  },
  unstoreRequeuedMessages: (args) => {
    unstored.push(args.messageIds)

    return Promise.resolve()
  },
})
useChatPreviewPrepare({
  preparePreviewTurn: async () => ({
    memory: null,
    systemPrompt: undefined,
    message: 'fix it',
    freshSessionMessage: () => 'fix it',
    carried,
    openPromptSuggestion: () => Promise.resolve(),
    clearActiveTurn: async () => {
      cleared++
    },
  }),
  carriedUserMessages: () => [],
})
useClaudeCodePreviewRuntime({
  runClaudeCodePreviewPrompt: async (args) => {
    if (withheld) return { stopReason: 'cancelled', unsent: true }
    if (stopBeforeSend) {
      stopBeforeSend.abortController.abort()

      return { stopReason: 'cancelled', unsent: true }
    }
    if (beforeAnyTool) throw cause instanceof Error ? cause : new Error(cause)
    args.onTextDelta('Saved the first change.')
    args.onAgentUpdate?.({
      kind: 'tool',
      toolCallId: 'saved',
      title: 'Write file',
      status: 'completed',
      rawInput: { path: 'fix.go' },
      rawOutput: 'saved',
    })
    args.onTextDelta('Now running the tests.')
    args.onAgentUpdate?.({
      kind: 'tool',
      toolCallId: 'pending',
      title: 'Run tests',
      status: 'in_progress',
      rawInput: { command: 'go test' },
    })
    throw cause instanceof Error ? cause : new Error(cause)
  },
})

test('runtime failures persist partial work and close dangling tools instead of successful answers', async () => {
  for (const failure of [
    { error: 'ENOSPC: no space left on device', reason: 'error' },
    { error: 'Agent exceeded hard timeout (1800s)', reason: 'timeout' },
  ]) {
    cause = failure.error
    const run = createAgentRun('user-failure', 'session-failure', `run-${failure.reason}`)

    await expect(
      runClaudeCodePreviewChatTurn({
        run,
        sessionId: run.sessionId,
        userId: run.userId,
        teamId: 'team-failure',
        messages: [{ id: 'user-message', role: 'user', parts: [{ type: 'text', text: 'fix it' }] }],
        origin: 'user' as const,
        firstMessage: 'fix it',
        locale: 'en-US',
        endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test' },
      }),
    ).rejects.toThrow(failure.error)

    const messages = persisted.at(-1)!.messages

    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(messages.at(-1)!.parts).toEqual([
      expect.objectContaining({ type: 'text', text: 'Saved the first change.' }),
      expect.objectContaining({
        toolCallId: 'saved',
        state: 'output-available',
        output: 'saved',
      }),
      expect.objectContaining({ type: 'text', text: 'Now running the tests.' }),
      expect.objectContaining({ toolCallId: 'pending', state: 'output-error' }),
      expect.objectContaining({ type: 'turn-interrupted', reason: failure.reason }),
    ])
    expect(messages.at(-1)!.parts).toContainEqual(
      expect.objectContaining({
        type: 'turn-interrupted',
        diagnostics: expect.objectContaining({
          streamId: run.streamId,
          error: failure.error,
          lastOutputAt: expect.any(String),
          lastTool: expect.objectContaining({ toolCallId: 'pending', status: 'pending' }),
        }),
      }),
    )
    expect(run.frames.join('')).toContain('turn-interrupted')
    expect(run.frames.join('')).not.toContain('atlas-turn-complete')
  }
  expect(cleared).toBe(2)
})

const offline = 'The computer running this agent is offline'
const turnArgs = (run: ReturnType<typeof createAgentRun>) => ({
  run,
  sessionId: run.sessionId,
  userId: run.userId,
  teamId: 'team-failure',
  messages: [
    {
      id: 'user-message',
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'fix it' }],
    },
  ],
  origin: 'user' as const,
  firstMessage: 'fix it',
  locale: 'en-US',
  endpoint: { url: 'ws://runtime.invalid/acp', authKey: 'test' },
})

test('a connection lost before the runtime admitted the prompt stays an actionable failure', async () => {
  cause = new OpenAbConnectionLostError(offline)
  const run = createAgentRun('user-failure', 'session-failure', 'run-lost-before-admission')

  await expect(runClaudeCodePreviewChatTurn(turnArgs(run))).rejects.toThrow(offline)

  expect(persisted.at(-1)!.messages.at(-1)!.parts).toContainEqual(
    expect.objectContaining({ type: 'turn-interrupted' }),
  )
  expect(run.frames.join('')).toContain('turn-interrupted')
  expect(run.frames.join('')).not.toContain('atlas-turn-complete')
})

test('a connection closed for lost computer access is shown as stopped', async () => {
  // Unsharing names the reason; removing the computer only leaves the turn marked revoked.
  for (const [reason, marked] of [
    [ACCESS_REMOVED_REASON, false],
    [offline, true],
  ] as const) {
    for (const admitted of [true, false]) {
      revoked = marked
      const lost = new OpenAbConnectionLostError(reason, admitted)

      cause = admitted ? lost : (lostBeforePrompt(lost) as Error)
      const run = createAgentRun('user-failure', 'session-failure', `run-${marked}-${admitted}`)

      try {
        expect(await runClaudeCodePreviewChatTurn(turnArgs(run))).toBe('cancelled')
      } finally {
        revoked = false
      }

      expect(persisted.at(-1)!.messages.at(-1)!.parts).toContainEqual(
        expect.objectContaining({ type: 'turn-interrupted', reason: 'cancelled' }),
      )
      expect(run.frames.join('')).toContain('turn-interrupted')
    }
  }
})

test('a lost runtime connection hands the turn to the reattached session instead of failing it', async () => {
  cause = new OpenAbConnectionLostError(offline, true)
  const run = createAgentRun('user-failure', 'session-failure', 'run-connection-lost')

  // It ran a tool, which a second run of the turn would run again (#6001).
  expect(await runClaudeCodePreviewChatTurn(turnArgs(run))).toBe('connection-lost-after-tools')

  const parts = persisted.at(-1)!.messages.at(-1)!.parts

  expect(parts).toContainEqual(
    expect.objectContaining({
      toolCallId: 'pending',
      state: 'output-error',
      errorText: expect.stringContaining('its reply continues below'),
    }),
  )
  expect(parts).not.toContainEqual(expect.objectContaining({ type: 'turn-interrupted' }))
  expect(run.frames.join('')).not.toContain('turn-interrupted')
  expect(run.frames.join('')).toContain('atlas-turn-complete')
  expect(run.done).toBe(true)
})

test('a Trigger-only turn whose connection dropped stays quiet in the reattached session', async () => {
  cause = new OpenAbConnectionLostError(offline, true)
  const quiet = createAgentRun(
    'user-failure',
    'session-trigger-lost',
    'run-trigger-lost',
    undefined,
    {
      triggerWoken: true,
    },
  )
  const person = createAgentRun('user-failure', 'session-person-lost', 'run-person-lost')

  quiet.turnStartedAt = 500
  await runClaudeCodePreviewChatTurn(turnArgs(quiet))
  await runClaudeCodePreviewChatTurn(turnArgs(person))

  expect(takeAdoptedTriggerTurn('session-trigger-lost')).toBe(500)
  expect(takeAdoptedTriggerTurn('session-person-lost')).toBeUndefined()
})

test('a connection lost before the turn ran any tool is a plain connection loss', async () => {
  cause = new OpenAbConnectionLostError(offline, true)
  beforeAnyTool = true
  try {
    const run = createAgentRun('user-failure', 'session-failure', 'run-lost-before-tools')

    expect(await runClaudeCodePreviewChatTurn(turnArgs(run))).toBe('connection-lost')
  } finally {
    beforeAnyTool = false
  }
})

test('a typed backend deadline reaches persisted interruption diagnostics', async () => {
  const { OpenAbTimeoutError } = await import('@/lib/claude-code-preview/turn-diagnostics')

  cause = new OpenAbTimeoutError('OpenAB ACP session/prompt timed out', 'inactivity', 12345)
  const run = createAgentRun('user-failure', 'session-failure', 'run-backend-timeout')

  await expect(runClaudeCodePreviewChatTurn(turnArgs(run))).rejects.toThrow('timed out')
  expect(persisted.at(-1)!.messages.at(-1)!.parts).toContainEqual(
    expect.objectContaining({
      type: 'turn-interrupted',
      diagnostics: expect.objectContaining({
        source: 'backend',
        timeoutKind: 'inactivity',
        timeoutMs: 12345,
      }),
    }),
  )
})

test('an app message refused by the runtime records nothing, so the app sends it again', async () => {
  const { AppError } = await import('@/lib/errors')

  cause = new AppError(409, 'runtime_not_accepting_message', 'Responding…')
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-refused')

  await expect(
    runClaudeCodePreviewChatTurn({ ...turnArgs(run), clientResendsRefusal: true }),
  ).rejects.toMatchObject({ code: 'runtime_not_accepting_message' })
  expect(persisted).toHaveLength(before)
  expect(run.frames.join('')).not.toContain('turn-interrupted')
})

test('an answer whose computer is offline records nothing, so it waits and is not asked again', async () => {
  const { AppError } = await import('@/lib/errors')

  cause = new AppError(409, 'runtime_offline', 'The computer running this agent is offline.')
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-offline')

  await expect(
    runClaudeCodePreviewChatTurn({ ...turnArgs(run), clientResendsRefusal: true }),
  ).rejects.toMatchObject({ code: 'runtime_offline' })
  expect(persisted).toHaveLength(before)
  expect(run.frames.join('')).not.toContain('turn-interrupted')
})

test.each([
  ['before anything ran is left for the queue', true, 0],
  ['after a tool ran is recorded', false, 1],
])('a wake whose account lookup failed %s', async (_name, nothingRan, recorded) => {
  cause = new OpenAbRpcError('Internal error: workspace routing discovery timed out', -32603)
  beforeAnyTool = nothingRan
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', `run-unchecked-${recorded}`)

  // Unwrapped, so the conversation turn that queues it again still recognizes it.
  await expect(
    runClaudeCodePreviewChatTurn({ ...turnArgs(run), clientResendsRefusal: true }),
  ).rejects.toBe(cause)
  beforeAnyTool = false
  expect(persisted).toHaveLength(before + recorded)
})

test('a queued turn whose agent is out of usage records nothing, so it waits in the queue', async () => {
  cause = new OpenAbRpcError(
    "**Internal Error** (code: -32603)\nInternal error: You've hit your weekly limit · resets 4pm (UTC)",
    -32603,
  )
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-usage-limit')

  await expect(
    runClaudeCodePreviewChatTurn({
      ...turnArgs(run),
      clientResendsRefusal: true,
      waitsOutUsage: true,
    }),
  ).rejects.toThrow('weekly limit')
  expect(persisted).toHaveLength(before)
})

// Claude Code reports a 429 after its own retries on any model call in the turn, so one arrives
// here, where the agent has already written a file. Sending that message again would write it twice.
test('a provider 429 once the turn has run a tool is recorded, and its queued message stays drained', async () => {
  const { drainPendingUserMessages } = await import('@/lib/agent/pending-messages')

  cause = new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: API Error: 429 {"type":"error"}',
    -32603,
  )
  carried = [
    {
      id: 'queued-429',
      renderedText: 'also this',
      source: 'app',
      receivedAt: '2026-11-30T00:00:00Z',
    },
  ]
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-rate-limited')

  await expect(
    runClaudeCodePreviewChatTurn({ ...turnArgs(run), clientResendsRefusal: true }),
  ).rejects.toThrow('429')
  carried = []
  expect(persisted).toHaveLength(before + 1)
  expect(persisted.at(-1)!.messages.at(-1)!.parts).toContainEqual(
    expect.objectContaining({ type: 'turn-interrupted' }),
  )
  expect(await drainPendingUserMessages('user-failure', 'session-failure')).toEqual([])
})

test('a refused turn is still recorded when nobody resends it', async () => {
  const { AppError } = await import('@/lib/errors')

  cause = new AppError(409, 'runtime_not_accepting_message', 'Responding…')
  // A thread, trigger or channel message has no sender that resends it.
  const headless = createAgentRun('user-failure', 'session-failure', 'run-refused-headless')

  await expect(runClaudeCodePreviewChatTurn(turnArgs(headless))).rejects.toThrow('Responding…')
  expect(persisted.at(-1)!.messages.at(-1)!.parts).toContainEqual(
    expect.objectContaining({ type: 'turn-interrupted' }),
  )
})

test('an app refusal puts the queued messages it drained back for the resent turn', async () => {
  const { AppError } = await import('@/lib/errors')
  const { drainPendingUserMessages } = await import('@/lib/agent/pending-messages')

  cause = new AppError(409, 'runtime_not_accepting_message', 'Responding…')
  carried = [
    { id: 'queued', renderedText: 'also this', source: 'app', receivedAt: '2026-10-13T00:00:00Z' },
  ]
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-refused-carried')

  await expect(
    runClaudeCodePreviewChatTurn({ ...turnArgs(run), clientResendsRefusal: true }),
  ).rejects.toThrow('Responding…')
  carried = []
  expect(persisted).toHaveLength(before)
  expect(await drainPendingUserMessages('user-failure', 'session-failure')).toEqual([
    expect.objectContaining({ id: 'queued', renderedText: 'also this' }),
  ])
})

const waiting = (id: string, text: string): PendingUserMessage => ({
  id,
  renderedText: text,
  source: 'app',
  receivedAt: '2026-11-15T00:00:00Z',
})

test('Stop before the agent receives a queued message puts it back instead of recording it', async () => {
  const { drainPendingUserMessages } = await import('@/lib/agent/pending-messages')
  const { enqueuePendingUserMessage } = await import('@/lib/agent/pending-messages')
  const queued = waiting('user-message', 'fix it')

  carried = [waiting('queued-behind', 'also this')]
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-stopped-unsent')

  // Launched from the queue, it waits there until its agent answers.
  await enqueuePendingUserMessage('user-failure', 'session-failure', queued)

  stopBeforeSend = run
  try {
    await runClaudeCodePreviewChatTurn({ ...turnArgs(run), queued })
  } finally {
    stopBeforeSend = null
    carried = []
  }
  expect(persisted).toHaveLength(before)
  expect(run.frames.join('')).not.toContain('turn-interrupted')
  expect(run.done).toBe(true)
  expect(unstored.at(-1)).toEqual(['user-message', 'queued-behind'])
  expect(await drainPendingUserMessages('user-failure', 'session-failure')).toEqual([
    expect.objectContaining({ id: 'user-message', attempts: 1 }),
    expect.objectContaining({ id: 'queued-behind' }),
  ])
})

const outOfUsage = () =>
  new OpenAbRpcError(
    "**Internal Error** (code: -32603)\nInternal error: You've hit your session limit · resets 8am (UTC)",
    -32603,
  )

test("a person's queued message folded into a Trigger turn makes its end notify", async () => {
  cause = 'ENOSPC: no space left on device'
  carried = [waiting('queued-person', 'also this')]
  const run = createAgentRun('user-failure', 'session-failure', 'run-carried-trigger', undefined, {
    triggerWoken: true,
  })

  try {
    await runClaudeCodePreviewChatTurn(turnArgs(run)).catch(() => {})
  } finally {
    carried = []
  }
  expect(run.triggerWoken).toBeUndefined()
})

test("a person's queued message whose agent is out of usage goes back to the queue, unrecorded", async () => {
  const { drainPendingUserMessages, enqueuePendingUserMessage } =
    await import('@/lib/agent/pending-messages')
  const queued = waiting('user-message', 'fix it')

  cause = outOfUsage()
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-usage-queued')

  await enqueuePendingUserMessage('user-failure', 'session-failure', queued)
  await expect(runClaudeCodePreviewChatTurn({ ...turnArgs(run), queued })).rejects.toMatchObject({
    code: 'message_queued',
  })
  expect(persisted).toHaveLength(before)
  // #4816: the copy stored before the refusal leaves the transcript; it shows only as waiting.
  expect(unstored.at(-1)).toEqual(['user-message'])
  expect(await drainPendingUserMessages('user-failure', 'session-failure')).toEqual([
    expect.objectContaining({ id: 'user-message', attempts: 1, usageHold: expect.any(Object) }),
  ])
})

test('a queued message its agent starts on leaves the queue; taken back before that, the turn stops', async () => {
  const { enqueuePendingUserMessage, hasPendingUserMessages } =
    await import('@/lib/agent/pending-messages')
  const queued = waiting('user-message', 'fix it')

  cause = 'ENOSPC: no space left on device'
  await enqueuePendingUserMessage('user-failure', 'session-failure', queued)
  const ran = createAgentRun('user-failure', 'session-failure', 'run-handed-off')

  await expect(runClaudeCodePreviewChatTurn({ ...turnArgs(ran), queued })).rejects.toThrow()
  expect(ran.abortController.signal.aborted).toBe(false)
  expect(await hasPendingUserMessages('user-failure', 'session-failure')).toBe(false)

  // Not in the queue when the agent answers: its sender took it back.
  const takenBack = createAgentRun('user-failure', 'session-failure', 'run-taken-back')

  await runClaudeCodePreviewChatTurn({ ...turnArgs(takenBack), queued }).catch(() => {})
  expect(takenBack.abortController.signal.aborted).toBe(true)
  expect(await hasPendingUserMessages('user-failure', 'session-failure')).toBe(false)
})

test('a direct send whose agent is out of usage is still recorded with the reason', async () => {
  cause = outOfUsage()
  const run = createAgentRun('user-failure', 'session-failure', 'run-usage-direct')

  await expect(
    runClaudeCodePreviewChatTurn({
      ...turnArgs(run),
      queued: waiting('user-message', 'fix it'),
      direct: true,
    }),
  ).rejects.toThrow('session limit')
  expect(persisted.at(-1)!.messages.at(-1)!.parts).toContainEqual(
    expect.objectContaining({ type: 'turn-interrupted' }),
  )
})

// #2872: a direct send carries its message too, for a refusal to queue, and Stop used to queue it.
test('Stop before the agent receives a direct send records the stop and keeps what waited behind it', async () => {
  const { drainPendingUserMessages } = await import('@/lib/agent/pending-messages')

  carried = [waiting('queued-behind', 'also this')]
  const run = createAgentRun('user-failure', 'session-failure', 'run-stopped-unsent-direct')

  stopBeforeSend = run
  try {
    await runClaudeCodePreviewChatTurn({
      ...turnArgs(run),
      queued: waiting('user-message', 'fix it'),
      direct: true,
    })
  } finally {
    stopBeforeSend = null
    carried = []
  }
  expect(persisted.at(-1)!.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
  // The direct send stays recorded; only what waited behind it goes back.
  expect(unstored.at(-1)).toEqual(['queued-behind'])
  expect(run.frames.join('')).toContain('turn-interrupted')
  expect(await drainPendingUserMessages('user-failure', 'session-failure')).toEqual([
    expect.objectContaining({ id: 'queued-behind' }),
  ])
})

test('a prompt withheld without a Stop ends as a Stop would, not as an empty answer', async () => {
  const { drainPendingUserMessages, enqueuePendingUserMessage } =
    await import('@/lib/agent/pending-messages')
  const queued = waiting('user-message', 'fix it')
  const before = persisted.length
  const run = createAgentRun('user-failure', 'session-failure', 'run-withheld')

  await drainPendingUserMessages('user-failure', 'session-failure')
  await enqueuePendingUserMessage('user-failure', 'session-failure', queued)
  carried = [waiting('queued-behind', 'also this')]
  withheld = true
  try {
    expect(await runClaudeCodePreviewChatTurn({ ...turnArgs(run), queued })).toBe('cancelled')
  } finally {
    withheld = false
    carried = []
  }
  expect(persisted).toHaveLength(before)
  expect(await drainPendingUserMessages('user-failure', 'session-failure')).toEqual([
    expect.objectContaining({ id: 'user-message' }),
    expect.objectContaining({ id: 'queued-behind' }),
  ])
})
