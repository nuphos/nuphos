import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement } from 'react'

import type { AtlasTeam } from '../../types'

const KEPT = '0123456789abcdef01234567'
const REMOVED = '89abcdef0123456789abcdef'

const team = (id: string, name: string) => ({ id, name }) as AtlasTeam
const nothing = () => null
const forbidden = () =>
  new Error(
    `__ATLAS_API_ERROR__${JSON.stringify({ message: 'You are not a member of this team', code: 'forbidden' })}`,
  )

// #6640: another admin removing this account left its workspace polling the
// team with 403s, never showing that the team was gone.
test('a team that refuses this account is listed again and left', async () => {
  const { Window } = await import('happy-dom')
  const dom = new Window()
  const listings: AtlasTeam[][] = [
    [team(REMOVED, 'Acme'), team(KEPT, 'Globex')],
    [team(KEPT, 'Globex')],
  ]
  let listed = 0
  const values = {
    window: Object.assign(dom, {
      api: {
        atlasListTeams: async () => listings[Math.min(listed++, listings.length - 1)],
        agentListChannelMentions: async () => {
          throw forbidden()
        },
      },
    }),
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { api } = await import('../../api')
  const { createWorkspaceState, selectScope } = await import('./store/workspaceState')
  const { createWorkspaceStore } = await import('./store/workspaceStore')
  const { useWorkspaceTeams } = await import('./useWorkspaceTeams')
  const store = createWorkspaceStore({
    ...createWorkspaceState(),
    teamScope: { kind: 'team', teamId: REMOVED },
  })
  let teams: AtlasTeam[] = []
  const Shell = () => {
    useWorkspaceTeams({
      setTeams: (next: AtlasTeam[]) => {
        teams = next
      },
      workspaceStore: store,
      workspaceActions: store.actions,
      setError: nothing,
      setTeamsLoading: nothing,
      setBackendUnreachable: nothing,
      backendRetryTimerRef: { current: null },
      loadTeamsTokenRef: { current: 0 },
      setTeamsLoaded: nothing,
      updateActiveTab: nothing,
    } as never)

    return null
  }
  const root = createRoot(dom.document.createElement('div') as unknown as HTMLElement)
  const poll = () => act(() => api.agentListChannelMentions(REMOVED).catch(nothing))

  try {
    await act(async () => root.render(createElement(Shell)))
    assert.equal(listed, 1)
    assert.equal(selectScope(store.getState())?.teamId, REMOVED)

    await poll()
    assert.equal(listed, 2, 'a refused poll lists the teams again')
    assert.deepEqual(
      teams.map((t) => t.id),
      [KEPT],
    )
    assert.equal(selectScope(store.getState())?.teamId, KEPT, 'the workspace leaves the team')

    await poll()
    await poll()
    assert.equal(listed, 2, 'a burst of refusals lists the teams once')
  } finally {
    await act(async () => root.unmount())
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    await dom.happyDOM.close()
  }
})
