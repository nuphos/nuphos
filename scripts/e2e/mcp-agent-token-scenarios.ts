import { client, must } from './binding-access-scenarios.ts'
import { askOverMcp, mcp } from './mcp-scenarios.ts'

import type { Scenario } from './ui.ts'

export const mcpAgentTokenScenarios: Scenario[] = [
  {
    // #3516: an unattended agent signs in as a Bot, not with a person's OAuth grant.
    name: "a Bot's agent token drives /mcp within its team, and its prompt is the Bot's",
    run: async (_page, stack) => {
      const as = client(stack.apiUrl, stack.token)
      const minted = await as('POST', '/auth/cli-tokens', {
        teamId: stack.teamId,
        name: 'E2E MCP Bot',
      })
      const { token, cliToken } = minted.body as { token: string; cliToken: { id: string } }

      must(minted.status === 201, `an agent token, got ${minted.text}`)
      const { tool } = mcp(client(stack.apiUrl, token))
      const listed = await tool<{ teams: { team_id: string }[] }>('nuphos_list_teams')
      const teams = (listed.structuredContent?.teams ?? []).map((team) => team.team_id)

      must(
        teams.length === 1 && teams[0] === stack.teamId,
        `its own team only, got ${teams.join(', ')}`,
      )
      const sessionId = await askOverMcp(tool, stack.teamId, 'E2E_DELIVERY:mcp-bot')
      const read = await as('GET', `/agent/conversations/${sessionId}?teamId=${stack.teamId}`)
      const { messages } = read.body as {
        messages: { role: string; metadata?: { sender?: { type: string; id: string } } }[]
      }
      const sender = messages.find((message) => message.role === 'user')?.metadata?.sender

      must(
        sender?.type === 'agent' && sender.id === cliToken.id,
        `the prompt to be the Bot's, got ${JSON.stringify(sender)}`,
      )
    },
  },
  {
    // #3516: a token bound to one Bot drives that Bot's Tasks over MCP and nothing wider.
    name: "a token bound to a Bot drives the Bot's Tasks over MCP and is held to them",
    expected: /"path":"\/mcp","status":40[13]/,
    run: async (_page, stack) => {
      const as = client(stack.apiUrl, stack.token)
      const created = await as('POST', '/agent/bots', { teamId: stack.teamId, title: 'Bound Bot' })
      const botId = (created.body as { sessionId: string }).sessionId
      const minted = await as('POST', '/auth/cli-tokens', {
        teamId: stack.teamId,
        name: 'E2E bound token',
        botSessionId: botId,
      })
      const { token, cliToken } = minted.body as { token: string; cliToken: { id: string } }

      must(minted.status === 201, `a Bot-bound token, got ${minted.text}`)
      const bound = client(stack.apiUrl, token)
      const { tool } = mcp(bound)
      const outside = await askOverMcp(mcp(as).tool, stack.teamId, 'E2E_DELIVERY:bound-outside')
      const inside = await askOverMcp(tool, stack.teamId, 'E2E_DELIVERY:bound-inside')
      const sessions = async (callAs: typeof tool) =>
        (
          await callAs<{ sessions: { session_id: string }[] }>('nuphos_list_sessions', {
            team_id: stack.teamId,
            ...(callAs === tool ? {} : { parent_session_id: botId }),
          })
        ).structuredContent?.sessions.map((session) => session.session_id)

      must(
        JSON.stringify(await sessions(mcp(as).tool)) === JSON.stringify([inside]),
        'its new session to start as a Task under its Bot',
      )
      must(
        JSON.stringify(await sessions(tool)) === JSON.stringify([inside]),
        'it to list only its Bot’s Tasks',
      )
      const reach = await tool('nuphos_check', { session_id: outside })

      must(reach.isError === true, 'a session outside its Bot to be refused')
      const widen = await tool('nuphos_ask', {
        prompt: 'x',
        team_id: stack.teamId,
        full_access: true,
      })

      must(widen.isError === true, 'full_access to be refused')
      const elsewhere = await tool('nuphos_ask', {
        prompt: 'x',
        team_id: stack.teamId,
        runtime_id: 'local',
      })

      must(elsewhere.isError === true, 'runtime_id to be refused')
      const update = await tool('nuphos_update_credentials', {
        session_id: inside,
        team_id: stack.teamId,
      })

      must(update.isError === true, 'a tool outside the allow-list to be refused')
      const stopped = await tool('nuphos_stop', { session_id: inside })

      must(
        stopped.isError !== true,
        `its own Task to be stoppable, got ${stopped.content[0]?.text}`,
      )
      const archived = await mcp(as).tool('nuphos_archive_session', { session_id: botId })

      must(archived.isError !== true, `the Bot to be archived, got ${archived.content[0]?.text}`)
      must(
        (await bound('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status ===
          403,
        'an archived Bot to refuse its token',
      )
      await as('DELETE', `/auth/cli-tokens/${cliToken.id}`)
      must(
        (await bound('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status ===
          401,
        'a revoked token to be refused',
      )
    },
  },
]
