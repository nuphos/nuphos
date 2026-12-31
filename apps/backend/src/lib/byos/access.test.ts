import { describe, expect, test } from 'bun:test'

import {
  accessView,
  canDisconnectBinding,
  canEditAccess,
  canSeeBinding,
  canPrincipalsUseAccess,
  canUseAccess,
  canUseBinding,
  closedWithoutList,
  createBinderOnlyAccess,
  createDefaultAccess,
  isPrivateAccess,
  visibleBindings,
} from './access'

describe('createBinderOnlyAccess', () => {
  test('starts closed — only the binder, not the whole team', () => {
    const access = createBinderOnlyAccess('user-1')

    expect(access.memberAllowList).toEqual(['user-1'])
    expect(access.updatedBy).toBe('user-1')
  })

  test('records the binder as the owner and leaves admins out', () => {
    expect(createBinderOnlyAccess('user-1')).toMatchObject({
      memberAllowList: ['user-1'],
      ownerUserId: 'user-1',
    })
  })

  test('the binder can use the binding, a teammate cannot', () => {
    const binderOnly = createBinderOnlyAccess('user-1')

    expect(canUseAccess(binderOnly, 'user-1')).toBe(true)
    expect(canUseAccess(binderOnly, 'user-2')).toBe(false)
  })

  test('contrasts with createDefaultAccess, which opens to every member', () => {
    expect(createDefaultAccess('user-1').memberAllowList).toEqual(['*'])
    expect(canUseAccess(createDefaultAccess('user-1'), 'user-2')).toBe(true)
  })
})

const access = (memberAllowList: string[], ownerUserId?: string) => ({
  memberAllowList,
  ...(ownerUserId ? { ownerUserId } : {}),
  updatedAt: new Date(),
  updatedBy: 'admin',
})

describe('isPrivateAccess', () => {
  test('any list without the wildcard is private, an older one naming others included', () => {
    expect(isPrivateAccess(access(['u1'], 'u1'))).toBe(true)
    expect(isPrivateAccess(access(['u1', 'u2'], 'u1'))).toBe(true)
    expect(isPrivateAccess(access(['*'], 'u1'))).toBe(false)
  })

  test('without an owner, every list but the wildcard is private', () => {
    expect(isPrivateAccess(undefined)).toBe(false)
    expect(isPrivateAccess(access(['u1']))).toBe(true)
    expect(isPrivateAccess(access([]))).toBe(true)
    expect(isPrivateAccess(access(['u1', 'u2']))).toBe(true)
  })
})

describe('canUseAccess', () => {
  test('every member may use a binding shared with the team', () => {
    expect(canUseAccess(access(['*'], 'u1'), 'u2')).toBe(true)
    expect(canUseAccess(undefined, 'u2')).toBe(true)
  })

  test('only its owner may use a private binding', () => {
    expect(canUseAccess(access(['u1'], 'u1'), 'u1')).toBe(true)
    expect(canUseAccess(access(['u1'], 'u1'), 'u2')).toBe(false)
    expect(canUseAccess(access(['u1']), 'u1')).toBe(true)
    expect(canUseAccess(access(['u1']), 'u2')).toBe(false)
  })

  test('no one may use a private binding whose list was emptied', () => {
    expect(canUseAccess(access([], 'u1'), 'u1')).toBe(false)
    expect(canUseAccess(access([]), 'u1')).toBe(false)
  })

  test('an older list naming other members fails closed to its owner alone', () => {
    expect(canUseAccess(access(['u1', 'u2'], 'u1'), 'u1')).toBe(true)
    expect(canUseAccess(access(['u1', 'u2'], 'u1'), 'u2')).toBe(false)
    expect(canUseAccess(access(['u1', 'u2'], 'u1'), 'u3')).toBe(false)
    expect(canUseAccess(access(['u2'], 'u1'), 'u1')).toBe(false)
    expect(canUseAccess(access(['u2'], 'u1'), 'u2')).toBe(false)
  })

  test('an older list of several members with no owner is usable by no one', () => {
    expect(canUseAccess(access(['u1', 'u2']), 'u1')).toBe(false)
    expect(canUseAccess(access(['u1', 'u2']), 'u2')).toBe(false)
    expect(canUseAccess(access(['u1', 'u2']), 'u3')).toBe(false)
  })
})

describe('canPrincipalsUseAccess', () => {
  test('every principal must be allowed, and there must be one', () => {
    expect(canPrincipalsUseAccess(access(['*'], 'u1'), ['u1', 'u2'])).toBe(true)
    expect(canPrincipalsUseAccess(access(['u1'], 'u1'), ['u1'])).toBe(true)
    expect(canPrincipalsUseAccess(access(['u1'], 'u1'), ['u1', 'u2'])).toBe(false)
    expect(canPrincipalsUseAccess(access(['*'], 'u1'), [])).toBe(false)
  })
})

describe('canUseBinding', () => {
  test('every non-Viewer role may use a binding shared with the team', () => {
    for (const role of ['ADMINISTRATOR', 'EDITOR', 'MEMBER']) {
      expect(canUseBinding(access(['*'], 'u1'), 'u2', role)).toBe(true)
    }
    expect(canUseBinding(access(['*'], 'u1'), 'u2', 'VIEWER')).toBe(false)
  })

  test("admins may not use another member's private binding", () => {
    expect(canUseBinding(access(['u1'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(false)
    expect(canUseBinding(access(['u1']), 'admin', 'ADMINISTRATOR')).toBe(false)
  })

  test('the owner may use their private binding whatever their role', () => {
    expect(canUseBinding(access(['u1'], 'u1'), 'u1', 'EDITOR')).toBe(true)
    expect(canUseBinding(access(['u1'], 'u1'), 'u1', 'VIEWER')).toBe(true)
  })

  test("an older list naming other members is its owner's alone, whatever the role", () => {
    expect(canUseBinding(access(['u1', 'u2'], 'u1'), 'u1', 'EDITOR')).toBe(true)
    expect(canUseBinding(access(['u1', 'u2'], 'u1'), 'u1', 'VIEWER')).toBe(true)
    expect(canUseBinding(access(['u1', 'u2'], 'u1'), 'u2', 'EDITOR')).toBe(false)
    expect(canUseBinding(access(['u1', 'u2'], 'u1'), 'u3', 'ADMINISTRATOR')).toBe(false)
  })
})

describe('accessView', () => {
  test("reads a binding as its owner's personal one or shared with the team", () => {
    expect(accessView(access(['u1'], 'u1'))).toMatchObject({
      memberAllowList: ['u1'],
      ownerUserId: 'u1',
    })
    expect(accessView(access(['*'], 'u1'))).toMatchObject({
      memberAllowList: ['*'],
      ownerUserId: 'u1',
    })
  })

  test("shows an older list naming others as its owner's alone, the way it is used", () => {
    expect(accessView(access(['u1', 'u2'], 'u1'))).toMatchObject({
      memberAllowList: ['u1'],
      ownerUserId: 'u1',
    })
    expect(accessView(access(['u1', 'u2'])).memberAllowList).toEqual(['*'])
    expect(accessView(access(['u2'], 'u1')).memberAllowList).toEqual([])
    expect(accessView(access(['u1']))).toMatchObject({ memberAllowList: ['u1'], ownerUserId: 'u1' })
    expect(accessView(access([], 'u1'))).toMatchObject({ memberAllowList: [], ownerUserId: 'u1' })
    expect(accessView(access([]))).toMatchObject({ memberAllowList: ['*'], ownerUserId: null })
  })
})

describe('canSeeBinding', () => {
  test('everyone sees a shared binding', () => {
    expect(canSeeBinding(access(['*'], 'u1'), 'u2')).toBe(true)
    expect(canSeeBinding(undefined, 'u2')).toBe(true)
  })

  test('everyone sees an older list naming others, so an Admin can find it when its owner has left', () => {
    expect(canSeeBinding(access(['u1', 'u2'], 'u1'), 'u1')).toBe(true)
    expect(canSeeBinding(access(['u1', 'u2'], 'u1'), 'u2')).toBe(true)
    expect(canSeeBinding(access(['u1', 'u2'], 'u1'), 'admin')).toBe(true)
    expect(canSeeBinding(access(['u2'], 'u1'), 'admin')).toBe(true)
    expect(canUseBinding(access(['u1', 'u2'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(false)
  })

  test('only its owner sees a personal binding, with no exception for admins', () => {
    expect(canSeeBinding(access(['u1'], 'u1'), 'u1')).toBe(true)
    expect(canSeeBinding(access(['u1'], 'u1'), 'admin')).toBe(false)
    expect(canSeeBinding(access(['u1']), 'admin')).toBe(false)
    expect(canSeeBinding(access([], 'u1'), 'u1')).toBe(true)
  })

  test('everyone sees an emptied list with no owner, so an Admin can disconnect it', () => {
    expect(canSeeBinding(access([]), 'admin')).toBe(true)
    expect(canSeeBinding(access([]), 'u2')).toBe(true)
    expect(canUseBinding(access([]), 'admin', 'ADMINISTRATOR')).toBe(false)
  })

  test('visibleBindings keeps only what the member may see', () => {
    const items = [
      { id: 'mine', access: access(['u1'], 'u1') },
      { id: 'theirs', access: access(['u2'], 'u2') },
      { id: 'shared', access: access(['*'], 'u2') },
      { id: 'legacy' },
    ]

    expect(visibleBindings(items, 'u1').map((item) => item.id)).toEqual([
      'mine',
      'shared',
      'legacy',
    ])
    expect(visibleBindings(undefined, 'u1')).toEqual([])
  })
})

describe('canEditAccess', () => {
  test('only the member who connected a binding may switch its type', () => {
    expect(canEditAccess(access(['u1'], 'u1'), 'u1')).toBe(true)
    expect(canEditAccess(access(['*'], 'u1'), 'u1')).toBe(true)
    expect(canEditAccess(access(['u1']), 'u1')).toBe(true)
    expect(canEditAccess(access(['*'], 'u1'), 'admin')).toBe(false)
    expect(canEditAccess(access(['u1'], 'u1'), 'admin')).toBe(false)
    expect(canEditAccess(access(['*']), 'admin')).toBe(false)
  })
})

describe('canDisconnectBinding', () => {
  test('its owner disconnects a personal binding, not an admin', () => {
    expect(canDisconnectBinding(access(['u1'], 'u1'), 'u1', 'EDITOR')).toBe(true)
    expect(canDisconnectBinding(access(['u1'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(false)
    expect(canDisconnectBinding(access(['u1']), 'admin', 'ADMINISTRATOR')).toBe(false)
  })

  test('admins disconnect a shared binding or one with no owner, as before', () => {
    expect(canDisconnectBinding(access(['*'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(true)
    expect(canDisconnectBinding(access(['*'], 'u1'), 'u1', 'EDITOR')).toBe(false)
    expect(canDisconnectBinding(access([]), 'admin', 'ADMINISTRATOR')).toBe(true)
  })

  test('an admin disconnects an older list naming others, even when its owner is gone', () => {
    expect(canDisconnectBinding(access(['u1', 'u2'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(true)
    expect(canDisconnectBinding(access(['u2'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(true)
    expect(canDisconnectBinding(access(['u1', 'u2'], 'u1'), 'u1', 'EDITOR')).toBe(true)
  })

  test("another member still cannot disconnect it, and a plain personal binding stays its owner's", () => {
    expect(canDisconnectBinding(access(['u1', 'u2'], 'u1'), 'u2', 'EDITOR')).toBe(false)
    expect(canDisconnectBinding(access(['u1'], 'u1'), 'admin', 'ADMINISTRATOR')).toBe(false)
  })
})

describe('closedWithoutList', () => {
  test('closes a binding with no access, or access with no list, to everyone', () => {
    expect(canUseAccess(closedWithoutList(undefined), 'u1')).toBe(false)
    const noList = { updatedAt: new Date(0), updatedBy: 'u1', ownerUserId: 'u1' }

    expect(canUseAccess(closedWithoutList(noList as never), 'u1')).toBe(false)
  })

  test('leaves a stored list as it is', () => {
    expect(canUseAccess(closedWithoutList(access(['*'], 'u1')), 'u2')).toBe(true)
    expect(canUseAccess(closedWithoutList(access(['u1'], 'u1')), 'u1')).toBe(true)
    expect(canUseAccess(closedWithoutList(access(['u1'], 'u1')), 'u2')).toBe(false)
  })
})
