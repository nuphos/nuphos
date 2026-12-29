import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { GithubInstallation } from '../types'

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
const { createQueryClient } = await import('../lib/query/client')
const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
const { GithubRepoListView } = await import('./GithubRepoListView')
const { HetznerServersView } = await import('./HetznerViews')
const { LinodeInstancesView, LkeClustersView } = await import('./LinodeViews')

const refused = () =>
  Promise.reject(
    new Error(
      `Error invoking remote method 'atlas:list': Error: __ATLAS_API_ERROR__{"message":"Not allowed here","code":"forbidden"}`,
    ),
  )
const noop = () => {
  // Callbacks these tests do not look at.
}
const list = { teamId: 'team', filter: '', refreshKey: 0, onCount: noop }
const account = { ...list, accountId: 'account' }

let unmount = noop

afterEach(() => {
  act(() => unmount())
  dom.document.body.innerHTML = ''
})

for (const [name, method, view] of [
  ['Hetzner servers', 'atlasListHetznerServers', createElement(HetznerServersView, account)],
  ['Linode instances', 'atlasListLinodeInstances', createElement(LinodeInstancesView, account)],
  [
    'LKE clusters',
    'atlasListLkeClusters',
    createElement(LkeClustersView, { ...account, onUseCluster: noop }),
  ],
  [
    'GitHub repositories',
    'atlasListGithubRepositories',
    createElement(GithubRepoListView, {
      ...list,
      installation: { installationId: 1 } as GithubInstallation,
      onSelectRepo: noop,
    }),
  ],
] as const)
  test(`${name}: a refused list shows only the message from the server`, async () => {
    Reflect.set(dom, 'api', { [method]: refused })
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)
    // The app's own client: it does not retry a refusal that carries a code.
    const client = createQueryClient()

    unmount = () => root.unmount()
    await act(async () => {
      root.render(
        createElement(
          WorkspaceTabContext.Provider,
          { value: { tabId: 'tab', refreshKey: 0, pollTick: 0, isActive: true } },
          createElement(QueryClientProvider, { client }, view),
        ),
      )
    })
    // The refused read reaches the view on a later tick.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    assert.equal(dom.document.body.textContent, 'Not allowed here')
  })
