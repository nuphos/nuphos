import assert from 'node:assert/strict'
import { test } from 'node:test'

import { bindingConversions, bindingShareStatus, shareFromAllowList } from './bindingShare.ts'

test('a list of only the owner is private, a wider one is shared', () => {
  assert.equal(bindingShareStatus(['u1'], 'u1'), 'private')
  assert.equal(bindingShareStatus(['u1', 'u2'], 'u1'), 'members')
  assert.equal(bindingShareStatus(['*'], 'u1'), 'team')
})

test('without an owner, a list of one member is private', () => {
  assert.equal(bindingShareStatus(['u1'], undefined), 'private')
  assert.equal(bindingShareStatus(['u1', 'u2'], null), 'members')
})

test('only the member who connected it can switch it to personal', () => {
  assert.deepEqual(bindingConversions(['*'], 'u1', 'u1', false), ['private'])
  assert.deepEqual(bindingConversions(['*'], 'u1', 'admin', true), [])
  assert.deepEqual(bindingConversions(['*'], 'u1', 'u2', false), [])
  assert.deepEqual(bindingConversions(['*'], null, 'admin', true), ['private'])
})

test("a personal connector is its owner's to share, and no one else's", () => {
  assert.deepEqual(bindingConversions(['u1'], 'u1', 'u1', false), ['team'])
  assert.deepEqual(bindingConversions(['u1'], null, 'u1', false), ['team'])
  assert.deepEqual(bindingConversions(['u1'], 'u1', 'admin', true), [])
})

test("an older emptied list is no one's; its owner, or an admin if it has none, can switch it", () => {
  assert.equal(bindingShareStatus([], null), 'none')
  assert.equal(bindingShareStatus([], 'u1'), 'none')
  assert.deepEqual(bindingConversions([], 'u1', 'u1', false), ['team', 'private'])
  assert.deepEqual(bindingConversions([], null, 'admin', true), ['team', 'private'])
  assert.deepEqual(bindingConversions([], 'u1', 'admin', true), [])
  assert.deepEqual(bindingConversions([], null, 'u2', false), [])
})

test('an older list of chosen members can be shared by its owner or an admin', () => {
  assert.deepEqual(bindingConversions(['u1', 'u2'], 'u1', 'u1', false), ['team', 'private'])
  assert.deepEqual(bindingConversions(['u1', 'u2'], 'u1', 'admin', true), ['team'])
  assert.deepEqual(bindingConversions(['u1', 'u2'], null, 'admin', true), ['team', 'private'])
  assert.deepEqual(bindingConversions(['u1', 'u2'], 'u1', 'u2', false), [])
})

test('the connect dialog sends everyone as the team, anything else as named members', () => {
  assert.deepEqual(shareFromAllowList(['*']), { mode: 'team', memberIds: [] })
  assert.deepEqual(shareFromAllowList(['u1', 'u2']), { mode: 'members', memberIds: ['u1', 'u2'] })
  assert.deepEqual(shareFromAllowList([]), { mode: 'members', memberIds: [] })
})
