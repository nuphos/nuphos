import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

mock.module('../../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => null }))
mock.module('../setup/runtimeScan', () => ({
  useScannedRuntimes: () => [],
  rescanRuntimes: async () => {},
}))
mock.module('./sequence', () => ({ useSequence: () => ({ revealed: true, takeOver: () => {} }) }))
mock.module('./TourLayout', () => ({
  TourLayout: (props: { actions: ReactNode }) => createElement('section', null, props.actions),
}))
mock.module('./BoxGiftModal', () => ({
  BoxGiftModal: ({ open }: { open: boolean }) =>
    open ? createElement('dialog', null, 'A free computer') : null,
}))

const { RuntimesPage } = await import('./RuntimesPage')
const { createRoot } = await import('react-dom/client')

async function pressNext(boxAvailable: boolean) {
  let next = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(RuntimesPage, {
        boxAvailable,
        onNext: () => {
          next += 1
        },
      }),
    ),
  )
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Next')!

  await act(async () => button.click())
  const offered = container.querySelector('dialog') !== null

  await act(() => root.unmount())
  container.remove()

  return { next, offered }
}

test('Next offers the free computer on a backend with Boxes', async () => {
  assert.deepEqual(await pressNext(true), { next: 0, offered: true })
})

test('Next moves on without offering a computer on a backend without Boxes', async () => {
  assert.deepEqual(await pressNext(false), { next: 1, offered: false })
})
