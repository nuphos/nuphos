import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Window } from 'happy-dom'
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'

import { CollapsedSidebarControls } from './collapsed-header'
import { usePublishSidebarHeaderControls } from './collapsed-header-store'

import type { SidebarHeaderControls } from './collapsed-header-store'

test('the titlebar shows the sidebar header controls only while the sidebar is collapsed', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const descriptors = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const calls: string[] = []
  const controls: SidebarHeaderControls = {
    onSearch: () => calls.push('search'),
    stats: {
      teamId: 'team',
      active: 'team.agent',
      agentSessionId: null,
      onSelect: (key) => calls.push(key),
    },
    canGoBack: true,
    canGoForward: false,
    onBack: () => calls.push('back'),
  }

  function Publisher({ collapsed }: { collapsed: boolean }) {
    usePublishSidebarHeaderControls(collapsed, controls)

    return null
  }
  const render = (collapsed: boolean, sidebar = true) =>
    act(() =>
      root.render(
        createElement(
          Fragment,
          null,
          sidebar && createElement(Publisher, { collapsed }),
          createElement(CollapsedSidebarControls),
        ),
      ),
    )
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

  try {
    await render(false)
    assert.equal(button('Search'), null, 'the expanded sidebar keeps its controls')

    await render(true)
    for (const label of ['Search', 'Stats', 'Boards']) await act(() => button(label)!.click())
    assert.deepEqual(calls, ['search', 'team.home', 'team.boards'])
    assert.ok(container.querySelectorAll('button').length >= 5, 'Back and Forward come along')

    await render(true, false)
    assert.equal(button('Search'), null, 'an unmounted sidebar takes its controls back')
  } finally {
    await act(() => root.unmount())
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    await dom.happyDOM.close()
  }
})
