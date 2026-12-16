import { describe, expect, test } from 'bun:test'

import {
  describeChange,
  MIGRATION_EDITOR,
  namesOthers,
  planMemberList,
  restoredAccess,
} from './retire-binding-member-lists'

const then = new Date('2026-10-01T00:00:00Z')
const now = new Date('2026-12-16T00:00:00Z')
const access = (memberAllowList: string[], ownerUserId?: string) => ({
  memberAllowList,
  ...(ownerUserId ? { ownerUserId } : {}),
  updatedAt: then,
  updatedBy: 'u1',
})

describe('namesOthers', () => {
  test('is true only for a list naming someone besides its owner', () => {
    expect(namesOthers(access(['u1', 'u2'], 'u1'))).toBe(true)
    expect(namesOthers(access(['u2', 'u3']))).toBe(true)
    expect(namesOthers(access(['u1', 'u1'], 'u1'))).toBe(false)
    expect(namesOthers(access(['u2']))).toBe(false)
    expect(namesOthers(access(['*', 'u2'], 'u1'))).toBe(false)
    expect(namesOthers(undefined)).toBe(false)
  })
})

describe('planMemberList', () => {
  test('leaves private, team and unstored access alone', () => {
    expect(planMemberList(access(['u1'], 'u1'), now)).toBeNull()
    expect(planMemberList(access(['u1', 'u1'], 'u1'), now)).toBeNull()
    expect(planMemberList(access(['*']), now)).toBeNull()
    expect(planMemberList(access(['*'], 'u1'), now)).toBeNull()
    expect(planMemberList(undefined, now)).toBeNull()
  })

  test('leaves an empty list without an owner alone, since nobody can use it', () => {
    expect(planMemberList(access([]), now)).toBeNull()
  })

  test('records the one member of an older list as its owner and keeps the editor', () => {
    expect(planMemberList(access(['u2']), now)).toEqual({
      change: 'owner',
      access: {
        memberAllowList: ['u2'],
        ownerUserId: 'u2',
        updatedAt: then,
        updatedBy: 'u1',
        retiredMemberList: {
          memberAllowList: ['u2'],
          ownerUserId: null,
          updatedAt: then,
          updatedBy: 'u1',
          retiredAt: now,
        },
      },
    })
  })

  test('shares a list naming anyone besides its owner with the team', () => {
    const plan = planMemberList(access(['u1', 'u2'], 'u1'), now)

    expect(plan?.change).toBe('team')
    expect(plan?.access).toMatchObject({
      memberAllowList: ['*'],
      ownerUserId: 'u1',
      updatedAt: now,
      updatedBy: MIGRATION_EDITOR,
    })
    expect(plan?.access.retiredMemberList).toMatchObject({
      memberAllowList: ['u1', 'u2'],
      updatedAt: then,
      updatedBy: 'u1',
    })
    expect(planMemberList(access(['u2'], 'u1'), now)?.change).toBe('team')
    expect(planMemberList(access(['u2', 'u3']), now)?.access.memberAllowList).toEqual(['*'])
  })

  test('changes nothing on a second run', () => {
    const first = planMemberList(access(['u2', 'u3']), now)

    expect(planMemberList(first?.access, now)).toBeNull()
  })
})

describe('restoredAccess', () => {
  test('puts back the access a binding had before', () => {
    for (const before of [access(['u2']), access(['u1', 'u2'], 'u1'), access(['u2', 'u3'])]) {
      expect(restoredAccess(planMemberList(before, now)?.access)).toEqual(before)
    }
  })

  test('leaves a binding that was not migrated alone', () => {
    expect(restoredAccess(access(['*']))).toBeNull()
    expect(restoredAccess(undefined)).toBeNull()
  })
})

describe('describeChange', () => {
  test('names the owner and members before and after', () => {
    expect(describeChange(access(['u2', 'u3']), access(['*']))).toBe(
      'owner=- members=[u2,u3] -> owner=- members=[*]',
    )
  })
})
