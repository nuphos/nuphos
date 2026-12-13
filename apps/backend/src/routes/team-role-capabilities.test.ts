import { describe, expect, test } from 'bun:test'

import { createDefaultAccess, canUseBinding } from '@/lib/byos/access'
import { canAccessDatabaseConnection } from '@/lib/database-connections'
import { canCreateDashboard, canEditDashboard } from '@/lib/dashboards/visibility'
import { canManageTeamInstructions } from '@/lib/instructions/schema'
import { useIdentity } from '@/lib/test/doubles/identity'

import {
  roleReaches,
  TEAM_ROLE_CAPABILITIES,
  TEAM_ROLE_ORDER,
} from '../../../desktop/src/types/team-role-capabilities.ts'

import routeAccess from './route-access.json'

import type { TeamRole } from '../../../desktop/src/types/team.ts'
import type { TeamRoleCapabilityId } from '../../../desktop/src/types/team-role-capabilities.ts'

/**
 * The members screens explain each role from TEAM_ROLE_CAPABILITIES (#6839). Each row must
 * match what the server enforces for the routes listed for it here, and for rules a handler
 * checks on its own, the function that checks it. Only the listed routes and rules are
 * checked, not every route behind a capability.
 */
const OWNER = '64b5f1c2e4b0a1d2c3e4f5a1'
const MEMBER = '64b5f1c2e4b0a1d2c3e4f5a2'
const TEAM = '64b5f1c2e4b0a1d2c3e4f5a3'

let asRole: TeamRole = 'VIEWER'

useIdentity({ getTeamMembership: () => Promise.resolve({ role: asRole }) as never })

const { assertCanCreateTrigger } = await import('@/lib/agent/trigger-access')
const { requireEditorAccess } = await import('@/lib/agent/memory-native/tools-shared')

const declared = routeAccess as Record<string, string>

/** The route-access.json levels that admit exactly the roles from `minRole` up. */
const LEVELS: Record<TeamRole, readonly string[]> = {
  VIEWER: ['user', 'member'],
  EDITOR: ['editor'],
  ADMINISTRATOR: ['admin'],
}

/** Routes whose route-access.json level must be the row's lowest role. */
const ROUTES: Partial<Record<TeamRoleCapabilityId, readonly string[]>> = {
  'view-team': [
    'GET /teams/:teamId/members',
    'GET /teams/:teamId/boards',
    'GET /teams/:teamId/dashboards',
    'GET /teams/:teamId/aws-accounts',
  ],
  chat: ['POST /agent/chat'],
  'query-databases': [
    'GET /teams/:teamId/database-connections/:connectionId/catalog',
    'POST /teams/:teamId/database-connections/:connectionId/query/mongodb',
  ],
  'use-credentials': [
    'GET /teams/:teamId/aws-accounts/:accountId/credentials',
    'GET /teams/:teamId/aws-accounts/:accountId/clusters/:name/kubeconfig',
    'GET /teams/:teamId/onprem-clusters/:clusterId/kubeconfig',
    'GET /teams/:teamId/github-installations/:installationId/token',
    'GET /teams/:teamId/gitlab-bindings/:bindingId/token',
  ],
  'edit-shared-work': [
    'POST /teams/:teamId/boards',
    'PATCH /teams/:teamId/boards/:boardId',
    'POST /teams/:teamId/designs',
    'POST /teams/:teamId/architecture-diagrams',
    'PUT /teams/:teamId/architecture-diagrams/:diagramId',
  ],
  'change-databases': [
    'POST /teams/:teamId/database-connections/:connectionId/changes',
    'POST /teams/:teamId/database-connections/:connectionId/changes/:changeId/approve',
    'POST /teams/:teamId/database-connections/:connectionId/changes/:changeId/execute',
  ],
  'change-monitors': [
    'POST /teams/:teamId/betterstack-integrations/:integrationId/uptime/monitors',
    'POST /teams/:teamId/uptime-kuma-instances/:instanceId/monitors',
    'POST /teams/:teamId/uptime-kuma-instances/:instanceId/monitors/:monitorId/pause',
  ],
  'write-team-knowledge': ['POST /teams/:teamId/skills/promote'],
  'rename-team': ['PATCH /teams/:teamId', 'PUT /teams/:teamId/avatar'],
  'connect-integrations': [
    'POST /teams/:teamId/aws-accounts',
    'DELETE /teams/:teamId/aws-accounts/:accountId',
    'POST /teams/:teamId/github-installations',
    'POST /teams/:teamId/onprem-clusters',
    'POST /teams/:teamId/linear-workspaces/start-oauth',
    'POST /teams/:teamId/slack-installations/start-oauth',
    'POST /teams/:teamId/database-connections',
    'DELETE /teams/:teamId/database-connections/:connectionId',
  ],
  'manage-members': [
    'POST /teams/:teamId/invitations',
    'PATCH /teams/:teamId/members/:memberId',
    'DELETE /teams/:teamId/members/:memberId',
  ],
  'manage-team-settings': [
    'PUT /teams/:teamId/allowed-email-domains',
    'POST /teams/:teamId/webhooks',
    'POST /teams/:teamId/mcp-servers',
    'POST /teams/:teamId/agent-runtimes',
  ],
}

const HANDLER_RULES: Partial<Record<TeamRoleCapabilityId, (role: TeamRole) => Promise<boolean>>> = {
  // Every connection is created with memberAllowList ['*'] (database-connections/root.ts), and
  // the query and catalog routes admit whoever this lets through, using the stored credential.
  'query-databases': async (role) =>
    canAccessDatabaseConnection({ memberAllowList: ['*'] }, MEMBER, role),
  'use-credentials': async (role) => canUseBinding(createDefaultAccess(OWNER), MEMBER, role),
  'edit-shared-work': async (role) => {
    const viewer = { userId: MEMBER, role }

    return (
      canCreateDashboard(viewer, 'team') &&
      canEditDashboard({ createdBy: OWNER, visibility: 'team' }, viewer)
    )
  },
  'write-team-knowledge': async (role) => {
    asRole = role

    return canManageTeamInstructions(role) && (await requireEditorAccess(MEMBER, TEAM)).ok
  },
  'create-triggers': async (role) => {
    asRole = role

    return assertCanCreateTrigger({ userId: MEMBER, teamId: TEAM }).then(
      () => true,
      () => false,
    )
  },
}

describe('team role capabilities', () => {
  test('every row is checked against the server', () => {
    const unchecked = TEAM_ROLE_CAPABILITIES.filter(
      (row) => !ROUTES[row.id]?.length && !HANDLER_RULES[row.id],
    ).map((row) => row.id)

    expect(unchecked).toEqual([])
  })

  test('every server rule checked here has a row the members screens show', () => {
    const rows = new Set<string>(TEAM_ROLE_CAPABILITIES.map((row) => row.id))
    const ids = new Set([...Object.keys(ROUTES), ...Object.keys(HANDLER_RULES)])
    const missing = [...ids].filter((id) => !rows.has(id))

    expect(missing).toEqual([])
  })

  test('every route is gated at the row’s lowest role', () => {
    const wrong = TEAM_ROLE_CAPABILITIES.flatMap((row) =>
      (ROUTES[row.id] ?? [])
        .filter((route) => !LEVELS[row.minRole].includes(declared[route] ?? ''))
        .map((route) => `${row.id}: ${route} is ${declared[route] ?? 'not declared'}`),
    )

    expect(wrong).toEqual([])
  })

  test('handler rules admit exactly the roles from the row’s lowest role up', async () => {
    const wrong: string[] = []

    for (const row of TEAM_ROLE_CAPABILITIES) {
      const rule = HANDLER_RULES[row.id]

      if (!rule) continue
      for (const role of TEAM_ROLE_ORDER) {
        if ((await rule(role)) !== roleReaches(role, row.minRole)) wrong.push(`${row.id}: ${role}`)
      }
    }

    expect(wrong).toEqual([])
  })
})
