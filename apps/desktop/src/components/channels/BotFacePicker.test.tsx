import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { BotAvatarFile } from '../../lib/botAvatars'

const picks: BotAvatarFile[] = []

mock.module('../agent/BotAvatarImage', () => ({ BotAvatarImage: () => null }))
mock.module('../ui/toast', () => ({ toast: { error: () => undefined, apiError: () => undefined } }))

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

function reduceMotion(reduce: boolean) {
  const media = (query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false
    },
    onchange: null,
  })

  dom.matchMedia = media as unknown as typeof dom.matchMedia
  window.matchMedia = media as unknown as typeof window.matchMedia
}

const { createRoot } = await import('react-dom/client')
const { BotFacePicker } = await import('./BotFacePicker')

async function render(reduce: boolean) {
  reduceMotion(reduce)
  picks.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(BotFacePicker, {
        file: '07-ada.svg',
        background: 'none',
        faces: ['05-rembrandt', '06-beethoven', '07-ada', '08-socrates', '09-frida'],
        onPick: (file) => {
          picks.push(file)
        },
        onUpload: async () => {},
      }),
    ),
  )

  return {
    container,
    async open() {
      const trigger = container.querySelector(
        '[aria-label="Change avatar"]',
      ) as unknown as HTMLElement

      await act(() => trigger.click())
    },
    async close() {
      const trigger = container.querySelector(
        '[aria-label="Change avatar"]',
      ) as unknown as HTMLElement

      await act(async () => {
        trigger.click()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    },
    async unmount() {
      await act(() => root.unmount())
    },
  }
}

test('the selected face is named, and a step is saved once when the picker closes', async () => {
  const view = await render(true)

  try {
    await view.open()
    const selected = dom.document.querySelector('[aria-current="true"]')

    assert.equal(selected?.getAttribute('aria-label'), 'Ada')
    assert.equal(selected?.getAttribute('tabindex'), '0')
    assert.equal(
      dom.document.querySelector('[aria-label="Next: Socrates"]') instanceof dom.HTMLElement,
      true,
    )
    assert.equal(
      dom.document.querySelector('[aria-label="Previous: Beethoven"]') instanceof dom.HTMLElement,
      true,
    )
    const next = dom.document.querySelector(
      '[aria-label="Next: Socrates"]',
    ) as unknown as HTMLElement

    await act(() => next.click())
    assert.deepEqual(picks, [])
    assert.equal(
      dom.document.querySelector('[aria-current="true"]')?.getAttribute('aria-label'),
      'Socrates',
    )
    assert.equal(dom.document.querySelector('[aria-live="polite"]')?.textContent, 'Socrates')
    await view.close()
    assert.deepEqual(picks, ['08-socrates.svg'])
  } finally {
    await view.unmount()
  }
})

test('arrow keys step the carousel, including when motion plays out', async () => {
  const view = await render(false)

  try {
    await view.open()
    const selected = dom.document.querySelector('[aria-current="true"]') as unknown as HTMLElement

    await act(() => {
      selected.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    assert.deepEqual(picks, [])
    const strip = dom.document.querySelector('.will-change-transform') as unknown as HTMLElement
    const ended = new dom.Event('transitionend', { bubbles: true })

    Object.defineProperty(ended, 'propertyName', { value: 'transform' })
    await act(() => strip.dispatchEvent(ended))
    assert.equal(dom.document.querySelector('[aria-live="polite"]')?.textContent, 'Socrates')
    await view.close()
    assert.deepEqual(picks, ['08-socrates.svg'])
  } finally {
    await view.unmount()
  }
})
