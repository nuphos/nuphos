import { describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { systemSender } from './message-metadata'
import { TRIGGER_SENDER_PREFIX } from './trigger-missed-runs'
import { liveTriggerMessages } from './trigger-pending'

import type { PendingUserMessage } from './pending-messages'

const stale = new ObjectId().toHexString()
const live = new ObjectId().toHexString()
const event = (id: string) =>
  ({
    id,
    source: 'agent.resource',
    renderedText: 'fixture',
    metadata: systemSender(`${TRIGGER_SENDER_PREFIX}${id}`, 'Fixture', '/test'),
  }) as PendingUserMessage
const other = {
  id: 'other',
  source: 'agent.resource',
  renderedText: 'fixture',
  metadata: systemSender('github', 'GitHub', '/test'),
} as PendingUserMessage

describe('liveTriggerMessages', () => {
  test('drops a deleted Trigger after restore and keeps another Trigger and a resource event', async () => {
    const messages = [event(stale), event(live), other]
    const kept = await liveTriggerMessages('task', messages, {
      archived: async () => false,
      live: async (id) => id === live,
    })

    expect(kept.map((message) => message.id)).toEqual([live, 'other'])
  })

  test('checks the latest preference at delivery and leaves mixed turns audible', async () => {
    const check = {
      archived: async () => false,
      live: async (id: string) => (id === live ? ('quiet' as const) : true),
    }
    const quiet = await liveTriggerMessages('task', [event(live)], check)

    expect(quiet.every((message) => message.quietWhenNoPost)).toBe(true)
    for (const extra of [other, event(stale)]) {
      const mixed = await liveTriggerMessages('task', [...quiet, extra], check)

      expect(mixed.every((message) => message.quietWhenNoPost)).toBe(false)
    }
    const changed = await liveTriggerMessages('task', quiet, { ...check, live: async () => true })

    expect(changed[0]?.quietWhenNoPost).toBe(false)
  })

  test('never runs a Trigger while its Task is archived', async () => {
    const kept = await liveTriggerMessages('task', [event(live), other], {
      archived: async () => true,
      live: async () => true,
    })

    expect(kept).toEqual([other])
  })
})
