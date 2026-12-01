// Team lookups on agent_devices against a real MongoDB: they go through an index instead of
// scanning the collection, and setup drops the partial indexes the planner could never use.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { setupDeviceGrantIndexes } from './device-grants'
import {
  agentDevices,
  listDevicesGrantedInTeam,
  listTeamBoxes,
  setupAgentDeviceIndexes,
} from './store'

const TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()

async function indexUses(name: string): Promise<number> {
  const [stats] = await agentDevices()
    .aggregate<{ accesses: { ops: number } }>([{ $indexStats: {} }, { $match: { name } }])
    .toArray()

  return stats?.accesses.ops ?? 0
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('agent device team indexes', () => {
  beforeAll(async () => {
    await connectDb()
    // The first boot of a new deployment: the collection does not exist yet.
    await agentDevices()
      .drop()
      .catch(() => {})
    await Promise.all([setupAgentDeviceIndexes(), setupDeviceGrantIndexes()])
    // What an older release leaves behind: partial indexes a team filter never matches.
    await agentDevices().createIndex(
      { 'shares.teamId': 1 },
      { partialFilterExpression: { 'shares.0': { $exists: true } }, name: 'agent_device_shares' },
    )
    await agentDevices().createIndex(
      { 'access.teamId': 1 },
      { partialFilterExpression: { 'access.0': { $exists: true } }, name: 'agent_device_access' },
    )
    await Promise.all([setupAgentDeviceIndexes(), setupDeviceGrantIndexes()])

    const now = new Date()
    const grant = { teamId: TEAM, everyone: true, userIds: [], managerIds: [] }

    await agentDevices().insertMany([
      {
        userId: OWNER,
        deviceId: 'laptop',
        label: 'Laptop',
        platform: 'darwin',
        allowLocalExec: true,
        access: [grant],
        createdAt: now,
        updatedAt: now,
      },
      {
        userId: OWNER,
        deviceId: 'box',
        label: 'Box',
        platform: 'linux',
        allowLocalExec: false,
        box: { provider: 'instabox', teamId: TEAM },
        access: [grant],
        createdAt: now,
        updatedAt: now,
      },
    ])
  })

  afterAll(async () => {
    await agentDevices().deleteMany({ userId: OWNER })
    await closeDb()
  })

  test('setup drops the partial indexes and is safe to run again', async () => {
    await Promise.all([setupAgentDeviceIndexes(), setupDeviceGrantIndexes()])
    const names = (await agentDevices().indexes()).map((index) => index.name)

    expect(names).toContain('agent_device_access_team')
    expect(names).toContain('agent_device_box_team')
    expect(names).not.toContain('agent_device_access')
    expect(names).not.toContain('agent_device_shares')
  })

  test('the team grant lookup goes through the access index', async () => {
    const before = await indexUses('agent_device_access_team')

    expect((await listDevicesGrantedInTeam(TEAM)).map((device) => device.deviceId)).toEqual([
      'laptop',
    ])
    expect(await indexUses('agent_device_access_team')).toBe(before + 1)
  })

  test("the team's Boxes are found through the box index", async () => {
    const before = await indexUses('agent_device_box_team')

    expect((await listTeamBoxes(TEAM)).map((device) => device.deviceId)).toEqual(['box'])
    expect(await indexUses('agent_device_box_team')).toBe(before + 1)
  })
})
