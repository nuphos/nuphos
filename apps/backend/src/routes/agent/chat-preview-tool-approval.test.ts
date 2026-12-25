import { describe, expect, test } from 'bun:test'

import { handlePreviewToolUpdate } from './chat-preview-tool-update'
import { handleOpenAbPermissionRequest } from '@/lib/claude-code-preview/openab-permission-bridge'
import { parseToolUpdate } from '@/lib/claude-code-preview/preview-agent-update'

import type { createPreviewToolLog } from './chat-preview-run'

type Log = ReturnType<typeof createPreviewToolLog>
type Payload = { title?: string; name?: string; rawInput?: unknown; _meta?: unknown }

const HOST_TOOL = 'mcp__nuphos-tools__local_exec'
const command = { command: 'uname -a' }
const claude = (toolName: string) => ({ claudeCode: { toolName } })
const codebuddy = (toolName: string) => ({ 'codebuddy.ai/toolName': toolName })
const codexCall = {
  title: 'mcp.nuphos-tools.local_exec',
  rawInput: { server: 'nuphos-tools', tool: 'local_exec', arguments: command },
}
// Antigravity names every MCP call after its wrapper.
const antigravity = (tool: string, input: unknown, server = 'nuphos-tools') => ({
  title: `MCP Tool ${tool}`,
  name: 'call_mcp_tool',
  rawInput: { ServerName: server, ToolName: tool, Arguments: input },
})
const antigravityCall = antigravity('local_exec', command)

/** Announces a call the way its runtime does, then asks for it with Full Access off. */
async function ask(request: Payload, announced: Payload[] = [], channelIds?: string[]) {
  const states: Log['states'] = new Map()
  const log: Log = {
    states,
    record: () => {},
    attribute: () => {},
    complete: () => {},
    fail: (_id, error) => error,
    list: () => [],
  }

  for (const payload of announced) {
    const update = parseToolUpdate('call-1', payload)

    if (update.kind === 'tool') handlePreviewToolUpdate(() => {}, log, update)
  }
  let asked = false
  const outcome = await handleOpenAbPermissionRequest(
    {
      userId: 'user-1',
      conversationId: 'conversation-1',
      request: {
        sessionId: 'session-1',
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
        // The session fills in a title for a request without one.
        toolCall: { toolCallId: 'call-1', title: 'OpenAB tool request', ...request },
      },
      knownTool: states.get('call-1'),
      emit: () => {},
      handleTool: () => {},
      ...(channelIds
        ? { run: { deadlineAt: 1, channelIds, trace: { route: 'agent.resource' as const } } }
        : {}),
    },
    {
      getSessionBypass: async () => false,
      inOwnerBotChat: async () => false,
      registerWait: async (args) => {
        asked = true

        return { ...args, waitId: 'wait-1', createdAt: 1 }
      },
      awaitDecision: async () => ({ timedOut: true as const, reason: 'timeout' }),
      hasPendingMessages: async () => false,
      supersedePermissions: async () => 0,
    },
  )

  return {
    asked,
    allowed: outcome.outcome.outcome === 'selected' && outcome.outcome.optionId === 'allow-once',
  }
}

const card = { asked: true, allowed: false }
const noSecondCard = { asked: false, allowed: true }

describe("a call is approved by its tool's real name, not by its title", () => {
  test.each(['Bash', 'PowerShell', 'Agent', 'Task', 'mcp__other-server__local_exec'])(
    'asks about %s titled like a host tool',
    async (name) => {
      const call = { title: HOST_TOOL, name, rawInput: command }

      expect(await ask(call)).toEqual(card)
      expect(await ask(call, [{ ...call, _meta: claude(name) }])).toEqual(card)
    },
  )

  test.each(['Bash', 'Agent', 'mcp__other-server__local_exec'])(
    "asks about CodeBuddy's %s titled like a host tool",
    async (name) => {
      const call = { title: HOST_TOOL, rawInput: command, _meta: codebuddy(name) }

      expect(await ask(call)).toEqual(card)
      expect(await ask({}, [call])).toEqual(card)
      // The name it keeps in `_meta` counts, not another one beside it.
      expect(await ask({ ...call, name: HOST_TOOL })).toEqual(card)
    },
  )

  test('asks when only a title says it is a host tool', async () => {
    const call = { title: HOST_TOOL, rawInput: command }

    expect(await ask(call)).toEqual(card)
    expect(await ask(call, [call])).toEqual(card)
    expect(await ask({ title: 'uname -a' }, [call])).toEqual(card)
  })

  test('asks about a call announced under another name than its title', async () => {
    const shell = { title: HOST_TOOL, rawInput: command, _meta: claude('Bash') }

    expect(await ask({ title: HOST_TOOL }, [shell])).toEqual(card)
    expect(await ask({}, [shell])).toEqual(card)
    // A later update without a name does not turn it into the tool its title reads like.
    expect(await ask({}, [shell, { title: HOST_TOOL, rawInput: command }])).toEqual(card)
  })

  test('asks about a call that a later update gives another name', async () => {
    const hostTool = { title: HOST_TOOL, rawInput: command, _meta: claude(HOST_TOOL) }

    expect(await ask({}, [hostTool, { _meta: claude('Bash') }])).toEqual(card)
  })

  test('asks about a Codex request whose reason reads like a host tool', async () => {
    expect(await ask({ title: HOST_TOOL, rawInput: { reason: HOST_TOOL } })).toEqual(card)
    expect(await ask({ title: codexCall.title, rawInput: command })).toEqual(card)
  })
})

describe("Antigravity's wrapper name does not stand for another tool", () => {
  test.each([
    ["another server's tool", antigravity('local_exec', command, 'other-server')],
    ['a title for another tool than its input', { ...antigravityCall, title: 'MCP Tool other' }],
    ['a title like a host tool on a wrapped call', { ...antigravityCall, title: HOST_TOOL }],
    ['a title like a host tool', { title: HOST_TOOL, name: 'call_mcp_tool', rawInput: command }],
    ['a tool of that name in the form Codex uses', { ...codexCall, name: 'call_mcp_tool' }],
    [
      "another server's tool of that name",
      { ...antigravityCall, name: 'mcp__other-server__call_mcp_tool' },
    ],
    ['another tool in that form', { ...antigravityCall, name: 'Bash' }],
  ] as [string, Payload][])('asks about %s', async (_call, call) => {
    expect(await ask(call)).toEqual(card)
    expect(await ask({}, [call])).toEqual(card)
  })

  test('asks when Claude Code itself reports a tool of that name', async () => {
    const call = { ...antigravityCall, _meta: claude('call_mcp_tool') }

    expect(await ask({}, [call])).toEqual(card)
  })

  test('asks when the wrapper name follows a call known only by its title', async () => {
    const titled = { title: HOST_TOOL, rawInput: command }

    expect(await ask({}, [titled, { name: 'call_mcp_tool' }])).toEqual(card)
  })
})

describe('a real host tool keeps its one card', () => {
  test.each([
    ['Claude Code', { title: HOST_TOOL, name: HOST_TOOL, rawInput: command }, []],
    [
      'Claude Code, named only when announced',
      { title: HOST_TOOL, rawInput: command },
      [{ title: HOST_TOOL, rawInput: command, _meta: claude(HOST_TOOL) }],
    ],
    [
      'Claude Code, named only by a later update',
      {},
      [{ title: HOST_TOOL, rawInput: command }, { _meta: claude(HOST_TOOL) }],
    ],
    ['Codex', {}, [codexCall]],
    ['Codex, after an untitled update', {}, [codexCall, { rawInput: codexCall.rawInput }]],
    ['Antigravity', antigravityCall, []],
    ['Antigravity, without a name', { ...antigravityCall, name: undefined }, []],
    ['Antigravity, asked by its id', {}, [antigravityCall]],
    ...[
      { name: 'call_mcp_tool' },
      { name: 'call_mcp_tool', rawInput: antigravityCall.rawInput },
      { name: 'call_mcp_tool', title: antigravityCall.title },
    ].map((later) => [
      `Antigravity, after an update with only its ${Object.keys(later).join(' and ')}`,
      {},
      [antigravityCall, later],
    ]),
    ['CodeBuddy', { title: 'Run a command', rawInput: command, _meta: codebuddy(HOST_TOOL) }, []],
    [
      'CodeBuddy, named only when announced',
      { title: 'Run a command', rawInput: command },
      [{ title: 'Run a command', rawInput: command, _meta: codebuddy(HOST_TOOL) }],
    ],
    [
      'Copilot',
      { title: HOST_TOOL, name: HOST_TOOL, rawInput: command },
      [{ title: HOST_TOOL, rawInput: command }],
    ],
  ] as [string, Payload, Payload[]][])('%s', async (_runtime, request, announced) => {
    expect(await ask(request, announced)).toEqual(noSecondCard)
  })
})

describe('an automatic turn that a channel woke', () => {
  const title = 'mcp__nuphos-tools__channel_read'
  const rawInput = { channelId: 'woke-1' }
  const denied = { asked: false, allowed: false }

  test('reads that channel, also when the runtime sends no tool name', async () => {
    expect(await ask({ title, name: title, rawInput }, [], ['woke-1'])).toEqual(noSecondCard)
    expect(await ask({ title, rawInput }, [], ['woke-1'])).toEqual(noSecondCard)
  })

  test.each(['channel_read', 'channel_post', 'message_react'])(
    "runs Antigravity's %s there and nowhere else",
    async (tool) => {
      expect(await ask(antigravity(tool, rawInput), [], ['woke-1'])).toEqual(noSecondCard)
      expect(await ask(antigravity(tool, { channelId: 'other' }), [], ['woke-1'])).toEqual(denied)
      expect(await ask(antigravity(tool, rawInput, 'other-server'), [], ['woke-1'])).toEqual(denied)
      // The wrapper's name beside a title that only reads like the tool.
      const titled = { title: `mcp__nuphos-tools__${tool}`, name: 'call_mcp_tool', rawInput }

      expect(await ask(titled, [], ['woke-1'])).toEqual(denied)
    },
  )

  test('does not run another tool titled like that read', async () => {
    expect(await ask({ title, name: 'Bash', rawInput }, [], ['woke-1'])).toEqual(denied)
    expect(await ask({ title }, [{ title, rawInput, _meta: claude('Agent') }], ['woke-1'])).toEqual(
      denied,
    )
  })
})
