import assert from 'node:assert/strict'

import { QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/ConnectorInfoView.test.tsx

let role = 'ADMINISTRATOR'
let offered = { add: false, disconnect: false }
let actions: string[] = []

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
  ConnectorInfoPage: (props: {
    addAction?: object
    connections: { canDisconnect: boolean; inAppActions: { label: string }[] }[]
  }) => {
    offered = { add: Boolean(props.addAction), disconnect: props.connections[0].canDisconnect }
    actions = props.connections[0].inAppActions.map((action) => action.label)

    return null
  },
}))

const { ConnectorInfoView } = await import('./ConnectorInfoView')
const { queryClient } = await import('../lib/query/client')

const noop = () => {
  /* Nothing here navigates. */
}

const VIEWERS = [
  ['ADMINISTRATOR', true],
  ['EDITOR', false],
  ['VIEWER', false],
] as const

/** Renders the view of one connection as each role, then hands over what the page was given. */
async function asEachRole(
  provider: 'aws' | 'instabox' | 'onprem-k8s',
  check: (viewer: string, allowed: boolean) => void,
) {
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

  for (const [viewer, allowed] of VIEWERS) {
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
            provider,
            connectorId: 'connection-1',
            refreshKey: 0,
            inAppActionsForConnection: () => [{ label: 'View resources', onOpen: noop }],
            onpremCluster: (id) => ({
              id,
              label: 'Example',
              endpoint: null,
              hasCredential: true,
              contextName: 'onprem/Example/cluster',
            }),
            disconnectActionForConnection: () => () => Promise.resolve(),
            onConnectionsChanged: noop,
            onOpenAgentChat: noop,
            onOpenSettingsSection: noop,
          }),
        ),
      )
    })
    check(viewer, allowed)
    await act(() => root.unmount())
  }
}

test('only an administrator is offered to add or disconnect a team connection', () =>
  asEachRole('aws', (viewer, allowed) => {
    assert.deepEqual(offered, { add: allowed, disconnect: allowed }, viewer)
  }))

for (const [provider, label] of [
  ['instabox', 'Replace key'],
  ['onprem-k8s', 'Manage access'],
] as const) {
  test(`only an administrator is offered ${label} on ${provider}`, () =>
    asEachRole(provider, (viewer, allowed) => {
      assert.deepEqual(actions, ['View resources', ...(allowed ? [label] : [])], viewer)
    }))
}
