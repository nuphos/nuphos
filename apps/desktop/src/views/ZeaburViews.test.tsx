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

const { createRoot } = await import('react-dom/client')
const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
const { ZeaburProjectsView, ZeaburServersView } = await import('./ZeaburViews')

const wrapped = new Error(
  `Error invoking remote method 'atlas:list': Error: __ATLAS_API_ERROR__{"message":"Not allowed here","code":"forbidden"}`,
)

for (const [name, View, method] of [
  ['Projects', ZeaburProjectsView, 'atlasListZeaburProjects'],
  ['Servers', ZeaburServersView, 'atlasListZeaburServers'],
] as const) {
  test(`${name}: a list error is readable, stays through a poll and clears on success`, async () => {
    let answer: ((rows: unknown[]) => void) | undefined
    let calls = 0
    let count = -1

    Reflect.set(dom, 'api', {
      [method]: () => {
        calls += 1
        if (calls === 1) return Promise.reject(wrapped)

        return new Promise((resolve) => {
          answer = resolve
        })
      },
    })
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)
    const render = (pollTick: number) =>
      act(async () => {
        root.render(
          createElement(
            WorkspaceTabContext.Provider,
            { value: { tabId: 'tab', refreshKey: 0, pollTick, isActive: true } },
            createElement(View, {
              teamId: 'team',
              zeaburId: 'account',
              filter: '',
              refreshKey: 0,
              onCount: (n: number) => {
                count = n
              },
            }),
          ),
        )
      })

    await render(0)
    assert.equal(container.textContent, 'Not allowed here')

    await render(1)
    assert.equal(calls, 2)
    assert.equal(container.textContent, 'Not allowed here', 'while the poll is pending')

    await act(async () =>
      answer?.([{ id: 'one', name: 'web-app', status: null, region: null, createdAt: null }]),
    )
    assert.ok(!container.textContent?.includes('Not allowed here'))
    // The table virtualizes its rows, which have no height here: its header and count stand for them.
    assert.ok(container.textContent?.startsWith('Name'), 'the list replaces the error')
    assert.equal(count, 1)
    act(() => root.unmount())
  })
}
