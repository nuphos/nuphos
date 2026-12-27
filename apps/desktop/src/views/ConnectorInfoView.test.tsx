import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/ConnectorInfoView.test.tsx

let role = 'ADMINISTRATOR'
let offered = { add: false, disconnect: false }

mock.module('../hooks/useTeamRole', () => ({ useTeamRole: () => role }))
mock.module('./connector-info/loadConnectorInfo', () => ({
  loadConnectorInfos: () =>
    Promise.resolve([{ id: 'connection-1', info: { name: 'Example', rows: [] } }]),
}))
mock.module('./cloud/team-home-bind-flow', () => ({ TeamHomeBindFlow: () => null }))
mock.module('./connector-info/DisconnectConnectorDialog', () => ({
  DisconnectConnectorDialog: () => null,
}))
mock.module('./connector-info/ConnectorInfoPage', () => ({
  ConnectorInfoPage: (props: { addAction?: object; connections: { canDisconnect: boolean }[] }) => {
    offered = { add: Boolean(props.addAction), disconnect: props.connections[0].canDisconnect }

    return null
  },
}))

const { ConnectorInfoView } = await import('./ConnectorInfoView')
const { queryClient } = await import('../lib/query/client')

const noop = () => {
  /* Nothing here navigates. */
}

test('only an administrator is offered to add or disconnect a team connection', async () => {
  const dom = new Window()

  Object.assign(dom, { api: {} })

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')

  for (const [viewer, allowed] of [
    ['ADMINISTRATOR', true],
    ['EDITOR', false],
    ['VIEWER', false],
  ] as const) {
    role = viewer
    const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)

    await act(async () => {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(ConnectorInfoView, {
            teamId: 'team-1',
            currentUserId: 'user-1',
            provider: 'aws',
            connectorId: 'connection-1',
            refreshKey: 0,
            inAppActionsForConnection: () => [],
            disconnectActionForConnection: () => () => Promise.resolve(),
            onConnectionsChanged: noop,
            onOpenAgentChat: noop,
            onOpenSettingsSection: noop,
          }),
        ),
      )
    })
    assert.deepEqual(offered, { add: allowed, disconnect: allowed }, viewer)
    await act(() => root.unmount())
  }
})
