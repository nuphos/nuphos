import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'

import { grafanaInstancesRoutes } from './grafana-instances'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

const instanceId = new ObjectId().toHexString()
const access = {
  memberAllowList: ['owner'],
  ownerUserId: 'owner',
  updatedAt: new Date(),
  updatedBy: 'owner',
}

useByosSecrets({ grafanaBindingToken: () => 'sa-token' })
useByosAccount({
  findGrafanaInstance: async () => ({
    id: new ObjectId(instanceId),
    name: 'g',
    grafanaUrl: 'https://g.example.com',
    access,
  }),
})

function app(userId: string, role: 'ADMINISTRATOR' | 'EDITOR') {
  const root = new Hono<{ Variables: TeamAuthVariables }>()

  root.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString() as VerifiedTeamId)
    c.set('userId', userId)
    c.set('teamRole', role)
    await next()
  })
  root.route('/', grafanaInstancesRoutes)

  return root.onError(errorHandler)
}

test("another member cannot read through a personal Grafana instance's proxy", async () => {
  const response = await app('teammate', 'EDITOR').request(`/${instanceId}/proxy/api/search`)

  expect(response.status).toBe(404)
})

test("an admin cannot see another member's personal Grafana instance", async () => {
  const response = await app('admin', 'ADMINISTRATOR').request(`/${instanceId}/access`)

  expect(response.status).toBe(404)
})
