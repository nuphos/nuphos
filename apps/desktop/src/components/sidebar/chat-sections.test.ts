import assert from 'node:assert/strict'
import { test } from 'node:test'

import { foldKey, isBotTreeFold, unpinnedChatItems, withChatSections } from './chat-sections.ts'
import { nestItems } from './nest-items.ts'

import type { Item, Section } from './types'

const row = (
  key: string,
  {
    parentKey,
    bot,
    channel,
    botChannelOf,
    readOnlyChat,
  }: {
    parentKey?: string
    bot?: boolean
    channel?: boolean
    botChannelOf?: string
    readOnlyChat?: boolean
  } = {},
): Item => ({
  key,
  label: key,
  enabled: true,
  ...(parentKey ? { parentKey } : {}),
  ...(bot ? { bot } : {}),
  ...(channel ? { channel } : {}),
  ...(botChannelOf ? { botChannelOf } : {}),
  ...(readOnlyChat ? { readOnlyChat } : {}),
})
const layout = (sections: Section[]) =>
  Object.fromEntries(
    sections.map((section) => [section.title ?? '', section.items.map((item) => item.key)]),
  )
const build = (agents: Item[]) =>
  layout(withChatSections([{ items: [] }, { title: 'Agents', items: agents }]))

test('Bots holds group chats and Bots in the list order; Tasks holds only ordinary sessions', () => {
  const agents = [
    row('newest-task'),
    row('zeta', { bot: true }),
    row('group', { channel: true }),
    row('older-task'),
    row('alpha', { bot: true }),
  ]

  assert.deepEqual(build(agents), {
    '': [],
    Channels: ['zeta', 'group', 'alpha'],
    Tasks: ['newest-task', 'older-task'],
  })
})

test('a Bot and its tasks stay under its chat, outside Tasks', () => {
  const agents = [
    row('agent-session:dm', { channel: true, botChannelOf: 'ada' }),
    row('agent-session:ada', { bot: true }),
    row('task-of-ada', { parentKey: 'agent-session:ada' }),
    row('agent-session:new', { bot: true }),
  ]

  assert.deepEqual(build(agents), {
    '': [],
    Channels: ['agent-session:dm', 'task-of-ada', 'agent-session:new'],
  })
})

test("a teammate's Bot without a chat keeps a Bots entry without creating a chat", () => {
  const agents = [
    row('agent-session:mine', { bot: true }),
    row('agent-session:theirs', { bot: true, readOnlyChat: true }),
  ]

  assert.deepEqual(build(agents), {
    '': [],
    Channels: ['agent-session:mine', 'agent-session:theirs'],
  })
})

test('opening a Bot without its chat makes the chat', () => {
  const opened: string[] = []
  const [, chats] = withChatSections(
    [{ items: [] }, { title: 'Agents', items: [row('agent-session:new', { bot: true })] }],
    (botId) => opened.push(botId),
  )

  chats?.items[0]?.onActivate?.(false)
  assert.deepEqual(opened, ['new'])
})

test('a chat drops its linked-work line; a Task keeps it', () => {
  const sections = withChatSections([
    {
      title: 'Agents',
      items: [
        { ...row('bot', { bot: true }), description: 'PR' },
        { ...row('task'), description: 'PR' },
      ],
    },
  ])

  assert.deepEqual(
    sections.map((section) => section.items.map((item) => item.description)),
    [[undefined], ['PR']],
  )
})

test('a parent cycle does not loop', () => {
  assert.deepEqual(build([row('a', { parentKey: 'b' }), row('b', { parentKey: 'a' })]), {
    '': [],
    Channels: [],
    Tasks: ['a', 'b'],
  })
})

test('Chats shows even with no agents at all, so its "+" can make the first', () => {
  assert.deepEqual(build([]), { '': [], Channels: [] })
})

test('a group chat does not hide a Bot that has no 1:1 chat (#7359)', () => {
  const group = row('group', { channel: true })

  assert.deepEqual(
    build([
      group,
      row('agent-session:ada', { bot: true }),
      row('agent-session:venus', { bot: true }),
    ]),
    {
      '': [],
      Channels: ['group', 'agent-session:ada', 'agent-session:venus'],
    },
  )
})

test('only a 1:1 Bot chat replaces the Bot row and adopts its delegated Tasks (#7359)', () => {
  const [bots] = withChatSections([
    {
      title: 'Agents',
      items: [
        row('group', { channel: true }),
        row('dm', { channel: true, botChannelOf: 'ada' }),
        row('agent-session:ada', { bot: true }),
        row('task-of-ada', { parentKey: 'agent-session:ada' }),
        row('agent-session:venus', { bot: true }),
        row('task-of-venus', { parentKey: 'agent-session:venus' }),
      ],
    },
  ])

  assert.deepEqual(
    nestItems(bots?.items ?? []).map(({ item, depth }) => [item.key, depth]),
    [
      ['group', 0],
      ['dm', 0],
      ['task-of-ada', 1],
      ['agent-session:venus', 0],
      ['task-of-venus', 1],
    ],
  )
})

test('project grouping receives ordinary Tasks only', () => {
  const received: Item[][] = []

  withChatSections(
    [{ title: 'Agents', items: [row('bot', { bot: true }), row('task')] }],
    undefined,
    (tasks) => {
      received.push(tasks)

      return tasks
    },
  )
  assert.deepEqual(
    received[0]?.map((item) => item.key),
    ['task'],
  )
})

test('a read-only Bot fallback does not try to create a chat', () => {
  const sections = withChatSections(
    [{ title: 'Agents', items: [row('bot', { bot: true, readOnlyChat: true })] }],
    () => assert.fail('only the owner can create the chat'),
  )

  assert.equal(sections[0]?.items[0]?.onActivate, undefined)
})

test('delegated Tasks stay nested with their Bot instead of becoming Task roots', () => {
  const sections = withChatSections([
    {
      title: 'Agents',
      items: [
        row('agent-session:bot', { bot: true }),
        row('child', { parentKey: 'agent-session:bot' }),
      ],
    },
  ])

  assert.equal(
    sections.some((section) => section.title === 'Tasks'),
    false,
  )
  assert.deepEqual(
    nestItems(sections[0]!.items).map(({ item, depth }) => [item.key, depth]),
    [
      ['agent-session:bot', 0],
      ['child', 1],
    ],
  )
})

test("a Bot's Tasks stay under Bots without duplicating ordinary Tasks", () => {
  const sections = withChatSections([
    {
      title: 'Agents',
      items: [row('bot', { bot: true }), row('child'), row('nested-child', { parentKey: 'bot' })],
    },
  ])

  assert.deepEqual(layout(sections), { Channels: ['bot', 'nested-child'], Tasks: ['child'] })
  assert.equal(foldKey({ title: 'Channels' }, 'child'), 'bots:child')
  assert.equal(foldKey({ title: 'Tasks' }, 'child'), 'child')
})

test('Bot descendants retain their hierarchy and are excluded from project Tasks', () => {
  const rows = [
    row('agent-session:dm', { channel: true, botChannelOf: 'ada' }),
    row('agent-session:ada', { bot: true }),
    row('child', { parentKey: 'agent-session:ada' }),
    row('grandchild', { parentKey: 'child' }),
    row('task'),
    row('task-child', { parentKey: 'task' }),
  ]
  const received: Item[][] = []
  const sections = withChatSections([{ title: 'Agents', items: rows }], undefined, (items) => {
    received.push(items)

    return items
  })

  assert.deepEqual(
    received[0]?.map((item) => item.key),
    ['task', 'task-child'],
  )
  assert.deepEqual(
    nestItems(sections[0]!.items).map(({ item, depth }) => [item.key, depth]),
    [
      ['agent-session:dm', 0],
      ['child', 1],
      ['grandchild', 2],
    ],
  )
})

test('a fallback Bot keeps its children', () => {
  const fallback = withChatSections([
    { title: 'Agents', items: [row('bot', { bot: true }), row('child', { parentKey: 'bot' })] },
  ])

  assert.deepEqual(
    nestItems(fallback[0]!.items).map(({ depth }) => depth),
    [0, 1],
  )
})

test("a Bot's chat lists each Task below it once, as one tree, with the Bot's dot alone", () => {
  const unread = (item: Item): Item => ({ ...item, unread: true, dot: 'unread' })
  const [bots] = withChatSections([
    {
      title: 'Agents',
      items: [
        row('dm', { channel: true, botChannelOf: 'ada' }),
        row('agent-session:ada', { bot: true }),
        unread(row('child', { parentKey: 'agent-session:ada' })),
        unread(row('grandchild', { parentKey: 'child' })),
        row('great-grandchild', { parentKey: 'grandchild' }),
      ],
    },
  ])

  assert.deepEqual(
    nestItems(bots!.items).map(({ item, depth }) => [item.key, depth, item.dot ?? null]),
    [
      ['dm', 0, null],
      ['child', 1, null],
      ['grandchild', 2, null],
      ['great-grandchild', 3, null],
    ],
  )
})

test('pinning a Bot hides its entire delegated tree without orphaning grandchildren', () => {
  const items = [
    row('bot', { bot: true }),
    row('child', { parentKey: 'bot' }),
    row('grandchild', { parentKey: 'child' }),
    row('other'),
  ]

  assert.deepEqual(
    unpinnedChatItems(items, (item) => item.key === 'bot').map((item) => item.key),
    ['other'],
  )
  assert.deepEqual(
    unpinnedChatItems(items, (item) => item.key === 'child').map((item) => item.key),
    ['bot', 'other'],
  )
})

test('pin filtering tolerates missing parents and parent cycles', () => {
  const items = [
    row('a', { parentKey: 'b' }),
    row('b', { parentKey: 'a' }),
    row('orphan', { parentKey: 'missing' }),
  ]

  assert.deepEqual(
    unpinnedChatItems(items, () => false),
    items,
  )
  assert.deepEqual(
    unpinnedChatItems(items, (item) => item.key === 'a').map((item) => item.key),
    ['orphan'],
  )
})

test('a Bot tree folds at rest, but Tasks folds do not', () => {
  assert.equal(isBotTreeFold(foldKey({ title: 'Channels' }, 'agent-session:bot')), true)
  assert.equal(isBotTreeFold(foldKey({ title: 'Tasks' }, 'agent-session:task')), false)
})
