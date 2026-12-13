import { describe, expect, test } from 'bun:test'

import { createDefaultAccess, canUseBinding } from '@/lib/byos/access'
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
 * match what the server enforces: the route-access.json level of its routes, and for rules a
 * handler checks on its own, the function that checks it.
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

const HANDLER_RULES: Partial<Record<TeamRoleCapabilityId, (role: TeamRole) => Promise<boolean>>> = {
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
      (row) => row.routes.length === 0 && !HANDLER_RULES[row.id],
    ).map((row) => row.id)

    expect(unchecked).toEqual([])
  })

  test('every route is gated at the row’s lowest role', () => {
    const wrong = TEAM_ROLE_CAPABILITIES.flatMap((row) =>
      row.routes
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
