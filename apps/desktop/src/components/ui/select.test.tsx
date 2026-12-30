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

const { AppSelect } = await import('./select')
const { capCenterClass } = await import('./input-group')
const { createRoot } = await import('react-dom/client')

// Trimming a box to its letters takes the baseline of its first line. With a picture on that
// line the baseline is the picture's bottom edge, and the whole value sits about 4px too high.
test('an option icon shows in the trigger and the list, outside the text trimmed to its letters', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const icon = createElement('img', { alt: '', src: 'data:,' })

  await act(() =>
    root.render(
      createElement(AppSelect, {
        value: 'a',
        onValueChange: () => {},
        options: [
          { value: 'a', label: 'Example Bot', icon },
          { value: 'b', label: 'Other Bot', icon },
        ],
      }),
    ),
  )
  const trigger = container.querySelector('[role=combobox]')
  const trimmed = [...(trigger?.querySelectorAll('*') ?? [])].filter((element) =>
    element.classList.contains(capCenterClass),
  )

  assert.deepEqual(
    trimmed.map((element) => element.innerHTML),
    ['Example Bot'],
  )
  assert.equal(trigger?.querySelectorAll('img').length, 1)

  await act(async () => {
    ;(trigger as unknown as HTMLElement).click()
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  const items = [...dom.document.querySelectorAll('[role=option]')]

  assert.deepEqual(
    items.map((item) => [item.textContent, item.querySelectorAll('img').length]),
    [
      ['Example Bot', 1],
      ['Other Bot', 1],
    ],
  )

  await act(() => root.unmount())
})
