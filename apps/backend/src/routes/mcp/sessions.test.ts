// Same init-order guard as the sibling preview tests.
import '@/routes/agent'

import { beforeEach, describe, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useFileTransferService } from '@/lib/test/doubles/file-transfer-service'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useLiveTurn } from '@/lib/test/doubles/live-turn'
import { usePendingQueue } from '@/lib/test/doubles/pending-queue'
import { useFakeRuntimeRequests } from '@/lib/test/doubles/runtime-request-store'
import { useThreadRuntime } from '@/lib/test/doubles/thread-runtime'
import { signIn } from '@/lib/test/sign-in'

import type { AgentConversation } from '@/lib/agent/db'
import type { PendingUserMessage } from '@/lib/agent/pending-message-types'
import type { McpCallContext } from '@/routes/mcp/types'

const question = {
  id: 'q1',
  category: 'preference',
  question: 'Which region?',
  options: ['us', 'eu'],
  askedAt: new Date('2026-01-01T00:00:00Z'),
  status: 'open',
}
const session = (over: Record<string, unknown> = {}) =>
  ({
    sessionId: 's1',
    userId: 'u1',
    teamId: 't1',
    title: 'Fix the importer',
    lastActiveAt: new Date('2026-01-02T00:00:00Z'),
    messageCount: 4,
    ...over,
  }) as unknown as AgentConversation

let listed: { viewer: string; options: Record<string, unknown> } | undefined
let stored: AgentConversation | null
let running: boolean
let bypass: boolean
// The Bot a Task runs under, whose permission mode it follows.
let bot: string | undefined
let picked: Record<string, unknown> | undefined
let changer: unknown
let lastParts: unknown[]
let events: { event: string; data?: Record<string, unknown> }[]

useIdentity({ getTeamMembership: async () => ({ role: 'MEMBER' }) })
useFileTransferService({
  getTransferGroup: async (_scope, groupId) =>
    ({
      groupId,
      files:
        groupId === 'g1'
          ? [{ fileName: 'screenshot.png', contentType: 'image/png' }]
          : [{ fileName: 'report.pdf', contentType: null }],
    }) as never,
})
useAgentRunStore({ getActiveAgentRunForSession: async () => (running ? {} : null) })
// The running turn shows the call that waits for approval.
useLiveTurn({
  getLiveTurn: async () => ({
    parts: [{ type: 'tool', id: 'call-1', name: 'Bash', input: { command: 'aws s3 ls' } }],
  }),
})
const runtimeRequests = useFakeRuntimeRequests()

useAutoModeStore({
  getSessionBypass: async () => bypass,
  setFullAccess: async (_session, _person, enabled) => {
    if (bot)
      throw new AppError(409, 'mode_follows_bot', "A Task under a Bot runs in its Bot's mode.")
    bypass = enabled

    return true
  },
  modeSource: async (session) => bot ?? session,
})
// The session's waiting messages: a head with a usage hold means no turn runs until it lifts.
let pending: Partial<PendingUserMessage>[] = []

usePendingQueue({ listPendingUserMessages: async () => pending as PendingUserMessage[] })
useThreadRuntime({
  setThreadModel: async (_session, _user, pick, by) => {
    if (pick.model === 'nope') throw new Error('model "nope" is not offered. Choose one of: opus.')
    picked = pick
    changer = by

    return pick
  },
})
useAgentDb({
  getConversations: async (viewer, options) => {
    listed = { viewer, options }

    return {
      conversations: [session(), session({ sessionId: 's2', inputRequests: [question] })],
      parents: [],
      nextCursor: null,
      hasMore: false,
    }
  },
  getConversationBySessionId: async () => stored,
  // A long session's whole transcript runs to hundreds of MB; a status check reads one message.
  getConversationWithMessages: async () => {
    throw new Error('nuphos_check read the whole transcript')
  },
  getReadableConversation: async () => stored,
  getLatestAssistantMessage: async () => ({ index: 1, role: 'assistant', parts: lastParts }),
  getConversationTranscriptForAgent: async () => ({
    lines: ['#0 user: hi', '#1 assistant: Done so far.'],
    nextIndex: null,
  }),
  liveTurnTranscriptLine: () => '#4 assistant (in progress): [tool: bash]',
  recordAgentEvent: ({ event, data }) => {
    events.push({ event, data })
  },
})

const { nuphosListSessions, nuphosUpdateSession } = await import('./sessions')
const { nuphosCheck } = await import('./check')
const { toolsForContext } = await import('./tools')
const ctx = { userId: 'u1', principal: signIn('u1') }
const body = (result: { structuredContent?: unknown }) =>
  result.structuredContent as Record<string, any>

beforeEach(() => {
  listed = undefined
  stored = session()
  running = false
  pending = []
  bypass = false
  bot = undefined
  picked = undefined
  events = []
  lastParts = [{ type: 'text', text: 'Done so far.' }]
})

describe('nuphos_list_sessions', () => {
  test('lists the caller’s own sessions and says which wait for a person', async () => {
    const result = body(await nuphosListSessions({ team_id: 't1', search: 'importer' }, ctx))

    expect(listed?.viewer).toBe('u1')
    expect(listed?.options).toMatchObject({ teamId: 't1', scope: 'mine', search: 'importer' })
    expect(listed?.options.pendingDecision).toBeUndefined()
    expect(result.sessions.map((s: any) => [s.session_id, s.waiting_for_input])).toEqual([
      ['s1', false],
      ['s2', true],
    ])
  })

  test('filters to waiting sessions and to shared ones', async () => {
    await nuphosListSessions({ team_id: 't1', waiting_for_input: true, scope: 'shared' }, ctx)

    expect(listed?.options).toMatchObject({ scope: 'shared', pendingDecision: true })
  })

  test("lists a Bot's Tasks whoever started them", async () => {
    await nuphosListSessions({ team_id: 't1', parent_session_id: 'bot1' }, ctx)

    expect(listed?.viewer).toBe('u1')
    expect(listed?.options).toMatchObject({ parentSessionId: 'bot1', scope: 'team' })
  })
})

describe('nuphos_update_session', () => {
  test('sets model, effort and Full Access on the caller’s own session', async () => {
    const result = body(
      await nuphosUpdateSession(
        { session_id: 's1', model: 'opus', effort: 'high', full_access: true },
        { ...ctx, client: { name: 'Claude Code' } },
      ),
    )

    expect(picked).toEqual({ model: 'opus', effort: 'high' })
    // The settings record names the MCP client too.
    expect(changer).toEqual({ actorId: 'u1', via: 'mcp_update', client: 'Claude Code' })
    expect(result).toMatchObject({ session_id: 's1', model: 'opus', full_access: true })
    // Turning Full Access on from outside is recorded with where it came from.
    expect(events).toEqual([
      { event: 'auth.bypass_enabled', data: { via: 'mcp', client: 'Claude Code' } },
    ])
  })

  test('refuses a session the caller does not own, and changes nothing', async () => {
    stored = session({ userId: 'someone-else' })
    const result = await nuphosUpdateSession({ session_id: 's1', full_access: true }, ctx)

    expect(result.isError).toBe(true)
    expect(bypass).toBe(false)
  })

  test('a model the agent does not offer is a tool error, before Full Access changes', async () => {
    const result = await nuphosUpdateSession(
      { session_id: 's1', model: 'nope', full_access: true },
      ctx,
    )

    expect(result.isError).toBe(true)
    expect(bypass).toBe(false)
  })
})

const agentToken = {
  userId: 'u1',
  principal: signIn('u1', { kind: 'agent' }),
  cliToken: { principal: { id: 'k1', kind: 'agent', name: 'Deploy' }, token: 'nup_agent' },
} as never

// Through the tool registry, as `/mcp` calls it.
const update = (args: Record<string, unknown>, caller: McpCallContext) =>
  toolsForContext(caller).nuphos_update_session!(args)

describe('nuphos_update_session from an agent token', () => {
  test('it cannot change Full Access, and nothing changes', async () => {
    for (const fullAccess of [true, false]) {
      const result = await update(
        { session_id: 's1', model: 'opus', full_access: fullAccess },
        agentToken,
      )

      expect(result.isError).toBe(true)
    }
    expect(bypass).toBe(false)
    expect(picked).toBeUndefined()
    expect(events).toEqual([])
  })

  test('it still changes the model', async () => {
    await update({ session_id: 's1', model: 'opus' }, agentToken)

    expect(picked).toEqual({ model: 'opus' })
  })

  test('a personal token changes Full Access as its person does', async () => {
    const personal = {
      userId: 'u1',
      principal: signIn('u1', { kind: 'personal' }),
      cliToken: { principal: { id: 'k2', kind: 'personal', name: 'Laptop' }, token: 'nup_me' },
    } as never
    const result = body(await update({ session_id: 's1', full_access: true }, personal))

    expect(result).toMatchObject({ full_access: true })
    expect(bypass).toBe(true)
  })
})

describe('nuphos_update_session on a Task under a Bot', () => {
  test.each([false, true])(
    'Full Access %s is refused, naming the Bot, and nothing else changes',
    async (fullAccess) => {
      bot = 'bot1'
      const result = await nuphosUpdateSession(
        { session_id: 's1', model: 'opus', full_access: fullAccess },
        ctx,
      )

      expect(result.isError).toBe(true)
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining('bot1') })
      expect(picked).toBeUndefined()
      expect(events).toEqual([])
    },
  )

  test('model alone changes without overriding the Bot permission mode', async () => {
    bot = 'bot1'
    bypass = true
    const result = body(await nuphosUpdateSession({ session_id: 's1', model: 'opus' }, ctx))

    expect(picked).toEqual({ model: 'opus' })
    expect(result).toMatchObject({ full_access: true, full_access_follows: 'bot1' })
  })

  test('model and effort still change, and the result says whose mode it runs in', async () => {
    bot = 'bot1'
    bypass = true
    const result = body(await nuphosUpdateSession({ session_id: 's1', effort: 'high' }, ctx))

    expect(picked).toEqual({ effort: 'high' })
    expect(result).toMatchObject({ full_access: true, full_access_follows: 'bot1' })
  })
})

describe('nuphos_check', () => {
  test("a turn held on a tool call lists the caller's own approval, waiting_for_input", async () => {
    running = true
    const wait = (waitId: string, userId: string) =>
      runtimeRequests.records.set(`s1:${waitId}`, {
        wait: {
          waitId,
          userId,
          sessionId: 's1',
          kind: 'agent-permission',
          ref: 'call-1',
          createdAt: 0,
        },
        decision: null,
      })

    wait('w1', 'u1')
    // A teammate's turn waits on them; the caller cannot decide it, so it is not theirs to see.
    wait('w2', 'u2')
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result).toMatchObject({ status: 'waiting_for_input', session_id: 's1' })
    expect(result.requests).toEqual([
      {
        request_id: 'w1',
        category: 'tool_authorization',
        tool: 'Bash',
        input: { command: 'aws s3 ls' },
        asked_at: '1970-01-01T00:00:00.000Z',
      },
    ])
  })

  test('a decisions-only token does not see tool approvals and is not waiting only on one', async () => {
    running = true
    runtimeRequests.records.set('s1:w1', {
      wait: {
        waitId: 'w1',
        userId: 'u1',
        sessionId: 's1',
        kind: 'agent-permission',
        ref: 'call-1',
        createdAt: 0,
      },
      decision: null,
    })
    const result = body(await nuphosCheck({ session_id: 's1' }, { ...ctx, scopes: ['decisions'] }))

    expect(result).toMatchObject({ status: 'running', session_id: 's1' })
    expect(result.requests).toBeUndefined()
  })

  test('a decisions-only token still lists its open questions', async () => {
    running = true
    stored = session({ inputRequests: [question] })
    runtimeRequests.records.set('s1:w1', {
      wait: {
        waitId: 'w1',
        userId: 'u1',
        sessionId: 's1',
        kind: 'agent-permission',
        ref: 'call-1',
        createdAt: 0,
      },
      decision: null,
    })
    const result = body(await nuphosCheck({ session_id: 's1' }, { ...ctx, scopes: ['decisions'] }))

    expect(result.status).toBe('running')
    expect(result.requests.map((request: { request_id: string }) => request.request_id)).toEqual([
      'q1',
    ])
  })

  test("a task does not see its person's tool approvals: they are not its to decide", async () => {
    running = true
    runtimeRequests.records.set('s1:w1', {
      wait: {
        waitId: 'w1',
        userId: 'u1',
        sessionId: 's1',
        kind: 'agent-permission',
        ref: 'call-1',
        createdAt: 0,
      },
      decision: null,
    })
    const result = body(await nuphosCheck({ session_id: 's1' }, agentToken))

    expect(result).toMatchObject({ status: 'running', session_id: 's1' })
    expect(result.requests).toBeUndefined()
  })

  test('a session stopped on a question is waiting_for_input, with the question', async () => {
    stored = session({ inputRequests: [question] })
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result.status).toBe('waiting_for_input')
    expect(result.requests).toEqual([
      expect.objectContaining({
        request_id: 'q1',
        question: 'Which region?',
        options: ['us', 'eu'],
      }),
    ])
    expect(result.answer).toBe('Done so far.')
  })

  test('an open question reports its version, attachments (name and type), and multi-select', async () => {
    stored = session({
      teamId: '64b5f1c2e4b0a1d2c3e4f5a6',
      inputRequests: [
        {
          ...question,
          files: ['g1'],
          multiSelect: true,
        },
      ],
    })
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))
    const [request] = result.requests

    expect(request).toMatchObject({
      request_id: 'q1',
      multi_select: true,
      attachments: [{ name: 'screenshot.png', type: 'image/png' }],
      version: expect.any(String),
    })

    stored = session({ inputRequests: [question] })
    const plain = body(await nuphosCheck({ session_id: 's1' }, ctx)).requests[0]

    expect(plain).toMatchObject({ multi_select: false, attachments: [] })
    expect(plain.version).not.toBe(request.version)
  })

  test('a session whose queue waits out a usage limit says so instead of reporting a result', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString()

    pending = [{ usageHold: { until } }]
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result).toMatchObject({ status: 'running', held: { reason: 'usage_limit', until } })
    expect(result.progress.message).toContain('No turn is running')
    expect(result.answer).toBeUndefined()
  })

  test('an open question comes before a usage-held queue', async () => {
    stored = session({ inputRequests: [question] })
    pending = [{ usageHold: {} }]
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result.status).toBe('waiting_for_input')
    expect(result.held).toBeUndefined()
  })

  test('a running session reports what the turn has done so far', async () => {
    running = true
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result.status).toBe('running')
    expect(result.in_progress).toContain('[tool: bash]')
  })

  test('a turn that ended on an error is failed, with the reason', async () => {
    lastParts = [{ type: 'turn-interrupted', reason: 'error', message: 'Sign-in expired' }]
    const result = body(await nuphosCheck({ session_id: 's1' }, ctx))

    expect(result.status).toBe('failed')
    expect(result.error).toMatchObject({ code: 'turn_interrupted', reason: 'error' })
  })

  test('from_index adds a page of the transcript', async () => {
    const result = body(await nuphosCheck({ session_id: 's1', from_index: 0 }, ctx))

    expect(result.status).toBe('completed')
    expect(result.transcript).toEqual({
      lines: ['#0 user: hi', '#1 assistant: Done so far.'],
      next_index: null,
    })
    expect(body(await nuphosCheck({ session_id: 's1' }, ctx)).transcript).toBeUndefined()
  })
})
