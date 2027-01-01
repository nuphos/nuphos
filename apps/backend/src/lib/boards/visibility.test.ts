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
      for (const role of ROLES) expect(canReadBoard(board, as('other', role), true)).toBe(true)
      expect(canEditBoard(board, as('other', 'ADMINISTRATOR'), true)).toBe(true)
      expect(canEditBoard(board, as('other', 'EDITOR'), true)).toBe(true)
      expect(canDeleteBoard(board, as('other', 'EDITOR'), true)).toBe(true)
      expect(canEditBoard(board, as('other', 'VIEWER'), true)).toBe(false)
      expect(canDeleteBoard(board, as('other', 'VIEWER'), true)).toBe(false)
    }
    // Its creator gets nothing more than their role on a team board.
    expect(canEditBoard(team, as(owner, 'VIEWER'), true)).toBe(false)
  })

  test('a private board is its creator’s alone, whatever anyone’s role', () => {
    expect(canReadBoard(secret, as(owner, 'VIEWER'), true)).toBe(true)
    expect(canEditBoard(secret, as(owner, 'VIEWER'), true)).toBe(true)
    expect(canDeleteBoard(secret, as(owner, 'VIEWER'), true)).toBe(true)
    for (const role of ROLES) {
      expect(canReadBoard(secret, as('other', role), true)).toBe(false)
      expect(canEditBoard(secret, as('other', role), true)).toBe(false)
      expect(canDeleteBoard(secret, as('other', role), true)).toBe(false)
    }
  })

  test('a named member reads, and edits only with the edit grant and a team write role', () => {
    for (const role of ROLES) {
      expect(canReadBoard(named, as('reader', role), true)).toBe(true)
      expect(canEditBoard(named, as('reader', role), true)).toBe(false)
      expect(canReadBoard(named, as('writer', role), true)).toBe(true)
      // The grant is capped at the team role: a Viewer named with edit still only reads.
      expect(canEditBoard(named, as('writer', role), true)).toBe(role !== 'VIEWER')
      expect(canDeleteBoard(named, as('writer', role), true)).toBe(false)
      expect(canReadBoard(named, as('other', role), true)).toBe(false)
    }
    expect(canDeleteBoard(named, as(owner, 'VIEWER'), true)).toBe(true)
    // The holder is not capped: a Viewer still edits the board they hold.
    expect(canEditBoard(named, as(owner, 'VIEWER'), true)).toBe(true)
  })

  test('members left on a board that is no longer shared with them grant nothing', () => {
    const stale = { ...named, visibility: 'private' as const }

    expect(canReadBoard(stale, as('writer', 'EDITOR'), true)).toBe(false)
    expect(canEditBoard({ ...named, visibility: 'team' }, as('writer', 'VIEWER'), true)).toBe(false)
  })

  test('an Administrator holds a board with no creator, or whose creator left', () => {
    const admin = as('admin', 'ADMINISTRATOR')
    const orphan = { visibility: 'private' as const }

    expect(holdsBoard(secret, admin, true)).toBe(false)
    expect(canReadBoard(secret, admin, false)).toBe(true)
    expect(canDeleteBoard(secret, admin, false)).toBe(true)
    expect(canReadBoard(orphan, admin, true)).toBe(true)
    expect(canShareBoard(legacy, admin, 'private', true)).toBe(true)
    for (const role of ['EDITOR', 'VIEWER'] as const) {
      expect(canReadBoard(secret, as('other', role), false)).toBe(false)
      expect(canReadBoard(orphan, as('other', role), true)).toBe(false)
      expect(canShareBoard(legacy, as('other', role), 'private', true)).toBe(false)
    }
  })

  test('only the holder changes who sees a board, and sharing with the team takes a write role', () => {
    expect(canShareBoard(team, as(owner, 'EDITOR'), 'private', true)).toBe(true)
    expect(canShareBoard(secret, as(owner, 'EDITOR'), 'team', true)).toBe(true)
    expect(canShareBoard(secret, as(owner, 'VIEWER'), 'members', true)).toBe(true)
    expect(canShareBoard(secret, as(owner, 'VIEWER'), 'team', true)).toBe(false)
    expect(canShareBoard(team, as('other', 'ADMINISTRATOR'), 'private', true)).toBe(false)
    expect(canShareBoard(named, as('writer', 'EDITOR'), 'team', true)).toBe(false)
  })

  test('a Viewer who holds a team board cannot change who sees it', () => {
    for (const to of ['private', 'members', 'team'] as const) {
      expect(canShareBoard(team, as(owner, 'VIEWER'), to, true)).toBe(false)
      expect(canShareBoard(team, as(owner, 'ADMINISTRATOR'), to, true)).toBe(true)
    }
    expect(canShareBoard(legacy, as('admin', 'ADMINISTRATOR'), 'members', true)).toBe(true)
    expect(canShareBoard(secret, as(owner, 'VIEWER'), 'private', true)).toBe(true)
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
