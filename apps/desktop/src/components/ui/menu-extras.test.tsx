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

const { Menu } = await import('@base-ui/react/menu')
const { MenuSubmenuTrigger } = await import('./menu-extras')
const { createRoot } = await import('react-dom/client')

// A submenu that closed under a resting pointer: the pointer is still on the row, so no new
// mouseenter arrives, and a press has to be enough to open it again.
test('a press on a row the pointer never left opens its submenu', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(
      createElement(
        Menu.Root,
        { defaultOpen: true },
        createElement(
          Menu.Portal,
          null,
          createElement(
            Menu.Positioner,
            null,
            createElement(
              Menu.Popup,
              null,
              createElement(
                Menu.SubmenuRoot,
                null,
                createElement(MenuSubmenuTrigger, null, 'Studio Mac'),
                createElement(
                  Menu.Portal,
                  null,
                  createElement(Menu.Positioner, null, createElement(Menu.Popup, null, 'runtimes')),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  )
  const row = dom.document.querySelector('[aria-haspopup="menu"]') as InstanceType<
    typeof dom.HTMLElement
  >
  const fire = (target: typeof row, type: string) =>
    act(async () => {
      const init = { bubbles: true, button: 0, pointerType: 'mouse', movementX: 5 }
      const Event = type.startsWith('pointer') ? dom.PointerEvent : dom.MouseEvent

      target.dispatchEvent(new Event(type, init))
      await new Promise((resolve) => setTimeout(resolve, 250))
    })

  // The pointer has moved in the parent menu, as it has for anyone who reached the row by mouse.
  await fire(dom.document.querySelector('[role="menu"]') as typeof row, 'mousemove')
  assert.equal(row.getAttribute('aria-expanded'), 'false')
  await fire(row, 'pointerdown')
  await fire(row, 'mousedown')
  assert.equal(row.getAttribute('aria-expanded'), 'true')
  await act(() => root.unmount())
  container.remove()
})
