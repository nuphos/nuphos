import { describe, expect, test } from 'bun:test'

import {
  computerUseGap,
  resolveConversationAccess,
  resolveConversationAccessList,
} from './conversation-computer'

import type { DeviceAccessDeps } from './box-access'
import type { AgentDevice } from './store'

const TEAM = 'team'
const mac = {
  userId: 'owner',
  deviceId: 'mac',
  label: 'Mac',
  createdAt: new Date(0),
  access: [{ teamId: TEAM, everyone: false, userIds: ['user'], managerIds: [] }],
} as unknown as AgentDevice
let lookups = 0
const deps: DeviceAccessDeps = {
  getDevice: async (userId, deviceId) => (userId === 'owner' && deviceId === 'mac' ? mac : null),
  listDevices: async () => [],
  listBoxes: async () => [],
  listGranted: async () => [],
  findGranted: async (_team, deviceId) => {
    lookups++

    return deviceId === 'mac' ? [mac] : []
  },
  role: async () => 'EDITOR',
}
const onMac = {
  userId: 'owner',
  teamId: TEAM,
  generalAccess: 'view' as const,
  participantIds: ['user', 'reader'],
  runtimeId: 'local_owner_mac',
}

describe('resolveConversationAccess', () => {
  test('a participant replies while they may use the computer, else reads', async () => {
    expect(await resolveConversationAccess(onMac, 'owner', deps)).toBe('owner')
    expect(await resolveConversationAccess(onMac, 'user', deps)).toBe('reply')
    expect(await resolveConversationAccess(onMac, 'reader', deps)).toBe('view')
    expect(await resolveConversationAccess(onMac, 'stranger', deps)).toBe('view')
    expect(
      await resolveConversationAccess({ ...onMac, generalAccess: 'none' }, 'stranger', deps),
    ).toBeNull()
  })

  test('whoever may use the computer replies, invited or not', async () => {
    const uninvited = { ...onMac, generalAccess: 'none' as const, participantIds: ['reader'] }

    expect(await resolveConversationAccess(uninvited, 'user', deps)).toBe('reply')
    expect(await resolveConversationAccess(uninvited, 'reader', deps)).toBe('view')
    expect(await resolveConversationAccess(uninvited, 'stranger', deps)).toBeNull()
  })

  test('a team runtime serves every participant, and only them', async () => {
    const managed = { ...onMac, runtimeId: 'managed-1' }

    expect(await resolveConversationAccess(managed, 'reader', deps)).toBe('reply')
    expect(await resolveConversationAccess(managed, 'stranger', deps)).toBe('view')
    expect(
      await resolveConversationAccess({ ...managed, generalAccess: 'none' }, 'stranger', deps),
    ).toBeNull()
  })

  test('a computer that is gone takes reply away', async () => {
    expect(
      await resolveConversationAccess({ ...onMac, runtimeId: 'local_owner_gone' }, 'user', deps),
    ).toBe('view')
  })

  test('a group chat runs on no computer: its people reply whatever it records', async () => {
    const group = { ...onMac, kind: 'channel', generalAccess: 'none' as const }

    for (const runtimeId of ['local_owner_mac', 'local_owner_gone']) {
      expect(await resolveConversationAccess({ ...group, runtimeId }, 'reader', deps)).toBe('reply')
      expect(await resolveConversationAccess({ ...group, runtimeId }, 'user', deps)).toBe('reply')
      expect(await resolveConversationAccess({ ...group, runtimeId }, 'stranger', deps)).toBeNull()
      expect(
        (await resolveConversationAccessList([{ ...group, runtimeId }], 'reader', deps))[0],
      ).toBe('reply')
    }
  })

  test('a page with a group chat and a chat on the same computer answers each on its own', async () => {
    const chat = { ...onMac, generalAccess: 'none' as const }
    const group = { ...chat, kind: 'channel' }

    expect(await resolveConversationAccessList([group, chat], 'reader', deps)).toEqual([
      'reply',
      'view',
    ])
    expect(await resolveConversationAccessList([chat, group], 'reader', deps)).toEqual([
      'view',
      'reply',
    ])
  })
})

test('a page asks about each computer once per viewer', async () => {
  lookups = 0
  const page = [
    onMac,
    { ...onMac, sessionId: 'b', participantIds: [] },
    { ...onMac, userId: 'user' },
  ]

  expect(await resolveConversationAccessList(page, 'user', deps)).toEqual([
    'reply',
    'reply',
    'owner',
  ])
  expect(lookups).toBe(1)
})

test('the gap names who cannot use the computer, and whether the actor can give it', async () => {
  expect(await computerUseGap(onMac, 'owner', ['user'], deps)).toBeUndefined()
  expect(await computerUseGap(onMac, 'owner', ['user', 'reader'], deps)).toMatchObject({
    computer: { deviceId: 'mac' },
    needing: ['reader'],
    canGrant: true,
  })
  // Someone who only uses the computer cannot give it away.
  expect(await computerUseGap(onMac, 'user', ['reader'], deps)).toMatchObject({ canGrant: false })
  expect(
    await computerUseGap({ ...onMac, runtimeId: 'managed-1' }, 'owner', ['reader'], deps),
  ).toBeUndefined()
})
