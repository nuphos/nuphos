import { afterEach, beforeEach, expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { localRuntimeStatusSchema } from '@/lib/agent/devices/local-runtime/protocol'
import { resetRuntimeReleaseCache } from '@/lib/claude-code-preview/runtime-release'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useLocalRuntimePresence } from '@/lib/test/doubles/local-runtime-presence'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

// Run with: cd apps/backend && bun test src/routes/teams/agent-runtimes-status-instances.test.ts

const claudeInstanceId = '11111111-1111-4111-8111-111111111111'
const claudeSecondId = '22222222-2222-4222-8222-222222222222'
const codexInstanceId = '33333333-3333-4333-8333-333333333333'
const runtimeId = localRuntimeId({
  userId: 'owner',
  deviceId: 'pc-1',
  provider: 'claude-code',
  instanceId: claudeInstanceId,
})

const presence = createMemoryPresenceStore()
const realFetch = globalThis.fetch

useRuntimeCatalog({
  requireRuntimeInstance: (_teamId, id) =>
    Promise.resolve({
      id,
      provider: 'claude-code',
      label: 'Claude Code',
      status: 'active',
      kind: 'local',
      createdAt: '',
    }),
})
useLocalRuntimePresence({ runtimePresenceStore: () => presence })
useAgentDeviceStore({
  agentDevices: () => ({ findOne: () => Promise.resolve(null) }),
})

beforeEach(() => {
  resetRuntimeReleaseCache()
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString()

    if (url.includes('@anthropic-ai/claude-code'))
      return Promise.resolve(Response.json({ version: '2.2.0' }))
    if (url.includes('@openai/codex')) return Promise.resolve(Response.json({ version: '0.9.0' }))

    return Promise.resolve(new Response('', { status: 404 }))
  }) as unknown as typeof globalThis.fetch
})

afterEach(() => {
  resetRuntimeReleaseCache()
  globalThis.fetch = realFetch
})

test('GET /agent-runtimes/:runtimeId/status lists providers reported only in status.instances', async () => {
  const parsed = localRuntimeStatusSchema.parse({
    app: { version: '0.40.0', update: { version: '0.41.0', ready: true } },
    agentUpdate: {},
    agents: {
      antigravity: { cli: { installed: true, loggedIn: true }, version: 'antigravity 1.0.0' },
    },
    instances: [
      {
        instanceId: claudeInstanceId,
        provider: 'claude-code',
        label: 'Work',
        state: 'ready',
        cli: { installed: true, loggedIn: true },
        version: 'claude-code 2.1.0',
      },
      {
        instanceId: claudeSecondId,
        provider: 'claude-code',
        label: 'Personal',
        state: 'ready',
        cli: { installed: true, loggedIn: true },
        version: 'claude-code 2.1.0',
      },
      {
        instanceId: codexInstanceId,
        provider: 'codex',
        label: 'Team',
        state: 'ready',
        cli: { installed: true, loggedIn: true },
        version: 'codex 0.8.0',
      },
    ],
  })

  await presence.put('owner', 'pc-1', { conn: 'c1', seenAt: Date.now(), status: parsed })

  const { Hono } = await import('hono')
  const { registerAgentRuntimeRoutes } = await import('./agent-runtimes')
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamRole', 'EDITOR')
    c.set('teamId', 'team-1' as VerifiedTeamId)
    c.set('userId', 'owner')
    await next()
  })
  registerAgentRuntimeRoutes(app)

  const response = await app.request(`/agent-runtimes/${runtimeId}/status`)

  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    online: true,
    runtimeAdapterVersion: 'claude-code 2.1.0',
    runtimeUpdate: {
      state: 'available',
      currentVersion: '0.40.0',
      latestVersion: '0.41.0',
      agents: [
        { provider: 'antigravity', currentVersion: '1.0.0' },
        { provider: 'claude-code', currentVersion: '2.1.0', latestVersion: '2.2.0' },
        { provider: 'codex', currentVersion: '0.8.0', latestVersion: '0.9.0' },
      ],
      targets: ['runtime', 'claude-code', 'codex'],
    },
  })
})
