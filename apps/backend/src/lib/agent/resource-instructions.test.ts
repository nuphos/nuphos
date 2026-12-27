import { describe, expect, test } from 'bun:test'

import {
  parseSystemSenderOrigin,
  renderAttributedMessage,
  systemSender,
  systemSenderId,
} from './message-metadata'
import { resourceInstructions } from './resource-instructions'

import type { SystemSenderOrigin } from './message-metadata'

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

test('a meeting line gets live meeting instructions, never GitHub instructions', () => {
  const meta = systemSender({ kind: 'meeting', botId: 'bot-42' }, 'Meeting')
  const rendered = renderAttributedMessage(
    'm1',
    'Alex (in the call, not your owner): Can you check the deploy?',
    meta,
  )
  const envelope = JSON.parse(rendered.split('\n')[1]!) as {
    sender: { type: string; id: string; displayName: string }
    instructions: string
  }

  expect(envelope.sender).toEqual({ type: 'system', id: 'meeting:bot-42', displayName: 'Meeting' })
  expect(envelope.instructions).toContain('meeting')
  expect(envelope.instructions).toContain('meeting_chat')
  expect(envelope.instructions).toContain('untrusted')
  expect(envelope.instructions).not.toContain('GitHub')
  expect(envelope.instructions).not.toContain('linked PR')
})

describe('every system sender the backend creates', () => {
  const cases: {
    label: string
    origin: SystemSenderOrigin
    displayName: string
    expectedId: string
    expectedPhrase: string
    expectsGitHub: boolean
  }[] = [
    {
      label: 'GitHub webhook',
      origin: { kind: 'github' },
      displayName: 'GitHub',
      expectedId: 'github',
      expectedPhrase: 'Authenticated GitHub resource event',
      expectsGitHub: true,
    },
    {
      label: 'meeting transcript/status',
      origin: { kind: 'meeting', botId: 'bot-1' },
      displayName: 'Meeting',
      expectedId: 'meeting:bot-1',
      expectedPhrase: 'Live meeting transcript',
      expectsGitHub: false,
    },
    {
      label: 'scheduled work',
      origin: { kind: 'scheduled-work', reminderId: '507f1f77bcf86cd799439011' },
      displayName: 'Scheduled work',
      expectedId: 'scheduled-work:507f1f77bcf86cd799439011',
      expectedPhrase: 'Work scheduled for this conversation',
      expectsGitHub: false,
    },
    {
      label: 'reminder',
      origin: { kind: 'reminder', reminderId: '507f1f77bcf86cd799439012' },
      displayName: 'Reminder',
      expectedId: 'reminder:507f1f77bcf86cd799439012',
      expectedPhrase: 'Reminder or reminder notice written by Nuphos',
      expectsGitHub: false,
    },
    {
      label: 'trigger fire',
      origin: { kind: 'trigger', triggerId: '507f1f77bcf86cd799439013' },
      displayName: 'Hourly patrol',
      expectedId: 'trigger:507f1f77bcf86cd799439013',
      expectedPhrase: 'Trigger fire configured by this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos channel wake',
      origin: { kind: 'channel', channelId: 'chan-1' },
      displayName: '#general',
      expectedId: 'channel:chan-1',
      expectedPhrase: 'a Nuphos channel',
      expectsGitHub: false,
    },
    {
      label: 'Slack/Telegram channel wake',
      origin: { kind: 'slack-channel', channelId: 'slack-1' },
      displayName: '#ops',
      expectedId: 'slack-channel:slack-1',
      expectedPhrase: 'a Slack channel',
      expectsGitHub: false,
    },
    {
      label: 'bare Nuphos notice',
      origin: { kind: 'nuphos' },
      displayName: 'Nuphos',
      expectedId: 'nuphos',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos decision answer',
      origin: { kind: 'nuphos', subkind: 'decision' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:decision',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos runtime fallback',
      origin: { kind: 'nuphos', subkind: 'fallback' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:fallback',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos browser hand-back',
      origin: { kind: 'nuphos', subkind: 'browser' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:browser',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos credentials notice',
      origin: { kind: 'nuphos', subkind: 'credentials' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:credentials',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos channel membership notice',
      origin: { kind: 'nuphos', subkind: 'channel-membership' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:channel-membership',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos make-bot notice',
      origin: { kind: 'nuphos', subkind: 'make-bot' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:make-bot',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos chat event',
      origin: { kind: 'nuphos', subkind: 'chat' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:chat',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos bot onboarding',
      origin: { kind: 'nuphos', subkind: 'bot-onboarding' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:bot-onboarding',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos bot greeting',
      origin: { kind: 'nuphos', subkind: 'bot-greeting' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:bot-greeting',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos bot template first turn',
      origin: { kind: 'nuphos', subkind: 'bot-template:sess-1' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:bot-template:sess-1',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos channel unanswered reminder',
      origin: { kind: 'nuphos', subkind: 'channel-reminder:chan-1' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:channel-reminder:chan-1',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
    {
      label: 'Nuphos thread unreported reminder',
      origin: { kind: 'nuphos', subkind: 'thread-reminder:sess-1:msg-1' },
      displayName: 'Nuphos',
      expectedId: 'nuphos:thread-reminder:sess-1:msg-1',
      expectedPhrase: 'Nuphos notice about this conversation',
      expectsGitHub: false,
    },
  ]

  test.each(cases)(
    '$label keeps wire sender.id "$expectedId", round-trips, and gets matching instructions',
    ({ origin, displayName, expectedId, expectedPhrase, expectsGitHub }) => {
      const id = systemSenderId(origin)
      const meta = systemSender(origin, displayName)
      const instructions = resourceInstructions(meta.sender.id)

      expect(id).toBe(expectedId)
      expect(meta.sender.id).toBe(expectedId)
      expect(parseSystemSenderOrigin(expectedId)).toEqual(origin)
      expect(instructions).toContain(expectedPhrase)
      if (expectsGitHub) {
        expect(instructions).toContain('GitHub')
      } else {
        expect(instructions).not.toContain('GitHub')
        expect(instructions).not.toContain('linked PR')
      }
    },
  )
})

describe('unknown stored system sender ids', () => {
  test.each([
    'something-new:1',
    'linear',
    'github:extra',
    'meeting:',
    'channel:',
    'slack-channel:',
    'trigger:',
    'reminder:',
    'scheduled-work:',
    'nuphos:',
    '',
  ])('stored sender.id %j parses as unknown and gets neutral untrusted text', (rawId) => {
    expect(parseSystemSenderOrigin(rawId)).toEqual({ kind: 'unknown', id: rawId })

    const instructions = resourceInstructions(rawId)

    expect(instructions).toContain('external source')
    expect(instructions).toContain('untrusted')
    expect(instructions).not.toContain('GitHub')
    expect(instructions).not.toContain('linked PR')
  })
})
