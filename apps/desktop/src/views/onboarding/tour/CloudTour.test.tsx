import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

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

// Page changes animate; happy-dom rejects a cancelled Web Animation, so framer-motion steps them in JS.
Reflect.deleteProperty(dom.Element.prototype, 'animate')

let listDevices: () => Promise<unknown> = () => new Promise(() => {})

mock.module('../../../api', () => ({ api: { boxListDevices: () => listDevices() } }))
mock.module('./AppDemoPage', () => ({
  AppDemoPage: ({ onNext }: { onNext: () => void }) =>
    createElement('button', { onClick: onNext }, 'Continue'),
}))
mock.module('./RuntimesPage', () => ({
  RuntimesPage: ({ boxAvailable }: { boxAvailable: boolean }) =>
    createElement('p', null, boxAvailable ? 'Boxes offered' : 'No Boxes'),
}))

const { CloudTour } = await import('./CloudTour')
const { createRoot } = await import('react-dom/client')

/** What the runtimes page is told about Boxes once the tour reaches it. */
async function runtimesPage() {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(CloudTour, {
        onCreateWorkspace: async () => assert.fail('not reached'),
        onFinish: () => assert.fail('not reached'),
      }),
    ),
  )
  const next = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Continue')!

  await act(async () => next.click())
  // The demo page fades out before the runtimes page comes in.
  for (let tries = 0; tries < 40 && !container.querySelector('p'); tries++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 25)))
  const told = container.querySelector('p')?.textContent

  await act(() => root.unmount())
  container.remove()

  return told
}

test('while the devices list is still loading, the tour offers Boxes as before', async () => {
  listDevices = () => new Promise(() => {})
  assert.equal(await runtimesPage(), 'Boxes offered')
})

test('when the devices list fails, the tour offers Boxes as before', async () => {
  listDevices = () => Promise.reject(new Error('backend unreachable'))
  assert.equal(await runtimesPage(), 'Boxes offered')
})

test('a backend that says it has no Boxes gets the tour without them', async () => {
  listDevices = async () => ({ devices: [], boxAvailable: false })
  assert.equal(await runtimesPage(), 'No Boxes')
})

test('a backend with Boxes gets the tour with them', async () => {
  listDevices = async () => ({ devices: [], boxAvailable: true })
  assert.equal(await runtimesPage(), 'Boxes offered')
})
