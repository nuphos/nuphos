import { expect, test } from 'bun:test'
import { resourceInstructions } from './resource-instructions'

// How to act in a channel is in the system prompt's channel section, read once.
// #6725: the posts are already in the wake, so a channel_read first only delays the reply,
// and the one rule a Bot skips while it works rides on the wake: only a channel post gets it.
test('a Nuphos channel wake says its posts are there and a long job starts with a post', () => {
  const text = resourceInstructions('channel:chan-1')

  expect(text).toContain('a Nuphos channel')
  expect(text).toContain('the new posts are in this message')
  expect(text).not.toContain('channel_read')
  expect(text).toContain('one or two quick tool calls')
  expect(text).toContain('your first tool call is a one-line channel_post there')
  expect(text.length).toBeLessThan(400)
})

test('a Slack channel wake says it is a Slack channel and never points to a decision card', () => {
  const text = resourceInstructions('slack-channel:slack-1')

  expect(text).toContain('a Slack channel')
  expect(text).not.toContain('pointing to that card')
})
