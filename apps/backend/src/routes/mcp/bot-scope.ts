import { getConversationBySessionId } from '@/lib/agent/db'
import { isLiveBotOf } from '@/lib/agent/db/read-state'
import { getTeamMembership, signNuphosToken } from '@/lib/identity'
import { toolError } from '@/lib/mcp/protocol'

import type { AgentConversation } from '@/lib/agent/db'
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
  'nuphos_list_teams',
  'nuphos_capabilities',
])

// Token TTL for the minted per-call Nuphos identity. Mirrors executeTrigger's
// 8h window — long enough to outlive a slow run, short enough to stay bounded.
const NUPHOS_TOKEN_TTL_SECONDS = 60 * 60 * 8

/** What a run started over MCP calls Nuphos with. Only an unbound agent token passes through to keep its team limit; personal and Bot-bound tokens get a scoped runtime JWT. */
export const runToken = (ctx: McpCallContext) =>
  (ctx.cliToken?.principal.kind === 'agent' && !ctx.cliToken.principal.botSessionId
    ? ctx.cliToken.token
    : undefined) ?? signNuphosToken(ctx.userId, NUPHOS_TOKEN_TTL_SECONDS)

// What a Task runs on and how it is triggered comes from its Bot.
const BOT_FIXED = ['full_access', 'webhook_id', 'runtime_id', 'model', 'effort']

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** The token's Bot is still a live Bot of its owner, who is still on the team. */
export async function botIsLive(botSessionId: string, userId: string, teamId?: string) {
  const bot = await getConversationBySessionId(botSessionId)

  return isLiveBotOf(bot, userId, teamId) && Boolean(await getTeamMembership(userId, bot.teamId))
}

/** A session this Bot's token may reach: one of the Bot's own Tasks. A new session id is not yet anyone's. */
export const inBotScope = (botSessionId: string, session?: { parentSessionId?: string } | null) =>
  !session || session.parentSessionId === botSessionId

/** An agent acting for its person: a run, or an agent token not bound to a Bot (see `botTools`). */
export const actsForPerson = (ctx: McpCallContext) =>
  Boolean(ctx.agentRun) ||
  (ctx.cliToken?.principal.kind === 'agent' && !ctx.cliToken.principal.botSessionId)

/**
 * As over REST, such an agent answers none of its person's questions or tool
 * approvals and leaves Full Access and a session's credentials to them, also on
 * a session it starts; the rest it does as they would.
 */
export function agentTools(tools: Record<string, ToolHandler>): Record<string, ToolHandler> {
  const { nuphos_ask: ask, nuphos_update_session: update } = tools as Record<
    'nuphos_ask' | 'nuphos_update_session',
    ToolHandler
  >

  return {
    ...tools,
    nuphos_ask: async (args) => {
      if (text(args.request_id))
        return toolError(
          'A task or agent token cannot answer its person’s questions or tool approvals.',
        )
      if (args.full_access === true)
        return toolError('Only its person changes Full Access, not a task or agent token.')

      return ask(args)
    },
    nuphos_update_session: async (args) =>
      typeof args.full_access === 'boolean'
        ? toolError('Only its person changes Full Access, not a task or agent token.')
        : update(args),
    nuphos_update_credentials: async () =>
      toolError('Only its person changes a session’s credentials, not a task or agent token.'),
  }
}

/** Only an answer to a question: a credential ask and a tool approval widen the Bot and stay with a person. */
const mayAnswer = (session: AgentConversation | null, requestId: string) => {
  const request = session?.inputRequests?.find((candidate) => candidate.id === requestId)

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

          const session = sessionId ? await getConversationBySessionId(sessionId) : null

          if (!inBotScope(botSessionId, session))
            return toolError(`Session not found: ${sessionId}`)
          if (name === 'nuphos_list_sessions')
            return tool({ ...args, parent_session_id: botSessionId })
          if (name !== 'nuphos_ask') return tool(args)

          const requestId = text(args.request_id)

          if (BOT_FIXED.some((key) => args[key] !== undefined))
            return toolError(
              'A Bot token starts Tasks on its Bot’s own agent and mode, with no webhook.',
            )
          if (requestId && !mayAnswer(session, requestId))
            return toolError(
              'A Bot token answers questions only, not approvals or credential asks.',
            )

          return tool(!session ? { ...args, parent_session_id: botSessionId } : args)
        },
      ]),
  )
}
