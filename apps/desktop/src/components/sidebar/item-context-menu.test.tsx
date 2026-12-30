import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'

import type { AgentConversation } from '../../api'
import type { ReactElement } from 'react'

const calls: string[] = []

mock.module('../../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: 'me' }) }))
mock.module('../agent/channelPeople', () => ({
  leaveSession: (sessionId: string, teamId: string, viewerId: string) => {
    calls.push(`leave ${sessionId} ${teamId} ${viewerId}`)

    return Promise.resolve()
  },
}))

const { chatSidebarItem } = await import('./chat-item')
const { SidebarItemContextMenu } = await import('./item-context-menu')

type MenuItem = { key: string; label: string; onSelect: () => void }

const conversation: AgentConversation = {
  sessionId: 'chat-a',
  title: 'Launch',
  firstMessage: '',
  messageCount: 0,
  createdAt: '2026-11-16T00:00:00Z',
  lastActiveAt: '2026-11-16T00:00:00Z',
}
const ignore = () => {
  /* not under test */
}

function menuFor(row: Partial<AgentConversation>): MenuItem[] {
  const item = chatSidebarItem({
    conversation: { ...conversation, ...row },
    teamId: 'team-a',
    active: false,
    runtimeState: undefined,
    unread: false,
  })
  const element = SidebarItemContextMenu({
    menu: { x: 0, y: 0, item },
    teamId: 'team-a',
    onClose: ignore,
    canFavorite: () => false,
    favoriteMatch: ignore,
    toggleFavorite: ignore,
    renameChat: ignore,
    editBot: ignore,
    archiveChat: async (sessionId) => {
      calls.push(`archive ${sessionId}`)
    },
    confirmArchiveBot: ignore,
    confirmLeaveTask: (sessionId) => {
      calls.push(`confirm leave ${sessionId}`)
    },
    unlinkChat: () => Promise.resolve(),
    changeGroupPhoto: (chat) => {
      calls.push(`change photo ${JSON.stringify(chat)}`)
    },
  }) as ReactElement<{ items: MenuItem[] }>

  return element.props.items
}
const labels = (row: Partial<AgentConversation>) => menuFor(row).map((item) => item.label)

test('a group chat is left from its menu, by a member and by its owner', () => {
  for (const isOwner of [false, true]) {
    const items = menuFor({ kind: 'channel', isOwner })

    assert.ok(items.some((item) => item.label === 'Leave chat'))
    assert.ok(!items.some((item) => item.label.startsWith('Archive')))
    calls.length = 0
    items.find((item) => item.key === 'leave')?.onSelect()
    assert.deepEqual(calls, ['leave chat-a team-a me'])
  }
})

test('a Task shared with you is left from its menu after a confirmation, only for you', () => {
  const items = menuFor({ isOwner: false })

  assert.ok(items.some((item) => item.label === 'Leave task'))
  calls.length = 0
  items.find((item) => item.key === 'leave')?.onSelect()
  // Leaving may lose access, so it asks first instead of leaving at once.
  assert.deepEqual(calls, ['confirm leave chat-a'])
})

test('a Task shared with you is archived from its menu too, for you alone, at once', () => {
  const items = menuFor({ isOwner: false })

  assert.deepEqual(
    items.slice(-2).map((item) => item.label),
    ['Leave task', 'Archive Task'],
  )
  calls.length = 0
  items.find((item) => item.key === 'archive')?.onSelect()
  assert.deepEqual(calls, ['archive chat-a'])
})

test('a Task and a Bot keep Archive', () => {
  assert.ok(labels({ isOwner: true }).includes('Archive Task'))
  assert.ok(labels({ avatar: '05-rembrandt', isOwner: true }).includes('Archive Bot'))
  assert.ok(!labels({ isOwner: true }).includes('Leave chat'))
  assert.ok(!labels({ isOwner: true }).includes('Leave task'))
})

test("a Bot's chat row copies the Bot's id, the one MCP and the API take for the Bot", async () => {
  const copied: string[] = []

  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text: string) => void copied.push(text) } },
    configurable: true,
  })
  // In Bots, a Bot with a chat is listed as that chat: the row is the chat, the Bot is its face.
  const items = menuFor({ kind: 'channel', faces: [{ id: 'bot-a', name: 'Bot', agent: {} }] })
  const copyId = items.find((item) => item.label === 'Copy Bot ID')

  copyId?.onSelect()
  await Promise.resolve()
  assert.deepEqual(copied, ['bot-a'])
})

test("a group chat's owner changes its photo from its menu, beside Rename chat", () => {
  const items = menuFor({ kind: 'channel', group: true, isOwner: true, groupPhoto: 'cGhvdG8=' })
  const rename = items.findIndex((item) => item.label === 'Rename chat')

  assert.equal(items[rename + 1]?.label, 'Change photo')
  calls.length = 0
  items[rename + 1]?.onSelect()
  assert.deepEqual(
    calls.map((call) => JSON.parse(call.slice('change photo '.length))),
    [{ groupPhoto: 'cGhvdG8=', sessionId: 'chat-a', title: 'Launch' }],
  )
})

test("only the owner changes a group chat's photo, as in its header, and never a Slack one's", () => {
  assert.ok(!labels({ kind: 'channel', group: true, isOwner: false }).includes('Change photo'))
  assert.ok(
    !labels({ kind: 'channel', group: true, isOwner: true, external: 'slack' }).includes(
      'Change photo',
    ),
  )
  // A Bot's chat wears the Bot's face, which Change avatar changes.
  const bot = labels({
    kind: 'channel',
    isOwner: true,
    faces: [{ id: 'bot-a', name: 'Bot', agent: {} }],
  })

  assert.ok(!bot.includes('Change photo'))
  assert.ok(bot.includes('Change avatar'))
})

test('Edit Bot asks for that Bot, including from its chat row, and does not rename in place', () => {
  const edited: string[] = []
  const renamed: string[] = []
  const menu = (row: Partial<AgentConversation>) => {
    const item = chatSidebarItem({
      conversation: { ...conversation, ...row },
      teamId: 'team-a',
      active: false,
      runtimeState: undefined,
      unread: false,
    })

    return (
      SidebarItemContextMenu({
        menu: { x: 0, y: 0, item },
        teamId: 'team-a',
        onClose: ignore,
        canFavorite: () => false,
        favoriteMatch: ignore,
        toggleFavorite: ignore,
        renameChat: (sessionId) => renamed.push(sessionId),
        editBot: (botId) => edited.push(botId),
        changeGroupPhoto: ignore,
        archiveChat: async () => {},
        confirmArchiveBot: ignore,
        confirmLeaveTask: ignore,
        unlinkChat: () => Promise.resolve(),
      }) as ReactElement<{ items: MenuItem[] }>
    ).props.items
  }

  menu({ avatar: '05-rembrandt', title: 'Ada' })
    .find((item) => item.label === 'Edit Bot')
    ?.onSelect()
  menu({ kind: 'channel', faces: [{ id: 'bot-a', name: 'Ada', agent: {} }], title: 'Ada' })
    .find((item) => item.label === 'Edit Bot')
    ?.onSelect()
  menu({ title: 'A task' })
    .find((item) => item.label === 'Rename task')
    ?.onSelect()

  assert.deepEqual(edited, ['chat-a', 'bot-a'])
  assert.deepEqual(renamed, ['chat-a'])
})
