import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import {
  createComputerSubscriptionRoutes,
  createLiveActivityRoutes,
  createPushDeviceRoutes,
} from '@/routes/push-devices'

import type { PushDeviceRegistration, PushDeviceStore } from '@/lib/push/devices'
import type { LiveActivityRow, LiveActivityToken } from '@/lib/push/live-activities'
import type { AuthVariables } from '@/middleware/auth'

const TOKEN = 'AB'.repeat(32)
let registered: { userId: string; device: PushDeviceRegistration }[]
let unregistered: { userId: string; token: string }[]
let activities: { sessionId: string; token: LiveActivityToken; row: LiveActivityRow }[]
let forgotten: { userId: string; token: string }[]

const store: PushDeviceStore = {
  register: async (userId, device) => {
    registered.push({ userId, device })
  },
  unregister: async (userId, token) => {
    unregistered.push({ userId, token })
  },
  listForUser: async () => [],
  removeToken: async () => {},
}

const app = new Hono<{ Variables: AuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', 'user-1')
  await next()
})
app.route('/push', createPushDeviceRoutes(store).mount())
app.route(
  '/push',
  createLiveActivityRoutes(
    async (sessionId, token, row) => {
      activities.push({ sessionId, token, row })
    },
    async (userId, teamId, sessionId) => {
      if (userId !== 'user-1' || teamId !== 'team-1') return null
      if (sessionId === 'readable') return { title: 'Fix login' }
      if (sessionId === 'bot') return { title: 'Triage', bot: true }

      return sessionId === 'untitled' ? {} : null
    },
    async (userId, token) => {
      forgotten.push({ userId, token })
    },
  ).mount(),
)
app.onError(errorHandler)

function put(body: unknown) {
  return app.request('/push/devices', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  registered = []
  unregistered = []
  activities = []
  forgotten = []
})

describe('push device routes', () => {
  test('registers the device for the signed-in user with a normalized token', async () => {
    const response = await put({
      token: TOKEN,
      deviceId: 'vendor-id',
      environment: 'sandbox',
      bundleId: 'ai.nuphos.ios',
      platform: 'ios',
    })

    expect(response.status).toBe(200)
    expect(registered).toEqual([
      {
        userId: 'user-1',
        device: {
          token: TOKEN.toLowerCase(),
          deviceId: 'vendor-id',
          environment: 'sandbox',
          bundleId: 'ai.nuphos.ios',
          platform: 'ios',
        },
      },
    ])
  })

  test('stores a known app icon and rejects any other', async () => {
    const device = { token: TOKEN, deviceId: 'd', environment: 'sandbox' }

    expect((await put({ ...device, appIcon: 'Z9' })).status).toBe(400)
    expect((await put({ ...device, appIcon: 'C2' })).status).toBe(200)
    expect(registered.map((r) => r.device.appIcon)).toEqual(['C2'])
  })

  test('rejects a malformed token or environment', async () => {
    expect((await put({ token: 'nope', deviceId: 'd', environment: 'sandbox' })).status).toBe(400)
    expect((await put({ token: TOKEN, deviceId: 'd', environment: 'staging' })).status).toBe(400)
    expect(registered).toEqual([])
  })

  test('unregisters only for the signed-in user', async () => {
    const response = await app.request(`/push/devices/${TOKEN}`, { method: 'DELETE' })

    expect(response.status).toBe(200)
    expect(unregistered).toEqual([{ userId: 'user-1', token: TOKEN.toLowerCase() }])
  })
})

describe('Android FCM device registration', () => {
  const token = 'AbC:Mixed_Case-token.123'

  test('preserves the opaque FCM token and project binding', async () => {
    const response = await put({
      token,
      deviceId: 'android-1',
      platform: 'android',
      environment: 'production',
      bundleId: 'ai.nuphos.android',
      projectId: 'nuphos-android',
    })

    expect(response.status).toBe(200)
    expect(registered[0]?.device.token).toBe(token)
    expect(registered[0]?.device.projectId).toBe('nuphos-android')
  })
  test('unregisters Android tokens without changing their case', async () => {
    const response = await app.request(
      `/push/devices/${encodeURIComponent(token)}?platform=android`,
      { method: 'DELETE' },
    )

    expect(response.status).toBe(200)
    expect(unregistered[0]?.token).toBe(token)
  })
  test('rejects incomplete or invalid Android registration', async () => {
    expect((await put({ token, deviceId: 'd', platform: 'android' })).status).toBe(400)
    expect(
      (
        await put({
          token: 'bad token',
          deviceId: 'd',
          platform: 'android',
          environment: 'production',
          bundleId: 'ai.nuphos.android',
          projectId: 'nuphos-android',
        })
      ).status,
    ).toBe(400)
  })
})

describe('Live Activity registration', () => {
  function putActivity(body: Record<string, unknown>) {
    return app.request('/push/live-activities', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: TOKEN, teamId: 'team-1', environment: 'production', ...body }),
    })
  }

  test("stores the token with the conversation's own title, not the client's", async () => {
    expect((await putActivity({ sessionId: 'readable', title: 'Spoofed' })).status).toBe(200)
    expect(activities).toEqual([
      {
        sessionId: 'readable',
        token: { token: TOKEN.toLowerCase(), userId: 'user-1', environment: 'production' },
        row: { teamId: 'team-1', title: 'Fix login' },
      },
    ])
  })

  test('a readable conversation without a title still gets a row', async () => {
    expect((await putActivity({ sessionId: 'untitled' })).status).toBe(200)
    expect(activities.map((a) => a.row)).toEqual([{ teamId: 'team-1', title: '' }])
  })

  test('accepts a Bot without putting it on the card', async () => {
    expect((await putActivity({ sessionId: 'bot' })).status).toBe(200)
    expect(activities).toEqual([])
  })

  test('refuses a conversation the user cannot read', async () => {
    expect((await putActivity({ sessionId: 'someone-elses' })).status).toBe(404)
    expect((await putActivity({ sessionId: 'readable', teamId: 'team-2' })).status).toBe(404)
    expect(activities).toEqual([])
  })

  test('forgets a dismissed card as the signed-in user, with a normalized token', async () => {
    const remove = (token: string) =>
      app.request(`/push/live-activities/${token}`, { method: 'DELETE' })

    expect((await remove(TOKEN)).status).toBe(200)
    expect((await remove('not-a-token')).status).toBe(400)
    expect(forgotten).toEqual([{ userId: 'user-1', token: TOKEN.toLowerCase() }])
  })
})

describe('personal computer subscriptions', () => {
  test('defaults empty and subscribes and unsubscribes only as the authenticated person', async () => {
    const selected = new Map<string, Set<string>>()
    const routes = createComputerSubscriptionRoutes({
      list: async (userId) => [...(selected.get(userId) ?? [])],
      set: async (userId, deviceId, enabled) => {
        const ids = selected.get(userId) ?? new Set<string>()

        if (enabled) ids.add(deviceId)
        else ids.delete(deviceId)
        selected.set(userId, ids)
      },
    })
    const app = new Hono<{ Variables: AuthVariables }>()

    app.use('*', async (c, next) => {
      c.set('userId', 'user-1')
      await next()
    })
    app.route('/subscriptions-test', routes.mount())
    const read = () => app.request('/subscriptions-test/computer-subscriptions')

    expect(await (await read()).json()).toEqual({ deviceIds: [] })
    const write = (enabled: boolean) =>
      app.request('/subscriptions-test/computer-subscriptions/mac-1', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled, userId: 'another-person' }),
      })

    expect((await write(true)).status).toBe(200)
    expect(await (await read()).json()).toEqual({ deviceIds: ['mac-1'] })
    expect(selected.has('another-person')).toBe(false)
    expect((await write(false)).status).toBe(200)
    expect(await (await read()).json()).toEqual({ deviceIds: [] })
  })
})
