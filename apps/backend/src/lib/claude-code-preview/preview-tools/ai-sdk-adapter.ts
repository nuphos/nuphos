// Turns AI SDK tools (the classic agent's `tool({ inputSchema, execute })`
// objects) into an MCP tool module. The runtime owns their visible card: its
// ACP id survives approval, execution and history, without a second handler card.
import { randomUUID } from 'node:crypto'

import { zodToJsonSchema } from 'zod-to-json-schema'

import { toolError, toolResult } from '@/lib/mcp/protocol'

import { TOOL_PRESENTATION, TOOL_PRESENTATION_FRAME } from '../preview-tool-presentation'
import { publishPreviewFrame } from '../run-frame-bridge'

import type {
  PreviewToolContext,
  PreviewToolModule,
  PublishPreviewFrame,
} from '../preview-tool-context'
import type { ToolHandler } from '@/lib/mcp/protocol'

export type AiSdkToolLike = {
  description?: string
  inputSchema?: unknown
  execute?: (input: unknown, options: unknown) => unknown
}

type JsonSchemaObject = {
  type?: string
  properties?: Record<string, unknown>
  [key: string]: unknown
}

type ZodLikeSchema = {
  _def: unknown
  parseAsync: (value: unknown) => Promise<unknown>
}

function isZodSchema(value: unknown): value is ZodLikeSchema {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_def' in value &&
    'parseAsync' in value &&
    typeof value.parseAsync === 'function'
  )
}

/** JSON Schema for an AI SDK tool input: zod → draft-07 (no $schema/$ref noise). */
export function toolInputJsonSchema(inputSchema: unknown): JsonSchemaObject {
  if (isZodSchema(inputSchema)) {
    const { $schema: _drop, ...schema } = zodToJsonSchema(inputSchema as never, {
      $refStrategy: 'none',
    }) as JsonSchemaObject & { $schema?: string }

    return schema
  }
  // AI SDK `jsonSchema(...)` wrappers expose the raw schema on `.jsonSchema`.
  if (inputSchema && typeof inputSchema === 'object' && 'jsonSchema' in inputSchema) {
    return (inputSchema as { jsonSchema: JsonSchemaObject }).jsonSchema
  }

  return { type: 'object', properties: {} }
}

function definitionOf(name: string, tool: AiSdkToolLike) {
  return {
    name,
    description: tool.description ?? name,
    inputSchema: toolInputJsonSchema(tool.inputSchema),
    // Claude Code defers MCP tools behind ToolSearch; an agent that never looks the
    // list up never registers the request it is about to wait on.
    ...(name === 'todos' ? { _meta: { 'anthropic/alwaysLoad': true } } : {}),
  }
}

export function toolModuleFromAiSdkTools(
  tools: Record<string, unknown>,
  options: { publish?: PublishPreviewFrame } = {},
): PreviewToolModule {
  const publish = options.publish ?? publishPreviewFrame
  const entries = Object.entries(tools).filter(
    (entry): entry is [string, AiSdkToolLike] =>
      Boolean(entry[1]) &&
      typeof entry[1] === 'object' &&
      typeof (entry[1] as AiSdkToolLike).execute === 'function',
  )

  return {
    definitions: entries.map(([name, tool]) => definitionOf(name, tool)),
    handlers: (ctx: PreviewToolContext) => {
      const handlers: Record<string, ToolHandler> = {}

      for (const [name, tool] of entries) handlers[name] = adaptExecute(name, tool, ctx, publish)

      return handlers
    },
  }
}

function adaptExecute(
  name: string,
  tool: AiSdkToolLike,
  ctx: PreviewToolContext,
  publish: PublishPreviewFrame,
): ToolHandler {
  return (args) =>
    presentedByRuntime(publish, ctx, name, async (toolCallId) => {
      // Unlike the AI SDK loop, the MCP protocol dispatcher does not parse
      // arguments against the advertised schema. Do that here so required
      // fields, refinements, and defaults have identical semantics in the
      // Claude Code runtime instead of falling through to an execute branch.
      const input = isZodSchema(tool.inputSchema) ? await tool.inputSchema.parseAsync(args) : args

      return tool.execute!(input, {
        toolCallId,
        messages: [],
        abortSignal: new AbortController().signal,
      })
    })
}

/**
 * Runs a Nuphos tool whose card is the runtime's own ACP call, the one the
 * transcript stores, so a live turn and a reload show the same single card.
 */
export async function presentedByRuntime(
  publish: PublishPreviewFrame,
  ctx: PreviewToolContext,
  name: string,
  run: (toolCallId: string) => unknown,
) {
  const toolCallId = `nuphos-${randomUUID()}`
  const _meta = { [TOOL_PRESENTATION]: 'runtime' }
  const tellOwner = () =>
    publish(ctx, { type: TOOL_PRESENTATION_FRAME, owner: 'runtime', toolName: name }).catch(() => {
      // Frames are best-effort UI; the tool result itself still reaches the agent.
    })

  // The work starts only once this is out, so the call's result never arrives first.
  await tellOwner()
  try {
    return { ...toolResult((await run(toolCallId)) ?? null), _meta }
  } catch (err) {
    return { ...toolError(err instanceof Error ? err.message : String(err)), _meta }
  } finally {
    // Again for a replica that took the turn over while the work ran.
    await tellOwner()
  }
}
