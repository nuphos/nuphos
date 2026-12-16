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

const { SidebarHeaderBar, SidebarTeamSwitcher } = await import('./header')
const { createRoot } = await import('react-dom/client')

test('workspace menu opens computer management directly above the unchanged settings entries', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const actions: string[] = []

  try {
    await act(() =>
      root.render(
        createElement(SidebarTeamSwitcher, {
          loading: false,
          teamSegment: { label: 'Example workspace' },
          onOpenComputers: () => actions.push('computers'),
          onOpenSettings: () => actions.push('settings'),
          onOpenMyPreferences: () => actions.push('preferences'),
        }),
      ),
    )
    await act(async () => {
      container.querySelector('button')!.click()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    const items = [...dom.document.querySelectorAll('[role="menuitem"]')]

    assert.deepEqual(
      items.map((item) =>
        item.textContent?.trim().replace(/^(Computers & runtimes|Team settings).*/, '$1'),
      ),
      ['Computers & runtimes', 'Team settings', 'My preferences', 'Switch team'],
    )
    for (const item of items) assert.ok(item.querySelector('svg'))
    assert.ok(items[0]?.querySelector('kbd'))
    await act(() => (items[0] as unknown as HTMLElement).click())
    assert.deepEqual(actions, ['computers'])
  } finally {
    await act(() => root.unmount())
  }
})

test('sidebar header tightens trailing padding, leading button widths and history gap', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    const noop = () => undefined

    await act(() =>
      root.render(
        createElement(SidebarHeaderBar, {
          onToggleCollapse: noop,
          onSearch: noop,
          stats: {
            teamId: 'team',
            active: 'team.agent',
            agentSessionId: null,
            onSelect: noop,
          },
          canGoBack: true,
          canGoForward: false,
        }),
      ),
    )
    const row = container.firstElementChild as HTMLElement | null

    assert.ok(row?.className.includes('pl-3.5'), 'keeps leading pad aligned with collapsed toggle')
    assert.ok(row?.className.includes('pr-2'), 'tightens trailing padding')
    const leadGroup = row?.querySelector('.titlebar-lead-pad')

    assert.ok(leadGroup?.className.includes('[&_button]:w-7'), 'tightens leading buttons to 28px')
    const back = container.querySelector('[aria-label="Back"]')

    assert.ok(back?.parentElement?.className.includes('gap-0.5'), 'tightens history gap')
  } finally {
    await act(() => root.unmount())
  }
})
