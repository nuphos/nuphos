import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import {
  closeCallsCutOffBySteer,
  handlePreviewToolUpdate,
  oneLineTitle,
  openToolCalls,
} from './chat-preview-tool-update'
import { createPreviewToolLog as createRealToolLog } from './chat-preview-tool-log'
import { handleOpenAbPermissionRequest } from '@/lib/claude-code-preview/openab-permission-bridge'
import { parseToolUpdate } from '@/lib/claude-code-preview/preview-agent-update'
import { INTERRUPTED_TOOL_ERROR } from '@/lib/claude-code-preview/preview-transcript'

import type { createPreviewToolLog } from './chat-preview-run'

type ToolLog = ReturnType<typeof createPreviewToolLog>

// chat-preview-run sits in the routes/agent import cycle; a hand-rolled log
// keeps this unit test out of it.
function toolLog(): ToolLog {
  const states: ToolLog['states'] = new Map()

  return {
    states,
    record: () => {},
    attribute: () => {},
    complete: () => {},
    fail: (_id, error) => error,
    list: () => [],
  }
}

async function importCopilot() {
  const runtime = new URL('../../../../runtime/image/', import.meta.url)
  const { copilotMcpNames } = await import(new URL('copilot-session.mjs', runtime).href)
  const { assignMcpServerAliases, NUPHOS_SERVER } = await import(
    new URL('mcp-aliases.mjs', runtime).href
  )
  // The way the shim opens a Copilot session.
  const aliasMcpServers = (servers: { name: string }[]) =>
    assignMcpServerAliases(servers, NUPHOS_SERVER, true)

  return { copilotMcpNames, aliasMcpServers }
}

describe('handlePreviewToolUpdate', () => {
  test('a Codex nuphos-tools call is recorded as the classic tool with its own input', () => {
    const frames: Record<string, unknown>[] = []
    const recorded = new Map<string, unknown>()
    const log = toolLog()

    log.record = (toolCallId, name, input) => {
      recorded.set(toolCallId, { name, input })
    }
    const args = {
      category: 'integration',
      providers: ['cloudflare'],
      question: 'Can you connect the Cloudflare account?',
      label: 'Enabling Cloudflare access',
    }

    const rawInput = { server: 'nuphos-tools', tool: 'request_user_decision', arguments: args }
    // codex-acp starts an MCP call as `mcp.<server>.<tool>` with its arguments
    // wrapped, then completes it with the wrapped input again but no title.
    const updates = [
      { title: 'mcp.nuphos-tools.request_user_decision', status: 'in_progress', rawInput },
      { status: 'completed', rawInput, rawOutput: { result: { content: [] }, error: null } },
    ]

    for (const payload of updates) {
      const update = parseToolUpdate('call_1', payload)

      if (update.kind === 'tool') handlePreviewToolUpdate((f) => frames.push(f), log, update)
    }
    expect([...recorded]).toEqual([['call_1', { name: 'request_user_decision', input: args }]])
    expect(frames).toEqual([])
  })
  test('retains disk-full details when the adapter only sends rawOutput', () => {
    const frames: Record<string, unknown>[] = []
    const failures: string[] = []
    const log = toolLog()

    log.fail = (_id, error) => {
      failures.push(error)

      return error
    }

    handlePreviewToolUpdate((frame) => frames.push(frame), log, {
      kind: 'tool',
      toolCallId: 'write-1',
      title: 'Write file',
      status: 'failed',
      rawOutput: 'ENOSPC: no space left on device',
    })
    expect(failures).toEqual(['ENOSPC: no space left on device'])
    expect(frames.at(-1)).toEqual({
      type: 'tool-output-error',
      toolCallId: 'write-1',
      errorText: failures[0],
    })
  })
  test('a revealed permission request surfaces a hidden nuphos-tools card', () => {
    const frames: Record<string, unknown>[] = []
    const log = toolLog()
    const emit = (frame: Record<string, unknown>) => frames.push(frame)

    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'toolu_1',
      title: 'memory_get',
      mcpToolId: 'mcp__nuphos-tools__memory_get',
      status: 'pending',
      rawInput: { memoryId: 'abc' },
    })
    expect(frames).toEqual([])

    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'toolu_1',
      title: 'memory_get',
      status: 'pending',
      revealed: true,
    })
    expect(frames).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: 'toolu_1',
        toolName: 'memory_get',
        input: { memoryId: 'abc' },
      },
    ])

    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'toolu_1',
      title: 'memory_get',
      status: 'completed',
      rawOutput: { ok: true },
    })
    expect(frames.at(-1)).toEqual({
      type: 'tool-output-available',
      toolCallId: 'toolu_1',
      output: { ok: true },
    })
  })
  test('a Copilot call to a Nuphos tool has one card beside a server named nuphos', async () => {
    const { copilotMcpNames, aliasMcpServers } = await importCopilot()
    const session = { id: 's', aliases: new Map<string, string>() }
    const frames: Record<string, unknown>[] = []
    const failures: string[] = []
    const log = toolLog()

    log.fail = (_id, error) => {
      failures.push(error)

      return error
    }
    const send = (method: string, params: Record<string, unknown>) => {
      for (const message of [copilotMcpNames({ method, params }, undefined, session)].flat()) {
        const update = parseToolUpdate('c1', message.params.update ?? message.params.toolCall)

        if (update.kind === 'tool') handlePreviewToolUpdate((f) => frames.push(f), log, update)
      }
    }

    const {
      renamed: [, tools],
      aliases,
    } = aliasMcpServers([{ name: 'nuphos' }, { name: 'nuphos-tools' }])

    session.aliases = aliases

    send('session/update', {
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: `${tools.name}-render_chart`,
        status: 'pending',
      },
    })
    send('session/request_permission', { toolCall: { toolCallId: 'c1', title: 'render_chart' } })
    // The Nuphos tool shows its own card, so the call's own row stays hidden.
    expect(frames).toEqual([])
    expect(log.states.get('c1')?.toolName).toBe('render_chart')

    send('session/update', {
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'completed',
        rawOutput: {
          _meta: { 'ai.nuphos/toolPresentation': 'runtime' },
          isError: true,
          content: [{ type: 'text', text: 'no data' }],
        },
      },
    })
    expect(failures).toEqual(['no data'])
  })
  test('a Copilot call shown before it asks ends with the name and result of the asked one', async () => {
    const { copilotMcpNames, aliasMcpServers } = await importCopilot()
    const session = { id: 's', aliases: new Map<string, string>() }
    const log = createRealToolLog()
    const handleTool = (update: Parameters<typeof handlePreviewToolUpdate>[2]) => {
      handlePreviewToolUpdate(() => undefined, log, update)
    }
    const send = async (method: string, params: Record<string, unknown>) => {
      for (const { params: sent } of copilotMcpNames({ method, params }, undefined, session)) {
        if (sent.update) {
          const update = parseToolUpdate('late_1', sent.update)

          if (update.kind === 'tool') handleTool(update)
        } else {
          await handleOpenAbPermissionRequest(
            {
              userId: 'user-1',
              conversationId: 'conversation-1',
              request: { ...sent, options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }] },
              emit: () => undefined,
              handleTool,
            },
            {
              turnFullAccess: async () => true,
              registerWait: () => Promise.reject(new Error('unused')),
              awaitDecision: () => Promise.reject(new Error('unused')),
            },
          )
        }
      }
    }
    const update = (fields: Record<string, unknown>) =>
      send('session/update', { update: { toolCallId: 'late_1', ...fields } })

    // `read` of `files-team`, or `team-read` of `files`: shown by Copilot's title until it asks.
    session.aliases = aliasMcpServers([{ name: 'files' }, { name: 'files-team' }]).aliases
    await update({ sessionUpdate: 'tool_call', title: 'files-team-read', status: 'pending' })
    await update({ sessionUpdate: 'tool_call_update', status: 'in_progress' })
    expect(log.list().map((step) => step.toolName)).toEqual(['files-team-read'])

    await send('session/request_permission', {
      sessionId: 's',
      toolCall: { toolCallId: 'late_1', title: 'read' },
    })
    await update({
      sessionUpdate: 'tool_call_update',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'no such file' } }],
    })
    expect(log.list()).toMatchObject([
      { toolCallId: 'late_1', toolName: 'mcp__files-team__read', errorText: 'no such file' },
    ])
  })
  test('a sub-agent step keeps its spawning call id on the step and live frame', () => {
    const frames: Record<string, unknown>[] = []
    const emit = (frame: Record<string, unknown>) => frames.push(frame)
    const log = createRealToolLog()

    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'task-1',
      title: 'find the flag',
      status: 'pending',
      subagent: true,
    })
    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'child-1',
      title: 'Read',
      status: 'in_progress',
      rawInput: { path: 'flag.ts' },
      parentToolUseId: 'task-1',
    })

    expect(frames).toEqual([
      {
        type: 'tool-input-available',
        toolCallId: 'task-1',
        toolName: 'find the flag',
        input: {},
        subagent: true,
      },
      {
        type: 'tool-input-available',
        toolCallId: 'child-1',
        toolName: 'Read',
        input: { path: 'flag.ts' },
        parentToolUseId: 'task-1',
      },
    ])
    expect(
      log.list().map((step) => [step.toolCallId, step.parentToolUseId, step.subagent]),
    ).toEqual([
      ['task-1', undefined, true],
      ['child-1', 'task-1', undefined],
    ])
  })
  test('attribution stamped on a later update still lands on the recorded step', () => {
    const frames: Record<string, unknown>[] = []
    const emit = (frame: Record<string, unknown>) => frames.push(frame)
    const log = createRealToolLog()

    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'child-1',
      title: 'Read',
      status: 'in_progress',
      rawInput: { path: 'flag.ts' },
    })
    handlePreviewToolUpdate(emit, log, {
      kind: 'tool',
      toolCallId: 'child-1',
      title: 'Read',
      status: 'in_progress',
      parentToolUseId: 'task-1',
    })

    expect(log.list()).toEqual([
      expect.objectContaining({ toolCallId: 'child-1', parentToolUseId: 'task-1' }),
    ])
  })
})

describe('closeCallsCutOffBySteer', () => {
  function steppedLog(steps: { id: string; input?: unknown; output?: unknown }[]): ToolLog {
    const log = toolLog()
    const failed = new Map<string, string>()

    for (const step of steps) {
      log.states.set(step.id, {
        name: 'Terminal',
        toolName: 'Terminal',
        input: step.input,
        hidden: false,
      })
    }
    log.fail = (id, error) => {
      failed.set(id, error)

      return error
    }
    log.list = () =>
      steps.map((step) => ({
        toolCallId: step.id,
        toolName: 'Terminal',
        input: step.input,
        ...(step.output === undefined ? {} : { output: step.output }),
        ...(failed.has(step.id) ? { errorText: failed.get(step.id) } : {}),
      }))

    return log
  }

  test('closes a call the steer cut off before its input arrived', () => {
    const frames: Record<string, unknown>[] = []
    const log = steppedLog([{ id: 'cut' }])

    closeCallsCutOffBySteer((frame) => frames.push(frame), log, openToolCalls(log))
    expect(frames).toEqual([
      { type: 'tool-output-error', toolCallId: 'cut', errorText: INTERRUPTED_TOOL_ERROR },
    ])
    expect(openToolCalls(log)).toEqual([])
  })
  test('leaves calls that have input or already finished', () => {
    const frames: Record<string, unknown>[] = []
    const log = steppedLog([
      { id: 'background', input: { command: 'sleep 600' } },
      { id: 'no-args', input: {} },
      { id: 'done', output: 'ok' },
    ])

    closeCallsCutOffBySteer((frame) => frames.push(frame), log, ['background', 'no-args', 'done'])
    expect(frames).toEqual([])
    expect(openToolCalls(log)).toEqual(['background', 'no-args'])
  })
  test('ignores calls opened after the steer', () => {
    const frames: Record<string, unknown>[] = []
    const log = steppedLog([{ id: 'new' }])

    closeCallsCutOffBySteer((frame) => frames.push(frame), log, [])
    expect(frames).toEqual([])
  })
})

describe('oneLineTitle', () => {
  test('a multi-line command title keeps its first line; the input holds the rest', () => {
    expect(oneLineTitle("python3 - <<'EOF'\nprint(1)\nEOF")).toBe("python3 - <<'EOF'")
  })

  test('a long line is cut with an ellipsis', () => {
    const title = oneLineTitle(`echo ${'x'.repeat(500)}`)

    expect(title).toHaveLength(120)
    expect(title.endsWith('…')).toBe(true)
  })

  test('a blank title is empty, so the call keeps its known name', () => {
    expect(oneLineTitle('  \n  ')).toBe('')
  })

  test('a short title is unchanged', () => {
    expect(oneLineTitle('Run kubectl get pods')).toBe('Run kubectl get pods')
  })
})

describe('a tool error event whose errorText is not a string (#4920)', () => {
  let warn: ReturnType<typeof spyOn>

  beforeEach(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {})
  })
  const logged = () => warn.mock.calls.map((call: unknown[]) => String(call[0]))

  afterEach(() => warn.mockRestore())

  test('logs the tool, the type and the runtime path, never the value', () => {
    const frames: Record<string, unknown>[] = []

    handlePreviewToolUpdate((frame) => frames.push(frame), toolLog(), {
      kind: 'tool',
      toolCallId: 'call_obj',
      title: 'Bash',
      status: 'failed',
      contentText: { secret: 'do-not-log' } as never,
    })

    expect(frames.at(-1)).toMatchObject({ type: 'tool-output-error', toolCallId: 'call_obj' })
    expect(logged()).toHaveLength(1)
    const record = JSON.parse(logged()[0] ?? '{}') as Record<string, unknown>

    expect(record).toMatchObject({
      event: 'agent.tool_error.non_string_error_text',
      source: 'runtime',
      tool_name: 'Bash',
      error_text_type: 'object',
    })
    expect(logged()[0]).not.toContain('do-not-log')
  })

  test('a string errorText writes nothing extra', () => {
    handlePreviewToolUpdate(() => {}, toolLog(), {
      kind: 'tool',
      toolCallId: 'call_str',
      title: 'Bash',
      status: 'failed',
      contentText: 'exit 1',
    })

    expect(logged()).toEqual([])
  })
})
