import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/views/canvasListRoles.test.tsx

let role = 'ADMINISTRATOR'
let rows: object[] = []
let offered = { toolbar: false, emptyState: false, chatButton: false, rowMenu: false }

mock.module('../hooks/useTeamRole', () => ({ useTeamRole: () => role }))
mock.module('../hooks/useWorkspaceTab', () => ({ useWorkspaceTab: () => ({ isActive: true }) }))
mock.module('../hooks/useToolbarPrimaryAction', () => ({
  useToolbarPrimaryAction: (label: string | null) => {
    offered.toolbar = label !== null
  },
}))
mock.module('../components/EmptyState', () => ({
  EmptyState: (props: { primaryAction?: object; agentAction?: object }) => {
    offered.emptyState = Boolean(props.primaryAction)
    offered.chatButton = Boolean(props.agentAction)

    return null
  },
}))
mock.module('../components/Table', () => ({
  Table: (props: { onRowContextMenu?: object }) => {
    offered.rowMenu = Boolean(props.onRowContextMenu)

    return null
  },
}))
mock.module('../architecture/Canvas', () => ({ DiagramCanvas: () => null }))
mock.module('../design/canvas/DesignCanvas', () => ({ DesignCanvas: () => null }))

const dom = new Window()

Object.assign(dom, {
  api: {
    archListDiagrams: () => Promise.resolve(rows),
    designsList: () => Promise.resolve(rows),
    atlasListTeamMembers: () => Promise.resolve([]),
  },
})
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  localStorage: dom.localStorage,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { ArchitectureView } = await import('./ArchitectureView')
const { DesignsView } = await import('./DesignsView')

const ROLES = [
  ['ADMINISTRATOR', true],
  ['EDITOR', true],
  ['VIEWER', false],
] as const

for (const [name, View] of [
  ['Architecture', ArchitectureView],
  ['Designs', DesignsView],
] as const) {
  test(`${name} offers a Viewer no create button or row menu`, async () => {
    const { createRoot } = await import('react-dom/client')

    for (const [viewer, allowed] of ROLES) {
      role = viewer
      offered = { toolbar: false, emptyState: false, chatButton: false, rowMenu: false }

      for (const listed of [[], [{ id: 'example', name: 'Example' }]]) {
        rows = listed
        const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)

        await act(async () => {
          root.render(createElement(View, { teamId: 'team-1', refreshKey: 0 }))
        })
        await act(() => root.unmount())
      }
      assert.deepEqual(
        offered,
        { toolbar: allowed, emptyState: allowed, chatButton: allowed, rowMenu: allowed },
        viewer,
      )
    }
  })
}
