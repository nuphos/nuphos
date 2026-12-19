import { expect, test } from 'bun:test'

import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useManageAccess } from '@/lib/test/doubles/manage-access'

import { selectedComputer } from './selected-computer'

import type { AgentDevice } from '@/lib/agent/devices/store'

const conversation = { userId: 'owner', teamId: 'team', sessionId: 'chat' }
let selected: string[] = []
let canUse = true

useAgentSessionsShared({
  getAgentCredentialAccess: () => Promise.resolve({ deviceIds: selected } as never),
})
useManageAccess({
  requireDeviceUse: (_actor, _team, deviceId) =>
    canUse
      ? Promise.resolve({ userId: 'mac-owner', deviceId } as AgentDevice)
      : Promise.reject(new Error('Device is not available')),
})

test('a selected computer the owner may run things on is handed over with its own owner', async () => {
  selected = ['mac']
  canUse = true
  expect(await selectedComputer(conversation, 'mac')).toEqual({
    userId: 'mac-owner',
    deviceId: 'mac',
  })
})

test('a computer not selected for the conversation is not', async () => {
  selected = ['other']
  canUse = true
  expect(await selectedComputer(conversation, 'mac')).toBeUndefined()
})

test('a selected computer the owner can no longer run things on is not', async () => {
  selected = ['mac']
  canUse = false
  expect(await selectedComputer(conversation, 'mac')).toBeUndefined()
})
