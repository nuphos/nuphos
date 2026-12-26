import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'

import type { Item } from './types'
import type { ReactElement } from 'react'

const calls: unknown[][] = []

mock.module('../channels/botChannel', () => ({
  openBotSettings: (...args: unknown[]) => {
    calls.push(args)

    return Promise.resolve(true)
  },
  makeBot: () => Promise.resolve(),
}))

const { SidebarSessionMenu } = await import('./sidebar-session-menu')

const here: Item = {
  key: 'agent-session:chat',
  label: 'Ada',
  enabled: true,
  botChannelOf: 'bot',
}

test('Edit Bot stays put when that Bot’s chat is the one showing', () => {
  calls.length = 0
  const element = SidebarSessionMenu({
    menu: { x: 0, y: 0, item: here },
    setMenu: () => {},
    teamId: 'team',
    sessionId: 'chat',
    items: [here],
    onSelect: () => {},
    onRename: () => {},
    favorite: {
      canFavorite: () => false,
      favoriteMatch: () => undefined,
      toggleFavorite: () => {},
    },
    archiveChat: async () => {},
    unlinkChat: async () => {},
    menuProps: {
      confirmArchiveBot: () => {},
      confirmLeaveTask: () => {},
      changeGroupPhoto: () => {},
    },
  }) as ReactElement<{ editBot: (botId: string) => void }>

  element.props.editBot('bot')
  element.props.editBot('other')
  assert.equal(calls[0]?.[3], true)
  assert.equal(calls[1]?.[3], false)
  assert.equal(calls[0]?.[1], 'bot')
})
