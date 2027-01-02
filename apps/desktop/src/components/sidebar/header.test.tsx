import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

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

Reflect.set(dom, 'api', { authListAccounts: async () => [] })

const { SidebarUserEntry } = await import('./header')
const { createRoot } = await import('react-dom/client')

async function openAvatarMenu(props: Record<string, unknown>) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(SidebarUserEntry, {
        compact: true,
        user: { name: 'Richard', email: 'richard@example.com' },
        onLogout: () => {},
        ...props,
      } as never),
    ),
  )
  await act(async () => {
    container.querySelector('button')!.click()
    await new Promise((resolve) => setTimeout(resolve, 30))
  })

  return { root, items: [...dom.document.querySelectorAll('[role="menuitem"]')] }
}

const label = (item: Element) =>
  item.textContent?.trim().replace(/^(Computers & runtimes|Team settings).*/, '$1')

test('avatar menu leads with the team switcher, then computers, settings, preferences', async () => {
  const actions: string[] = []
  const { root, items } = await openAvatarMenu({
    teamSegment: { label: 'Example workspace' },
    onOpenComputers: () => actions.push('computers'),
    onOpenTeamSettings: () => actions.push('settings'),
    onOpenMyPreferences: () => actions.push('preferences'),
  })

  try {
    const team = items.map(label)

    assert.deepEqual(team.slice(0, 4), [
      'Example workspace',
      'Computers & runtimes',
      'Team settings',
      'My preferences',
    ])
    assert.ok(items[1]?.querySelector('kbd'))
    assert.ok(items[2]?.querySelector('kbd'))
    await act(() => (items[1] as unknown as HTMLElement).click())
    assert.deepEqual(actions, ['computers'])
  } finally {
    await act(() => root.unmount())
  }
})

test('avatar menu without a team only offers create or join', async () => {
  const { root, items } = await openAvatarMenu({ onCreateTeam: () => {} })

  try {
    assert.equal(label(items[0]!), 'Create or join team')
    assert.ok(!items.some((item) => /Team settings|Computers/.test(item.textContent ?? '')))
  } finally {
    await act(() => root.unmount())
  }
})

test('avatar menu shows an inert skeleton in the team row while teams load and keeps the other entries', async () => {
  const { root, items } = await openAvatarMenu({
    teamLoading: true,
    onCreateTeam: () => {},
    onOpenTeamSettings: () => {},
  })

  try {
    assert.ok(dom.document.querySelector('[aria-busy="true"]'))
    assert.ok(!items.some((item) => /Create or join team/.test(item.textContent ?? '')))
    assert.ok(items.some((item) => /Team settings/.test(item.textContent ?? '')))
  } finally {
    await act(() => root.unmount())
  }
})

test('avatar menu offers Hide sidebar and Stats', async () => {
  const actions: string[] = []
  const { root, items } = await openAvatarMenu({
    onHideSidebar: () => actions.push('hide'),
    onOpenStats: () => actions.push('stats'),
  })

  try {
    const hide = items.find((item) => /Hide sidebar/.test(item.textContent ?? ''))

    assert.ok(hide?.querySelector('kbd'))
    assert.ok(items.some((item) => item.textContent === 'Stats'))
    await act(() => (hide as unknown as HTMLElement).click())
    assert.deepEqual(actions, ['hide'])
  } finally {
    await act(() => root.unmount())
  }
})
