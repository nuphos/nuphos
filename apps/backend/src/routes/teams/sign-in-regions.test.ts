// Who may read the instance-wide counts, through the real app and its auth middleware.
import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { mintDashboardPanelToken } from '@/lib/dashboards/panel-principal'
import { cliTokenDenied } from '@/lib/identity/cli-token-access'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { NuphosTeamRole } from '@/lib/identity/types'

const REGIONS_TEAM = '64b5f1c2e4b0a1d2c3e4f5a9'
const OTHER_TEAM = '64b5f1c2e4b0a1d2c3e4f5a7'
const USER = '62e6289482f5f9d9408f1a79'
// Shorter cookie values are never tried as a session.
const SESSION = 'a-sign-in-session'
const PANEL = '64b5f1c2e4b0a1d2c3e4f5a8'
const configured = config.signInRegionsTeamId

let role: NuphosTeamRole | null = 'ADMINISTRATOR'
const reads: unknown[] = []
const stored = [
  {
    _id: '2031-03-04',
    regions: [{ country: 'US', newUsers: 1, activeUsers: 6, userIds: [USER] }],
    createdAt: new Date(),
  },
]

useDb({
  db: () => ({
    collection: (name: string) => ({
      // Only the panel lookup finds anything: the panel the token was minted for exists.
      findOne: (query: { _id?: unknown }) =>
        Promise.resolve(String(query._id) === PANEL ? { _id: PANEL } : null),
      find: (query: unknown) => {
        if (name === 'sign_in_region_days') reads.push(query)

        return { sort: () => ({ toArray: () => Promise.resolve(stored) }) }
      },
    }),
  }),
})
const authenticate = (token: string) =>
  Promise.resolve(
    token === SESSION ? { user: { id: USER, email: 'm@example.com', name: 'M' } } : null,
  )

useIdentity({
  authenticateToken: authenticate,
  authenticateSession: authenticate,
  getTeamMembership: (_user: string, team: string) =>
    Promise.resolve(role ? { role, team: { id: team } } : null),
})

const { app } = await import('@/index-app')
const { startSignInRegionSweep } = await import('@/lib/admin/sign-in-regions')

const get = (team = REGIONS_TEAM, query = '', token: string | null = SESSION) =>
  app.request(`/teams/${team}/sign-in-regions${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })

beforeEach(() => {
  role = 'ADMINISTRATOR'
  config.signInRegionsTeamId = REGIONS_TEAM
  reads.length = 0
})
afterAll(() => {
  config.signInRegionsTeamId = configured
})

describe('GET /teams/:teamId/sign-in-regions', () => {
  test('gives an administrator of the configured team the counts and nothing else', async () => {
    const response = await get()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      rows: [{ date: '2031-03-04', country: 'US', newUsers: 1, activeUsers: 6 }],
    })
  })

  test('refuses everyone else without reading the counts', async () => {
    expect((await get(REGIONS_TEAM, '', null)).status).toBe(401)
    expect((await get(OTHER_TEAM)).status).toBe(403)
    for (const other of ['EDITOR', 'VIEWER', null] as const) {
      role = other
      expect((await get()).status).toBe(403)
    }
    role = 'ADMINISTRATOR'
    config.signInRegionsTeamId = undefined
    expect((await get()).status).toBe(403)
    expect(reads).toEqual([])
  })

  test('does not follow the admin team, nor open /admin', async () => {
    // Its administrator, from `role`, still has no counts.
    expect(config.admin.teamId).toBeDefined()
    expect((await get(config.admin.teamId)).status).toBe(403)

    const adminTeam = config.admin.teamId

    config.admin.teamId = undefined
    try {
      expect((await get()).status).toBe(200)
      const admin = await app.request('/admin/session', {
        headers: { Cookie: `nuphos_token=${SESSION}` },
      })

      expect(admin.status).toBe(403)
    } finally {
      config.admin.teamId = adminTeam
    }
  })

  test.each([undefined, 'my-team'])('counts nothing when the team is %p', (team) => {
    config.signInRegionsTeamId = team
    const timers = spyOn(globalThis, 'setInterval')
    const errors = spyOn(console, 'error').mockImplementation(() => null)

    try {
      startSignInRegionSweep()()
      expect(timers).not.toHaveBeenCalled()
      // Unset is how it is turned off; a mistyped id is told to the operator.
      expect(errors.mock.calls.flat().map(String)).toEqual(
        team ? [expect.stringContaining('admin.sign_in_regions.invalid_team_id')] : [],
      )
    } finally {
      timers.mockRestore()
      errors.mockRestore()
    }
    expect(reads).toEqual([])
  })

  test('answers a dashboard panel as the administrator who wrote it', async () => {
    const panelOf = (teamId: string) =>
      mintDashboardPanelToken({ userId: USER, teamId, panelId: PANEL, ttlSec: 60 })

    expect((await get(REGIONS_TEAM, '?days=30', panelOf(REGIONS_TEAM))).status).toBe(200)
    expect((await get(REGIONS_TEAM, '', panelOf(OTHER_TEAM))).status).toBe(403)
    expect((await get(OTHER_TEAM, '', panelOf(OTHER_TEAM))).status).toBe(403)
    role = 'EDITOR'
    expect((await get(REGIONS_TEAM, '', panelOf(REGIONS_TEAM))).status).toBe(403)
  })

  test('refuses agent tokens and runs, as /admin does', () => {
    const path = `/teams/${REGIONS_TEAM}/sign-in-regions`

    expect(cliTokenDenied({ kind: 'agent' }, 'GET', path)).not.toBeNull()
    expect(cliTokenDenied({ kind: 'run' }, 'GET', path)).not.toBeNull()
  })

  test('refuses a range outside 1 to 400 days', async () => {
    for (const days of ['0', '401', 'x']) {
      expect((await get(REGIONS_TEAM, `?days=${days}`)).status).toBe(400)
    }
  })
})
