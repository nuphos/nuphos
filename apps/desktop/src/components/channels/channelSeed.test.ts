import assert from 'node:assert/strict'
import test from 'node:test'

import { channelSeed, consumeChannelSeed, seedChannelComposer } from './channelSeed.ts'

test("a chat's seed replaces its draft without sending, until the composer takes it", () => {
  seedChannelComposer('chat-1', 'About the panel "Errors": ')
  const seed = channelSeed('chat-1')

  assert.equal(seed?.text, 'About the panel "Errors": ')
  assert.equal(seed?.replace, true)
  assert.equal(seed?.autoSend, undefined)
  assert.equal(channelSeed('chat-2'), null)

  consumeChannelSeed('chat-1')
  assert.equal(channelSeed('chat-1'), null)
})

test('asking again gives the composer a new seed', () => {
  seedChannelComposer('chat-1', 'first')
  const first = channelSeed('chat-1')

  seedChannelComposer('chat-1', 'second')
  const second = channelSeed('chat-1')

  assert.equal(second?.text, 'second')
  assert.notEqual(second?.nonce, first?.nonce)
  consumeChannelSeed('chat-1')
})
