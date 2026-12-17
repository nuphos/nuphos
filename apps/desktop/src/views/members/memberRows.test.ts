import assert from 'node:assert/strict'
import test from 'node:test'

import * as rows from './memberRows.ts'

test('a Viewer’s summary says it sees the team’s work and chats with Bots, but can’t use cloud, Kubernetes or Git credentials', () => {
  assert.match(rows.roleSummary('VIEWER'), /Sees the team’s work and chats with Bots/)
  assert.match(rows.roleSummary('VIEWER'), /use cloud, Kubernetes or Git credentials/)
  assert.doesNotMatch(rows.roleSummary('VIEWER'), /use the team’s credentials/)
})

test('an Editor’s summary says it can’t connect integrations or manage members', () => {
  assert.match(rows.roleSummary('EDITOR'), /can’t connect integrations or manage members/)
})

test('the top role is called Administrator everywhere', () => {
  assert.equal(rows.roleLabel('ADMINISTRATOR'), 'Administrator')
})
