import assert from 'node:assert/strict'
import test from 'node:test'

import { askableBots } from './askableBots.ts'

import type { AgentConversation } from '../../api/agent-types.ts'

const bot = (sessionId: string, title: string, lastActiveAt: string): AgentConversation =>
  ({ sessionId, title, avatar: '05-rembrandt', lastActiveAt }) as AgentConversation

const chat = (
  sessionId: string,
  botId: string,
  name: string,
  lastActiveAt: string,
  extra: Partial<AgentConversation> = {},
): AgentConversation =>
  ({
    sessionId,
    kind: 'channel',
    title: sessionId,
    faces: [{ id: botId, name, agent: {} }],
    lastActiveAt,
    ...extra,
  }) as AgentConversation

const task = (sessionId: string, lastActiveAt: string): AgentConversation =>
  ({ sessionId, title: sessionId, lastActiveAt }) as AgentConversation

const isBot = (row: AgentConversation) => Boolean(row.avatar) && row.kind !== 'channel'

test('lists Bots and Bot chats once each, most recently active first', () => {
  const bots = askableBots(
    [
      bot('ops', 'Ops Bot', '2026-11-01T00:00:00Z'),
      chat('c-ops', 'ops', 'Ops Bot', '2026-11-04T00:00:00Z'),
      bot('billing', 'Billing Bot', '2026-11-03T00:00:00Z'),
      task('t1', '2026-11-05T00:00:00Z'),
      chat('group', 'ops', 'Ops Bot', '2026-11-06T00:00:00Z', { group: true }),
    ],
    isBot,
  )

  assert.deepEqual(
    bots.map((b) => [b.id, b.name]),
    [
      ['ops', 'Ops Bot'],
      ['billing', 'Billing Bot'],
    ],
  )
})

test("a Bot reached only through a chat someone shared is listed by the chat's face", () => {
  const bots = askableBots([chat('c-lent', 'lent', 'Lent Bot', '2026-11-01T00:00:00Z')], isBot)

  assert.deepEqual(
    bots.map((b) => [b.id, b.name]),
    [['lent', 'Lent Bot']],
  )
})

test('a read-only chat offers no Bot to ask', () => {
  const rows = [chat('c-ro', 'ro', 'Read-only Bot', '2026-11-01T00:00:00Z', { readOnly: true })]

  assert.deepEqual(askableBots(rows, isBot), [])
})
