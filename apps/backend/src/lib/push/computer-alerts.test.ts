import { beforeEach, describe, expect, test } from 'bun:test'

import { createComputerAlerts } from './computer-alerts'

import type { ApnsRequest } from './apns'
import type { PushDevice } from './devices'

const phone = (token: string, extra: Partial<PushDevice> = {}): PushDevice => ({
  userId: 'user-1',
  token,
  deviceId: `phone-${token}`,
  platform: 'ios',
  environment: 'sandbox',
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...extra,
})

let phones: PushDevice[]
let sent: ApnsRequest[]
let subscriptions: string[]

const alerts = () =>
  createComputerAlerts({
    credentials: () => ({
      keyId: 'k',
      teamId: 't',
      privateKey: 'p',
      bundleId: 'ai.nuphos.ios',
      environment: 'sandbox',
    }),
    send: async (_credentials, request) => {
      sent.push(request)

      return { status: 200 }
    },
    devices: {
      register: async () => {},
      unregister: async () => {},
      listForUser: async () => phones,
      removeToken: async () => {},
    },
    subscribed: async (_userId, deviceId) => subscriptions.includes(deviceId),
    now: () => 0,
  })

const change = (online: boolean) =>
  ({
    deviceId: 'mac-1',
    state: online ? 'online' : 'offline',
    title: online ? 'MacBook Pro is back online' : 'MacBook Pro is offline',
    body: 'Agents',
  }) as const

const signedOut = (agent: string) =>
  ({
    deviceId: 'mac-1',
    state: `signed_out:local_user-1_mac-1_${agent}`,
    title: `${agent} is signed out on MacBook Pro`,
    body: 'Conversations',
  }) as const

beforeEach(() => {
  phones = [phone('aa'), phone('bb')]
  sent = []
  subscriptions = ['mac-1']
})

describe('computer alerts', () => {
  test('legacy true and missing preferences do not subscribe a computer', async () => {
    subscriptions = []
    phones = [phone('aa', { computerAlerts: true }), phone('bb')]
    await alerts()('user-1', change(false))
    expect(sent).toHaveLength(0)
  })
  test('only the explicitly subscribed computer sends alerts', async () => {
    subscriptions = ['mac-2']
    await alerts()('user-1', change(false))
    expect(sent).toHaveLength(0)
  })
  test('open the app, and back online replaces the offline alert', async () => {
    const alert = alerts()

    await alert('user-1', change(false))
    await alert('user-1', change(true))

    expect(sent).toHaveLength(4)
    expect(sent[0]?.payload).toEqual({
      aps: { alert: { title: 'MacBook Pro is offline', body: 'Agents' }, sound: 'default' },
      accountId: 'user-1',
    })
    expect(sent.map((request) => request.collapseId)).toEqual(Array(4).fill('computer:mac-1'))
  })

  test('a sign-out is not swallowed by the same computer going offline', async () => {
    const alert = alerts()

    await alert('user-1', change(false))
    await alert('user-1', signedOut('codex'))

    expect(sent).toHaveLength(4)
    expect(sent[2]?.payload).toEqual({
      aps: {
        alert: { title: 'codex is signed out on MacBook Pro', body: 'Conversations' },
        sound: 'default',
      },
      accountId: 'user-1',
    })
  })

  test("each agent's sign-out is its own alert, and the computer's presence replaces neither", async () => {
    const alert = alerts()

    // Both logins expired while the laptop slept: one report, two sign-outs.
    await alert('user-1', signedOut('claude-code'))
    await alert('user-1', signedOut('codex'))
    await alert('user-1', change(true))

    // Both phones heard all three, and no alert's collapse id replaces another's.
    expect(sent.map((request) => request.collapseId)).toEqual([
      ...Array(2).fill('computer:mac-1:signed_out:local_user-1_mac-1_claude-code'),
      ...Array(2).fill('computer:mac-1:signed_out:local_user-1_mac-1_codex'),
      ...Array(2).fill('computer:mac-1'),
    ])
  })

  test('explicit account subscriptions replace legacy phone preferences and skip Android', async () => {
    phones = [
      phone('aa', { computerAlerts: false }),
      phone('bb'),
      phone('cc', { platform: 'android' }),
    ]
    await alerts()('user-1', change(false))

    expect(sent.map((request) => request.deviceToken)).toEqual(['aa', 'bb'])
  })

  test('FCM delivers only to matching Android phones for the subscribed computer', async () => {
    const androidTokens: string[] = []

    phones = [
      phone('matching', { platform: 'android', projectId: 'test-project', computerAlerts: false }),
      phone('other', { platform: 'android', projectId: 'other-project' }),
    ]
    const alert = createComputerAlerts({
      credentials: () => null,
      send: async () => ({ status: 200 }),
      devices: {
        register: async () => {},
        unregister: async () => {},
        listForUser: async () => phones,
        removeToken: async () => {},
      },
      subscribed: async (_userId, deviceId) => subscriptions.includes(deviceId),
      now: () => 0,
      fcmProject: () => 'test-project',
      sendFcm: async (_project, token) => {
        androidTokens.push(token)

        return { status: 200, deadToken: false }
      },
    })

    subscriptions = []
    await alert('user-1', change(false))
    expect(androidTokens).toEqual([])
    subscriptions = ['mac-1']
    await alert('user-1', change(false))
    expect(androidTokens).toEqual(['matching'])
  })
})
