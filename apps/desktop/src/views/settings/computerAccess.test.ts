import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  accessChanged,
  ACCESS_ROLE_LABEL,
  initialRoles,
  roleOptions,
  shareRequest,
  shownRole,
} from './computerAccess.ts'

test('a manager kept by an older backend reads as using it, like the rest of the list', () => {
  const roles = initialRoles({ userIds: ['mate', 'lead'] }, ['lead', 'admin'])

  assert.deepEqual(
    [...roles],
    [
      ['mate', 'use'],
      ['lead', 'use'],
      ['admin', 'use'],
    ],
  )
  assert.deepEqual([...initialRoles({ userIds: [] })], [])
})

test('with everyone allowed, no one reads as having no access or can be left out', () => {
  assert.equal(shownRole(undefined, false), 'none')
  assert.equal(shownRole('none', true), 'use')
  assert.equal(shownRole('use', false), 'use')
  assert.deepEqual(roleOptions(false), ['none', 'use'])
  assert.deepEqual(roleOptions(true), ['use'])
  assert.deepEqual(ACCESS_ROLE_LABEL, { none: 'No access', use: 'Use' })
})

test('a save keeps only managers still allowed; no one chosen turns sharing off', () => {
  const roles = new Map([
    ['mate', 'use' as const],
    ['gone', 'none' as const],
  ])

  assert.deepEqual(shareRequest(roles, false, ['mate', 'gone']), {
    level: 'full',
    everyone: false,
    userIds: ['mate'],
    managerIds: ['mate'],
  })
  assert.deepEqual(shareRequest(roles, true, ['gone']).managerIds, ['gone'])
  assert.deepEqual(shareRequest(new Map(), false, ['gone']).managerIds, [])
  assert.deepEqual(shareRequest(new Map(), false), {
    level: 'off',
    everyone: false,
    userIds: [],
    managerIds: [],
  })
  assert.equal(shareRequest(new Map(), true).level, 'full')
})

test('a save refused because access changed meanwhile is told apart from other failures', () => {
  const refused = (code: string) =>
    new Error(`__ATLAS_API_ERROR__${JSON.stringify({ message: 'refused', code })}`)

  assert.equal(accessChanged(refused('access_changed')), true)
  assert.equal(accessChanged(refused('owner_only')), false)
  assert.equal(accessChanged(new Error('offline')), false)
})
