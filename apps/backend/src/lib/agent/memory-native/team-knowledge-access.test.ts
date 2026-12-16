import { describe, expect, test } from 'bun:test'

import { canManageTeamInstructions } from '@/lib/instructions/schema'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { NuphosTeamRole } from '@/lib/identity'

const MEMBER = '64b5f1c2e4b0a1d2c3e4f5a2'
const TEAM = '64b5f1c2e4b0a1d2c3e4f5a3'

let asRole: NuphosTeamRole = 'VIEWER'

useIdentity({ getTeamMembership: () => Promise.resolve({ role: asRole }) })

const { requireEditorAccess } = await import('./tools-shared')

const ALLOWED: Record<NuphosTeamRole, boolean> = {
  VIEWER: false,
  EDITOR: true,
  ADMINISTRATOR: true,
}

// Writing the team's instructions and memories is for Editors and Administrators, not Viewers.
describe('team knowledge write access', () => {
  test('team instructions admit Editors and Administrators only', () => {
    for (const [role, allowed] of Object.entries(ALLOWED) as [NuphosTeamRole, boolean][])
      expect([role, canManageTeamInstructions(role)]).toEqual([role, allowed])
  })

  test('team memory writes admit Editors and Administrators only', async () => {
    for (const [role, allowed] of Object.entries(ALLOWED) as [NuphosTeamRole, boolean][]) {
      asRole = role
      expect([role, (await requireEditorAccess(MEMBER, TEAM)).ok]).toEqual([role, allowed])
    }
  })
})
