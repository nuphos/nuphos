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

/** What macOS answers on each read, in order; the last one repeats. An Error fails that read. */
let answers: ({ screen: boolean; accessibility: boolean } | null | Error)[] = []
let reads = 0
const asked: string[] = []

mock.module('../../../api', () => ({
  api: {
    appMacPermissions: async () => {
      reads += 1
      const answer = answers.length > 1 ? answers.shift() : answers[0]

      if (answer instanceof Error) throw answer

      return answer
    },
    appAskMacPermission: async (permission: string) => {
      asked.push(permission)
    },
    appRevealMacApp: async () => {
      asked.push('reveal')
    },
    appRelaunch: async () => {
      asked.push('relaunch')
    },
  },
}))
mock.module('./TourLayout', () => ({
  TourLayout: (props: { title: ReactNode; note?: ReactNode; actions: ReactNode; art: ReactNode }) =>
    createElement('section', null, props.title, props.art, props.note, props.actions),
}))

const { MacPermissionsPage } = await import('./MacPermissionsPage')
const { createRoot } = await import('react-dom/client')

async function render() {
  let next = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  const onNext = () => {
    next += 1
  }

  await act(() => root.render(createElement(MacPermissionsPage, { onNext })))
  const buttons = () => [...container.querySelectorAll('button')]
  const click = (label: string) => {
    const button = buttons().find((b) => b.textContent === label)

    assert.ok(button, `no ${label} button in ${container.textContent}`)

    return act(() => button.click())
  }

  return {
    container,
    buttons,
    click,
    next: () => next,
    unmount: () => act(() => root.unmount()),
  }
}

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

test('each Allow asks for its own grant, and the page reads them back until both are on', async () => {
  answers = [
    { screen: false, accessibility: false },
    { screen: true, accessibility: false },
    { screen: true, accessibility: true },
  ]
  reads = 0
  asked.length = 0
  const page = await render()

  assert.deepEqual(
    page.buttons().map((b) => b.textContent),
    ['Allow', 'Allow', 'Later'],
  )
  await page.click('Later')
  assert.equal(page.next(), 1)

  const [screen, accessibility] = page.buttons()

  await act(() => screen.click())
  await act(() => accessibility.click())
  assert.deepEqual(asked, ['screen', 'accessibility'])
  assert.match(page.container.textContent, /quit and reopen Nuphos/)

  await wait(2_200)
  assert.equal(reads, 3)
  assert.match(page.container.textContent, /This Mac is ready to be controlled/)
  await page.click('Continue')
  assert.equal(page.next(), 2)

  // Both on: no more reads.
  await wait(1_200)
  assert.equal(reads, 3)
  await page.unmount()
})

test('a Mac that already allowed both goes straight to Continue', async () => {
  answers = [{ screen: true, accessibility: true }]
  reads = 0
  const page = await render()

  assert.deepEqual(
    page.buttons().map((b) => b.textContent),
    ['Continue'],
  )
  assert.equal(reads, 1)
  await page.unmount()
})

test('when the grants cannot be read, Allow still works', async () => {
  answers = [null]
  asked.length = 0
  const page = await render()

  await act(() => page.buttons()[0].click())
  assert.deepEqual(asked, ['screen'])
  await page.unmount()
})

test('a failed read keeps reading, and leaving the page stops it', async () => {
  answers = [
    new Error('ipc'),
    { screen: false, accessibility: false },
    { screen: true, accessibility: true },
  ]
  reads = 0
  const page = await render()

  assert.deepEqual(
    page.buttons().map((b) => b.textContent),
    ['Allow', 'Allow', 'Later'],
  )
  await wait(2_200)
  assert.equal(reads, 3)
  assert.match(page.container.textContent, /This Mac is ready to be controlled/)
  await page.unmount()

  answers = [{ screen: false, accessibility: false }]
  reads = 0
  const left = await render()

  await left.unmount()
  await wait(1_200)
  assert.equal(reads, 1)
})

// #6842: Nuphos missing from the list, or a grant that waits for a restart, needs a way out.
test('after Allow, Screen Recording still off offers Finder and a restart', async () => {
  answers = [{ screen: false, accessibility: true }]
  asked.length = 0
  const page = await render()

  assert.doesNotMatch(page.container.textContent, /Don’t see Nuphos in the list/)
  await act(() => page.buttons()[0].click())
  assert.match(page.container.textContent, /drag Nuphos from Applications into the list/)
  assert.match(page.container.textContent, /click − to remove it/)
  // Quit and reopen is the main action, next to Later; Finder sits with the help.
  assert.deepEqual(
    page.buttons().map((b) => b.textContent),
    ['Allow', 'Show Nuphos in Finder', 'Later', 'Quit and reopen Nuphos'],
  )

  await page.click('Show Nuphos in Finder')
  await page.click('Quit and reopen Nuphos')
  assert.deepEqual(asked, ['screen', 'reveal', 'relaunch'])
  await page.unmount()
})

test('the Finder and restart help goes away once Screen Recording reads on', async () => {
  answers = [
    { screen: false, accessibility: false },
    { screen: true, accessibility: false },
  ]
  asked.length = 0
  const page = await render()

  await act(() => page.buttons()[0].click())
  assert.deepEqual(asked, ['screen'])
  assert.match(page.container.textContent, /Show Nuphos in Finder/)

  await wait(1_200)
  assert.doesNotMatch(page.container.textContent, /Show Nuphos in Finder/)
  assert.doesNotMatch(page.container.textContent, /Quit and reopen Nuphos/)
  await page.unmount()
})
