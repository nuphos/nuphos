import { describe, expect, test } from 'bun:test'

import { routes } from '@/generated/route-registry'
import { cliTokenDenied } from '@/lib/identity/cli-token-access'

import { conversationTeamApiRoute, dashboardPanelTeamApiRoute } from './conversation-api-routes'

test('allows only Slack channel mapping management for ordinary conversation principals', () => {
  for (const [method, path] of [
    ['GET', '/slack/mappings'],
    ['PUT', '/slack/mappings'],
    ['POST', '/slack/mappings/T1/C1/bots'],
    ['DELETE', '/slack/mappings/T1/C1/bots/bot-1'],
    ['DELETE', '/slack/mappings/T1/C1'],
  ] as const) {
    expect(conversationTeamApiRoute(method, path)).toBe('canonical')
    expect(dashboardPanelTeamApiRoute(method, path)).toBeNull()
  }
  expect(conversationTeamApiRoute('POST', '/slack/mappings')).toBeNull()
  expect(conversationTeamApiRoute('GET', '/slack/user-mappings')).toBeNull()
})

test('Firebase reads use selected-session handlers without allowing binding or resource writes', () => {
  for (const resource of ['project', 'apps']) {
    expect(conversationTeamApiRoute('GET', `/gcp-projects/project-1/firebase/${resource}`)).toBe(
      'session',
    )
    for (const method of ['POST', 'PUT', 'DELETE']) {
      expect(
        conversationTeamApiRoute(method, `/gcp-projects/project-1/firebase/${resource}`),
      ).toBeNull()
    }
  }
  expect(conversationTeamApiRoute('GET', '/gcp-projects/project-1/firebase/users')).toBeNull()
})

describe('conversation member reads', () => {
  test('routes member list and ID reads to canonical handlers', () => {
    expect(conversationTeamApiRoute('GET', '/members')).toBe('canonical')
    expect(conversationTeamApiRoute('GET', '/members/member-1')).toBe('canonical')
  })

  test('denies member writes and unrelated paths', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      for (const path of ['/members', '/members/member-1']) {
        expect(conversationTeamApiRoute(method, path)).toBeNull()
      }
    }
    for (const path of ['/members/', '/members/member-1/role', '/memberships', '/']) {
      expect(conversationTeamApiRoute('GET', path)).toBeNull()
    }
    expect(dashboardPanelTeamApiRoute('GET', '/members/member-1')).toBeNull()
  })
})

describe('conversation Discord access', () => {
  test('routes reads, posting and reacting to the canonical handlers', () => {
    expect(conversationTeamApiRoute('GET', '/discord')).toBe('canonical')
    expect(conversationTeamApiRoute('GET', '/discord/channels/1/messages')).toBe('canonical')
    expect(conversationTeamApiRoute('GET', '/discord/search')).toBe('canonical')
    expect(conversationTeamApiRoute('POST', '/discord/channels/1/messages')).toBe('canonical')
    expect(
      conversationTeamApiRoute('PUT', '/discord/channels/1/messages/2/reactions/%E2%9C%85'),
    ).toBe('canonical')
  })

  test('denies other writes, installation management and dashboard panels', () => {
    expect(conversationTeamApiRoute('DELETE', '/discord/channels/1/messages/2')).toBeNull()
    expect(conversationTeamApiRoute('POST', '/discord/channels/1/messages/2')).toBeNull()
    expect(conversationTeamApiRoute('PUT', '/discord-installations/channels/1')).toBeNull()
    expect(dashboardPanelTeamApiRoute('GET', '/discord')).toBeNull()
  })
})

describe('conversation design canvas', () => {
  test('routes the design API to its canonical handlers', () => {
    expect(conversationTeamApiRoute('GET', '/designs')).toBe('canonical')
    expect(conversationTeamApiRoute('POST', '/designs')).toBe('canonical')
    expect(conversationTeamApiRoute('GET', '/designs/design-1/stamp')).toBe('canonical')
    expect(conversationTeamApiRoute('POST', '/designs/design-1/ops')).toBe('canonical')
  })

  test('keeps dashboard panels and look-alike paths out', () => {
    expect(dashboardPanelTeamApiRoute('GET', '/designs')).toBeNull()
    expect(conversationTeamApiRoute('GET', '/designs-export')).toBeNull()
  })
})

describe('dashboardPanelTeamApiRoute', () => {
  test('vends selected credentials through the session handlers', () => {
    expect(dashboardPanelTeamApiRoute('GET', '/aws-accounts/123456789012/credentials')).toBe(
      'session',
    )
    expect(dashboardPanelTeamApiRoute('GET', '/gcp-projects/p-1/credentials')).toBe('session')
  })

  test('reads connector metadata, usage and dashboards canonically', () => {
    expect(dashboardPanelTeamApiRoute('GET', '/aws-accounts')).toBe('canonical')
    expect(dashboardPanelTeamApiRoute('GET', '/usage')).toBe('canonical')
    expect(dashboardPanelTeamApiRoute('GET', '/billing/usage')).toBe('canonical')
    expect(dashboardPanelTeamApiRoute('GET', '/dashboards/dash-1')).toBe('canonical')
    expect(dashboardPanelTeamApiRoute('GET', '/cost-dashboards/dash-1')).toBe('canonical')
  })

  test('denies every write and everything outside the panel read set', () => {
    expect(dashboardPanelTeamApiRoute('POST', '/dashboards')).toBeNull()
    expect(dashboardPanelTeamApiRoute('POST', '/cost-dashboards')).toBeNull()
    expect(dashboardPanelTeamApiRoute('POST', '/tailscale-clients/c-1/tailnet-sessions')).toBeNull()
    expect(dashboardPanelTeamApiRoute('PATCH', '/uptime-kuma-instances/i-1/monitors/1')).toBeNull()
    expect(
      dashboardPanelTeamApiRoute('POST', '/grafana-instances/g-1/proxy/api/ds/query'),
    ).toBeNull()
    expect(
      dashboardPanelTeamApiRoute('POST', '/sonarqube-integrations/sq-1/proxy/api/issues/assign'),
    ).toBeNull()
    expect(dashboardPanelTeamApiRoute('GET', '/knowledge')).toBeNull()
    expect(dashboardPanelTeamApiRoute('GET', '/agent-triggers')).toBeNull()
    expect(dashboardPanelTeamApiRoute('GET', '/billing')).toBeNull()
    expect(dashboardPanelTeamApiRoute('GET', '/members')).toBeNull()
  })
})

test('Monid usage and proxy reach their canonical handlers but not dashboard panels', () => {
  expect(conversationTeamApiRoute('GET', '/monid/usage')).toBe('canonical')
  expect(conversationTeamApiRoute('POST', '/monid/proxy/v1/run')).toBe('canonical')
  expect(conversationTeamApiRoute('GET', '/monid')).toBeNull()
  expect(dashboardPanelTeamApiRoute('POST', '/monid/proxy/v1/run')).toBeNull()
})

test('allows Boards CRUD and the existing team stream for ordinary conversation principals', () => {
  for (const [method, path] of [
    ['GET', '/boards'],
    ['POST', '/boards'],
    ['GET', '/boards/board/items'],
    ['POST', '/boards/board/items'],
    ['PATCH', '/boards/board/items/item'],
    ['DELETE', '/boards/board/items/item'],
    ['PATCH', '/boards/board'],
    ['DELETE', '/boards/board'],
    ['PUT', '/boards/board/position'],
    ['PUT', '/boards/board/pin'],
    ['DELETE', '/boards/board/pin'],
    ['PUT', '/board-folders/folder/position'],
    ['GET', '/agent-changes'],
  ] as const) {
    expect(conversationTeamApiRoute(method, path)).toBe('canonical')
    expect(dashboardPanelTeamApiRoute(method, path)).toBeNull()
  }
  expect(conversationTeamApiRoute('POST', '/boards/board/wake')).toBeNull()
  expect(conversationTeamApiRoute('GET', '/boards-export')).toBeNull()
  expect(conversationTeamApiRoute('PUT', '/boards/board')).toBeNull()
  expect(conversationTeamApiRoute('PUT', '/boards/board/items/item/pin')).toBeNull()
})

test('Board runners are managed canonically but never from a script token', () => {
  for (const [method, path] of [
    ['GET', '/boards/board/runners'],
    ['GET', '/boards/board/runners/runner'],
    ['POST', '/boards/board/runners'],
    ['POST', '/boards/board/runners/runner/run'],
    ['PATCH', '/boards/board/runners/runner'],
    ['DELETE', '/boards/board/runners/runner'],
  ] as const) {
    expect(conversationTeamApiRoute(method, path)).toBe('canonical')
    expect(dashboardPanelTeamApiRoute(method, path)).toBeNull()
  }
  expect(conversationTeamApiRoute('PATCH', '/boards/board/runners')).toBeNull()
  expect(conversationTeamApiRoute('POST', '/boards/board/runners/runner/stop')).toBeNull()
})

test('an agent cannot wake a Bot from a Board, which takes a person confirming it', () => {
  for (const [method, path] of [
    ['GET', '/boards/board-1/wake'],
    ['POST', '/boards/board-1/wake'],
    ['GET', '/boards/board-1/wake/request-1'],
  ] as const) {
    expect(conversationTeamApiRoute(method, path)).toBeNull()
    expect(dashboardPanelTeamApiRoute(method, path)).toBeNull()
  }

  const { method, path } = routes['teams.boards.wake.create']

  for (const kind of ['agent', 'run'] as const) {
    expect(cliTokenDenied({ kind }, method.toUpperCase(), path)).toBeString()
    for (const read of ['teams.boards.wake.list', 'teams.boards.wake.get'] as const) {
      expect(
        cliTokenDenied({ kind }, routes[read].method.toUpperCase(), routes[read].path),
      ).toBeNull()
    }
  }
  expect(cliTokenDenied({ kind: 'personal' }, method.toUpperCase(), path)).toBeNull()
})
