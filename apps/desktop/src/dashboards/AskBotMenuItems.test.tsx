import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AskableBot } from './askBot'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/dashboards/AskBotMenuItems.test.tsx

// Plain elements in place of the menu, so every item and the submenu's content render at once.
const item =
  (role: string) =>
  ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) =>
    createElement('div', { role, onClick }, children)

mock.module('../components/ui/menu', () => ({
  MenuItem: item('menuitem'),
  MenuSubmenu: item('group'),
  MenuSubmenuTrigger: item('heading'),
  MenuContent: item('menu'),
}))
mock.module('../components/agent/AgentAvatar', () => ({ AgentAvatar: () => null }))
mock.module('../components/Toolbar', () => ({
  SearchBox: ({ label }: { label: string }) => createElement('input', { 'aria-label': label }),
}))

const { AskBotMenuItems } = await import('./AskBotMenuItems')

async function render(element: ReturnType<typeof createElement>) {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(element))

  return { container, unmount: () => act(() => root.unmount()) }
}

const ignore = () => null
const bots = (n: number): AskableBot[] =>
  Array.from({ length: n }, (_, i) => ({ id: `bot-${i}`, name: `Bot ${i}` }))
const texts = (
  container: { querySelectorAll: (s: string) => Iterable<{ textContent: string | null }> },
  selector: string,
) => [...container.querySelectorAll(selector)].map((el) => el.textContent)

test('the remembered Bot is asked directly, and every Bot from the submenu', async () => {
  const asked: string[] = []
  const [ops, billing] = [
    { id: 'ops', name: 'Ops Bot' },
    { id: 'billing', name: 'Billing Bot' },
  ]
  const { container, unmount } = await render(
    createElement(AskBotMenuItems, {
      menu: { direct: billing, choices: [ops, billing] },
      onAsk: (bot: AskableBot) => asked.push(bot.id),
    }),
  )

  assert.deepEqual(texts(container, ':scope > [role="menuitem"]'), ['Ask Billing Bot'])
  assert.deepEqual(texts(container, '[role="heading"]'), ['Ask a Bot'])
  assert.deepEqual(texts(container, '[role="menu"] [role="menuitem"]'), ['Ops Bot', 'Billing Bot'])
  assert.equal(container.querySelector('input'), null)

  await act(() => (container.querySelector('[role="menuitem"]') as HTMLElement).click())
  await act(() =>
    (container.querySelector('[role="menu"] [role="menuitem"]') as HTMLElement).click(),
  )
  assert.deepEqual(asked, ['billing', 'ops'])
  await unmount()
})

test('with nothing remembered only the submenu shows', async () => {
  const { container, unmount } = await render(
    createElement(AskBotMenuItems, { menu: { direct: null, choices: bots(2) }, onAsk: ignore }),
  )

  assert.deepEqual(texts(container, ':scope > [role="menuitem"]'), [])
  assert.deepEqual(texts(container, '[role="heading"]'), ['Ask a Bot'])
  await unmount()
})

test('a single Bot is named directly, with no submenu', async () => {
  const [only] = bots(1)
  const { container, unmount } = await render(
    createElement(AskBotMenuItems, { menu: { direct: only, choices: [] }, onAsk: ignore }),
  )

  assert.deepEqual(texts(container, '[role="menuitem"]'), ['Ask Bot 0'])
  assert.equal(container.querySelector('[role="heading"]'), null)
  await unmount()
})

test('a long list of Bots gets a search box', async () => {
  const { container, unmount } = await render(
    createElement(AskBotMenuItems, { menu: { direct: null, choices: bots(9) }, onAsk: ignore }),
  )

  assert.equal(container.querySelector('input')?.getAttribute('aria-label'), 'Search Bots')
  await unmount()
})

test("typing in the search box is the query, not the menu's typeahead", async () => {
  const reached: string[] = []
  const { container, unmount } = await render(
    createElement(
      'div',
      { onKeyDown: (event: { key: string }) => reached.push(event.key) },
      createElement(AskBotMenuItems, { menu: { direct: null, choices: bots(9) }, onAsk: ignore }),
    ),
  )
  const input = container.querySelector('input') as unknown as HTMLElement
  const press = (key: string) =>
    act(() => {
      input.dispatchEvent(
        new (globalThis.window as unknown as typeof globalThis).KeyboardEvent('keydown', {
          key,
          bubbles: true,
        }),
      )
    })

  for (const key of ['b', ' ', 'Home', 'Backspace', 'Escape', 'ArrowDown']) await press(key)
  assert.deepEqual(reached, ['Escape', 'ArrowDown'])
  await unmount()
})
