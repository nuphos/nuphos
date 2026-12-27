import assert from 'node:assert/strict'
import { test } from 'node:test'

import { removal, teamRemoval } from './removalPresentation.ts'

import type { AgentDevice } from '../../api/device-types'

const device = (fields: Partial<AgentDevice>) =>
  ({ deviceId: 'd1', label: 'Build Box', online: true, access: 'use', ...fields }) as AgentDevice

test('the backend decides who may delete a computer', () => {
  assert.equal(removal(device({ canDelete: true })).allowed, true)
  assert.equal(removal(device({ access: 'manage', canDelete: false })).allowed, false)
})

test('a backend from before canDelete lets its owner', () => {
  assert.equal(removal(device({ access: 'owner' })).allowed, true)
  assert.equal(removal(device({ access: 'manage' })).allowed, false)
})

test('an administrator deletes a Box for good, and only takes a computer out of the team', () => {
  const box = teamRemoval({ box: true, label: 'Build Box' }, 'mei@example.com')
  const computer = teamRemoval({ label: 'Studio Mac' }, 'kai@example.com')

  assert.equal(box.action, 'Delete')
  assert.match(box.description, /permanently deletes/)
  assert.equal(computer.action, 'Remove')
  assert.match(computer.description, /stays with its owner/)
})
