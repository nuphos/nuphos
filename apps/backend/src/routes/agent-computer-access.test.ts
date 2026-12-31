import { readdirSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'

import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

/**
 * What a Viewer may do with the team's computers, asked of the real app: its
 * auth middleware, its router and the default dependencies of each route. A
 * route served by another handler, or without its check, fails here.
 */
const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const VIEWER = '64b5f1c2e4b0a1d2c3e4f5ab'
const OWNER = '64b5f1c2e4b0a1d2c3e4f5ac'
const roles: Record<string, string> = { [VIEWER]: 'VIEWER', [OWNER]: 'ADMINISTRATOR' }

const computer = {
  userId: OWNER,
  deviceId: 'shared-1',
  label: 'Team computer',
  box: { provider: 'instabox', sandboxId: 'm_1', teamId: TEAM, createdBy: OWNER },
  access: [{ teamId: TEAM, everyone: true, userIds: [], managerIds: [] }],
}
const renamed: string[] = []

useDb({
  db: (() => ({
    collection: () => ({
      findOne: () => Promise.resolve(null),
      find: () => ({ toArray: () => Promise.resolve([]) }),
    }),
  })) as unknown as typeof dbActual.db,
})
useIdentity({
  authenticateToken: (token: string) =>
    Promise.resolve(
      token in roles ? { user: { id: token, email: 'ada@example.com', name: 'Ada' } } : null,
    ),
  getTeamMembership: (userId: string, teamId: string) =>
    Promise.resolve(teamId === TEAM && roles[userId] ? { role: roles[userId] } : null),
} as never)
useAgentDeviceStore({
  getAgentDevice: () => Promise.resolve(null),
  listTeamBoxes: () => Promise.resolve([computer]),
  findGrantedDevices: () => Promise.resolve([]),
  renameAgentDevice: (_userId: string, _deviceId: string, label: string) => {
    renamed.push(label)

    return Promise.resolve({ ...computer, label })
  },
} as never)

for (const file of readdirSync(new URL('../lib/test/doubles', import.meta.url))) {
  await import(`@/lib/test/doubles/${file}`)
}

const { app } = await import('@/index-app')

async function call(userId: string, method: string, path: string, body?: unknown) {
  const res = await app.request(`/agent/devices${path}?teamId=${TEAM}`, {
    method,
    headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const json = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string }
  }

  return { status: res.status, ...json.error }
}

const share = { level: 'full', everyone: false, userIds: [] }

describe('a Viewer', () => {
  test.each([
    ['POST', '', { label: 'Mine' }, 'Only team administrators can create a computer from Nuphos'],
    [
      'POST',
      '/boxes',
      { label: 'Mine' },
      'Only team administrators can create a computer from Nuphos',
    ],
    ['PATCH', '/shared-1', { label: 'Mine' }, 'Only the owner of this computer can rename it.'],
    [
      'PUT',
      '/shared-1/share',
      share,
      'Only the owner of this computer can change who it is shared with.',
    ],
    [
      'PUT',
      '/shared-1/box/access',
      { everyone: false, userIds: [] },
      'Only the owner of this computer can change who it is shared with.',
    ],
  ])('%s /agent/devices%s is refused', async (method, path, body, message) => {
    expect(await call(VIEWER, method, path, body)).toMatchObject({ status: 403, message })
    expect(renamed).toEqual([])
  })

  test('sees who a computer they use is shared with', async () => {
    expect((await call(VIEWER, 'GET', '/shared-1/share')).status).toBe(200)
  })
})

test('its owner can rename the computer', async () => {
  expect((await call(OWNER, 'PATCH', '/shared-1', { label: 'Renamed' })).status).toBe(200)
  expect(renamed).toEqual(['Renamed'])
})
