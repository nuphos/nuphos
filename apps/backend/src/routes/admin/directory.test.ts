import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useBoxInstabox } from '@/lib/test/doubles/box-instabox'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useVaultLastKey } from '@/lib/test/doubles/vault-last-key'
import { createRouter } from '@/routes/registry/router'

import type { AgentDevice } from '@/lib/agent/devices/store'
import type { AdminVars } from '@/routes/admin/auth'

const TEAM_ID = '66c0a1b2c3d4e5f6a7b8c9d0'
// The store matches a Box's team id exactly, so an id in another case finds none.
const teamsWithBoxes = new Set(['team-with-boxes', 'team-missing', TEAM_ID])

// What deleting a team did: teams marked deleted, machines killed and rows removed.
const deletedTeams: string[] = []
const killed: string[] = []
const removed: string[] = []

useIdentity({
  deleteTeamForAdmin: async (teamId) => {
    if (teamId === 'team-missing') return 'team_not_found'
    deletedTeams.push(teamId)

    return 'deleted'
  },
})

useAgentDeviceStore({
  listTeamBoxes: async (teamId) => {
    if (teamId === 'team-boxes-unreadable') throw new Error('store unavailable')
    if (!teamsWithBoxes.has(teamId)) return []

    return [
      { userId: 'owner-1', deviceId: 'box-a' },
      { userId: 'member-2', deviceId: 'box-b' },
    ] as AgentDevice[]
  },
  getAgentDevice: async () => null,
  revokeAgentDeviceCredential: async () => false,
  deleteAgentDevice: async (userId, deviceId) => {
    removed.push(`${userId}/${deviceId}`)

    return true
  },
})

useBoxInstabox({
  destroyBox: async (userId, deviceId) => {
    killed.push(`${userId}/${deviceId}`)

    return true
  },
})

useVaultLastKey({
  retireComputerVaultKeys: async (_userId, _deviceId, remove) => {
    await remove()

    return true
  },
})

const { registerAdminDirectoryRoutes } = await import('./directory')

const adminRoutes = new Hono<{ Variables: AdminVars }>()

registerAdminDirectoryRoutes(createRouter('/admin', adminRoutes))

const app = new Hono().route('/admin', adminRoutes).onError(errorHandler)

const deleteTeam = (teamId: string) =>
  app.request(`/admin/directory/teams/${teamId}`, { method: 'DELETE' })

beforeEach(() => {
  deletedTeams.length = 0
  killed.length = 0
  removed.length = 0
})

describe('DELETE /admin/directory/teams/:id', () => {
  test('deleting a team deletes every Box the team owns', async () => {
    const response = await deleteTeam('team-with-boxes')

    expect(response.status).toBe(204)
    expect(deletedTeams).toEqual(['team-with-boxes'])
    expect(killed).toEqual(['owner-1/box-a', 'member-2/box-b'])
    expect(removed).toEqual(['owner-1/box-a', 'member-2/box-b'])
  })

  test('a team id in uppercase still deletes the team’s Boxes', async () => {
    const response = await deleteTeam(TEAM_ID.toUpperCase())

    expect(response.status).toBe(204)
    expect(killed).toEqual(['owner-1/box-a', 'member-2/box-b'])
    expect(removed).toEqual(['owner-1/box-a', 'member-2/box-b'])
  })

  test('a team that is not found leaves its Boxes alone', async () => {
    const response = await deleteTeam('team-missing')

    expect(response.status).toBe(404)
    expect(killed).toEqual([])
    expect(removed).toEqual([])
  })

  test('when the team’s Boxes cannot be read, the team is not deleted, so the delete can be retried', async () => {
    const response = await deleteTeam('team-boxes-unreadable')

    expect(response.status).toBe(500)
    expect(deletedTeams).toEqual([])
  })
})
