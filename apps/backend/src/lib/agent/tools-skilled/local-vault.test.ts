import { beforeEach, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentDeviceAudit } from '@/lib/test/doubles/agent-devices-audit'
import { useAgentDeviceInstances } from '@/lib/test/doubles/agent-devices-instances'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { AgentConversation } from '@/lib/agent/db'
import type { DeviceExecAuditInput } from '@/lib/agent/devices/audit'
import type { TeamMembership } from '@/lib/identity/types'

const teamId = '123456789012345678901234'
const shared = { vaults: ['alice'], items: [{ userId: 'alice', name: 'Alice', item: 'note' }] }
const target = { userId: 'computer-owner', actorId: 'owner', deviceId: 'selected', teamId }
let refusal: string | null = null
let audits: DeviceExecAuditInput[] = []

useAgentDeviceStore({ isActiveTeamMember: async () => true })
useAgentDeviceAudit({
  recordDeviceExecAudit: async (input) => {
    audits.push(input)
  },
})
useIdentity({ getTeamMembership: () => Promise.resolve({ role: 'EDITOR' } as TeamMembership) })
useAgentDb({
  getConversationBySessionId: () =>
    Promise.resolve({
      sessionId: 'session',
      userId: 'owner',
      teamId,
      participantIds: ['participant'],
    } as AgentConversation),
})
useAgentDeviceInstances({
  listLocalVaultItems: async (to) => {
    expect(to).toEqual(target)
    if (refusal) throw new AppError(409, 'agent_instance_failed', refusal)

    return shared
  },
  readLocalVaultItem: async (to, ref) => {
    expect(to).toEqual(target)
    expect(ref).toEqual({ owner: 'alice', item: 'note' })
    if (refusal) throw new AppError(409, 'agent_instance_failed', refusal)

    return '/vault/alice.note'
  },
})

const { createVaultTools } = await import('./local-vault')
const tools = () =>
  createVaultTools([{ deviceId: 'selected', ownerUserId: 'computer-owner', label: 'Computer' }], {
    userId: 'participant',
    conversationOwnerUserId: 'owner',
    teamId,
    sessionId: 'session',
    origin: 'user',
  })

beforeEach(() => {
  refusal = null
  audits = []
})

test('lists what is shared with the selected computer, and opens one there, answering its path', async () => {
  expect(await tools().vault_list.execute({ label: 'list' }, {})).toEqual(shared)
  expect(
    await tools().vault_get.execute({ label: 'get', owner: 'alice', item: 'note' }, {}),
  ).toEqual({ path: '/vault/alice.note' })
  expect(audits.map(({ command, outcome }) => ({ command, outcome }))).toEqual([
    { command: 'vault_list', outcome: 'unknown' },
    { command: 'vault_list', outcome: 'ok' },
    { command: 'vault_get alice/note', outcome: 'unknown' },
    { command: 'vault_get alice/note', outcome: 'ok' },
  ])
})

test('an unselected computer is refused, and the computer’s own refusal reaches the agent', async () => {
  expect(
    await tools().vault_list.execute({ label: 'list', device: 'unselected' }, {}),
  ).toHaveProperty('error')
  refusal = 'This item is not shared with this computer'
  expect(
    await tools().vault_get.execute({ label: 'get', owner: 'alice', item: 'note' }, {}),
  ).toEqual({ error: refusal })
})
