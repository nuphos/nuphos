import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { addedProjects } from '../../lib/taskProjects'

import type { SidebarPage } from './swipe-gesture'
import type { ReactNode } from 'react'

let picked = 0

mock.module('../../api', () => ({
  api: {
    selectLocalFolder: async () => {
      picked++

      return ['/work/example']
    },
  },
}))
mock.module('../ui/toast', () => ({ toast: { apiError: () => {} } }))
mock.module('./NewChatButton', () => ({
  NewChatButton: () => createElement('button', { 'data-bot-add': true }),
}))
// The menu as plain elements: its items are always rendered.
mock.module('../ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ children, ...props }: { children: ReactNode }) =>
    createElement('button', { type: 'button', ...props }, children),
  MenuContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuItem: ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
    createElement('button', { type: 'button', role: 'menuitem', onClick }, children),
}))

test('the header "+" adds what the page holds, and nothing on the Inbox', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    navigator: dom.navigator,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { SidebarAddButton } = await import('./SidebarAddButton')
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const selected: string[] = []
  const teamId = 'header-add'
  const render = (page: SidebarPage) =>
    act(() =>
      root.render(
        createElement(SidebarAddButton, { page, teamId, onSelect: (key) => selected.push(key) }),
      ),
    )
  const botAddHidden = () =>
    container.querySelector('[data-bot-add]')!.parentElement!.classList.contains('hidden')
  const items = () => [...container.querySelectorAll('[role="menuitem"]')]
  const click = (label: string) =>
    act(async () =>
      (
        items().find((item) => item.textContent?.startsWith(label)) as unknown as HTMLElement
      ).click(),
    )

  try {
    await render(0)
    assert.equal(botAddHidden(), false)
    assert.equal(items().length, 0)

    await render(1)
    assert.equal(botAddHidden(), true)
    await click('New task')
    assert.deepEqual(selected, ['team.agent'])
    await click('Add project')
    assert.equal(picked, 1)
    assert.deepEqual(addedProjects(teamId), ['/work/example'])

    await render(2)
    assert.equal(botAddHidden(), true)
    assert.equal(items().length, 0)
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
