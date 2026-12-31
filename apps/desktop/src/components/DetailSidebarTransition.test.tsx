import assert from 'node:assert/strict'

import { afterEach, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useEffect, useState } from 'react'

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })
Object.defineProperty(globalThis, 'requestAnimationFrame', {
  configurable: true,
  value: (run: () => void) => setTimeout(run),
})
Object.defineProperty(globalThis, 'cancelAnimationFrame', {
  configurable: true,
  value: clearTimeout,
})
Object.assign(dom, { requestAnimationFrame, cancelAnimationFrame })

// Browsers skip a listener removed during the dispatch; happy-dom still calls it.
for (const target of [dom, dom.document] as unknown as EventTarget[]) {
  const add = target.addEventListener.bind(target)
  const remove = target.removeEventListener.bind(target)
  const subscribed = new Map<EventListener, EventListener>()

  target.addEventListener = (type: string, listener: EventListener) => {
    const call = (event: Event) => {
      if (subscribed.get(listener) === call) listener(event)
    }

    subscribed.set(listener, call)
    add(type, call)
  }
  target.removeEventListener = (type: string, listener: EventListener) => {
    remove(type, subscribed.get(listener) ?? listener)
    subscribed.delete(listener)
  }
}

const { flushSync } = await import('react-dom')
const { createRoot } = await import('react-dom/client')
const { DetailSidebarTransition } = await import('./DetailSidebarTransition')
const { Modal } = await import('./Modal')

const host = {} as { rerender: () => void; openDialog: () => void }
const renderHost = () => flushSync(() => host.rerender())

// The host closes the pane with an inline callback, new on every render.
function Host() {
  const [pane, setPane] = useState(true)
  const [dialog, setDialog] = useState(false)
  const [, setRender] = useState(0)

  useEffect(() => {
    Object.assign(host, {
      rerender: () => setRender((count) => count + 1),
      openDialog: () => setDialog(true),
    })
  })

  return createElement(
    'div',
    null,
    pane &&
      createElement(DetailSidebarTransition, {
        onClose: () => setPane(false),
        children: () => null,
      }),
    dialog &&
      createElement(Modal, {
        open: true,
        onClose: () => setDialog(false),
        title: 'Confirm',
        children: null,
      }),
  )
}

// Run after each test, so a failed assertion leaves no listener or pane to the next one.
const cleanups: (() => void)[] = []

// bun awaits a promise, not act's bare thenable.
afterEach(async () => {
  await act(async () => cleanups.splice(0).forEach((cleanup) => cleanup()))
})

async function mount() {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  cleanups.push(() => {
    root.unmount()
    container.remove()
  })
  await act(async () => root.render(createElement(Host)))

  return container
}

async function pressEscape() {
  await act(async () => {
    document.body.dispatchEvent(
      new dom.KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }) as never,
    )
  })
  // The pane leaves the tree once its slide-out has had time to finish.
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
}

// A chart's tooltip listens on the document, and the Settings page on the window. Either can
// render the host while the key is still being dispatched.
for (const name of ['document', 'window'] as const) {
  test(`Escape closes the pane when an earlier ${name} listener renders its host`, async () => {
    const target = name === 'window' ? window : document

    target.addEventListener('keydown', renderHost)
    cleanups.push(() => target.removeEventListener('keydown', renderHost))
    const container = await mount()

    await pressEscape()
    assert.equal(container.querySelector('aside'), null)
  })
}

test('a dialog opened over the pane takes Escape alone', async () => {
  const container = await mount()

  await act(async () => host.openDialog())
  await pressEscape()
  assert.equal(document.querySelector('[role="dialog"]'), null)
  assert.notEqual(container.querySelector('aside'), null)

  await pressEscape()
  assert.equal(container.querySelector('aside'), null)
})
