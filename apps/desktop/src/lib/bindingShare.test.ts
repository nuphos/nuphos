import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bindingConversions, bindingShareStatus, shareFromAllowList } from './bindingShare.ts'

test('a list of only the owner is personal; anything else is shared', () => {
  assert.equal(bindingShareStatus(['u1'], 'u1'), 'private')
  assert.equal(bindingShareStatus(['*'], 'u1'), 'team')
  assert.equal(bindingShareStatus(['u1', 'u2'], 'u1'), 'team')
  assert.equal(bindingShareStatus(['u2'], 'u1'), 'team')
})

test('without an owner, a list of at most one member is personal', () => {
  assert.equal(bindingShareStatus(['u1'], undefined), 'private')
  assert.equal(bindingShareStatus([], null), 'private')
  assert.equal(bindingShareStatus(['u1', 'u2'], null), 'team')
})

test('the member who connected it switches it to the other type', () => {
  assert.deepEqual(bindingConversions(['*'], 'u1', 'u1'), ['private'])
  assert.deepEqual(bindingConversions(['u1'], 'u1', 'u1'), ['team'])
  assert.deepEqual(bindingConversions(['u1'], null, 'u1'), ['team'])
  assert.deepEqual(bindingConversions(['u1', 'u2'], 'u1', 'u1'), ['private'])
})

test('no one else can switch it, admins included', () => {
  assert.deepEqual(bindingConversions(['*'], 'u1', 'admin'), [])
  assert.deepEqual(bindingConversions(['*'], null, 'admin'), [])
  assert.deepEqual(bindingConversions(['u1'], 'u1', 'admin'), [])
  assert.deepEqual(bindingConversions([], null, 'admin'), [])
  assert.deepEqual(bindingConversions(['*'], 'u1', undefined), [])
})

test('the connect dialog sends everyone as the team, anything else as named members', () => {
  assert.deepEqual(shareFromAllowList(['*']), { mode: 'team', memberIds: [] })
  assert.deepEqual(shareFromAllowList(['u1', 'u2']), { mode: 'members', memberIds: ['u1', 'u2'] })
  assert.deepEqual(shareFromAllowList([]), { mode: 'members', memberIds: [] })
})
