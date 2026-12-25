import assert from 'node:assert/strict'

import { afterAll, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()
const domGlobals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}
const originals = Object.keys(domGlobals).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
)

for (const [key, value] of Object.entries(domGlobals))
  Object.defineProperty(globalThis, key, { configurable: true, value })

// happy-dom does no layout: every scroller is 300px wide over 900px of table.
Object.defineProperties(dom.HTMLElement.prototype, {
  clientWidth: { configurable: true, get: () => 300 },
  scrollWidth: { configurable: true, get: () => 900 },
})

const { createRoot } = await import('react-dom/client')
const { MarkdownTable } = await import('./MarkdownTable')

afterAll(async () => {
  await dom.happyDOM.close()
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
})

test('the expanded table fades its right edge until it is scrolled to the end', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const body = dom.document.body as unknown as HTMLElement

  try {
    await act(async () =>
      root.render(
        createElement(
          MarkdownTable,
          null,
          createElement('tbody', null, createElement('tr', null, createElement('td', null, 'Ada'))),
        ),
      ),
    )
    const expand = Array.from(body.querySelectorAll('button')).find(
      (button) => button.textContent === 'Expand',
    )

    assert.ok(expand)
    await act(async () => expand.click())

    const scroller = body.querySelector<HTMLElement>('[role="dialog"] .md-table-scroll')

    assert.ok(scroller, 'the dialog holds the table in a scroller')
    assert.equal(scroller.hasAttribute('data-more'), true, 'more columns to the right')

    await act(async () => {
      scroller.scrollLeft = 600
      scroller.dispatchEvent(new dom.Event('scroll') as unknown as Event)
    })
    assert.equal(scroller.hasAttribute('data-more'), false, 'scrolled to the end')
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})
