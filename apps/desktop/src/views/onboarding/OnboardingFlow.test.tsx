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

type Consent = { version: string; accepted: boolean }

// What the backend says about this account's AI consent, and what saving it answers.
let read: () => Promise<Consent> = async () => ({ version: '1', accepted: false })
let save: () => Promise<Consent> = async () => ({ version: '1', accepted: true })
const saved: boolean[] = []

mock.module('../../api', () => ({
  api: {
    authAIConsent: () => read(),
    authSetAIConsent: (accepted: boolean) => {
      saved.push(accepted)

      return save()
    },
    appOpenExternal: async () => {},
  },
}))
mock.module('../../app/accounts', () => ({ requestAddAccount: () => {} }))
mock.module('./tour/CloudTour', () => ({
  CloudTour: () => createElement('div', null, 'Tour for Richard Hendricks'),
}))

const { OnboardingFlow } = await import('./OnboardingFlow')
const { createRoot } = await import('react-dom/client')

const TOUR = /Tour for Richard Hendricks/
const NOTICE = /Before you use AI agents/

async function render() {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () =>
    root.render(
      createElement(OnboardingFlow, {
        dismissable: false,
        onClose: () => {},
        onCreateWorkspace: async () => ({ id: 'team-pied-piper' }) as never,
        onFinish: () => {},
      }),
    ),
  )
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (each) => (each as unknown as HTMLElement).textContent === label,
    ) as unknown as HTMLElement | undefined

  return {
    text: () => container.textContent ?? '',
    click: (label: string) =>
      act(async () => {
        const target = button(label)

        assert.ok(target, `a "${label}" button`)
        target.click()
      }),
    unmount: () => act(() => root.unmount()),
  }
}

test('without consent the AI notice shows and the tour does not', async () => {
  read = async () => ({ version: '1', accepted: false })
  const flow = await render()

  try {
    assert.match(flow.text(), NOTICE)
    assert.doesNotMatch(flow.text(), TOUR)
  } finally {
    await flow.unmount()
  }
})

test('Agree and continue saves consent, and only then opens the tour', async () => {
  read = async () => ({ version: '1', accepted: false })
  save = async () => ({ version: '1', accepted: true })
  saved.length = 0
  const flow = await render()

  try {
    await flow.click('Agree and continue')
    assert.deepEqual(saved, [true])
    assert.match(flow.text(), TOUR)
    assert.doesNotMatch(flow.text(), NOTICE)
  } finally {
    await flow.unmount()
  }
})

test('a save the backend does not accept, or that fails, keeps the notice up', async () => {
  read = async () => ({ version: '1', accepted: false })
  save = async () => ({ version: '2', accepted: false })
  const flow = await render()

  try {
    await flow.click('Agree and continue')
    assert.match(flow.text(), /Please update Nuphos to read the latest AI notice\./)
    assert.doesNotMatch(flow.text(), TOUR)

    save = async () => {
      throw new Error('Hooli firewall said no')
    }
    await flow.click('Agree and continue')
    assert.match(flow.text(), /Hooli firewall said no/)
    assert.doesNotMatch(flow.text(), TOUR)
  } finally {
    await flow.unmount()
  }
})

test('an account that already agreed goes straight to the tour', async () => {
  read = async () => ({ version: '1', accepted: true })
  const flow = await render()

  try {
    assert.match(flow.text(), TOUR)
    assert.doesNotMatch(flow.text(), NOTICE)
  } finally {
    await flow.unmount()
  }
})

test('a failed consent check blocks the tour until a retry succeeds', async () => {
  read = async () => {
    throw new Error('Pied Piper backend unreachable')
  }
  const flow = await render()

  try {
    assert.match(flow.text(), /Pied Piper backend unreachable/)
    assert.doesNotMatch(flow.text(), TOUR)
    assert.doesNotMatch(flow.text(), NOTICE)

    read = async () => ({ version: '1', accepted: false })
    await flow.click('Retry loading consent')
    assert.match(flow.text(), NOTICE)
    assert.doesNotMatch(flow.text(), TOUR)
  } finally {
    await flow.unmount()
  }
})
