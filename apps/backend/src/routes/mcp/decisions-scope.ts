import { toolError, toolResult } from '@/lib/mcp/protocol'

import type { ToolHandler } from '@/lib/mcp/protocol'

const DECISIONS_TOOLS = new Set([
  'nuphos_ask',
  'nuphos_check',
  'nuphos_list_sessions',
  'nuphos_list_teams',
])

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** A decisions-scoped token lists waiting questions and answers one by request_id. */
export function decisionsTools(tools: Record<string, ToolHandler>): Record<string, ToolHandler> {
  return Object.fromEntries(
    Object.entries(tools)
      .filter(([name]) => DECISIONS_TOOLS.has(name))
      .map(([name, tool]): [string, ToolHandler] => [
        name,
        async (args) => {
          if (name === 'nuphos_ask') {
            if (!text(args.request_id))
              return toolError(
                '`request_id` is required with a decisions-scoped token: this connection can only answer an open question.',
              )

            return tool(args)
          }
          if (name === 'nuphos_list_sessions') return tool({ ...args, waiting_for_input: true })
          if (name === 'nuphos_check') {
            const result = await tool({ session_id: args.session_id })
            const data = result.structuredContent as Record<string, unknown> | undefined

            if (result.isError || !data) return result
            const all = Array.isArray(data.requests)
              ? (data.requests as { category?: unknown }[])
              : []
            const requests = all.filter((request) => request.category !== 'tool_authorization')
            // Defence in depth: a check that only waited on approvals is still running.
            const status =
              data.status === 'waiting_for_input' && all.length > 0 && requests.length === 0
                ? 'running'
                : data.status

            return toolResult({
              session_id: data.session_id,
              status,
              ...(requests.length ? { requests } : {}),
            })
          }

          return tool(args)
        },
      ]),
  )
}
