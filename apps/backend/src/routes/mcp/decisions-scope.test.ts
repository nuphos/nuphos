import { beforeEach, describe, expect, test } from 'bun:test'

import type { ToolHandler } from '@/lib/mcp/protocol'

const { decisionsTools } = await import('./decisions-scope')

const calls: [string, Record<string, unknown>][] = []
const echo = (name: string): ToolHandler =>
  (async (args) => {
    calls.push([name, args])

    return { content: [], structuredContent: { ok: true } }
  }) as ToolHandler

const NAMES = [
  'nuphos_ask',
  'nuphos_check',
  'nuphos_events',
  'nuphos_stop',
  'nuphos_list_sessions',
  'nuphos_list_teams',
  'nuphos_update_session',
  'nuphos_update_credentials',
]
const tools = decisionsTools(Object.fromEntries(NAMES.map((name) => [name, echo(name)])))
const call = async (name: string, args: Record<string, unknown>) =>
  (await tools[name]?.(args)) as { isError?: boolean; content: { text?: string }[] }

beforeEach(() => {
  calls.length = 0
})

describe('decisions-scoped tools', () => {
  test('only offers listing and answering tools', () => {
    expect(Object.keys(tools).sort((a, b) => a.localeCompare(b))).toEqual([
      'nuphos_ask',
      'nuphos_check',
      'nuphos_list_sessions',
      'nuphos_list_teams',
    ])
  })

  test('refuses nuphos_ask without request_id and never calls the underlying tool', async () => {
    const result = await call('nuphos_ask', {
      prompt: 'Start a deploy',
      team_id: 't1',
      session_id: 's1',
    })

    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('request_id')
    expect(calls).toEqual([])
  })

  test('passes an answer with request_id through, including expected_version', async () => {
    expect(
      (
        await call('nuphos_ask', {
          prompt: 'eu-west',
          team_id: 't1',
          session_id: 's1',
          request_id: 'q1',
          expected_version: 'v1',
        })
      ).isError,
    ).toBeUndefined()
    expect(calls).toEqual([
      [
        'nuphos_ask',
        {
          prompt: 'eu-west',
          team_id: 't1',
          session_id: 's1',
          request_id: 'q1',
          expected_version: 'v1',
        },
      ],
    ])
  })

  test('forces session listing to waiting sessions only', async () => {
    await call('nuphos_list_sessions', { team_id: 't1', waiting_for_input: false })

    expect(calls[0]?.[1]).toMatchObject({ team_id: 't1', waiting_for_input: true })
  })

  test('check drops transcript and tool-detail options', async () => {
    await call('nuphos_check', {
      session_id: 's1',
      from_index: 0,
      include_tool_details: true,
    })

    expect(calls[0]?.[1]).toEqual({ session_id: 's1' })
  })

  test('check filters out tool approvals and reports a turn waiting only on them as running', async () => {
    const filtered = decisionsTools({
      nuphos_check: async () => ({
        content: [],
        structuredContent: {
          session_id: 's1',
          status: 'waiting_for_input',
          requests: [
            {
              request_id: 'w1',
              category: 'tool_authorization',
              tool: 'Bash',
            },
          ],
        },
      }),
    })
    const result = await filtered.nuphos_check!({ session_id: 's1' })

    expect(result.structuredContent).toEqual({ session_id: 's1', status: 'running' })
  })

  test('check keeps open questions alongside filtered approvals', async () => {
    const filtered = decisionsTools({
      nuphos_check: async () => ({
        content: [],
        structuredContent: {
          session_id: 's1',
          status: 'waiting_for_input',
          requests: [
            { request_id: 'q1', category: 'preference', question: 'Which region?' },
            { request_id: 'w1', category: 'tool_authorization', tool: 'Bash' },
          ],
        },
      }),
    })
    const result = await filtered.nuphos_check!({ session_id: 's1' })
    const data = result.structuredContent as {
      status: string
      requests: { request_id: string }[]
    }

    expect(data.status).toBe('waiting_for_input')
    expect(data.requests.map((request) => request.request_id)).toEqual(['q1'])
  })
})
