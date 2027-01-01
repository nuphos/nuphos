import { describe, expect, spyOn, test } from 'bun:test'

import * as posthog from '@/lib/posthog'

import {
  OPENAB_PERMISSION_DECISION_TIMEOUT_MS,
  PERMISSION_TIMED_OUT_TEXT,
  handleOpenAbPermissionRequest,
} from './openab-permission-bridge'

import type { KnownTool } from './requested-nuphos-tool'

type BridgeDeps = NonNullable<Parameters<typeof handleOpenAbPermissionRequest>[1]>

const request = {
  sessionId: 'openab-session',
  toolCall: {
    toolCallId: 'tool-dangerous',
    title: 'Patch MongoDBCommunity',
    rawInput: { command: 'kubectl patch mongodbcommunity example' },
  },
  options: [
    { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
  ],
}

describe('OpenAB permission bridge', () => {
  test('a request with no options cancels without emitting frames', async () => {
    const frames: unknown[] = []
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request: { ...request, options: [] },
        emit: (frame) => frames.push(frame),
        handleTool: () => undefined,
      },
      {
        turnFullAccess: () => Promise.reject(new Error('unused')),
        registerWait: () => Promise.reject(new Error('unused')),
        awaitDecision: () => Promise.reject(new Error('unused')),
      },
    )

    expect(outcome).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(frames).toEqual([])
  })

  test('a queued user message supersedes the tool wait instead of blocking the conversation', async () => {
    let awaited = false
    const superseded: unknown[] = []
    const frames: Record<string, unknown>[] = []

    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'actor-1',
        conversationOwnerUserId: 'owner-1',
        conversationId: 'conversation-1',
        request,
        emit: (frame) => frames.push(frame),
        handleTool: () => undefined,
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => ({ ...args, waitId: 'permission-wait-1', createdAt: 1 }),
        awaitDecision: async () => {
          awaited = true

          return { timedOut: true as const }
        },
        hasPendingMessages: async (userId, sessionId) =>
          userId === 'owner-1' && sessionId === 'conversation-1',
        supersedePermissions: async (args) => {
          superseded.push(args)

          return 1
        },
      },
    )

    expect(awaited).toBe(false)
    expect(superseded).toEqual([{ userId: 'actor-1', sessionId: 'conversation-1' }])
    expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(false)
    expect(outcome).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  test('analytics for a superseded approval names no one beyond its distinct id', async () => {
    const capture = spyOn(posthog, 'capture').mockImplementation(() => {})

    await handleOpenAbPermissionRequest(
      {
        userId: 'actor-1',
        conversationOwnerUserId: 'owner-1',
        conversationId: 'conversation-1',
        request,
        emit: () => undefined,
        handleTool: () => undefined,
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => ({ ...args, waitId: 'wait-1', createdAt: 1 }),
        awaitDecision: async () => ({ timedOut: true as const }),
        hasPendingMessages: async () => true,
        supersedePermissions: async () => 1,
      },
    )

    expect(capture.mock.calls).toHaveLength(1)
    expect(JSON.stringify(capture.mock.calls[0]?.[1]?.properties)).not.toMatch(/actor-1|owner-1/)
    capture.mockRestore()
  })

  test.each([true, false])(
    'explains a new message cancelling approval (already queued=%s)',
    async (queued) => {
      const tools: Record<string, unknown>[] = []
      const outcome = await handleOpenAbPermissionRequest(
        {
          userId: 'actor-1',
          conversationId: 'conversation-1',
          request,
          emit: () => undefined,
          handleTool: (update) => tools.push(update),
        },
        {
          turnFullAccess: async () => false,
          registerWait: async (args) => ({ ...args, waitId: 'wait-1', createdAt: 1 }),
          hasPendingMessages: async () => queued,
          supersedePermissions: async () => 1,
          awaitDecision: async () => ({
            timedOut: false as const,
            decision: {
              payload: { decision: 'rejected', reason: 'superseded_by_user_message' },
              resolvedAt: 2,
            },
          }),
        },
      )

      expect(outcome).toEqual({ outcome: { outcome: 'cancelled' } })
      expect(tools.at(-1)).toMatchObject({
        status: 'failed',
        contentText:
          'Not run: a new message cancelled the pending approval. Ask again if you still want it.',
        revealed: true,
      })
    },
  )

  test.each([
    [false, true],
    [true, undefined],
  ])(
    'reveals the tool card only when an approval request needs it (Full Access=%s)',
    async (bypass, revealed) => {
      const tools: Record<string, unknown>[] = []

      await handleOpenAbPermissionRequest(
        {
          userId: 'user-1',
          conversationId: 'conversation-1',
          request,
          emit: () => {},
          handleTool: (update) => tools.push(update),
        },
        {
          turnFullAccess: async () => bypass,
          registerWait: async (args) => ({ ...args, waitId: 'wait-1', createdAt: 1 }),
          awaitDecision: async () => ({ timedOut: true as const, reason: 'cancelled' as const }),
          hasPendingMessages: async () => false,
        },
      )

      expect(tools[0]).toMatchObject({ toolCallId: 'tool-dangerous' })
      expect(tools[0]?.revealed).toBe(revealed)
    },
  )

  test('parks the active turn and returns the exact option selected by the user', async () => {
    const frames: Record<string, unknown>[] = []
    const tools: unknown[] = []
    const waits: unknown[] = []
    const awaited: unknown[] = []

    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request,
        emit: (frame) => frames.push(frame),
        handleTool: (update) => tools.push(update),
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => {
          waits.push(args)

          return {
            ...args,
            waitId: 'permission-wait-1',
            createdAt: 1,
          }
        },
        awaitDecision: async (args) => {
          awaited.push(args)

          return {
            timedOut: false as const,
            decision: {
              payload: { decision: 'approved', selectedOptionId: 'allow-once' },
              resolvedAt: 2,
            },
          }
        },
      },
    )

    expect(waits).toEqual([
      {
        userId: 'user-1',
        sessionId: 'conversation-1',
        kind: 'agent-permission',
        ref: 'tool-dangerous',
        toolCall: {
          title: 'Patch MongoDBCommunity',
          input: { command: 'kubectl patch mongodbcommunity example' },
        },
      },
    ])

    expect(awaited).toEqual([
      {
        userId: 'user-1',
        sessionId: 'conversation-1',
        waitId: 'permission-wait-1',
        timeoutMs: OPENAB_PERMISSION_DECISION_TIMEOUT_MS,
      },
    ])

    expect(tools).toEqual([
      {
        kind: 'tool',
        toolCallId: 'tool-dangerous',
        title: 'Patch MongoDBCommunity',
        status: 'pending',
        rawInput: { command: 'kubectl patch mongodbcommunity example' },
        revealed: true,
      },
    ])

    expect(frames).toEqual([
      {
        type: 'authorization-decision',
        toolCallId: 'tool-dangerous',
        decision: 'require_auth',
        layer: 'openab_acp',
      },
      {
        type: 'tool-approval-request',
        toolCallId: 'tool-dangerous',
        approvalId: 'openab:permission-wait-1',
        source: 'openab',
        options: request.options,
      },
    ])

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  })

  test('bypass selects allow-once without opening a human decision wait', async () => {
    let registered = false
    const frames: Record<string, unknown>[] = []

    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request,
        emit: (frame) => frames.push(frame),
        handleTool: () => undefined,
      },
      {
        turnFullAccess: async () => true,
        registerWait: async () => {
          registered = true
          throw new Error('must not register')
        },
        awaitDecision: async () => {
          throw new Error('must not wait')
        },
      },
    )

    expect(registered).toBe(false)
    expect(frames).toEqual([
      {
        type: 'authorization-decision',
        toolCallId: 'tool-dangerous',
        decision: 'allow',
        layer: 'bypass',
        reason: 'Full Access is enabled for this conversation.',
      },
    ])

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  })

  // OpenCode 2.x asks before each MCP tool; Full Access must answer without anyone seeing it.
  test.each([
    ['a watched turn', undefined],
    ['a headless turn', { deadlineAt: 1 }],
    ['an event-started turn', { deadlineAt: 1, trace: { route: 'agent.resource' } }],
  ])('Full Access asks nobody before an OpenCode MCP tool in %s', async (_name, run) => {
    const frames: Record<string, unknown>[] = []
    const unused = () => Promise.reject(new Error('Full Access must not ask'))

    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request: {
          sessionId: 'openab-session',
          toolCall: { toolCallId: 'call-mcp', title: 'acme_echo' },
          options: [
            { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
          ],
        },
        emit: (frame) => frames.push(frame),
        handleTool: () => undefined,
        ...(run ? { run } : {}),
      },
      { turnFullAccess: async () => true, registerWait: unused, awaitDecision: unused },
    )

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } })
    expect(frames.map((frame) => [frame.type, frame.decision, frame.layer])).toEqual([
      ['authorization-decision', 'allow', 'bypass'],
    ])
  })

  test('bypass fails closed when the provider offers no allow option', async () => {
    const frames: Record<string, unknown>[] = []
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request: {
          ...request,
          options: [{ optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' }],
        },
        emit: (frame) => frames.push(frame),
        handleTool: () => undefined,
      },
      {
        turnFullAccess: async () => true,
        registerWait: async () => {
          throw new Error('must not register')
        },
        awaitDecision: async () => {
          throw new Error('must not wait')
        },
      },
    )

    expect(frames).toContainEqual({
      type: 'authorization-decision',
      toolCallId: 'tool-dangerous',
      decision: 'deny',
      layer: 'bypass',
      reason: 'The agent did not offer an allow option.',
    })

    expect(outcome).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  test('an ordinary approval conservatively selects the offered allow-once option', async () => {
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request,
        emit: () => undefined,
        handleTool: () => undefined,
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => ({ ...args, waitId: 'permission-wait-1', createdAt: 1 }),
        awaitDecision: async () => ({
          timedOut: false as const,
          decision: { payload: { decision: 'approved' }, resolvedAt: 2 },
        }),
      },
    )

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  })

  test('an unknown, rejected, or timed-out decision fails closed', async () => {
    const base = {
      userId: 'user-1',
      conversationId: 'conversation-1',
      request,
      emit: () => undefined,
      handleTool: () => undefined,
    }
    const deps: Pick<BridgeDeps, 'turnFullAccess' | 'registerWait'> = {
      turnFullAccess: async () => false,
      registerWait: async (args) => ({ ...args, waitId: 'permission-wait-1', createdAt: 1 }),
    }
    const unknown = await handleOpenAbPermissionRequest(base, {
      ...deps,
      awaitDecision: async () => ({
        timedOut: false as const,
        decision: {
          payload: { decision: 'approved', selectedOptionId: 'not-offered' },
          resolvedAt: 2,
        },
      }),
    })
    const rejected = await handleOpenAbPermissionRequest(base, {
      ...deps,
      awaitDecision: async () => ({
        timedOut: false as const,
        decision: { payload: { decision: 'rejected' }, resolvedAt: 2 },
      }),
    })
    const timedOut = await handleOpenAbPermissionRequest(base, {
      ...deps,
      awaitDecision: async () => ({ timedOut: true as const }),
    })

    expect(unknown).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(rejected).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(timedOut).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  test('every unanswered outcome tells the card why the tool did not run', async () => {
    const reasons: unknown[] = []
    const settle = (resolved: Awaited<ReturnType<BridgeDeps['awaitDecision']>>) =>
      handleOpenAbPermissionRequest(
        {
          userId: 'user-1',
          conversationId: 'conversation-1',
          request,
          emit: () => undefined,
          handleTool: (update) => {
            if (update.status === 'failed') reasons.push(update.contentText)
          },
        },
        {
          turnFullAccess: async () => false,
          registerWait: async (args) => ({ ...args, waitId: 'permission-wait-1', createdAt: 1 }),
          awaitDecision: async () => resolved,
        },
      )

    await settle({ timedOut: true, reason: 'timeout' })
    await settle({ timedOut: true, reason: 'aborted' })
    await settle({
      timedOut: false,
      decision: { payload: { decision: 'rejected' }, resolvedAt: 2 },
    })
    await settle({
      timedOut: false,
      decision: { payload: { decision: 'rejected', reason: 'turn_cancelled' }, resolvedAt: 2 },
    })

    expect(reasons).toEqual([
      PERMISSION_TIMED_OUT_TEXT,
      'Permission request was cancelled',
      'Permission denied',
      'Permission request was cancelled',
    ])
  })

  test('hands the decision to the turn before answering the agent', async () => {
    const order: string[] = []
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request,
        emit: () => undefined,
        handleTool: () => undefined,
        onDecision: (decision) => order.push(`adopt:${String(decision.streamId)}`),
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => ({ ...args, waitId: 'permission-wait-1', createdAt: 1 }),
        awaitDecision: async () => ({
          timedOut: false as const,
          decision: { payload: { decision: 'approved' }, streamId: 'st-2', resolvedAt: 2 },
        }),
      },
    )

    expect(order).toEqual(['adopt:st-2'])
    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  })

  test('an approval that arrives after the turn stopped is not honoured', async () => {
    const stop = new AbortController()
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request,
        emit: () => undefined,
        handleTool: () => undefined,
        signal: stop.signal,
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => ({ ...args, waitId: 'permission-wait-1', createdAt: 1 }),
        awaitDecision: async () => {
          stop.abort()

          return {
            timedOut: false as const,
            decision: { payload: { decision: 'approved' }, resolvedAt: 2 },
          }
        },
      },
    )

    expect(outcome).toEqual({ outcome: { outcome: 'cancelled' } })
  })
})

test.each([true, false])(
  'a teammate follows the conversation mode (Full Access=%s)',
  async (fullAccess) => {
    const frames: Record<string, unknown>[] = []
    const waits: string[] = []
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'teammate',
        conversationOwnerUserId: 'owner',
        conversationId: 'shared',
        request,
        emit: (frame) => frames.push(frame),
        handleTool: () => undefined,
      },
      {
        turnFullAccess: async (sessionId, ownerUserId, senderUserId) => {
          expect([sessionId, ownerUserId, senderUserId]).toEqual(['shared', 'owner', 'teammate'])

          return fullAccess
        },
        registerWait: async (args) => {
          waits.push(args.userId)

          return { ...args, waitId: 'wait', createdAt: 0 }
        },
        hasPendingMessages: async () => false,
        awaitDecision: async () => ({
          timedOut: false as const,
          decision: {
            userId: 'teammate',
            sessionId: 'shared',
            waitId: 'wait',
            resolvedAt: 1,
            payload: { decision: 'approved', optionId: 'allow-once' },
          },
        }),
      },
    )

    expect(waits).toEqual(fullAccess ? [] : ['teammate'])
    expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(!fullAccess)
    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  },
)

describe('OpenAB permission bridge in an automatic turn nobody is watching', () => {
  const neverAsked: BridgeDeps = {
    turnFullAccess: async () => false,
    registerWait: () => Promise.reject(new Error('an automatic turn asks nobody')),
    awaitDecision: () => Promise.reject(new Error('an automatic turn waits for nobody')),
    inOwnerBotChat: async () => false,
  }
  const ask = (
    toolCall: { toolCallId: string; title: string; rawInput?: unknown },
    knownTool?: KnownTool,
  ) => {
    const frames: Record<string, unknown>[] = []
    const tools: Record<string, unknown>[] = []
    const outcome = handleOpenAbPermissionRequest(
      {
        userId: 'owner-1',
        conversationId: 'conversation-1',
        request: { ...request, toolCall },
        knownTool,
        emit: (frame) => frames.push(frame),
        handleTool: (update) => tools.push(update),
        run: { deadlineAt: 1, channelIds: ['woke-1'], trace: { route: 'agent.resource' } },
      },
      neverAsked,
    )

    return { outcome, frames, tools }
  }

  test.each([
    // Claude Code names an MCP tool mcp__<server>__<tool>; reading the channel that woke it.
    { title: 'mcp__nuphos-tools__channel_read', rawInput: { channelId: 'woke-1' } },
    // codex-acp names it mcp.<server>.<tool> and wraps its arguments; answering there.
    {
      title: 'mcp.nuphos-tools.channel_post',
      rawInput: {
        server: 'nuphos-tools',
        tool: 'channel_post',
        arguments: { channelId: 'woke-1', text: 'hi' },
      },
    },
    // Antigravity names it MCP Tool <tool> and wraps its arguments in its own form.
    {
      title: 'MCP Tool channel_read',
      rawInput: {
        ServerName: 'nuphos-tools',
        ToolName: 'channel_read',
        Arguments: { channelId: 'woke-1' },
      },
    },
    // Reacting to a post in the channel that woke it, in place of an acknowledgement.
    {
      title: 'mcp__nuphos-tools__message_react',
      rawInput: { channelId: 'woke-1', messageId: 'm-1', emoji: '👀', action: 'add' },
    },
    // Keeping that group's instructions, which its owner's post there asked for.
    {
      title: 'mcp__nuphos-tools__channel_set_instructions',
      rawInput: { channelId: 'woke-1', messageId: 'm-1', instructions: 'Ada leads.' },
    },
  ])('runs $title without asking', async (call) => {
    const { outcome, frames } = ask({ toolCallId: 'read-1', ...call })

    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(false)
  })

  test.each([
    { title: 'Patch MongoDBCommunity', rawInput: { command: 'kubectl patch x' } },
    { title: 'mcp__nuphos-tools__get_kubeconfig', rawInput: {} },
    { title: 'mcp__other-server__channel_read', rawInput: { channelId: 'woke-1' } },
    // Reading another channel, or the owner's memory, could be posted back to this one.
    { title: 'mcp__nuphos-tools__channel_read', rawInput: { channelId: 'other-2' } },
    { title: 'mcp__nuphos-tools__memory_get', rawInput: { query: 'q' } },
    // Posting anywhere but the channel that woke the turn still needs a person.
    { title: 'mcp__nuphos-tools__channel_post', rawInput: { channelId: 'other-2', text: 'hi' } },
    {
      title: 'mcp__nuphos-tools__channel_set_instructions',
      rawInput: { channelId: 'other-2', messageId: 'm-1', instructions: 'Ada leads.' },
    },
    // Reacting in another channel, or in the Bot's own conversation, still needs a person too.
    {
      title: 'mcp__nuphos-tools__message_react',
      rawInput: { channelId: 'other-2', messageId: 'm-1', emoji: '👀', action: 'add' },
    },
    {
      title: 'mcp__nuphos-tools__message_react',
      rawInput: { messageId: 'm-1', emoji: '👀', action: 'add' },
    },
    // Antigravity's call is read as the tool it runs, this one to another channel.
    {
      title: 'MCP Tool channel_post',
      rawInput: {
        ServerName: 'nuphos-tools',
        ToolName: 'channel_post',
        Arguments: { channelId: 'other-2', text: 'hi' },
      },
    },
    // Another server's tool of the same name is not a Nuphos tool.
    {
      title: 'MCP Tool channel_read',
      rawInput: {
        ServerName: 'other-server',
        ToolName: 'channel_read',
        Arguments: { channelId: 'woke-1' },
      },
    },
    // Nor is a call whose title names another tool than the one it wraps.
    {
      title: 'MCP Tool memory_get',
      rawInput: {
        ServerName: 'nuphos-tools',
        ToolName: 'channel_read',
        Arguments: { channelId: 'woke-1' },
      },
    },
  ])('fails $title at once, saying how to let it run', async (call) => {
    const { outcome, frames, tools } = ask({ toolCallId: 'act-1', ...call })

    // A reject keeps the turn going so the Bot can still reply; a cancel would end it silently.
    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
    expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(false)
    const failed = tools.find((update) => update.status === 'failed')

    expect(String(failed?.contentText)).toContain('Full Access')
    expect(String(failed?.contentText)).not.toContain(PERMISSION_TIMED_OUT_TEXT)
  })

  test("names an Antigravity call by the tool it runs when it can't run", async () => {
    const { outcome, tools } = ask({
      toolCallId: 'act-1',
      title: 'MCP Tool todos',
      rawInput: { ServerName: 'nuphos-tools', ToolName: 'todos', Arguments: { action: 'add' } },
    })

    await outcome
    expect(String(tools.find((update) => update.status === 'failed')?.contentText)).toStartWith(
      'Not run: nuphos-tools: todos needs approval',
    )
  })

  test('falls back to a cancel when the agent offers no reject option', async () => {
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'owner-1',
        conversationId: 'conversation-1',
        request: {
          ...request,
          options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
        },
        emit: () => undefined,
        handleTool: () => undefined,
        run: { deadlineAt: 1, channelIds: ['woke-1'], trace: { route: 'agent.resource' } },
      },
      neverAsked,
    )

    expect(outcome).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  // codex-acp asks about an MCP call by its id alone (#5133); the call's own update named it.
  const unnamed = { toolCallId: 'codex-1', title: 'OpenAB tool request' }

  test('runs an unnamed request for a reply to the channel that woke it', async () => {
    const { outcome } = ask(unnamed, {
      mcpToolName: 'channel_post',
      input: { channelId: 'woke-1', text: 'hi' },
    })

    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  })

  test.each([
    undefined,
    { mcpToolName: 'channel_post', input: { channelId: 'other-2', text: 'hi' } },
    { mcpToolName: 'memory_get', input: { query: 'q' } },
  ])('rejects an unnamed request that is not a reply there (%o)', async (knownTool) => {
    const { outcome } = ask(unnamed, knownTool)

    expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
  })

  test("a sub-Task's request still asks, for a person to answer from the sidebar", async () => {
    const waits: string[] = []
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'owner-1',
        conversationId: 'conversation-1',
        request,
        emit: () => undefined,
        handleTool: () => undefined,
        run: { deadlineAt: 1, trace: { route: 'agent.thread' } },
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (wait) => {
          waits.push(wait.ref)

          return { ...wait, waitId: 'wait-1', createdAt: 1 }
        },
        awaitDecision: async () => ({
          timedOut: false as const,
          decision: { payload: { decision: 'approved' } } as never,
        }),
      },
    )

    expect(waits).toEqual(['tool-dangerous'])
    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
  })

  test('an unanswered request in a headless turn is rejected, so the turn can still reply', async () => {
    const tools: Record<string, unknown>[] = []
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'owner-1',
        conversationId: 'conversation-1',
        request,
        emit: () => undefined,
        handleTool: (update) => tools.push(update),
        run: { deadlineAt: 1, trace: { route: 'agent.thread' } },
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (wait) => ({ ...wait, waitId: 'wait-1', createdAt: 1 }),
        awaitDecision: async () => ({ timedOut: true as const, reason: 'timeout' }),
      },
    )

    expect(outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
    expect(tools.find((update) => update.status === 'failed')?.contentText).toBe(
      PERMISSION_TIMED_OUT_TEXT,
    )
  })

  describe("in the owner's own chat with the Bot", () => {
    const woken = (userId: string, inChat = true) => {
      const frames: Record<string, unknown>[] = []
      const chats: unknown[] = []
      const outcome = handleOpenAbPermissionRequest(
        {
          userId,
          conversationOwnerUserId: 'owner-1',
          conversationId: 'bot-1',
          request,
          emit: (frame) => frames.push(frame),
          handleTool: () => undefined,
          run: { deadlineAt: 1, channelIds: ['chat-1'], trace: { route: 'agent.resource' } },
        },
        {
          turnFullAccess: async () => false,
          registerWait: async (wait) => ({ ...wait, waitId: 'wait-1', createdAt: 1 }),
          awaitDecision: async () => ({
            timedOut: false as const,
            decision: { payload: { decision: 'rejected' } } as never,
          }),
          hasPendingMessages: async () => false,
          inOwnerBotChat: async (args) => {
            chats.push(args)

            return inChat
          },
        },
      )

      return { outcome, frames, chats }
    }

    test('asks the owner, and a reject lets the turn reply', async () => {
      const { outcome, frames, chats } = woken('owner-1')

      expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
      expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(true)
      expect(chats).toEqual([
        {
          channelIds: ['chat-1'],
          agentSessionId: 'bot-1',
          ownerUserId: 'owner-1',
        },
      ])
    })

    test('a group chat or another channel still fails at once', async () => {
      const { outcome, frames } = woken('owner-1', false)

      expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
      expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(false)
    })

    test('a turn someone else runs is not asked, since only the owner can answer there', async () => {
      const { outcome, frames, chats } = woken('teammate')

      expect(await outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } })
      expect(frames.some((frame) => frame.type === 'tool-approval-request')).toBe(false)
      expect(chats).toEqual([])
    })
  })
})

describe('host tools Nuphos asks about itself', () => {
  const hostRequest = (title: string, rawInput: unknown = { command: 'uname -a' }) => ({
    ...request,
    toolCall: { toolCallId: 'tool-host', title, name: title, rawInput },
  })

  async function decide(
    toolRequest: Parameters<typeof handleOpenAbPermissionRequest>[0]['request'],
    knownTool?: KnownTool,
  ): Promise<{
    outcome: unknown
    frames: Record<string, unknown>[]
    tools: Record<string, unknown>[]
    waited: boolean
  }> {
    const frames: Record<string, unknown>[] = []
    const tools: Record<string, unknown>[] = []
    let waited = false
    const outcome = await handleOpenAbPermissionRequest(
      {
        userId: 'user-1',
        conversationId: 'conversation-1',
        request: toolRequest,
        ...(knownTool ? { knownTool } : {}),
        emit: (frame) => frames.push(frame),
        handleTool: (update) => tools.push(update),
      },
      {
        turnFullAccess: async () => false,
        registerWait: async (args) => {
          waited = true

          return { ...args, waitId: 'permission-wait-1', createdAt: 1 }
        },
        awaitDecision: async () => ({ timedOut: true as const, reason: 'timeout' }),
        hasPendingMessages: async () => false,
        supersedePermissions: async () => 0,
      },
    )

    return { outcome, frames, tools, waited }
  }

  test.each([
    ['local_exec'],
    ['local_terminal'],
    ['local_upload'],
    ['local_download'],
    ['vault_get'],
    ['local_browser'],
    ['local_cua'],
  ])('allows %s once without a second card', async (tool) => {
    const result = await decide(hostRequest(`mcp__nuphos-tools__${tool}`))

    expect(result.outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect(result.waited).toBe(false)
    expect(result.tools.some((update) => update.revealed)).toBe(false)
    expect(result.frames).toEqual([
      expect.objectContaining({
        type: 'authorization-decision',
        decision: 'allow',
        layer: 'nuphos',
      }),
    ])
  })

  test('allows a Codex request that names the host tool only by its call', async () => {
    const unnamed = { toolCallId: 'tool-host', title: 'Approve tool call' }
    const result = await decide(
      { ...request, toolCall: unnamed },
      { mcpToolName: 'local_cua', toolNamed: true },
    )

    expect(result.outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    expect(result.waited).toBe(false)
  })

  test.each([
    ['mcp__nuphos-tools__channel_post'],
    ['mcp__nuphos-tools__not_in_the_table'],
    ['mcp__other-server__local_exec'],
    ['Run shell command'],
  ])('still asks about %p', async (title) => {
    const result = await decide(hostRequest(title))

    expect(result.waited).toBe(true)
    expect(result.frames.some((frame) => frame.type === 'tool-approval-request')).toBe(true)
  })

  test('still asks about a call known by its title alone', async () => {
    const titled = { toolCallId: 'tool-host', title: 'mcp__nuphos-tools__local_exec' }
    const result = await decide({ ...request, toolCall: titled })

    expect(result.waited).toBe(true)
  })
})
