// Folding the managers a release before #7535 kept into each grant's users, against a real
// MongoDB, since the pipeline update is what does it.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { foldDeviceManagers } from './device-grants-migration'
import { agentDevices } from './store'

const OWNER = new ObjectId().toHexString()

async function grants(deviceId: string) {
  return (await agentDevices().findOne({ userId: OWNER, deviceId }))?.access
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('folding device managers into users', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()
    const device = (deviceId: string, access: unknown[]) => ({
      userId: OWNER,
      deviceId,
      label: deviceId,
      platform: 'linux',
      allowLocalExec: true,
      access,
      createdAt: now,
      updatedAt: now,
    })

    await agentDevices().insertMany([
      device('managed', [
        { teamId: 'a', everyone: false, userIds: ['mate', 'lead'], managerIds: ['lead', 'admin'] },
        { teamId: 'b', everyone: true, userIds: [], managerIds: [] },
      ]),
      device('plain', [{ teamId: 'a', everyone: false, userIds: ['mate'], managerIds: [] }]),
    ] as never)
  })

  afterAll(async () => {
    await agentDevices().deleteMany({ userId: OWNER })
    await closeDb()
  })

  test('managers join the users once each, nobody is dropped, and a second run is harmless', async () => {
    expect(await foldDeviceManagers()).toBeGreaterThanOrEqual(1)
    const folded = [
      { teamId: 'a', everyone: false, userIds: ['mate', 'lead', 'admin'], managerIds: [] },
      { teamId: 'b', everyone: true, userIds: [], managerIds: [] },
    ]

    expect(await grants('managed')).toEqual(folded)
    expect(await grants('plain')).toEqual([
      { teamId: 'a', everyone: false, userIds: ['mate'], managerIds: [] },
    ])
    await foldDeviceManagers()
    expect(await grants('managed')).toEqual(folded)
  })
})
