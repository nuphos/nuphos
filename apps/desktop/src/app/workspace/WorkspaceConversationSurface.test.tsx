import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

let receivedProps: Record<string, unknown> | undefined

mock.module('./WorkspaceSessionPane', () => ({
  WorkspaceSessionPane: (props: Record<string, unknown>) => {
    receivedProps = props

    return createElement('div', { 'data-testid': 'session-pane' })
  },
}))
mock.module('./WorkspaceDockPanels', () => ({ WorkspaceDockPanels: () => null }))
mock.module('./WorkspaceMainPage', () => ({ WorkspaceMainPage: () => null }))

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

const { createRoot } = await import('react-dom/client')
const { WorkspaceConversationSurface } = await import('./WorkspaceConversationSurface')

test('WorkspaceConversationSurface does not intercept Bot Task opens with parallel local state', async () => {
  receivedProps = undefined
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(() =>
      root.render(
        createElement(WorkspaceConversationSurface, {
          ws: {
            scope: { teamId: 'team' },
            selectedSessionId: 'bot-chat',
            mainPageOpen: false,
            mainPageTab: null,
            workspaceDockExpanded: false,
          } as never,
          user: { id: 'me', name: 'Me' } as never,
        }),
      ),
    )
    assert.ok(receivedProps, 'WorkspaceSessionPane rendered')
    assert.equal(
      receivedProps.onOpenTask,
      undefined,
      'Bot Task navigation must go through selectSession/surfaceHistory, not a parallel overlay',
    )
  } finally {
    await act(() => root.unmount())
    await dom.happyDOM.close()
  }
})
