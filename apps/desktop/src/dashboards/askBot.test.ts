import assert from 'node:assert/strict'
import test from 'node:test'

import { askableBots, askBotMenu, readAskBot, rememberAskBot, searchBots } from './askBot.ts'

import type { AskableBot } from './askBot.ts'
import type { AgentConversation } from '../api/agent-types.ts'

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

const memory = () => {
  const items = new Map<string, string>()

  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  }
}

const ops: AskableBot = { id: 'ops', name: 'Ops Bot' }
const billing: AskableBot = { id: 'billing', name: 'Billing Bot' }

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

test('the remembered Bot is offered first and every Bot is in the submenu', () => {
  assert.deepEqual(askBotMenu([ops, billing], 'billing'), {
    direct: billing,
    choices: [ops, billing],
  })
})

test('with nothing remembered there is no "Ask <Bot>", only the submenu', () => {
  assert.deepEqual(askBotMenu([ops, billing], null), { direct: null, choices: [ops, billing] })
})

test('a remembered Bot that is gone or unavailable is not offered', () => {
  assert.deepEqual(askBotMenu([ops, billing], 'archived-bot'), {
    direct: null,
    choices: [ops, billing],
  })
})

test('with exactly one Bot it is named directly and there is no submenu', () => {
  assert.deepEqual(askBotMenu([ops], null), { direct: ops, choices: [] })
  assert.deepEqual(askBotMenu([ops], 'archived-bot'), { direct: ops, choices: [] })
})

test('without Bots the menu offers none', () => {
  assert.deepEqual(askBotMenu([], 'ops'), { direct: null, choices: [] })
})

test('search keeps the Bots whose name has every word, in order', () => {
  const sre = { id: 'sre', name: 'SRE On-call' }

  assert.deepEqual(searchBots([ops, billing, sre], 'bot'), [ops, billing])
  assert.deepEqual(searchBots([ops, billing, sre], 'on CALL'), [sre])
  assert.deepEqual(searchBots([ops, billing], '  '), [ops, billing])
})

test('the asked Bot is remembered per dashboard', () => {
  const storage = memory()

  assert.equal(readAskBot('dash-1', storage), null)
  rememberAskBot('dash-1', 'ops', storage)
  rememberAskBot('dash-2', 'billing', storage)
  assert.equal(readAskBot('dash-1', storage), 'ops')
  assert.equal(readAskBot('dash-2', storage), 'billing')
  rememberAskBot('dash-1', 'billing', storage)
  assert.equal(readAskBot('dash-1', storage), 'billing')
})

test('storage that throws forgets instead of breaking the menu', () => {
  const broken = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('quota')
    },
  }

  assert.doesNotThrow(() => rememberAskBot('dash-1', 'ops', broken))
  assert.equal(readAskBot('dash-1', broken), null)
})
