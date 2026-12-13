import assert from 'node:assert/strict'
import test from 'node:test'

import { TEAM_ROLE_CAPABILITIES } from '../../types/team-role-capabilities.ts'

import { roleCapabilities, roleLabel } from './memberRows.ts'

test('each role splits the whole capability table into what it can and can’t do', () => {
  for (const role of ['VIEWER', 'EDITOR', 'ADMINISTRATOR'] as const) {
    const { can, cannot } = roleCapabilities(role)

    assert.equal(can.length + cannot.length, TEAM_ROLE_CAPABILITIES.length, role)
    assert.equal(new Set([...can, ...cannot]).size, TEAM_ROLE_CAPABILITIES.length, role)
  }
})

test('a Viewer can’t use credentials, an Editor can but can’t manage members, an Administrator can do everything', () => {
  const credentials = 'Use the team’s cloud, Kubernetes and Git credentials'
  const members = 'Invite people, change roles and remove members'

  assert.ok(roleCapabilities('VIEWER').cannot.includes(credentials))
  assert.ok(roleCapabilities('EDITOR').can.includes(credentials))
  assert.ok(roleCapabilities('EDITOR').cannot.includes(members))
  assert.deepEqual(roleCapabilities('ADMINISTRATOR').cannot, [])
})

test('a higher role keeps everything the role below it can do', () => {
  const viewer = roleCapabilities('VIEWER').can
  const editor = roleCapabilities('EDITOR').can
  const administrator = roleCapabilities('ADMINISTRATOR').can

  for (const item of viewer) assert.ok(editor.includes(item), item)
  for (const item of editor) assert.ok(administrator.includes(item), item)
})

test('the top role is called Administrator everywhere', () => {
  assert.equal(roleLabel('ADMINISTRATOR'), 'Administrator')
})
