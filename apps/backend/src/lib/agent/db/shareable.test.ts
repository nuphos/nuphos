import { expect, test } from 'bun:test'

import { isShareable } from './shareable'

import type { AgentConversation } from './shared'

const chat = (extra: Partial<AgentConversation>) =>
  ({ userId: 'owner', kind: 'channel', agentSessionIds: ['bot'], ...extra }) as AgentConversation

test('a group chat is shareable, never a Slack or Telegram record', () => {
  expect(isShareable(chat({ group: true }))).toBe(true)
  for (const external of ['slack', 'telegram'] as const) {
    expect(isShareable(chat({ external }))).toBe(false)
    expect(isShareable(chat({ external, agentSessionIds: [] }))).toBe(false)
  }
})
