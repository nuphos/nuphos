import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, createRef } from 'react'

import type { AgentConversation } from '../../../api'
import type { ContextMenuItem } from '../../ContextMenu'

const opened: string[][] = []

mock.module('../../channels/botChannel', () => ({
  openBotSettingsInApp: (...args: string[]) => {
    opened.push(args)

    return Promise.resolve(true)
  },
}))
mock.module('../../ContextMenu', () => ({
  ContextMenu: ({ items }: { items: ContextMenuItem[] }) =>
    createElement(
      'div',
      { role: 'menu' },
      items.map((item) =>
        'label' in item
          ? createElement(
              'button',
              { key: item.key, type: 'button', onClick: () => void item.onSelect() },
              item.label,
            )
          : null,
      ),
    ),
}))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { HistoryPageList } = await import('./historyPageList')
const { createRoot } = await import('react-dom/client')

async function archiveShown(conversation: Partial<AgentConversation>) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(
        createElement(HistoryPageList, {
          items: [
            {
              sessionId: 's-1',
              title: 'Release checklist',
              ...conversation,
            } as AgentConversation,
          ],
          loading: false,
          debouncedQuery: '',
          ownerId: null,
          historyScope: 'team',
          teamId: 't-1',
          openingSessionId: null,
          selectedSessionId: null,
          layout: 'page',
          selectedRowRef: createRef<HTMLDivElement>(),
          hasMore: false,
          sentinelRef: createRef<HTMLDivElement>(),
          loadingMore: false,
          loadMore: () => Promise.resolve(),
          onOpenConversation: () => null,
          onArchive: () => Promise.resolve(),
        }),
      ),
    )

    return container.querySelector('button[aria-label="Archive Task"]') !== null
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
}

test("a participant who is not the owner gets Archive on a teammate's Task in the team list", async () => {
  assert.equal(await archiveShown({ isOwner: false, canManage: false, canArchive: true }), true)
})

test('the server refusing archive hides it in the team list', async () => {
  assert.equal(await archiveShown({ isOwner: false, canManage: false, canArchive: false }), false)
})

test('Edit Bot on a History row opens that Bot’s settings', async () => {
  opened.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(
        createElement(HistoryPageList, {
          items: [
            {
              sessionId: 'bot-1',
              title: 'Ada',
              avatar: '07-ada',
              isOwner: true,
            } as AgentConversation,
          ],
          loading: false,
          debouncedQuery: '',
          ownerId: null,
          historyScope: 'mine',
          teamId: 't-1',
          openingSessionId: null,
          selectedSessionId: null,
          layout: 'page',
          selectedRowRef: createRef<HTMLDivElement>(),
          hasMore: false,
          sentinelRef: createRef<HTMLDivElement>(),
          loadingMore: false,
          loadMore: () => Promise.resolve(),
          onOpenConversation: () => null,
          onArchive: () => Promise.resolve(),
        }),
      ),
    )
    const row = container.querySelector('.group') as unknown as HTMLElement

    await act(() => {
      row.dispatchEvent(new dom.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    const edit = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Edit Bot',
    )

    assert.ok(edit, 'the History menu offers Edit Bot')
    await act(() => edit.click())
    assert.deepEqual(opened, [['t-1', 'bot-1']])
    assert.equal(container.querySelector('[role="dialog"]'), null)
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})
