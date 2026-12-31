import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { WorkspaceBotsStart } from './WorkspaceBotsStart'

test('Bots has its own main-pane creation/import state without a Task composer', () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceBotsStart, {
      teamId: 'empty-team',
      firstBot: true,
      onOpen: () => {},
    }),
  )

  assert.ok(html.includes('Start with your first Bot'))
  assert.ok(html.includes('New Bot'))
  assert.ok(html.includes('Import from another app'))
  assert.ok(!html.includes('contenteditable'))
})

test('hiding and returning to Bots preserves its existing avatar and action nodes', async () => {
  const { Window } = await import('happy-dom')
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const onOpen = () => {}
  const render = (visible: boolean) =>
    act(() =>
      root.render(
        createElement(WorkspaceBotsStart, {
          teamId: 'empty-team',
          visible,
          onOpen,
        }),
      ),
    )

  try {
    await render(true)
    const avatar = container.querySelector('img')
    const action = container.querySelector('button')

    assert.ok(avatar)
    assert.ok(action)
    await render(false)
    assert.ok(container.querySelector('main')?.classList.contains('hidden'))
    assert.equal(container.querySelector('main')?.getAttribute('aria-hidden'), 'true')
    assert.equal(container.querySelector('img'), avatar)
    await render(true)
    assert.equal(container.querySelector('img'), avatar)
    assert.equal(container.querySelector('button'), action)
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})

test('a team with Bots sees a creation page rather than first-Bot onboarding', () => {
  const html = renderToStaticMarkup(
    createElement(WorkspaceBotsStart, {
      teamId: 'existing-bots',
      firstBot: false,
      onOpen: () => {},
    }),
  )

  assert.ok(!html.includes('Start with your first Bot'))
  assert.ok(html.includes('New Bot'))
  assert.ok(html.includes('Import from another app'))
})

test('until the Bots are listed the intro stays hidden, then its lines rise in', async () => {
  const { Window } = await import('happy-dom')
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const container = dom.document.createElement('div')
  const root = createRoot(container as unknown as HTMLElement)
  const render = (loaded: boolean) =>
    act(() =>
      root.render(createElement(WorkspaceBotsStart, { teamId: 'team', loaded, onOpen: () => {} })),
    )
  const frame = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  const shown = () => Boolean(container.querySelector('.t-stagger.is-shown .t-stagger-line'))

  try {
    await render(false)
    await frame()
    assert.ok(container.querySelector('.t-stagger'), 'the intro is a texts reveal')
    assert.equal(shown(), false, 'no New Bot intro before the Bots are listed')
    await render(true)
    await frame()
    assert.equal(shown(), true)
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
