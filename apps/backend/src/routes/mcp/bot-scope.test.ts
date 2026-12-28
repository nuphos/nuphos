import { beforeEach, describe, expect, test } from 'bun:test'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { AgentConversation } from '@/lib/agent/db'
import type { ToolHandler } from '@/lib/mcp/protocol'

const ME = 'a'.repeat(24)
const BOT = 'bot-1'
const conversations: Record<string, Partial<AgentConversation>> = {}
let member: boolean

useIdentity({ getTeamMembership: async () => (member ? { role: 'MEMBER' } : null) as never })
useAgentDb({
  getConversationBySessionId: async (id) => (conversations[id] as AgentConversation) ?? null,
})

const { agentTools, botIsLive, botTools } = await import('./bot-scope')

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
  'nuphos_list_queue',
  'nuphos_remove_queued',
  'nuphos_list_sessions',
  'nuphos_list_runtimes',
  'nuphos_list_teams',
  'nuphos_capabilities',
  'nuphos_update_session',
  'nuphos_update_credentials',
  'nuphos_list_credentials',
  'nuphos_archive_session',
  'nuphos_webhooks',
  'nuphos_files',
  'nuphos_find_pr_sessions',
]
const tools = botTools(Object.fromEntries(NAMES.map((n) => [n, echo(n)])), BOT)
const call = async (name: string, args: Record<string, unknown>) =>
  (await tools[name]?.(args)) as { isError?: boolean; content: { text?: string }[] }

beforeEach(() => {
  calls.length = 0
  member = true
  for (const key of Object.keys(conversations)) delete conversations[key]
  conversations[BOT] = { sessionId: BOT, userId: ME, teamId: 't1', avatar: 'x' }
  conversations.mine = { sessionId: 'mine', userId: ME, teamId: 't1', parentSessionId: BOT }
  conversations.other = { sessionId: 'other', userId: ME, teamId: 't1' }
  conversations.elsewhere = {
    sessionId: 'elsewhere',
    userId: ME,
    teamId: 't1',
    parentSessionId: 'bot-2',
  }
})

describe('tools', () => {
  test('only the allow-list is offered; every tool that widens the Bot is absent', () => {
    const byName = (a: string, b: string) => a.localeCompare(b)

    expect(Object.keys(tools).sort(byName)).toEqual(
      NAMES.slice(0, 10)
        .filter((name) => name !== 'nuphos_list_runtimes')
        .sort(byName),
    )
  })

  test.each([
    'nuphos_check',
    'nuphos_events',
    'nuphos_stop',
    'nuphos_list_queue',
    'nuphos_remove_queued',
  ])(
    '%s reaches the Bot’s own Tasks, not the owner’s other sessions or another Bot’s',
    async (name) => {
      expect((await call(name, { session_id: 'mine' })).isError).toBeUndefined()
      for (const id of ['other', 'elsewhere', BOT]) {
        const refused = await call(name, { session_id: id })

        expect(refused.isError).toBe(true)
        expect(refused.content[0]?.text).toContain('Session not found')
      }
      expect(calls).toHaveLength(1)
    },
  )

  test('listing sessions is held to the Bot’s own Tasks', async () => {
    await call('nuphos_list_sessions', { team_id: 't1', parent_session_id: 'bot-2' })
    expect(calls[0]?.[1].parent_session_id).toBe(BOT)
  })
})

describe('nuphos_ask', () => {
  test('a new session starts as a Task under the token’s Bot', async () => {
    await call('nuphos_ask', { prompt: 'hi', team_id: 't1', parent_session_id: 'bot-2' })
    await call('nuphos_ask', { prompt: 'hi', team_id: 't1', session_id: 'fresh' })
    expect(calls.map(([, args]) => args.parent_session_id)).toEqual([BOT, BOT])
  })

  test('continuing a Task of the Bot passes through; anyone else’s session is not found', async () => {
    expect((await call('nuphos_ask', { prompt: 'hi', session_id: 'mine' })).isError).toBeUndefined()
    expect(calls[0]?.[1].parent_session_id).toBeUndefined()
    expect((await call('nuphos_ask', { prompt: 'hi', session_id: 'other' })).isError).toBe(true)
  })

  test.each([
    { full_access: true },
    { full_access: false },
    { webhook_id: 'w' },
    { runtime_id: 'local' },
    { model: 'm' },
    { effort: 'high' },
  ])('refuses %p, which would change how the Task runs', async (extra) => {
    expect((await call('nuphos_ask', { prompt: 'hi', ...extra })).isError).toBe(true)
    expect(calls).toHaveLength(0)
  })

  test('answers a preference question and nothing else', async () => {
    const others = ['approval', 'risk_tradeoff', 'integration', 'computer', 'credential']

    conversations.mine!.inputRequests = ['preference', ...others].map((category) => ({
      id: category,
      category,
    })) as never
    const ask = (requestId: string) =>
      call('nuphos_ask', { prompt: 'yes', session_id: 'mine', request_id: requestId })

    expect((await ask('preference')).isError).toBeUndefined()
    for (const id of [...others, 'tool-approval']) expect((await ask(id)).isError).toBe(true)
    expect(calls).toHaveLength(1)
  })
})

describe('agentTools', () => {
  const asAgent = agentTools(Object.fromEntries(NAMES.map((n) => [n, echo(n)])))

  test('leaves a session’s credentials to its person and still lists them', async () => {
    const update = (await asAgent.nuphos_update_credentials?.({
      session_id: 'other',
      team_id: 't1',
      aws_role_ids: [],
    })) as { isError?: boolean }

    expect(update.isError).toBe(true)
    await asAgent.nuphos_list_credentials?.({ session_id: 'other', team_id: 't1' })
    expect(calls.map(([name]) => name)).toEqual(['nuphos_list_credentials'])
  })
})

describe('botIsLive', () => {
  test('a live Bot of the owner on a team the owner is in', async () => {
    expect(await botIsLive(BOT, ME, 't1')).toBe(true)
  })

  test.each([
    [
      'archived',
      () => {
        conversations[BOT]!.archivedAt = new Date()
      },
    ],
    [
      'turned back into a Task',
      () => {
        delete conversations[BOT]!.avatar
      },
    ],
    [
      'the owner left the team',
      () => {
        member = false
      },
    ],
    [
      'another user’s',
      () => {
        conversations[BOT]!.userId = 'b'.repeat(24)
      },
    ],
  ])('is not live when %s', async (_why, change) => {
    change()
    expect(await botIsLive(BOT, ME, 't1')).toBe(false)
  })
})
