import { expect, test } from 'bun:test'
import { resourceInstructions } from './resource-instructions'

// How to act in a channel is in the system prompt's channel section, read once.
// #6725: the posts are already in the wake, so a channel_read first only delays the reply.
// A Nuphos chat shows the Bot's work live, so its wake adds no acknowledgement rule.
test('a Nuphos channel wake says its posts are there and nothing more', () => {
  const text = resourceInstructions('channel:chan-1')

  expect(text).toContain('a Nuphos channel')
  expect(text).toContain('the new posts are in this message')
  expect(text).not.toContain('channel_read')
  expect(text).not.toContain('first tool call')
  expect(text).not.toContain('one or two quick tool calls')
  expect(text.length).toBeLessThan(250)
})

// A Slack or Telegram chat shows nothing while a Bot works, so the post is the only sign.
test('a Slack channel wake says it is a Slack channel and that any tool use starts with a post', () => {
  const text = resourceInstructions('slack-channel:slack-1')

  expect(text).toContain('a Slack channel')
  expect(text).not.toContain('pointing to that card')
  expect(text).toContain(
    "when you need any tool before you can answer a person's post, your first tool call is a one-line channel_post there",
  )
  expect(text).not.toContain('one or two quick tool calls')
  expect(text.length).toBeLessThan(400)
})
