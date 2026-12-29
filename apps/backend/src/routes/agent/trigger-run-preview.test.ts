// Headless entry points (triggers, channel bridges, MCP nuphos_ask) fork to the
// Claude Code runtime through runAgentForTrigger: the caller-supplied frame
// sink still mirrors the run, and the outcome keeps the classic shape.
import '@/routes/agent'

import { describe, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { agentTracer } from '@/lib/agent/tracing/shared'
import { OpenAbConnectError } from '@/lib/claude-code-preview/openab-acp-connect'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentTranscript } from '@/lib/test/doubles/agent-transcript'
import { useChatPreviewTurn } from '@/lib/test/doubles/chat-preview-turn'
import { useClaudeCodePreviewRuntime } from '@/lib/test/doubles/claude-code-preview-runtime'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useDb } from '@/lib/test/doubles/db'
import { usePosthog } from '@/lib/test/doubles/posthog'

import type { AgentCredentialOptions } from './types'
import type { AgentConversation, AgentCredentialAccess } from '@/lib/agent/db'
import type { TeamRuntimeEndpoint } from '@/lib/claude-code-preview/team-openab-runtime'
import type { UIMessage } from 'ai'

const ENDPOINT: TeamRuntimeEndpoint = {
  url: 'ws://openab-team-t1.openab-runtimes.svc:8080/acp',
  authKey: 'k',
}
const seen = { previewArgs: [] as Record<string, unknown>[], sinkFrames: [] as string[], done: 0 }
const capturedExceptions: { error: unknown; source: string }[] = []
const capturedProperties: unknown[] = []
let previewError: Error | null = null

const initializedModes: unknown[] = []

useDb({
  db: () => ({
    collection: (collection: string) => ({
      updateOne: async (filter: unknown, update: unknown) => {
        if (collection === 'auto_mode_authorizations') initializedModes.push({ filter, update })
      },
      findOne: async () => null,
    }),
  }),
})

// The conversation already stored when a turn starts: none, unless a test sets one.
let storedConversation: AgentConversation | null = null
const credentialUpdates: { sessionId: string; access: AgentCredentialAccess }[] = []

useAgentDb({
  getConversationBySessionId: () => Promise.resolve(storedConversation),
  getConversation: (sessionId) => Promise.resolve({ sessionId } as AgentConversation),
  updateConversationCredentialAccess: (sessionId, _userId, _teamId, access) => {
    credentialUpdates.push({ sessionId, access })

    return Promise.resolve({ sessionId, credentialAccess: access } as AgentConversation)
  },
})
// The caller can use one AWS role and one Resend integration; every other kind is empty.
useCredentialOptions({
  getAgentCredentialOptions: () =>
    Promise.resolve(
      new Proxy({} as AgentCredentialOptions, {
        get: (_target, key) =>
          key === 'awsRoles'
            ? [{ roleId: 'role-1' }]
            : key === 'resendIntegrations'
              ? [{ integrationId: 'resend-1' }]
              : [],
      }),
    ),
})
useAgentTranscript({
  persistAcceptedConversationTurn: () => Promise.resolve({ isNew: true }),
})
useClaudeCodePreviewRuntime({
  resolveConversationChatRuntime: () =>
    Promise.resolve({ runtime: 'claude-code', endpoint: ENDPOINT }),
})
usePosthog({
  captureException: (error, options) => {
    capturedExceptions.push({ error, source: options.source })
    capturedProperties.push(options.properties)
  },
})

/** The events a turn logged at warn or error, with their level. */
async function loggedFailures(run: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
  const lines: unknown[] = []
  const keep = (line: unknown) => {
    lines.push(line)
  }
  const warn = spyOn(console, 'warn').mockImplementation(keep)
  const error = spyOn(console, 'error').mockImplementation(keep)

  try {
    await run()
  } finally {
    warn.mockRestore()
    error.mockRestore()
  }

  return lines.flatMap((line) => {
    try {
      return [JSON.parse(String(line)) as Record<string, unknown>]
    } catch {
      return []
    }
  })
}

const { appendAgentRunFrame } = await import('./run-frames')

useChatPreviewTurn({
  runClaudeCodePreviewChatTurn: (args) => {
    seen.previewArgs.push(args)
    if (previewError) return Promise.reject(previewError)
    appendAgentRunFrame(args.run, 'data: {"type":"text-delta","delta":"pong"}\n\n')
    appendAgentRunFrame(args.run, 'data: {"type":"atlas-stream-done"}\n\n')
    args.run.done = true

    return Promise.resolve()
  },
})

const { runAgentForTrigger } = await import('./trigger-run')

describe('runAgentForTrigger on the Claude Code runtime', () => {
  test('runs the turn on the OpenAB runtime and keeps the outcome shape', async () => {
    const messages = [
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'ping' }] },
    ] as UIMessage[]
    const outcome = await runAgentForTrigger({
      userId: 'actor-1',
      conversationOwnerUserId: 'owner-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      messages,
      firstMessage: 'ping',
      source: 'slack.mention',
      frameSink: {
        frame: (raw) => {
          seen.sinkFrames.push(raw)
        },
        done: () => {
          seen.done++
        },
      },
    })

    expect(outcome).toEqual({ status: 'completed', finishReason: 'stop' })
    expect(seen.previewArgs[0]).toMatchObject({
      sessionId: 'conv-1',
      teamId: 'team-1',
      userId: 'owner-1',
      actorUserId: 'actor-1',
      endpoint: ENDPOINT,
      run: {
        trace: {
          userId: 'actor-1',
          sessionId: 'conv-1',
          teamId: 'team-1',
          route: 'slack.mention',
          method: 'TRIGGER',
        },
      },
    })
    expect(seen.sinkFrames.some((raw) => raw.includes('pong'))).toBe(true)
  })

  test('the turn trace records the message count, never message bodies', async () => {
    const body = 'conversation text that must stay out of traces'
    const messages = [
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: body }] },
      { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: body }] },
      { id: 'm3', role: 'user', parts: [{ type: 'text', text: body }] },
    ] as UIMessage[]

    const saved = { enabled: config.otel.enabled, traces: config.otel.traces.enabled }
    const startSpan = spyOn(agentTracer, 'startSpan')

    Object.assign(config.otel, { enabled: true })
    Object.assign(config.otel.traces, { enabled: true })
    try {
      await runAgentForTrigger({
        userId: 'actor-1',
        teamId: 'team-1',
        sessionId: 'conv-trace',
        messages,
        firstMessage: body,
        source: 'slack.mention',
      })
      const turn = startSpan.mock.calls.find(([name]) => name === 'turn')
      const attributes = turn?.[1]?.attributes

      expect(attributes).toMatchObject({ 'atlas.message_count': 3 })
      expect(attributes).not.toHaveProperty(['input.preview'])
      expect(JSON.stringify(startSpan.mock.calls.map(([, options]) => options))).not.toContain(body)
    } finally {
      Object.assign(config.otel, { enabled: saved.enabled })
      Object.assign(config.otel.traces, { enabled: saved.traces })
      startSpan.mockRestore()
    }
  })

  test('opens the run with the message that started the turn, before any output', async () => {
    // A client attaching to a headless turn (a trigger, a message from another
    // thread) must see its input first, as it will in the stored transcript.
    const frames: string[] = []
    const message = {
      id: 'thread-1',
      role: 'user',
      metadata: { version: 1, sender: { type: 'agent', id: 's-1' }, source: 'agent.thread' },
      parts: [{ type: 'text', text: 'ping' }],
    } as UIMessage

    await runAgentForTrigger({
      userId: 'owner-1',
      conversationOwnerUserId: 'owner-1',
      teamId: 'team-1',
      sessionId: 'conv-2',
      messages: [message],
      firstMessage: 'ping',
      source: 'agent.thread',
      frameSink: {
        frame: (raw) => {
          frames.push(raw)
        },
        done: () => {},
      },
    })

    const first = JSON.parse(frames[0]!.replace(/^data: /, '').trim()) as Record<string, unknown>

    expect(first).toMatchObject({ type: 'atlas-turn-start', messages: [{ id: 'thread-1' }] })
    expect(frames.findIndex((raw) => raw.includes('pong'))).toBeGreaterThan(0)
  })

  test('Discord and Slack initialize Full Access for the acting user before running', async () => {
    for (const source of ['discord.agent', 'slack.agent']) {
      initializedModes.length = 0
      await runAgentForTrigger({
        userId: 'actor',
        conversationOwnerUserId: 'owner',
        teamId: 'team-1',
        sessionId: 'channel-session',
        source,
        firstMessage: 'hi',
        messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      })
      expect(initializedModes[0]).toMatchObject({
        filter: { conversationId: 'channel-session', userId: 'actor' },
        update: { $setOnInsert: { bypass: true } },
      })
    }
  })

  test('unattended sessions initialize Full Access for the execution principal', async () => {
    for (const origin of ['trigger'] as const) {
      initializedModes.length = 0
      await runAgentForTrigger({
        userId: 'principal',
        teamId: 'team-1',
        sessionId: `${origin}-session`,
        origin,
        firstMessage: 'check',
        messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'check' }] }],
      })
      expect(initializedModes[0]).toMatchObject({
        filter: { conversationId: `${origin}-session`, userId: 'principal' },
        update: { $setOnInsert: { bypass: true } },
      })
    }
  })

  test('resource webhook wakeups never initialize Full Access', async () => {
    initializedModes.length = 0
    await runAgentForTrigger({
      userId: 'principal',
      teamId: 'team-1',
      sessionId: 'resource-session',
      origin: 'trigger',
      source: 'agent.resource',
      firstMessage: 'continue',
      messages: [
        { id: 'resource-event', role: 'user', parts: [{ type: 'text', text: 'PR reviewed' }] },
      ],
    })
    expect(initializedModes).toEqual([])
  })

  test('user-origin sessions keep their existing permission mode', async () => {
    initializedModes.length = 0
    await runAgentForTrigger({
      userId: 'principal',
      teamId: 'team-1',
      sessionId: 'user-session',
      origin: 'user',
      firstMessage: 'hi',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
    })
    expect(initializedModes).toEqual([])
  })

  const mcpTurn = (sessionId: string, extra: Record<string, unknown> = {}) =>
    runAgentForTrigger({
      userId: 'caller',
      teamId: 'team-1',
      sessionId,
      source: 'mcp',
      firstMessage: 'hi',
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      ...extra,
    })

  test('a new MCP session starts with the default credentials, as a new chat in the app does', async () => {
    credentialUpdates.length = 0
    await mcpTurn('mcp-new')

    expect(credentialUpdates).toHaveLength(1)
    expect(credentialUpdates[0]).toMatchObject({
      sessionId: 'mcp-new',
      access: {
        awsRoleIds: ['role-1'],
        allCredentials: true,
        allDevices: true,
        updatedBy: 'caller',
      },
    })
  })

  test('a new MCP session an agent opens starts with today’s connections, not “All”', async () => {
    credentialUpdates.length = 0
    await mcpTurn('mcp-agent', { byAgent: true })

    expect(credentialUpdates).toHaveLength(1)
    expect(credentialUpdates[0]!.access).toMatchObject({
      awsRoleIds: ['role-1'],
      deviceIds: [],
      mcpServerIds: [],
    })
    expect(credentialUpdates[0]!.access).not.toHaveProperty('allCredentials')
    expect(credentialUpdates[0]!.access).not.toHaveProperty('allDevices')
  })

  test('a later MCP turn leaves the selection as it was set', async () => {
    credentialUpdates.length = 0
    storedConversation = { sessionId: 'mcp-old', userId: 'caller' } as AgentConversation
    try {
      await mcpTurn('mcp-old')
    } finally {
      storedConversation = null
    }

    expect(credentialUpdates).toEqual([])
  })

  test("a Task opened under a Bot keeps none of its own: it uses the Bot's", async () => {
    credentialUpdates.length = 0
    await mcpTurn('mcp-task', { parentSessionId: 'bot-1' })

    expect(credentialUpdates).toEqual([])
  })

  test('a reported failure names the release of the host that ran the turn', async () => {
    capturedProperties.length = 0
    ENDPOINT.host = { app: 'desktop', version: '0.180.0' }
    previewError = new Error('read ECONNRESET')

    try {
      await expect(
        runAgentForTrigger({
          userId: 'actor-1',
          teamId: 'team-1',
          sessionId: 'conv-host',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'cost' }] }],
          firstMessage: 'cost',
          source: 'slack.agent',
        }),
      ).rejects.toThrow('read ECONNRESET')
    } finally {
      delete ENDPOINT.host
      previewError = null
    }

    expect(capturedProperties).toContainEqual(
      expect.objectContaining({ host_app: 'desktop', host_version: '0.180.0' }),
    )
  })

  test('logs a terminal preview failure as an error and reports it to error tracking', async () => {
    capturedExceptions.length = 0
    previewError = new Error('Timed out waiting for agent backend')
    const messages = [
      { id: 'm2', role: 'user', parts: [{ type: 'text', text: 'cost' }] },
    ] as UIMessage[]

    const logged = await loggedFailures(async () => {
      try {
        await expect(
          runAgentForTrigger({
            userId: 'actor-1',
            teamId: 'team-1',
            sessionId: 'conv-failure',
            messages,
            firstMessage: 'cost',
            source: 'slack.agent',
          }),
        ).rejects.toThrow('Timed out waiting for agent backend')
      } finally {
        previewError = null
      }
    })

    expect(logged).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'agent.trigger.request.error',
        session_id: 'conv-failure',
        route: 'slack.agent',
        error_message: 'Timed out waiting for agent backend',
      }),
    )
    expect(capturedExceptions).toContainEqual({
      error: expect.any(Error),
      source: 'agent.trigger.request',
    })
  })

  test.each([
    [
      'a busy runtime that refused it',
      () => new AppError(409, 'runtime_not_accepting_message', 'Running tools…'),
    ],
    [
      'an agent host that did not connect',
      () => new OpenAbConnectError('OpenAB ACP connection timed out'),
    ],
  ])('%s, on a turn the queue retries, is a warning, not an error', async (_case, failure) => {
    capturedExceptions.length = 0
    seen.sinkFrames.length = 0
    const error = failure()

    previewError = error

    const logged = await loggedFailures(async () => {
      try {
        await expect(
          runAgentForTrigger({
            userId: 'actor-1',
            teamId: 'team-1',
            sessionId: 'conv-busy',
            messages: [
              { id: 'm3', role: 'user', parts: [{ type: 'text', text: 'cron' }] },
            ] as UIMessage[],
            firstMessage: 'cron',
            source: 'agent.resource',
            clientResendsRefusal: true,
          }),
        ).rejects.toThrow(error.message)
      } finally {
        previewError = null
      }
    })

    expect(logged).toContainEqual(
      expect.objectContaining({ level: 'warn', event: 'agent.turn.requeued' }),
    )
    expect(logged.filter((line) => line.level === 'error')).toEqual([])
    expect(capturedExceptions).toEqual([])
  })
})
