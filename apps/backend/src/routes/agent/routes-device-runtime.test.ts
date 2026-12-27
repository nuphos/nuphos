import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { websocket } from 'hono/bun'

import { localRuntimeUrl } from '@/lib/agent/devices/local-runtime/address'
import { createLocalTunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { holderChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { openLocalRuntimeSocket } from '@/lib/agent/devices/local-runtime/socket'
import { errorHandler } from '@/lib/errors'
import {
  createDeviceRuntimeRoutes,
  recordStatusReport,
  runtimeTunnelEvents,
} from '@/routes/agent/routes-device-runtime'

import type { AuthVariables } from '@/middleware/auth'
import type { LocalRuntimePresence } from '@/lib/agent/devices/local-runtime/presence'
import type { DeviceRuntimeRouteDependencies } from '@/routes/agent/routes-device-runtime'
import type { Server } from 'bun'
import type { WSContext } from 'hono/ws'

const bus = createLocalTunnelBus()
const presence = createMemoryPresenceStore()
let server: Server<unknown> | undefined

afterEach(() => {
  // Not awaited: bun 1.3 never resolves stop() once the server has closed a socket itself.
  void server?.stop(true)
  server = undefined
})

function deps(
  overrides: Partial<DeviceRuntimeRouteDependencies> = {},
): DeviceRuntimeRouteDependencies {
  return {
    getAgentDevice: async (userId, deviceId) =>
      userId === 'owner' && deviceId === 'd1'
        ? {
            userId,
            deviceId,
            label: 'Mac',
            platform: 'darwin',
            allowLocalExec: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          }
        : null,
    holder: { bus, presence, heartbeatMs: 20, isMember: async (_u, teamId) => teamId === 't1' },
    listActivity: async () => ({ entries: [], nextCursor: null }),
    conversationTitlesFor: async () => new Map(),
    getTeamMembers: async () => [],
    ...overrides,
  }
}

function serve(userId: string, routeDeps = deps()): string {
  const app = new Hono<{ Variables: AuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('userId', userId)
    await next()
  })
  app.route('/agent', createDeviceRuntimeRoutes(routeDeps))
  app.onError(errorHandler)
  server = Bun.serve({
    port: 0,
    websocket,
    fetch: (req, bunServer) => app.fetch(req, { server: bunServer }),
  })

  return `127.0.0.1:${String(server.port)}`
}

function waitFor<T>(register: (resolve: (value: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('timed out'))
    }, 2_000)

    register((value) => {
      clearTimeout(timer)
      resolve(value)
    })
  })
}

describe('device runtime tunnel route', () => {
  test('a presence claim that fails on the first frame shuts the tunnel without rejecting', async () => {
    let failClaim!: (error: Error) => void
    const closed: unknown[][] = []
    const events = runtimeTunnelEvents('owner', 'd1', {
      ...deps().holder,
      presence: {
        ...presence,
        claim: () =>
          new Promise((_resolve, reject) => {
            failClaim = reject
          }),
      },
    })

    events.onOpen(new Event('open'), {
      send: () => {},
      close: (...args: unknown[]) => {
        closed.push(args)
      },
    } as unknown as WSContext)
    // The computer takes the device with its first frame (#3366), so that is where a claim fails.
    events.onMessage(new MessageEvent('message', { data: JSON.stringify({ t: 'pong' }) }))
    await Bun.sleep(0)
    failClaim(new Error('Device presence unavailable'))
    // Bun fails this test on an unhandled child rejection.
    await Bun.sleep(10)
    expect(closed).toEqual([[4001, 'Device presence unavailable']])
    events.onClose(new CloseEvent('close'))
  })

  test('a closed tunnel logs the most it ever had waiting to go out', async () => {
    const buffered = [0, 600_000, 2_000]
    const events = runtimeTunnelEvents('owner', 'd1', { ...deps().holder, heartbeatMs: 10 })

    events.onOpen(new Event('open'), {
      raw: { getBufferedAmount: () => buffered.shift() ?? 0 },
      send: () => {},
      close: () => {},
    } as unknown as WSContext)
    // Each ping is sent behind whatever is still waiting.
    while (buffered.length > 0) await Bun.sleep(10)
    const log = spyOn(console, 'log').mockImplementation(() => {})

    events.onClose(new CloseEvent('close', { code: 1006 }))
    await Bun.sleep(0)
    const lines = log.mock.calls.map(([line]) => JSON.parse(String(line)) as object)

    log.mockRestore()
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: 'agent.local_runtime.tunnel_closed',
        code: 1006,
        max_buffered_bytes: 600_000,
      }),
    )
  })

  test('the owner computer holds a tunnel that carries a stream end to end', async () => {
    const host = serve('owner')
    const desktop = new WebSocket(`ws://${host}/agent/devices/d1/runtime-tunnel`)

    desktop.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data)) as { t: string; s?: string; d?: string }

      if (frame.t === 'ping') desktop.send(JSON.stringify({ t: 'pong' }))
      if (frame.t === 'open') desktop.send(JSON.stringify({ t: 'opened', s: frame.s }))
      if (frame.t === 'data')
        desktop.send(JSON.stringify({ t: 'data', s: frame.s, d: `pong:${String(frame.d)}` }))
    })
    await waitFor<void>((resolve) => {
      desktop.addEventListener('open', () => {
        resolve()
      })
    })
    desktop.send(
      JSON.stringify({
        t: 'status',
        status: { agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } } },
      }),
    )
    await waitFor<void>((resolve) => {
      const poll = () =>
        void presence.get('owner', 'd1').then((found) => {
          if (found?.status) resolve()
          else setTimeout(poll, 5)
        })

      poll()
    })

    const socket = openLocalRuntimeSocket(
      localRuntimeUrl({ userId: 'owner', deviceId: 'd1', provider: 'claude-code' }, 't1'),
      ['openab.bearer.transport'],
      { bus, presence },
    )

    await waitFor<void>((resolve) => {
      socket.addEventListener('open', () => {
        resolve()
      })
    })
    const reply = waitFor<unknown>((resolve) => {
      socket.addEventListener('message', (event) => {
        resolve(event.data)
      })
    })

    socket.send('ping')
    expect(await reply).toBe('pong:ping')
    socket.close()
    desktop.close()
  })

  test('a computer that dozes off seconds after connecting wakes no agent; one that stays does, once', async () => {
    const changes: boolean[] = []
    let steady = 0
    const host = serve(
      'owner',
      deps({
        holder: {
          ...deps().holder,
          heartbeatMs: 20,
          idleTimeoutMs: 100,
          connectionChanged: (_userId, _deviceId, online) => changes.push(online),
          connectionSteady: () => steady++,
        },
      }),
    )
    const connect = async (answers: boolean) => {
      const desktop = new WebSocket(`ws://${host}/agent/devices/d1/runtime-tunnel`)

      desktop.addEventListener('message', (event) => {
        if (answers && (JSON.parse(String(event.data)) as { t: string }).t === 'ping')
          desktop.send(JSON.stringify({ t: 'pong' }))
      })
      await waitFor<void>((resolve) => {
        desktop.addEventListener('open', () => {
          resolve()
        })
      })
      desktop.send(JSON.stringify({ t: 'pong' }))

      return desktop
    }

    // A dark wake: the tunnel opens and speaks once, then the computer sleeps again.
    const dozing = await connect(false)

    await waitFor<void>((resolve) => {
      dozing.addEventListener('close', () => {
        resolve()
      })
    })
    expect(changes).toEqual([true, false])
    expect(steady).toBe(0)

    const awake = await connect(true)

    await waitFor<void>((resolve) => {
      const poll = () => (steady > 0 ? resolve() : setTimeout(poll, 5))

      poll()
    })
    await Bun.sleep(100)
    expect(steady).toBe(1)
    awake.close()
  })

  test('the app holding a tunnel is recorded on its presence, for an old one to be told apart', async () => {
    const host = serve('owner')
    const desktop = new WebSocket(`ws://${host}/agent/devices/d1/runtime-tunnel`, {
      headers: { 'x-atlas-client': 'nuphos-desktop/0.94.0' },
    } as unknown as string[])

    await waitFor<void>((resolve) => {
      desktop.addEventListener('open', () => {
        resolve()
      })
    })
    desktop.send(JSON.stringify({ t: 'status', status: { agents: {}, localAttachments: true } }))
    const found = await waitFor<LocalRuntimePresence>((resolve) => {
      const poll = () =>
        void presence.get('owner', 'd1').then((presence) => {
          if (presence?.status) resolve(presence)
          else setTimeout(poll, 5)
        })

      poll()
    })

    expect(found.client).toBe('nuphos-desktop/0.94.0')
    desktop.close()
  })

  test('a status report records where this connection came from', async () => {
    const recorded: unknown[] = []
    const host = serve(
      'owner',
      deps({
        holder: {
          bus,
          presence,
          heartbeatMs: 20,
          isMember: (_u, teamId) => Promise.resolve(teamId === 't1'),
          recordAgents: (...args) => {
            recorded.push(args)

            return Promise.resolve()
          },
        },
      }),
    )
    const desktop = new WebSocket(`ws://${host}/agent/devices/d1/runtime-tunnel`, {
      headers: { 'CF-Connecting-IP': '203.0.113.7', 'CF-IPCity': 'Taipei', 'CF-IPCountry': 'TW' },
    } as unknown as string[])

    await waitFor<void>((resolve) => {
      desktop.addEventListener('open', () => {
        resolve()
      })
    })
    desktop.send(JSON.stringify({ t: 'status', status: { agents: {} } }))
    await waitFor<void>((resolve) => {
      const poll = () => (recorded.length ? resolve() : setTimeout(poll, 5))

      poll()
    })
    // The CF headers above are the connecting app's to write, so they are not
    // what is recorded: the origin is this connection's own peer, with no
    // Cloudflare place attached (CLIENT_IP_SOURCE defaults to `socket`). The
    // exact spelling of loopback is the runtime's — v4, v6, or v4-mapped.
    const [, , , origin] = recorded[0] as [string, string, unknown, { ip: string }]

    expect(Object.keys(origin)).toEqual(['ip'])
    // eslint-disable-next-line sonarjs/no-hardcoded-ip -- loopback, whichever form Bun reports it in
    expect(['127.0.0.1', '::1', '::ffff:127.0.0.1']).toContain(origin.ip)
    desktop.close()
  })

  test('a taken-over app gets the computer back only once the newer connection is gone', async () => {
    const host = serve('owner')
    const tunnel = `ws://${host}/agent/devices/d1/runtime-tunnel`
    const newer = new WebSocket(tunnel)

    newer.addEventListener('message', (event) => {
      if ((JSON.parse(String(event.data)) as { t: string }).t === 'ping')
        newer.send(JSON.stringify({ t: 'pong' }))
    })
    await waitFor<void>((resolve) => {
      const poll = () =>
        void presence.get('owner', 'd1').then((found) => {
          if (found) resolve()
          else setTimeout(poll, 5)
        })

      poll()
    })

    // While the newer connection holds the computer, asking back is refused.
    const refused = new WebSocket(`${tunnel}?reclaim=1`)
    let opened = false

    refused.addEventListener('open', () => {
      opened = true
    })
    await waitFor<void>((resolve) => {
      refused.addEventListener('close', () => {
        resolve()
      })
      setTimeout(() => {
        refused.close()
      }, 200)
    })
    expect(opened).toBe(false)
    expect(newer.readyState).toBe(WebSocket.OPEN)

    newer.close()
    await waitFor<void>((resolve) => {
      const poll = () =>
        void presence.get('owner', 'd1').then((found) => {
          if (found) setTimeout(poll, 5)
          else resolve()
        })

      poll()
    })

    const older = new WebSocket(`${tunnel}?reclaim=1`)

    await waitFor<void>((resolve) => {
      older.addEventListener('open', () => {
        resolve()
      })
    })
    older.close()
  })

  test('a taken-over app does not get the computer back while its presence cannot be read', async () => {
    const unreadable: typeof presence = {
      ...presence,
      get: (userId, deviceId, options) =>
        options?.orThrow
          ? Promise.reject(new Error('Device presence unavailable'))
          : Promise.resolve(null),
    }
    const host = serve(
      'owner',
      deps({ holder: { bus, presence: unreadable, heartbeatMs: 20, isMember: async () => true } }),
    )
    const older = new WebSocket(`ws://${host}/agent/devices/d1/runtime-tunnel?reclaim=1`)
    let opened = false

    older.addEventListener('open', () => {
      opened = true
    })
    await waitFor<void>((resolve) => {
      older.addEventListener('close', () => {
        resolve()
      })
    })
    expect(opened).toBe(false)
  })

  test('revoking the device closes its tunnel with 4003', async () => {
    const host = serve('owner')
    const desktop = new WebSocket(`ws://${host}/agent/devices/d1/runtime-tunnel`)

    // The holder's first ping shows it has subscribed to its channel.
    const subscribed = waitFor<void>((resolve) => {
      desktop.addEventListener('message', (event) => {
        if ((JSON.parse(String(event.data)) as { t: string }).t === 'ping') {
          desktop.send(JSON.stringify({ t: 'pong' }))
          resolve()
        }
      })
    })
    const closed = waitFor<number>((resolve) => {
      desktop.addEventListener('close', (event) => {
        resolve(event.code)
      })
    })

    await subscribed
    await bus.publish(holderChannel('owner', 'd1'), JSON.stringify({ t: 'revoke' }))

    expect(await closed).toBe(4003)
  })

  test('a Box tunnel opens only with the Box credential, never its creator session', async () => {
    const box = {
      userId: 'owner',
      deviceId: 'd1',
      label: 'Box 1',
      platform: 'linux',
      allowLocalExec: true,
      box: { provider: 'instabox' as const, teamId: 't1' },
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    const routeDeps = deps({
      getAgentDevice: (userId, deviceId) =>
        Promise.resolve(userId === 'owner' && deviceId === 'd1' ? box : null),
    })
    const host = serve('owner', routeDeps)
    const upgrade = { upgrade: 'websocket', connection: 'upgrade' }

    for (const path of ['runtime-tunnel', 'runtime-activity']) {
      const session = await fetch(`http://${host}/agent/devices/d1/${path}`, {
        headers: { ...upgrade, authorization: 'Bearer session-jwt' },
      })

      expect(session.status).toBe(404)
    }
    // The Box's own credential (admitted for this path only by the router) gets past access.
    const asBox = await fetch(`http://${host}/agent/devices/d1/runtime-tunnel`, {
      headers: { authorization: 'Bearer nbx_secret' },
    })

    expect(asBox.status).toBe(426)
  })

  test('another user cannot hold a tunnel for a computer they do not own', async () => {
    const host = serve('intruder')
    const res = await fetch(`http://${host}/agent/devices/d1/runtime-tunnel`, {
      headers: { upgrade: 'websocket', connection: 'upgrade' },
    })

    expect(res.status).toBe(404)
  })

  test('activity is readable only by the computer owner', async () => {
    const entry = {
      ownerUserId: 'owner',
      deviceId: 'd1',
      teamId: 't1',
      sessionId: 's1',
      lastActorUserId: 'mate',
      firstServedAt: new Date('2026-09-01T00:00:00Z'),
      lastServedAt: new Date('2026-09-02T00:00:00Z'),
      turns: 3,
    }
    const routeDeps = deps({
      listActivity: async () => ({ entries: [entry], nextCursor: null }),
      conversationTitlesFor: async () => new Map([['s1', 'Fix the deploy']]),
      getTeamMembers: async () => [
        {
          id: 'mate',
          name: 'Mika',
          email: 'm@example.com',
          username: 'mika',
          avatarURL: '',
          language: 'en',
          createdAt: '',
          role: 'EDITOR',
          joinedAt: '',
        },
      ],
    })
    const owner = await fetch(
      `http://${serve('owner', routeDeps)}/agent/devices/d1/runtime-activity`,
    )

    expect(await owner.json()).toMatchObject({
      entries: [
        { sessionId: 's1', conversationTitle: 'Fix the deploy', actorName: 'Mika', turns: 3 },
      ],
    })
    void server?.stop(true)
    const intruder = await fetch(
      `http://${serve('intruder', routeDeps)}/agent/devices/d1/runtime-activity`,
    )

    expect(intruder.status).toBe(404)
  })
})

test('a status report, once recorded, replays pending removals and resets', async () => {
  const calls: string[] = []
  const status = { agents: {}, agentInstances: true, agentReset: true }

  await recordStatusReport('owner', 'd1', status, undefined, {
    record: async () => {
      calls.push('record')
    },
    settleRemovals: async (...args) => {
      calls.push('removals')
      expect(args).toEqual(['owner', 'd1', status])
    },
    settleResets: async (...args) => {
      calls.push('resets')
      expect(args).toEqual(['owner', 'd1', status])
    },
  })

  expect(calls).toEqual(['record', 'removals', 'resets'])
})
