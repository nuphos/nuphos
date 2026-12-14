// The wiring the backend really runs: which computers' Bots a tunnel wakes, through the real
// default holder callbacks and the default 5 s heartbeat and 15 s silence. Slow on purpose.
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { websocket } from 'hono/bun'

import { onDevice } from '@/lib/agent/deliver-waiting-answers'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useBoxInstaboxState } from '@/lib/test/doubles/box-instabox-state'
import { useBoxUsageHistory } from '@/lib/test/doubles/box-usage-history'
import { useChannelMissedPosts } from '@/lib/test/doubles/channel-missed-posts'
import { useDeliverWaitingAnswers } from '@/lib/test/doubles/deliver-waiting-answers'
import { usePresenceAlerts } from '@/lib/test/doubles/presence-alerts'

import { createDeviceRuntimeRoutes, defaultDependencies } from './routes-device-runtime'

import type { AuthVariables } from '@/middleware/auth'

const wakes: unknown[] = []

useChannelMissedPosts({
  wakeMissedPosts: async (filter) => {
    wakes.push(filter)
  },
})
useDeliverWaitingAnswers({ deliverWaitingAnswersOn: async () => {} })
usePresenceAlerts({ presenceChanged: async () => {} })
useBoxUsageHistory({ noteBoxPresence: () => {} })
useBoxInstaboxState({ noteBoxEviction: async () => {} })
useAgentDeviceStore({
  getAgentDevice: async (userId, deviceId) => ({
    userId,
    deviceId,
    label: 'Mac',
    platform: 'darwin',
    allowLocalExec: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
})

describe('what a reconnecting computer wakes', () => {
  test('a dark wake that sleeps again wakes no Bot; a computer that stays wakes them once', async () => {
    const app = new Hono<{ Variables: AuthVariables }>()

    app.use('*', async (c, next) => {
      c.set('userId', 'owner')
      await next()
    })
    // Signed in by the stand-in above, with no credential for the tunnel to check again.
    app.route(
      '/agent',
      createDeviceRuntimeRoutes({ ...defaultDependencies(), signedIn: async () => true }),
    )
    const server = Bun.serve({
      port: 0,
      websocket,
      fetch: (req, bunServer) => app.fetch(req, { server: bunServer }),
    })
    const connect = async (deviceId: string, answers: boolean) => {
      const desktop = new WebSocket(
        `ws://127.0.0.1:${String(server.port)}/agent/devices/${deviceId}/runtime-tunnel`,
      )

      desktop.addEventListener('message', (event) => {
        if (answers && (JSON.parse(String(event.data)) as { t: string }).t === 'ping')
          desktop.send(JSON.stringify({ t: 'pong' }))
      })
      await new Promise((resolve) => desktop.addEventListener('open', resolve))
      // The first frame claims the computer.
      desktop.send(JSON.stringify({ t: 'pong' }))

      return desktop
    }

    try {
      // Speaks once, then the Mac sleeps again: the backend ends it after 15 s of silence.
      const dozing = await connect('dozing', false)
      const awake = await connect('awake', true)

      await new Promise((resolve) => dozing.addEventListener('close', resolve))
      // The one that stays turns steady on a heartbeat of its own, up to one beat after the other
      // is gone; once gone, that one can wake nothing more.
      while (wakes.length === 0) await Bun.sleep(100)
      expect(wakes).toEqual([onDevice('owner', 'awake')])
      awake.close()
    } finally {
      void server.stop(true)
    }
  }, 40_000)
})
