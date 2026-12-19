import { expect, test } from 'bun:test'

import { requireDeviceUse } from './manage-access'

import type { DeviceAccessDeps } from './box-access'
import type { AgentDevice } from './store'

function box(): AgentDevice {
  return {
    userId: 'host',
    deviceId: 'box',
    label: 'Box',
    platform: 'linux',
    allowLocalExec: true,
    box: { provider: 'instabox', teamId: 't1', createdBy: 'owner' },
    access: [{ teamId: 't1', everyone: false, userIds: ['user'], managerIds: ['manager'] }],
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

function deps(device: AgentDevice): DeviceAccessDeps {
  return {
    getDevice: () => Promise.resolve(null),
    listDevices: () => Promise.resolve([]),
    listBoxes: () => Promise.resolve([device]),
    listGranted: () => Promise.resolve([]),
    findGranted: () => Promise.resolve([]),
    role: () => Promise.resolve('EDITOR'),
  }
}

test('whoever the computer is shared with opens a shell and signs its agents in (#7535)', async () => {
  // Someone a release before #7535 let manage it is just one more person it is shared with.
  for (const actor of ['owner', 'user', 'manager'])
    expect((await requireDeviceUse(actor, 't1', 'box', deps(box()))).deviceId).toBe('box')
})

test('one it is not shared with does not learn it exists', async () => {
  await expect(requireDeviceUse('stranger', 't1', 'box', deps(box()))).rejects.toMatchObject({
    status: 404,
  })
  const unshared = { ...box(), access: [] }

  await expect(requireDeviceUse('user', 't1', 'box', deps(unshared))).rejects.toMatchObject({
    status: 404,
  })
})
