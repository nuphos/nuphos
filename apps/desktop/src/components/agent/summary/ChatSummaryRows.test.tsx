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

const { SummaryMenuRow } = await import('./ChatSummaryRows')
const { Menu } = await import('../../ui/menu')
const { createRoot } = await import('react-dom/client')

async function render(footer?: string) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        Menu,
        null,
        createElement(SummaryMenuRow, {
          icon: null,
          label: 'Runtime',
          footer: footer && createElement('span', { 'data-footer': '' }, footer),
        }),
      ),
    ),
  )

  return { container, unmount: () => act(() => root.unmount()) }
}

test('a footer sits inside the row button, so one hover and one click cover both', async () => {
  const { container, unmount } = await render('usage')

  try {
    const buttons = container.querySelectorAll('button')

    assert.equal(buttons.length, 1)
    assert.equal(container.querySelector('[data-footer]')?.closest('button'), buttons[0])
    assert.match(buttons[0].className, /hover:bg-state-hover/u)
    assert.match(buttons[0].className, /\bflex-col\b/u)
  } finally {
    await unmount()
  }
})

test('the footer is the button description, as its children are not exposed', async () => {
  const { container, unmount } = await render('usage')

  try {
    const button = container.querySelector('button')
    const described = dom.document.getElementById(button?.getAttribute('aria-describedby') ?? '')

    assert.ok(described)
    assert.equal(described.textContent, 'usage')
  } finally {
    await unmount()
  }
})

test('a row without a footer stays one fixed-height line', async () => {
  const { container, unmount } = await render()

  try {
    const button = container.querySelector('button')

    assert.match(button?.className ?? '', /\bh-7\b/u)
    assert.doesNotMatch(button?.className ?? '', /\bflex-col\b/u)
    assert.equal(button?.getAttribute('aria-describedby'), null)
  } finally {
    await unmount()
  }
})
