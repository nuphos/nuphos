import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { pushNavPickerCrumbs } from './navPickerCrumbs'

import type { BreadcrumbContext } from './breadcrumbContext'
import type { BreadcrumbSegment } from '../../../components/Toolbar'

const crumbsFor = (active: string, filter = '') => {
  const out: BreadcrumbSegment[] = []
  const ctx = {
    scope: { kind: 'team', teamId: 'team' },
    active,
    filter,
    awsDetail: null,
    cloudflareDetail: null,
    updateActiveTab: () => undefined,
    onSidebarSelect: () => undefined,
  } as unknown as BreadcrumbContext

  pushNavPickerCrumbs(ctx, out)

  return out
}

test('Team Boards draws no page picker: the sidebar tab picks it, the board header names it', () => {
  assert.deepEqual(crumbsFor('team.boards'), [])
  assert.deepEqual(crumbsFor('team.boards', 'board-id'), [])
})

test('a workspace page beside it still gets its picker', () => {
  assert.equal(crumbsFor('team.terminal').length, 1)
})
