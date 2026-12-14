import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hasEarlierBotChat } from './botEarlierChat.ts'

test('a Bot that talked before its chat was made leads back to that conversation', () => {
  assert.equal(hasEarlierBotChat({ messageCount: 12 }), true)
})

test('a Task just made a Bot leads back to its messages, though its naming turn ran later', () => {
  // The naming turn moves the session's last activity past the chat's creation (#6996).
  const task = { messageCount: 6, lastActiveAt: '2026-12-14T02:00:05.000Z' }

  assert.equal(hasEarlierBotChat(task), true)
})

test('a Bot without messages, or not yet listed, has nothing earlier', () => {
  assert.equal(hasEarlierBotChat({ messageCount: 0 }), false)
  assert.equal(hasEarlierBotChat(undefined), false)
})
