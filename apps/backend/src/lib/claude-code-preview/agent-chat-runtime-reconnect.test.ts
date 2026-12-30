import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useSessionExecutionState } from '@/lib/test/doubles/session-execution-state'

import { registry, sessionsByConversation } from './agent-chat-registry'
import { runClaudeCodePreviewPrompt } from './agent-chat-runtime'
import { AppError } from '@/lib/errors'
import { agentHostAway, OpenAbConnectError } from './openab-acp-connect'
import { OpenAbConnectionLostError, OpenAbRpcError } from './openab-acp-errors'
import { classifyPreviewInterruption } from './preview-transcript'
import { RETRACTED_NOTICE } from './retracted-notice'
import { OpenAbTimeoutError, RuntimeStateProbeError, turnDiagnostics } from './turn-diagnostics'

import type { TeamPreviewClient } from './team-openab-runtime'

const endpoint = {
  url: 'wss://runtime.invalid/acp',
  authKey: 'transport-fixture',
  provider: 'claude-code' as const,
}
const attachment = { openabSessionId: 'session', runtimeUrl: endpoint.url }
let stored: typeof attachment | null = attachment
const calls: string[] = []
let sendAllowed = true
let phase: string | undefined
let phaseAfterLoad: string | undefined
let loaded = false
let prompted: string | undefined
let promptError: Error | undefined
let probeError: Error | undefined
let loadError: Error | undefined
const noop = () => {}
const replacement = {
  getSessionExecutionState: () => {
    throw new Error('Session is not attached to this connection')
  },
  loadSession: async () => {
    calls.push('load')
    if (loadError) throw loadError
    loaded = true

    return { alive }
  },
  createSession: async () => {
    calls.push('create')
    loaded = true

    return { sessionId: 'session' }
  },
  prompt: async (_session: string, text: string, ...rest: unknown[]) => {
    expect(loaded).toBe(true)
    calls.push('prompt')
    if (promptError) throw promptError
    prompted = [rest[6], text].filter(Boolean).join('\n\n')

    return { stopReason: 'end_turn' }
  },
  onSessionUpdate: () => noop,
  onSessionPermission: () => noop,
  onClosed: () => noop,
  onRetired: () => noop,
} as unknown as TeamPreviewClient
let acquire: ReturnType<typeof spyOn>

let workLost: string | null = null
let retracted = false
let alive = true
let restoreFails = false

let revoked = false
let revocationUnreadable = false

useAgentDb({
  isTurnRevoked: async () => {
    if (revocationUnreadable) throw new Error('mongo read failed')

    return revoked
  },
  getConversationPreviewAttachment: async () => stored,
  setConversationPreviewAttachment: async (_id: string, _team: string, value) => {
    stored = value
  },
  markConversationWorkLost: async (_id: string, _team: string, reason: string) => {
    workLost = reason
  },
  markConversationRetracted: async () => {
    if (restoreFails) throw new Error('mongo write failed')
    retracted = true
  },
  consumeConversationRetracted: async () => {
    const pending = retracted

    retracted = false

    return pending
  },
  consumeConversationWorkLost: async () => {
    const pending = workLost

    workLost = null

    return pending
  },
})
useDb({ db: () => ({ collection: () => ({ findOne: async () => null }) }) })
useSessionExecutionState({
  probeExecutionState: async (conversation) => {
    expect(conversation.claudeCodePreview).toMatchObject(attachment)
    calls.push('observe-control')
    if (probeError) throw probeError

    return {
      schemaVersion: 2,
      phase: loaded ? phaseAfterLoad : phase,
      actions: { send: sendAllowed },
      label: 'Running tools…',
    }
  },
})
beforeEach(() => {
  revoked = false
  revocationUnreadable = false
  stored = attachment
  calls.length = 0
  loaded = false
  prompted = undefined
  promptError = undefined
  probeError = undefined
  loadError = undefined
  sendAllowed = true
  phase = undefined
  phaseAfterLoad = undefined
  workLost = null
  retracted = false
  alive = true
  restoreFails = false
  sessionsByConversation.set('team:conversation', {
    teamId: 'team',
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
  sessionsByConversation.delete('team:conversation')
})
const run = (
  systemPrompt?: string,
  signal = new AbortController().signal,
  freshSessionMessage?: (uncertain?: boolean) => string,
) =>
  runClaudeCodePreviewPrompt({
    teamId: 'team',
    conversationId: 'conversation',
    turnKey: 'turn-1',
    userId: 'user',
    locale: 'en-US',
    message: '',
    text: 'Continue',
    systemPrompt,
    freshSessionMessage,
    endpoint,
    signal,
    onTextDelta: noop,
  })

const runFresh = () =>
  run(
    undefined,
    undefined,
    (uncertain) => `${uncertain ? 'contact was lost' : 'your background work is gone'}\n\nContinue`,
  )

test('observes through control before attaching a replacement prompt socket', async () => {
  expect(await run()).toEqual({ stopReason: 'end_turn' })
  expect(calls).toEqual(['observe-control', 'load', 'prompt'])
})

test('a turn cancelled for lost computer access while being prepared is never sent', async () => {
  revoked = true
  expect(await run()).toEqual({ stopReason: 'cancelled', unsent: true })
  expect(prompted).toBeUndefined()
})

test('a busy runtime is rejected without loading or prompting a replacement socket', async () => {
  sendAllowed = false
  // Another turn took the runtime after route admission: refused like admission
  // refuses, so the client keeps the message and sends it again.
  await expect(run()).rejects.toMatchObject({
    status: 409,
    code: 'runtime_not_accepting_message',
    message: 'Running tools…',
  })
  expect(calls).toEqual(['observe-control'])
})

test('a busy runtime refuses on a replica that never held the session without resuming it there (#4540)', async () => {
  // Resuming here would take the running turn's output from the replica running it.
  sessionsByConversation.delete('team:conversation')
  sendAllowed = false
  await expect(run()).rejects.toMatchObject({ code: 'runtime_not_accepting_message' })
  expect(calls).toEqual(['observe-control'])
  expect(sessionsByConversation.has('team:conversation')).toBe(false)
})

const refusals = [
  new OpenAbRpcError('Session busy: a prompt is already in progress', -32001),
  new OpenAbRpcError('Too many in-flight prompts (max 32)', -32000),
]

test.each(refusals)(
  'the resend of a refused turn still carries a lost history: %s',
  async (error) => {
    alive = false
    promptError = error
    await expect(runFresh()).rejects.toMatchObject({
      status: 409,
      code: 'runtime_not_accepting_message',
    })
    promptError = undefined
    expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
    expect(prompted).toContain('your background work is gone')
  },
)

test.each(refusals)(
  'the resend of a refused turn still drops a taken-back message: %s',
  async (error) => {
    retracted = true
    promptError = error
    await expect(run()).rejects.toMatchObject({ code: 'runtime_not_accepting_message' })
    promptError = undefined
    expect(await run()).toEqual({ stopReason: 'end_turn' })
    expect(prompted).toContain(RETRACTED_NOTICE)
  },
)

const unsent = new OpenAbConnectError('connection closed')

test('the resend of a turn whose prompt was never sent still carries a lost history', async () => {
  alive = false
  promptError = unsent
  await expect(runFresh()).rejects.toBe(unsent)
  promptError = undefined
  expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toContain('your background work is gone')
})

test('the resend of a turn whose prompt was never sent still drops a taken-back message', async () => {
  retracted = true
  promptError = unsent
  await expect(run()).rejects.toBe(unsent)
  promptError = undefined
  expect(await run()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toContain(RETRACTED_NOTICE)
})

test.each(refusals)(
  'a refused turn is still sent again when its give-back write fails: %s',
  async (error) => {
    retracted = true
    restoreFails = true
    promptError = error
    await expect(run()).rejects.toMatchObject({
      status: 409,
      code: 'runtime_not_accepting_message',
    })
  },
)

test('re-attaches a continuation parked on a lost output connection instead of leaving it stuck', async () => {
  sendAllowed = false
  phase = 'resume_disconnected'
  // Refused like any busy runtime, so the client parks the message instead of failing the turn.
  await expect(run()).rejects.toMatchObject({
    status: 409,
    code: 'runtime_not_accepting_message',
    message: expect.stringContaining('continuing after a background task'),
  })
  expect(calls).toEqual(['observe-control', 'load', 'observe-control'])
  expect(sessionsByConversation.get('team:conversation')?.client).toBe(replacement)
})

test('a reattach that leaves the continuation parked fails the turn instead of inviting another', async () => {
  // A 409 here would have the client prompt again on its next probe, forever.
  sendAllowed = false
  phase = 'resume_disconnected'
  phaseAfterLoad = 'resume_disconnected'
  await expect(run()).rejects.toThrow('could not be reattached')
  expect(calls).toEqual(['observe-control', 'load', 'observe-control'])
})

test('a reattach that lost the inner agent reports it on the very next prompt', async () => {
  // Nothing else carries the loss forward: the background reattach happens
  // between turns, so without this the armed monitor dies unannounced.
  const session = sessionsByConversation.get('team:conversation')

  session!.innerSessionLost = true

  expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toContain('your background work is gone')
  expect(session!.innerSessionLost).toBe(false)
})

test('an ordinary turn prompts the message itself', async () => {
  expect(await run()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toBe('Continue')
})

test('a turn stopped before its prompt is sent says the agent never received it', async () => {
  const stop = new AbortController()

  stop.abort()
  expect(await run(undefined, stop.signal)).toEqual({ stopReason: 'cancelled', unsent: true })
  expect(calls).not.toContain('prompt')
})

test('a turn the runtime refuses keeps the loss pending for the turn that lands', async () => {
  const session = sessionsByConversation.get('team:conversation')

  session!.innerSessionLost = true
  sendAllowed = false
  await expect(run()).rejects.toThrow('Running tools…')
  expect(session!.innerSessionLost).toBe(true)

  sendAllowed = true
  expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toContain('your background work is gone')
})

test('a loss recorded on another replica still reports on this one', async () => {
  // The replica that watched the runtime die is not the one the user's next
  // message lands on, and its session object never travels. Only the durable
  // mark does.
  workLost = 'session_lost'
  expect(sessionsByConversation.get('team:conversation')?.innerSessionLost).toBeUndefined()

  expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toContain('your background work is gone')
  expect(workLost).toBeNull()
})

test('lost contact is reported as lost contact, not as certain death', async () => {
  workLost = 'unreachable'

  expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
  expect(prompted).toContain('contact was lost')
})

test('a refused turn leaves the durable mark for the turn that lands', async () => {
  workLost = 'session_lost'
  sendAllowed = false
  await expect(run()).rejects.toThrow('Running tools…')
  expect(workLost).toBe('session_lost')
})

// Agents keep the system prompt their session started with, so a reload could not deliver it.
test('a changed system prompt alone does not reload an attached session', async () => {
  const session = sessionsByConversation.get('team:conversation')!

  session.client = replacement
  session.contextDeliveredAt = Date.now()
  session.systemPrompt = 'old identity instructions'
  loaded = true
  expect(await run('new identity instructions')).toEqual({ stopReason: 'end_turn' })
  expect(calls).toEqual(['observe-control', 'prompt'])
})

// A connection that closes is no answer either: the replica holding the tunnel restarted (#5370).
for (const [name, error] of [
  [
    'times out',
    new OpenAbTimeoutError('OpenAB ACP _openab/session/state timed out', 'call-deadline', 3000),
  ],
  [
    'loses its connection',
    new OpenAbConnectionLostError('The computer running this agent disconnected'),
  ],
] as const) {
  test(`a state check that ${name} fails as an agent host away, which the queue waits out for its grace`, async () => {
    probeError = error
    const failure = await run().catch((cause: unknown) => cause)

    expect(agentHostAway(failure)).toBe(true)
    // Nothing reached the agent, so sending it again cannot run it twice.
    expect(calls).toEqual(['observe-control'])
  })
}

// A computer that redials its tunnel closes every connection through the old one (#8866).
const redialed = () => new OpenAbConnectionLostError('The computer running this agent disconnected')

for (const [step, lose] of [
  ['connecting', () => acquire.mockRejectedValueOnce(redialed())],
  [
    'resuming the session',
    () => {
      loadError = redialed()
    },
  ],
] as const) {
  test(`a connection lost while ${step} fails as an agent host away, and the resend runs`, async () => {
    lose()
    const failure = await run().catch((cause: unknown) => cause)

    expect(agentHostAway(failure)).toBe(true)
    expect(calls).not.toContain('prompt')
    loadError = undefined
    expect(await run()).toEqual({ stopReason: 'end_turn' })
    expect(calls.filter((call) => call === 'prompt')).toHaveLength(1)
  })
}

for (const [step, lose] of [
  [
    'checking its state',
    () => {
      probeError = redialed()
    },
  ],
  [
    'connecting to prompt it',
    () => acquire.mockResolvedValueOnce(replacement).mockRejectedValueOnce(redialed()),
  ],
] as const) {
  test(`a new session lost while ${step} still gets the history on the resend (#8894)`, async () => {
    stored = null
    retracted = true
    sessionsByConversation.delete('team:conversation')
    lose()
    expect(agentHostAway(await runFresh().catch((cause: unknown) => cause))).toBe(true)
    probeError = undefined
    expect(await runFresh()).toEqual({ stopReason: 'end_turn' })
    expect(calls.filter((call) => call === 'create')).toHaveLength(1)
    expect(prompted).toContain('your background work is gone')
    // The new session never saw the taken-back message (#8971).
    expect(prompted).not.toContain(RETRACTED_NOTICE)
  })
}

// Removing the computer or leaving the team ends access between two calls to it.
for (const [step, fail] of [
  [
    'checking its state',
    () => {
      probeError = new AppError(404, 'runtime_not_found', 'Runtime not found')
    },
  ],
  [
    'connecting to prompt it',
    () => acquire.mockRejectedValueOnce(new AppError(409, 'runtime_offline', 'offline')),
  ],
] as const) {
  test(`a turn refused while ${step} after computer access ended is stopped unsent`, async () => {
    revoked = true
    fail()

    expect(await run()).toEqual({ stopReason: 'cancelled', unsent: true })
    expect(calls).not.toContain('prompt')
  })
}

test('an unreadable revocation leaves an offline computer as it was, to be sent again', async () => {
  revocationUnreadable = true
  acquire.mockRejectedValueOnce(redialed())

  expect(agentHostAway(await run().catch((cause: unknown) => cause))).toBe(true)
})

test('a connection lost after the prompt is sent is not treated as unsent', async () => {
  promptError = redialed()
  await expect(run()).rejects.toBe(promptError)
})

for (const [name, error, diagnostics] of [
  ['invalid snapshot', new Error('Invalid runtime execution snapshot'), { source: 'unknown' }],
  [
    'unsupported RPC',
    new OpenAbRpcError('Method not found', -32601),
    { source: 'runtime', errorCode: -32601 },
  ],
] as const) {
  test(`the ${name} probe failure reaches the transcript and diagnostics without sending a prompt`, async () => {
    probeError = error
    const failure = await run().catch((cause: unknown) => cause)

    expect(failure).toBeInstanceOf(RuntimeStateProbeError)
    expect((failure as Error).cause).toBe(error)
    expect(classifyPreviewInterruption(failure, false)).toEqual({
      reason: 'error',
      message: `Could not check the agent's state: ${error.message}`,
    })
    expect(
      await turnDiagnostics({ streamId: 'run', startedAt: 1000, error: failure, toolSteps: [] }),
    ).toMatchObject({
      ...diagnostics,
      error: error.message,
    })
    expect(calls).toEqual(['observe-control'])
  })
}

test('an agent host the probe finds away fails the turn as away, which the queue waits out', async () => {
  const { AppError } = await import('@/lib/errors')
  const { OpenAbConnectError } = await import('./openab-acp-connect')

  for (const away of [
    new AppError(409, 'runtime_offline', 'The computer running this agent is offline.'),
    new OpenAbConnectError('OpenAB ACP connection failed'),
  ]) {
    calls.length = 0
    probeError = away
    expect(await run().catch((cause: unknown) => cause)).toBe(away)
    expect(calls).toEqual(['observe-control'])
  }
})

test('a probe failure is redacted before display and cancellation still takes precedence', async () => {
  probeError = new Error('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')
  const failure = await run().catch((cause: unknown) => cause)

  expect(classifyPreviewInterruption(failure, false).message).not.toContain(
    'abcdefghijklmnopqrstuvwxyz',
  )
  expect(classifyPreviewInterruption(failure, true).reason).toBe('cancelled')
})
