import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { UptimeKumaApiError } from '@/lib/byos/uptime-kuma-core'
import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useCredentialRole } from '@/lib/test/doubles/byos-credential-role'
import { useByosUptimeKuma } from '@/lib/test/doubles/byos-uptime-kuma'
import { useModels } from '@/lib/test/doubles/models'

import type { VerifiedTeamId } from '@/middleware/auth'
import type { AgentUptimeKumaVars } from '@/routes/agent-sessions/shared'

const TEAM_ID = new ObjectId()
const USER_ID = new ObjectId().toHexString()
const VIEWER_ID = new ObjectId().toHexString()
const INSTANCE_ID = new ObjectId()

let monitorError: Error | null = null
let changed: string[] = []

useModels({
  teamByosBindings: () => ({
    findOne: async () => ({
      _id: TEAM_ID,
      uptimeKumaInstances: [
        {
          id: INSTANCE_ID,
          label: 'Status',
          baseUrl: 'https://status.example.com',
          authType: 'password',
          username: 'ops',
          access: { memberAllowList: ['*'], updatedAt: new Date(), updatedBy: USER_ID },
        },
      ],
    }),
  }),
})

useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ uptimeKumaInstanceIds: [INSTANCE_ID.toHexString()] }),
})

useCredentialRole({
  canMintCredentials: async (_teamId, userIds) => !userIds.includes(VIEWER_ID),
})

useByosUptimeKuma({
  listUptimeKumaMonitors: async () => [],
  getUptimeKumaMonitor: async () => {
    if (monitorError) throw monitorError

    return { id: 7, name: 'API' }
  },
  createUptimeKumaMonitor: async () => {
    changed.push('create')

    return { id: 8, name: 'New' }
  },
  updateUptimeKumaMonitor: async (_handle, id) => {
    changed.push(`update ${id}`)

    return { id, name: 'Renamed' }
  },
  deleteUptimeKumaMonitor: async (_handle, id) => {
    changed.push(`delete ${id}`)
  },
  pauseUptimeKumaMonitor: async (_handle, id) => {
    changed.push(`pause ${id}`)
  },
  resumeUptimeKumaMonitor: async (_handle, id) => {
    changed.push(`resume ${id}`)
  },
})

const { uptimeKumaScoped } = await import('@/routes/agent-sessions/uptime-kuma')

function mounted(userId = USER_ID) {
  const outer = new Hono<{ Variables: AgentUptimeKumaVars }>()

  outer.onError(errorHandler)
  outer.use('*', async (c, next) => {
    c.set('teamId', TEAM_ID.toHexString() as VerifiedTeamId)
    c.set('userId', userId)
    c.set('agent', { userId, sessionId: 's-1' } as AgentUptimeKumaVars['agent'])
    await next()
  })
  outer.route('/uptime-kuma-instances/:instanceId', uptimeKumaScoped.mount())

  return (path: string, init?: RequestInit) =>
    outer.request(`/uptime-kuma-instances/${INSTANCE_ID.toHexString()}${path}`, init)
}

async function getMonitor(): Promise<{ status: number; code?: string }> {
  const res = await mounted()('/monitors/7')
  const body = (await res.json()) as { error?: { code: string } }

  return { status: res.status, code: body.error?.code }
}

// Agent conversations reach Uptime Kuma through this route, not the team one,
// so it must map errors the same way.
describe('GET uptime-kuma-instances/:id/monitors/:monitorId (session)', () => {
  test('a missing monitor is 404 monitor_not_found', async () => {
    monitorError = new UptimeKumaApiError(404, 'Uptime Kuma monitor 7 does not exist')

    expect(await getMonitor()).toEqual({ status: 404, code: 'monitor_not_found' })
  })

  test('a real upstream failure is still 503', async () => {
    monitorError = new UptimeKumaApiError(502, 'SQLITE_BUSY: database is locked')

    expect(await getMonitor()).toEqual({ status: 503, code: 'uptime_kuma_api_error' })
  })
})

test('pause pauses the monitor and resume resumes it', async () => {
  changed = []
  const request = mounted()

  expect((await request('/monitors/7/pause', { method: 'POST' })).status).toBe(204)
  expect(changed).toEqual(['pause 7'])
  expect((await request('/monitors/7/resume', { method: 'POST' })).status).toBe(204)
  expect(changed).toEqual(['pause 7', 'resume 7'])
})

test('a viewer can list the monitors', async () => {
  expect((await mounted(VIEWER_ID)('/monitors')).status).toBe(200)
})

describe('monitor writes need an editor', () => {
  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  test.each([
    { write: 'create', path: '/monitors', init: json('POST', { name: 'New' }), status: 201 },
    {
      write: 'update 7',
      path: '/monitors/7',
      init: json('PATCH', { name: 'Renamed' }),
      status: 200,
    },
    { write: 'delete 7', path: '/monitors/7', init: { method: 'DELETE' }, status: 204 },
    { write: 'pause 7', path: '/monitors/7/pause', init: { method: 'POST' }, status: 204 },
    { write: 'resume 7', path: '/monitors/7/resume', init: { method: 'POST' }, status: 204 },
  ])('$write', async ({ write, path, init, status }) => {
    changed = []

    expect((await mounted(VIEWER_ID)(path, init)).status).toBe(403)
    expect(changed).toEqual([])
    expect((await mounted()(path, init)).status).toBe(status)
    expect(changed).toEqual([write])
  })
})
