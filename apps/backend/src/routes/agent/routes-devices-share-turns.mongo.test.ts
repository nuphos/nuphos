import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { agentConversations } from '@/lib/agent/db/shared'
import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import * as runtime from '@/lib/claude-code-preview/session-execution-state'
import { closeDb, connectDb } from '@/lib/db'

import { createDeviceShareRoutes, deviceShareDeps } from './routes-devices-share'

import type { AgentDevice } from '@/lib/agent/devices/store'
import type { AuthVariables } from '@/middleware/auth'

const team = randomUUID()
const device: AgentDevice = {
  userId: 'owner',
  deviceId: `mac-${randomUUID()}`,
  label: 'Fictional Mac',
  platform: 'darwin',
  allowLocalExec: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}
const conversation = (userId: string, deviceId: string) => ({
  sessionId: randomUUID(),
  userId,
  teamId: team,
  title: 'Fictional',
  firstMessage: '',
  messageCount: 1,
  createdAt: new Date(0),
  lastActiveAt: new Date(0),
  runtimeId: localRuntimeId({ userId: 'owner', deviceId, provider: 'codex' }),
  claudeCodePreview: { openabSessionId: randomUUID(), runtimeUrl: 'x', createdAt: new Date(0) },
})
const theirs = conversation('mate', device.deviceId)
const elsewhere = conversation('mate', `${device.deviceId}-other`)
const kept = conversation('other', device.deviceId)

describe.skipIf(!process.env.TEST_MONGODB_URI)('unsharing a computer', () => {
  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertMany([theirs, elsewhere, kept] as never)
  })

  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: team })
    await closeDb()
  })

  test('stops the turns of whoever lost it, reaching the computer as its owner', async () => {
    const cancel = spyOn(runtime, 'cancelConversationRuntime').mockResolvedValue()
    const routes = createDeviceShareRoutes({
      ...deviceShareDeps,
      access: {
        ...deviceShareDeps.access,
        getDevice: async () => device,
        role: async () => 'EDITOR',
      },
      isMember: async () => true,
      teamMembers: async () => [{ id: 'owner' }, { id: 'mate' }, { id: 'other' }],
      setUse: async () => true,
      dropTrusts: async () => {},
    })
    const server = new Hono<{ Variables: AuthVariables }>()

    server.use('*', async (c, next) => {
      c.set('userId', 'owner')
      await next()
    })
    server.route('/', routes)
    try {
      const response = await server.request(`/devices/${device.deviceId}/share?teamId=${team}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ level: 'full', everyone: false, userIds: ['other'] }),
      })

      expect(response.status).toBe(200)
      await Bun.sleep(500)
      expect(cancel.mock.calls.map(([stopped, as]) => [stopped.sessionId, as])).toEqual([
        [theirs.sessionId, 'owner'],
      ])
    } finally {
      cancel.mockRestore()
    }
  })
})
