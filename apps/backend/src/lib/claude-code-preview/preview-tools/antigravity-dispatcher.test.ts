import { describe, expect, test } from 'bun:test'

import { createTeamMemoryTools } from '@/lib/agent/memory-native/tools'
import { createTodoTools } from '@/lib/agent/todos'
import { createSessionTools } from '@/lib/agent/tools-sessions'
import { createLocalExecTool } from '@/lib/agent/tools-skilled/local-tools'
import { toolResult } from '@/lib/mcp/protocol'

import { CREDENTIALS_MCP_SURFACE } from '../credentials-mcp'
import { nuphosToolsSurface } from '../nuphos-tools-mcp'

import { toolModuleFromAiSdkTools } from './ai-sdk-adapter'
import { DISPATCH_TOOL } from './antigravity-dispatcher'
import { channelToolModule } from './channels'
import { decisionToolModule } from './decisions'
import { kubeconfigToolModule } from './kubeconfig'
import { threadToolModule } from './threads'

import { toolModulesForRuntime } from './index'

import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'

type Definition = { name: string; description?: string; inputSchema?: unknown }

// Antigravity's measured budget is about 33.8 KB for every MCP server's tools and,
// probably, their instructions (#4148). Counting plain bytes overstates its cost, so
// 32 KiB leaves room for per-turn text such as the device list.
const ANTIGRAVITY_BUDGET = 32 * 1024

const turn = { userId: 'u', teamId: 't', sessionId: 's', origin: 'user' as const }
const ctx = { ...turn, locale: 'en' } as PreviewToolContext

// Stands in for a tool with side effects, so a call can be observed without one.
const probe: PreviewToolModule = {
  definitions: [
    {
      name: 'probe',
      description: 'Answers with the word it was given.',
      inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
    },
  ],
  handlers: () => ({ probe: async (args) => toolResult({ echoed: args.word }) }),
}

// The real factories behind a spread of the tools, none of which Antigravity could declare.
function modules() {
  return [
    toolModuleFromAiSdkTools(
      createTeamMemoryTools({ userId: 'u', teamId: 't', conversationId: 's' }),
    ),
    toolModuleFromAiSdkTools(createSessionTools('u', 's', 't')),
    toolModuleFromAiSdkTools(createTodoTools('u', 's', 't')),
    toolModuleFromAiSdkTools({
      local_exec: createLocalExecTool(
        [{ deviceId: 'mac', label: 'MacBook', ownerUserId: 'u' }],
        turn,
      ),
    }),
    threadToolModule(),
    channelToolModule(),
    decisionToolModule(),
    kubeconfigToolModule(),
    probe,
  ]
}

const names = (definitions: readonly unknown[]) =>
  definitions.map((definition) => (definition as Definition).name)

const bytes = (definitions: readonly unknown[]) =>
  definitions.reduce<number>((sum, definition) => {
    const { name, description, inputSchema } = definition as Definition

    return sum + Buffer.byteLength(JSON.stringify({ name, description, inputSchema }))
  }, 0)

const antigravity = () => toolModulesForRuntime(modules(), 'antigravity')

describe('Antigravity tools', () => {
  test('are reached through one dispatcher, and only on Antigravity', () => {
    const all = names(nuphosToolsSurface(modules()).toolDefinitions)
    const declared = nuphosToolsSurface(antigravity(), 'antigravity').toolDefinitions

    expect(names(declared)).toEqual([DISPATCH_TOOL])
    // Nothing is left out any more: the enum is the whole list, read_conversation,
    // render_artifact, get_kubeconfig and the rest of #5108 included.
    expect(
      ((declared[0] as Definition).inputSchema as { properties: { tool: { enum: string[] } } })
        .properties.tool.enum,
    ).toEqual(all)
    expect(names(nuphosToolsSurface(toolModulesForRuntime(modules(), 'codex')).toolDefinitions)) //
      .toEqual(all)
    expect(names(nuphosToolsSurface(toolModulesForRuntime(modules())).toolDefinitions)).toEqual(all)
  })

  test('answer with a schema first, then run', async () => {
    const dispatch = antigravity()[0]!.handlers(ctx)[DISPATCH_TOOL]!

    expect(await dispatch({ tool: 'probe' })).toMatchObject({
      structuredContent: probe.definitions[0] as object,
    })
    expect(await dispatch({ tool: 'probe', arguments: { word: 'pong' } })).toMatchObject({
      structuredContent: { echoed: 'pong' },
    })
    expect(await dispatch({ tool: 'no_such_tool' })).toMatchObject({ isError: true })
    expect(await dispatch({ tool: 'probe', arguments: 'pong' })).toMatchObject({ isError: true })
  })

  test('fit in its tool budget with both servers instructions', () => {
    const { instructions, toolDefinitions } = nuphosToolsSurface(antigravity(), 'antigravity')
    const total =
      bytes(toolDefinitions) +
      bytes(CREDENTIALS_MCP_SURFACE.toolDefinitions) +
      Buffer.byteLength(instructions) +
      Buffer.byteLength(CREDENTIALS_MCP_SURFACE.instructions)

    expect(total).toBeLessThanOrEqual(ANTIGRAVITY_BUDGET)
    // Every tool the conversation has, declared for about the cost of one of them.
    expect(bytes(toolDefinitions)).toBeLessThanOrEqual(4 * 1024)
  })
})
