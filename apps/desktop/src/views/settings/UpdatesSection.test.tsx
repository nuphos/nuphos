import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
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

let installs = 0
/** Every updaterCheck call: true for a click on Check for updates. */
const checks: boolean[] = []
let state: unknown = { kind: 'ready', version: '2.0.0', installerUrl: null }

// `api` calls through to the preload bridge.
Reflect.set(dom, 'api', {
  appGetVersion: () => Promise.resolve('1.0.0'),
  updaterCheck: (manual?: boolean) => {
    checks.push(manual === true)

    return Promise.resolve()
  },
  updaterGetAutoInstall: () => Promise.resolve({ enabled: true }),
  updaterInstall: () => {
    installs += 1

    return Promise.resolve()
  },
})
mock.module('../../components/useReadyUpdate', () => ({
  useUpdaterState: () => state,
}))

const { UpdatesSection } = await import('./UpdatesSection')
const { createRoot } = await import('react-dom/client')

const click = (element: Element | undefined) =>
  act(async () => {
    element?.dispatchEvent(new dom.MouseEvent('click', { bubbles: true }) as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

test('Restart asks first, and only Update in the dialog restarts', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(createElement(UpdatesSection))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const restart = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Restart',
    )

    await click(restart as unknown as Element)
    assert.equal(installs, 0)
    const dialog = dom.document.querySelector('[role="alertdialog"]')

    assert.match(dialog?.textContent ?? '', /Update ready/)
    assert.match(dialog?.textContent ?? '', /Bots and tasks on this computer stop/)
    const update = [...(dialog?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Update',
    )

    await click(update as unknown as Element)
    assert.equal(installs, 1)
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

test('on a self-hosted backend, opening the page asks nothing and a click checks', async () => {
  state = { kind: 'manual' }
  checks.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(createElement(UpdatesSection))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.match(
      container.querySelector('[role="status"]')?.textContent ?? '',
      /self-hosted backend, so it checks for updates only when you ask/,
    )
    // The page-open check is a background one, which main skips for a self-hosted backend.
    assert.deepEqual(checks, [false])
    const check = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Check for updates',
    )

    await click(check as unknown as Element)
    assert.deepEqual(checks, [false, true])
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

test('a copy that cannot update itself says so beside Check for updates', async () => {
  state = { kind: 'unavailable' }
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(createElement(UpdatesSection))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    assert.match(
      container.querySelector('[role="status"]')?.textContent ?? '',
      /can't update itself/,
    )
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

const SUBTITLE = 'Nuphos downloads updates in the background.'

async function renderIn(next: unknown) {
  state = next
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => {
    root.render(createElement(UpdatesSection))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  return {
    container,
    unmount: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

test('from a read-only volume, only the move-to-Applications guidance shows', async () => {
  for (const movable of [true, false]) {
    const { container, unmount } = await renderIn({ kind: 'read-only', movable })

    try {
      assert.match(container.querySelector('[role="status"]')?.textContent ?? '', /Applications/)
      assert.doesNotMatch(container.textContent ?? '', new RegExp(SUBTITLE))
      assert.doesNotMatch(container.textContent ?? '', /Install updates automatically/)
      assert.equal(container.querySelector('[role="switch"]'), null)
    } finally {
      await unmount()
    }
  }
})

test('outside a read-only volume, the subtitle and the auto-install toggle still show', async () => {
  for (const next of [
    { kind: 'idle' },
    { kind: 'up-to-date' },
    { kind: 'manual' },
    { kind: 'error' },
    { kind: 'ready', version: '2.0.0', installerUrl: null },
  ]) {
    const { container, unmount } = await renderIn(next)

    try {
      assert.match(container.textContent ?? '', new RegExp(SUBTITLE), next.kind)
      assert.match(container.textContent ?? '', /Install updates automatically/, next.kind)
      assert.notEqual(container.querySelector('[role="switch"]'), null, next.kind)
    } finally {
      await unmount()
    }
  }
})
