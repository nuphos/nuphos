import { getConversationBySessionId } from '@/lib/agent/db'
import { isLiveBotOf } from '@/lib/agent/db/read-state'
import { getTeamMembership, signNuphosToken } from '@/lib/identity'
import { toolError } from '@/lib/mcp/protocol'

import type { ToolHandler } from '@/lib/mcp/protocol'
import type { McpCallContext } from '@/routes/mcp/types'

// A token bound to one Bot drives that Bot's Tasks over MCP and nothing else:
// an allow-list of tools, each held to sessions under the Bot. A new tool is
// out of its reach until it is listed here.
const BOT_TOOLS = new Set([
  'nuphos_ask',
  'nuphos_check',
  'nuphos_events',
  'nuphos_stop',
  'nuphos_list_queue',
  'nuphos_remove_queued',
  'nuphos_list_sessions',
  'nuphos_list_runtimes',
  'nuphos_list_teams',
  'nuphos_capabilities',
])

// Token TTL for the minted per-call Nuphos identity. Mirrors executeTrigger's
// 8h window — long enough to outlive a slow run, short enough to stay bounded.
const NUPHOS_TOKEN_TTL_SECONDS = 60 * 60 * 8

/** What a run started over MCP calls Nuphos with. A Bot-bound token reaches channels only, so its Task gets a run token, as a Bot's Tasks do in the app. */
export const runToken = (ctx: McpCallContext) =>
  (ctx.cliToken?.principal.botSessionId ? undefined : ctx.cliToken?.token) ??
  signNuphosToken(ctx.userId, NUPHOS_TOKEN_TTL_SECONDS)

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** The token's Bot is still a live Bot of its owner, who is still on the team. */
export async function botIsLive(botSessionId: string, userId: string, teamId?: string) {
  const bot = await getConversationBySessionId(botSessionId)

  return isLiveBotOf(bot, userId, teamId) && Boolean(await getTeamMembership(userId, bot.teamId))
}

/** A session this Bot's token may reach: one of the Bot's own Tasks. A new session id is not yet anyone's. */
export async function inBotScope(botSessionId: string, sessionId: string) {
  const session = await getConversationBySessionId(sessionId)

  return !session || session.parentSessionId === botSessionId
}

/** Only an answer to a question: a credential ask and a tool approval widen the Bot and stay with a person. */
async function mayAnswer(sessionId: string, requestId: string) {
  const request = (await getConversationBySessionId(sessionId))?.inputRequests?.find(
    (candidate) => candidate.id === requestId,
  )

  return Boolean(request && request.category !== 'credential')
}

export function botTools(tools: Record<string, ToolHandler>, botSessionId: string) {
  return Object.fromEntries(
    Object.entries(tools)
      .filter(([name]) => BOT_TOOLS.has(name))
      .map(([name, tool]): [string, ToolHandler] => [
        name,
        async (args) => {
          const sessionId = text(args.session_id)

          if (sessionId && !(await inBotScope(botSessionId, sessionId)))
            return toolError(`Session not found: ${sessionId}`)
          if (name === 'nuphos_list_sessions')
            return tool({ ...args, parent_session_id: botSessionId })
          if (name !== 'nuphos_ask') return tool(args)

          const requestId = text(args.request_id)
          const isNew = !sessionId || !(await getConversationBySessionId(sessionId))

          if (args.full_access !== undefined || args.webhook_id !== undefined)
            return toolError('A Bot token starts Tasks in its Bot’s mode, with no webhook.')
          if (requestId && !(await mayAnswer(sessionId, requestId)))
            return toolError(
              'A Bot token answers questions only, not approvals or credential asks.',
            )

          return tool(isNew ? { ...args, parent_session_id: botSessionId } : args)
        },
      ]),
  )
}
