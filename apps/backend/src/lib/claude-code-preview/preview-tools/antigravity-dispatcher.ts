// Antigravity loads every MCP server's tool declarations into one session-wide budget of
// about 33.8 KB and silently drops whatever does not fit (#4148). The whole `nuphos-tools`
// surface is some 109 KB, so it used to be cut down to a hand-kept allowlist (#4517, #5021),
// which left most of Nuphos uncallable there. It gets this one tool instead: it names the
// others in its enum and runs them on request, for about a kilobyte of declaration (#5108).
import { mergeToolHandlers } from '../preview-tool-context'
import { toolError, toolResult } from '@/lib/mcp/protocol'

import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'

type Definition = { name: string; description?: string; inputSchema?: unknown }

export const DISPATCH_TOOL = 'nuphos_tool'

/** What the agent needs to know to reach the tools this one stands in for. */
export const DISPATCH_INSTRUCTIONS =
  `Every tool below is called through \`${DISPATCH_TOOL}\`: pass a name as \`tool\` to read ` +
  `that tool's description and input schema, then call \`${DISPATCH_TOOL}\` again with the ` +
  `same \`tool\` and its \`arguments\` to run it. The \`tool\` enum is the whole list, so no ` +
  `tool is missing here. `

/** One tool standing in for all of `modules`, for a runtime that cannot declare them all. */
export function dispatcherModule(modules: readonly PreviewToolModule[]): PreviewToolModule {
  const definitions = modules.flatMap((module) => [...module.definitions]) as Definition[]

  return {
    definitions: [
      {
        name: DISPATCH_TOOL,
        description:
          "Read a Nuphos tool's input schema, then run it. With `tool` alone it answers with " +
          "that tool's description and input schema; with `arguments` as well it runs the tool " +
          "and answers with that tool's own result. " +
          // The rule the agent most needs before it reads any description here (#6575).
          'A question, choice or offer of a next step for the user goes in a ' +
          '`request_user_decision` card, never only in your reply or a `channel_post`.',
        inputSchema: {
          type: 'object',
          properties: {
            tool: { type: 'string', enum: definitions.map((definition) => definition.name) },
            arguments: {
              type: 'object',
              description: "The tool's own arguments, once you have read its input schema.",
            },
          },
          required: ['tool'],
        },
      },
    ],
    handlers: (ctx: PreviewToolContext) => {
      const handlers = mergeToolHandlers(modules, ctx)

      return {
        [DISPATCH_TOOL]: async (args) => {
          const name = args.tool
          const definition =
            typeof name === 'string' ? definitions.find((entry) => entry.name === name) : undefined
          const handler = typeof name === 'string' ? handlers[name] : undefined

          if (!definition || !handler)
            return toolError(
              `There is no Nuphos tool named ${JSON.stringify(name)}. The \`tool\` enum lists them all.`,
            )
          if (args.arguments === undefined) return toolResult(definition)
          if (typeof args.arguments !== 'object' || args.arguments === null)
            return toolError(`\`arguments\` must be an object of ${definition.name}'s arguments.`)

          return handler(args.arguments as Record<string, unknown>)
        },
      }
    },
  }
}
