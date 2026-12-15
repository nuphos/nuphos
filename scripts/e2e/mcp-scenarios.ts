// The MCP server an outside coding agent (Claude Code, Codex) talks to, called over HTTP
// with the person's session token as such a client sends it, and read back in the app.
import { client, must } from './binding-access-scenarios.ts'
import { until } from './processes.ts'

import type { Scenario } from './ui.ts'

type Client = ReturnType<typeof client>

type ToolReply<T> = {
  content: { type: string; text: string }[]
  structuredContent?: T
  isError?: boolean
}

export function mcp(as: Client) {
  const rpc = async <T>(method: string, params?: unknown): Promise<T> => {
    const reply = await as('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params })
    const body = reply.body as { result: T; error?: unknown } | null

    must(
      reply.status === 200 && body !== null && !body.error,
      `MCP ${method} to answer, got ${reply.text}`,
    )

    return body.result
  }
  const tool = <T>(name: string, args: Record<string, unknown> = {}) =>
    rpc<ToolReply<T>>('tools/call', { name, arguments: args })

  return { rpc, tool }
}

type Tool = ReturnType<typeof mcp>['tool']

export const prompt = (marker: string) => `From MCP ${marker}`

/** Starts a Task with `nuphos_ask` and polls `nuphos_check` until the agent acknowledges `marker`. */
export async function askOverMcp(tool: Tool, teamId: string, marker: string): Promise<string> {
  const asked = await tool<{ session_id: string }>('nuphos_ask', {
    prompt: prompt(marker),
    team_id: teamId,
    wait: false,
  })
  const sessionId = asked.structuredContent?.session_id

  must(
    typeof sessionId === 'string',
    `nuphos_ask to return a session, got ${asked.content[0].text}`,
  )
  await acknowledged(tool, sessionId, marker)

  return sessionId
}

/** Polls `nuphos_check` until the Task's latest reply acknowledges `marker`. */
export async function acknowledged(tool: Tool, sessionId: string, marker: string) {
  await until(`nuphos_check to return the reply to ${marker}`, async () => {
    const checked = await tool<{ status: string; answer?: string }>('nuphos_check', {
      session_id: sessionId,
    })
    const result = checked.structuredContent

    must(
      result?.status === 'completed' && result.answer?.includes(`ACK ${marker}`) === true,
      `a completed reply with ACK ${marker}, got ${JSON.stringify(result)}`,
    )

    return true
  })
}

export const mcpScenarios: Scenario[] = [
  {
    name: 'an MCP client finds a readable Task bound to a PR, excluding private and issue bindings',
    run: async (_page, stack) => {
      const { execFileSync } = await import('node:child_process')
      const { tool } = mcp(client(stack.apiUrl, stack.token))
      const task = await askOverMcp(tool, stack.teamId, 'E2E_DELIVERY:mcp-pr-binding')
      const setup = `
        import { MongoClient } from 'mongodb'
        const client = await new MongoClient(process.argv[1]).connect()
        const conversations = client.db('nuphos_e2e').collection('agent_conversations')
        const task = await conversations.findOne({ sessionId: process.argv[2] })
        const { _id, ...copy } = task
        const pr = { key: 'github/1/1/42', provider: 'github', repository: 'Example/Repo', number: 42 }
        const { insertedIds } = await conversations.insertMany([
          { ...copy, sessionId: 'mcp-private-binding', userId: 'other', generalAccess: 'none' },
          { ...copy, sessionId: 'mcp-issue-binding' },
        ])
        const link = (conversationId, sessionId, resource) => ({ conversationId, sessionId, teamId: task.teamId, resource })
        await client.db('nuphos_e2e').collection('agent_resource_links').insertMany([
          link(_id, task.sessionId, pr),
          link(insertedIds[0], 'mcp-private-binding', pr),
          link(insertedIds[1], 'mcp-issue-binding', { ...pr, kind: 'issue' }),
        ])
        await client.close()`

      execFileSync('bun', ['-e', setup, stack.mongoUri, task], {
        cwd: new URL('../../apps/backend', import.meta.url),
        timeout: 10_000,
      })
      const result = await tool<{ sessions: { session_id: string }[]; note: string }>(
        'nuphos_find_pr_sessions',
        {
          team_id: stack.teamId,
          repository: 'example/repo',
          number: 42,
        },
      )

      must(result.isError !== true, `PR lookup to succeed, got ${JSON.stringify(result)}`)
      must(
        JSON.stringify(result.structuredContent?.sessions.map((session) => session.session_id)) ===
          JSON.stringify([task]),
        'only the readable PR binding',
      )
      must(
        result.structuredContent?.note.includes('not proof of authorship') === true,
        'the binding boundary to be explicit',
      )
    },
  },
  {
    name: 'an MCP client lists the tools and teams, asks the agent, and the Task shows in the app',
    run: async (page, stack) => {
      const { rpc, tool } = mcp(client(stack.apiUrl, stack.token))
      const init = await rpc<{ serverInfo: { name: string } }>('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'e2e', version: '0' },
      })

      must(
        init.serverInfo.name === 'nuphos-agent',
        `the Nuphos server, got ${init.serverInfo.name}`,
      )
      const { tools } = await rpc<{ tools: { name: string }[] }>('tools/list')
      const names = tools.map((listed) => listed.name)

      for (const name of [
        'nuphos_ask',
        'nuphos_check',
        'nuphos_list_teams',
        'nuphos_update_session',
      ])
        must(names.includes(name), `${name} in tools/list, got ${names.join(', ')}`)
      const listed = await tool<{ teams: { team_id: string }[] }>('nuphos_list_teams')
      const teams = listed.structuredContent?.teams ?? []

      must(
        teams.some((team) => team.team_id === stack.teamId),
        `the E2E team in nuphos_list_teams, got ${JSON.stringify(teams)}`,
      )
      await askOverMcp(tool, stack.teamId, 'E2E_DELIVERY:mcp')
      await page.getByRole('tab', { name: 'Tasks' }).click()
      await page
        .getByText(prompt('E2E_DELIVERY:mcp'), { exact: true })
        .filter({ visible: true })
        .first()
        .click()
      await page.getByText('ACK E2E_DELIVERY:mcp', { exact: true }).waitFor()
    },
  },
]
