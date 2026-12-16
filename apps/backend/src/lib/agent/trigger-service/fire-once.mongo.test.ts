// A one-time Trigger's claim, through real MongoDB transactions.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same replica set.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentTriggers } from '../trigger-db'
import { triggerIsLive } from '../trigger-pending'

import { claimFireOnceTrigger } from './read'

import type { AgentTrigger } from '../trigger-db'

import { closeDb, connectDb } from '@/lib/db'

const _id = new ObjectId()
const trigger = {
  _id,
  userId: 'u',
  teamId: 't',
  name: 'Personality check-in',
  triggerType: 'cron',
  cronExpression: '30 2 1 1 *',
  targetSessionId: 'bot',
  messageTemplate: 'Ask once',
  enabled: true,
  fireOnce: true,
  configRevision: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
} as AgentTrigger

describe.skipIf(!process.env.TEST_MONGODB_URI)('one-time Trigger claim', () => {
  beforeAll(async () => {
    await connectDb()
    await agentTriggers().insertOne({ ...trigger })
  })
  afterAll(async () => {
    await agentTriggers().deleteOne({ _id })
    await closeDb()
  })

  test('two fires at once: exactly one claims it, and it is left off', async () => {
    const claims = await Promise.all([claimFireOnceTrigger(trigger), claimFireOnceTrigger(trigger)])

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await agentTriggers().findOne({ _id }))?.enabled).toBe(false)
  })

  test('a redelivered fire finds it off and does not run again', async () => {
    expect(await claimFireOnceTrigger(trigger)).toBe(false)
  })

  test('its fire is still delivered after the claim, but only once it has fired', async () => {
    const fresh = new ObjectId()

    await agentTriggers().insertOne({ ...trigger, _id: fresh, enabled: false })
    expect(await triggerIsLive(fresh.toHexString(), 'bot')).toBe(false)

    await agentTriggers().updateOne({ _id: fresh }, { $set: { lastFiredAt: new Date() } })
    expect(await triggerIsLive(fresh.toHexString(), 'bot')).toBe(true)
    expect(await triggerIsLive(fresh.toHexString(), 'other')).toBe(false)
    await agentTriggers().deleteOne({ _id: fresh })
  })
})
