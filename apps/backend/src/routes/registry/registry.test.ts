import { describe, expect, test } from 'bun:test'

import { atlasApiOperations } from '@/lib/api'

import { mergeAreas } from './merge-areas'
import { invalidRouteIds } from './route-ids'

import type { PolicyFor, RouteArea, RoutePolicy } from './types'

const boards = {
  'teams.boards.list': { method: 'get', path: '/teams/:teamId/boards' },
  'teams.boards.create': { method: 'post', path: '/teams/:teamId/boards' },
} as const satisfies RouteArea

const plans = {
  'agent.plans.list': { method: 'get', path: '/agent/plans' },
} as const satisfies RouteArea

describe('route ids', () => {
  test('accepts dotted camelCase ids', () => {
    expect(invalidRouteIds(['teams.boards.create', 'agentSessions.awsCredentials.get'])).toEqual([])
  })

  test('rejects other shapes', () => {
    const ids = ['boards', 'Teams.boards', 'teams.boards-create', 'teams..boards', 'teams.boards.']

    expect(invalidRouteIds(ids)).toEqual(ids)
  })

  test('existing OpenAPI operation ids already follow the format', () => {
    expect(invalidRouteIds(atlasApiOperations.map((operation) => operation.operationId))).toEqual(
      [],
    )
  })
})

describe('mergeAreas', () => {
  test('merges areas', () => {
    const routes = mergeAreas(boards, plans)

    expect(Object.keys(routes).sort((a, b) => a.localeCompare(b))).toEqual([
      'agent.plans.list',
      'teams.boards.create',
      'teams.boards.list',
    ])
    expect(routes['agent.plans.list'].path).toBe('/agent/plans')
  })

  test('rejects an id defined in two areas at runtime', () => {
    const areas: RouteArea[] = [boards, { 'teams.boards.list': boards['teams.boards.list'] }]

    expect(() => mergeAreas(...areas)).toThrow('Duplicate route ids: teams.boards.list')
  })

  test('rejects an id defined in two areas at compile time', () => {
    const again = { 'teams.boards.list': { method: 'get', path: '/teams/:teamId/b' } } as const

    // @ts-expect-error duplicate route id
    expect(() => mergeAreas(boards, again)).toThrow()
  })
})

describe('policy types', () => {
  test('a policy map must cover every route of its area, and only those', () => {
    const policies = {
      'teams.boards.list': { access: 'member', agents: { agent: 'allow' }, scope: 'team' },
      'teams.boards.create': { access: 'editor', scope: 'team' },
    } satisfies PolicyFor<typeof boards>

    // @ts-expect-error missing policy for teams.boards.create
    const missing: PolicyFor<typeof boards> = { 'teams.boards.list': policies['teams.boards.list'] }

    const checked: PolicyFor<typeof boards> = {
      ...policies,
      // @ts-expect-error excess policy for a route that does not exist
      'teams.boards.delete': { access: 'editor', scope: 'team' },
    }

    expect(Object.keys(policies)).toHaveLength(2)
    expect(missing).toBeDefined()
    expect(checked).toBeDefined()
  })

  test('scope must match the path params of every path', () => {
    const team: RoutePolicy<'/teams/:teamId/boards'> = { access: 'member', scope: 'team' }
    const conversation: RoutePolicy<'/agent/conversations/:sessionId'> = {
      access: 'user',
      scope: 'conversation',
    }
    // @ts-expect-error no :teamId in the path
    const noTeam: RoutePolicy<'/agent/plans'> = { access: 'user', scope: 'team' }
    const alias: RoutePolicy<'/teams/:teamId/usage' | '/usage'> = {
      access: 'member',
      // @ts-expect-error an alias without :teamId
      scope: 'team',
    }
    // @ts-expect-error an optional :teamId does not scope the route
    const optional: RoutePolicy<'/x/:teamId?'> = { access: 'member', scope: 'team' }

    expect([team, conversation, noTeam, alias, optional]).toHaveLength(5)
  })

  test('agent answers are a closed set', () => {
    const unknown: RoutePolicy = {
      access: 'user',
      scope: 'none',
      // @ts-expect-error not an answer or a Capability
      agents: { agent: 'boards.write' },
    }
    const known: RoutePolicy = {
      access: 'user',
      scope: 'none',
      agents: { agent: 'deny', run: 'allow', conversation: 'canonical' },
    }

    expect([unknown, known]).toHaveLength(2)
  })
})
