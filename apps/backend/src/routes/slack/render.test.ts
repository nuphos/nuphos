import { describe, expect, test } from 'bun:test'

import { renderForkedThreadOrigin } from './render'

import type { SlackAgentThread } from '@/lib/slack/agent-bot'

const key = `AKIA${'A1B2'.repeat(4)}`

describe('renderForkedThreadOrigin', () => {
  test('replays the notification as the transcript shows text', async () => {
    const thread = {
      slackThreadTs: '1.0',
      notificationContext: `Deploy finished with ${key}`,
    } as SlackAgentThread

    const replayed = await renderForkedThreadOrigin(thread)

    expect(replayed).toContain('Deploy finished with ')
    expect(replayed).not.toContain(key)
  })
})
