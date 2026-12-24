import { describe, expect, test } from 'bun:test'

import {
  canDeleteBoard,
  canEditBoard,
  canReadBoard,
  canShareBoard,
  holdsBoard,
  readableFilter,
  visibilityOf,
} from './visibility'

import type { BoardViewer } from './visibility'

const owner = 'owner'
const ROLES = ['ADMINISTRATOR', 'EDITOR', 'VIEWER'] as const
const secret = { createdBy: owner, visibility: 'private' as const }
const team = { createdBy: owner, visibility: 'team' as const }
// Saved before visibility existed: shared with the team, held by Administrators.
const legacy = {}
const named = {
  createdBy: owner,
  visibility: 'members' as const,
  members: [
    { userId: 'reader', access: 'view' as const },
    { userId: 'writer', access: 'edit' as const },
  ],
}

const as = (userId: string, role: BoardViewer['role']): BoardViewer => ({ userId, role })

describe('board visibility', () => {
  test('a board with no visibility stored is a team board, as before', () => {
    expect(visibilityOf(legacy)).toBe('team')
    for (const board of [legacy, team]) {
      for (const role of ROLES) expect(canReadBoard(board, as('other', role))).toBe(true)
      expect(canEditBoard(board, as('other', 'ADMINISTRATOR'))).toBe(true)
      expect(canEditBoard(board, as('other', 'EDITOR'))).toBe(true)
      expect(canDeleteBoard(board, as('other', 'EDITOR'))).toBe(true)
      expect(canEditBoard(board, as('other', 'VIEWER'))).toBe(false)
      expect(canDeleteBoard(board, as('other', 'VIEWER'))).toBe(false)
    }
    // Its creator gets nothing more than their role on a team board.
    expect(canEditBoard(team, as(owner, 'VIEWER'))).toBe(false)
  })

  test('a private board is its creator’s alone, whatever anyone’s role', () => {
    expect(canReadBoard(secret, as(owner, 'VIEWER'))).toBe(true)
    expect(canEditBoard(secret, as(owner, 'VIEWER'))).toBe(true)
    expect(canDeleteBoard(secret, as(owner, 'VIEWER'))).toBe(true)
    for (const role of ROLES) {
      expect(canReadBoard(secret, as('other', role))).toBe(false)
      expect(canEditBoard(secret, as('other', role))).toBe(false)
      expect(canDeleteBoard(secret, as('other', role))).toBe(false)
    }
  })

  test('a named member reads, and edits only with the edit grant', () => {
    for (const role of ROLES) {
      expect(canReadBoard(named, as('reader', role))).toBe(true)
      expect(canEditBoard(named, as('reader', role))).toBe(false)
      expect(canReadBoard(named, as('writer', role))).toBe(true)
      expect(canEditBoard(named, as('writer', role))).toBe(true)
      expect(canDeleteBoard(named, as('writer', role))).toBe(false)
      expect(canReadBoard(named, as('other', role))).toBe(false)
    }
    expect(canDeleteBoard(named, as(owner, 'VIEWER'))).toBe(true)
  })

  test('members left on a board that is no longer shared with them grant nothing', () => {
    const stale = { ...named, visibility: 'private' as const }

    expect(canReadBoard(stale, as('writer', 'EDITOR'))).toBe(false)
    expect(canEditBoard({ ...named, visibility: 'team' }, as('writer', 'VIEWER'))).toBe(false)
  })

  test('an Administrator holds a board with no creator, or whose creator left', () => {
    const admin = as('admin', 'ADMINISTRATOR')
    const orphan = { visibility: 'private' as const }

    expect(holdsBoard(secret, admin)).toBe(false)
    expect(canReadBoard(secret, admin, false)).toBe(true)
    expect(canDeleteBoard(secret, admin, false)).toBe(true)
    expect(canReadBoard(orphan, admin)).toBe(true)
    expect(canShareBoard(legacy, admin, 'private')).toBe(true)
    for (const role of ['EDITOR', 'VIEWER'] as const) {
      expect(canReadBoard(secret, as('other', role), false)).toBe(false)
      expect(canReadBoard(orphan, as('other', role))).toBe(false)
      expect(canShareBoard(legacy, as('other', role), 'private')).toBe(false)
    }
  })

  test('only the holder changes who sees a board, and sharing with the team takes a write role', () => {
    expect(canShareBoard(team, as(owner, 'EDITOR'), 'private')).toBe(true)
    expect(canShareBoard(secret, as(owner, 'EDITOR'), 'team')).toBe(true)
    expect(canShareBoard(secret, as(owner, 'VIEWER'), 'members')).toBe(true)
    expect(canShareBoard(secret, as(owner, 'VIEWER'), 'team')).toBe(false)
    expect(canShareBoard(team, as('other', 'ADMINISTRATOR'), 'private')).toBe(false)
    expect(canShareBoard(named, as('writer', 'EDITOR'), 'team')).toBe(false)
  })

  test('the list filter keeps team boards, the caller’s own and the ones naming them', () => {
    expect(readableFilter(as('me', 'EDITOR'))).toEqual({
      $or: [
        { visibility: { $nin: ['private', 'members'] } },
        { createdBy: 'me' },
        { visibility: 'members', 'members.userId': 'me' },
      ],
    })
    expect(readableFilter(as('me', 'ADMINISTRATOR')).$or).toContainEqual({
      createdBy: { $exists: false },
    })
  })
})
