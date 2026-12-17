import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pointTarget, sentInto } from './pointTarget.ts'

const bots = [
  { id: 'bot-1', name: 'Ops' },
  { id: 'bot-2', name: 'Docs' },
]

test('the question starts where the last one went, while that is still offered', () => {
  assert.equal(pointTarget('new', true, bots), 'new')
  assert.equal(pointTarget('current', true, bots), 'current')
  assert.equal(pointTarget('bot-2', false, bots), 'bot-2')
})

test('without a task open, the current task falls back to a new one', () => {
  assert.equal(pointTarget('current', false, bots), 'new')
})

test('a Bot no longer listed, or not listed yet, falls back to a new task', () => {
  assert.equal(pointTarget('bot-gone', true, bots), 'new')
  assert.equal(pointTarget('bot-1', true, []), 'new')
  assert.equal(pointTarget('bot-1', true, null), 'new')
})

test('Sent says the Bot or task it went to, or nothing for a new task', () => {
  assert.equal(sentInto('new', 'Pricing', bots), null)
  assert.deepEqual(sentInto('current', 'Pricing', bots), { bot: false, title: 'Pricing' })
  assert.deepEqual(sentInto('current', null, bots), { bot: false, title: '' })
  assert.deepEqual(sentInto('bot-2', 'Pricing', bots), { bot: true, title: 'Docs' })
})
