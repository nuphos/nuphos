import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

mock.module('../hooks/useCurrentUser', () => ({ useCurrentUser: () => null }))
mock.module('../hooks/useWorkspaceTab', () => ({
  useWorkspaceTab: () => ({ tabId: 'tab-1', isActive: false }),
}))
mock.module('./browser/BrowserExtensions', () => ({ BrowserExtensions: () => null }))

test('a page that closes itself closes its tab, with the latest handler (#9646)', async () => {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const { createRoot } = await import('react-dom/client')
  const { BrowserView } = await import('./BrowserView')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as Element)
  const closed: string[] = []
  const render = (name: string) =>
    act(async () =>
      root.render(
        createElement(BrowserView, {
          teamId: 'team-1',
          url: 'http://127.0.0.1/compose',
          onClose: () => closed.push(name),
        }),
      ),
    )

  await render('first')
  const view = container.querySelector('webview')

  assert.ok(view)
  await render('second')
  // A new handler must not recreate the webview, which would reload the page.
  assert.equal(container.querySelector('webview'), view)
  assert.deepEqual(closed, [])

  await act(async () => void view.dispatchEvent(new dom.Event('close')))
  assert.deepEqual(closed, ['second'])

  await act(async () => root.unmount())
})
