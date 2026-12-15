import assert from 'node:assert/strict'
import test from 'node:test'

import * as rows from './memberRows.ts'

import type { TeamRole } from '../../types/team.ts'

/** What a role can and can't do, as the members screens list it (#6839). */
function capabilities(role: TeamRole) {
  assert.equal(typeof rows.roleCapabilities, 'function', 'memberRows has no roleCapabilities')

  return rows.roleCapabilities(role)
}

test('each role splits the same capability list into what it can and can’t do', () => {
  const all = [...capabilities('ADMINISTRATOR').can].sort()

  assert.ok(all.length > 0)
  for (const role of ['VIEWER', 'EDITOR', 'ADMINISTRATOR'] as const) {
    const { can, cannot } = capabilities(role)

    assert.deepEqual([...can, ...cannot].sort(), all, role)
  }
})

test('a Viewer can’t use cloud, Kubernetes or Git credentials, an Editor can but can’t manage members, an Administrator can do everything', () => {
  const credentials = 'Use the team’s cloud, Kubernetes and Git credentials'
  const members = 'Invite people, change roles and remove members'

  assert.ok(capabilities('VIEWER').cannot.includes(credentials))
  assert.ok(capabilities('EDITOR').can.includes(credentials))
  assert.ok(capabilities('EDITOR').cannot.includes(members))
  assert.deepEqual(capabilities('ADMINISTRATOR').cannot, [])
})

test('a Viewer can query the team’s databases, and its summary says so', () => {
  const queries = 'Run read-only queries on the team’s databases'

  assert.ok(capabilities('VIEWER').can.includes(queries))
  assert.match(rows.roleSummary('VIEWER'), /runs read-only database queries/)
  assert.doesNotMatch(rows.roleSummary('VIEWER'), /use the team’s credentials/)
})

test('a higher role keeps everything the role below it can do', () => {
  const viewer = capabilities('VIEWER').can
  const editor = capabilities('EDITOR').can
  const administrator = capabilities('ADMINISTRATOR').can

  assert.ok(viewer.length > 0)
  assert.ok(editor.length > viewer.length)
  assert.ok(administrator.length > editor.length)
  for (const item of viewer) assert.ok(editor.includes(item), item)
  for (const item of editor) assert.ok(administrator.includes(item), item)
})

test('the top role is called Administrator everywhere', () => {
  assert.equal(rows.roleLabel('ADMINISTRATOR'), 'Administrator')
})
