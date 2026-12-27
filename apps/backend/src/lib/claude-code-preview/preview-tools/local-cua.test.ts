import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'
import { useIdentity } from '@/lib/test/doubles/identity'
import type { AgentConversation } from '@/lib/agent/db'
import type { TeamMembership } from '@/lib/identity/types'
import { describe, expect, test } from 'bun:test'

import { createLocalCuaHandler, localCuaToolModule } from './local-cua'

import type { LocalCuaDeps } from './local-cua'
import type { PreviewToolContext } from '../preview-tool-context'

useAgentDb({
  getConversationBySessionId: () =>
    Promise.resolve({
      sessionId: 's1',
      userId: 'owner',
      teamId: 't1',
      participantIds: ['u1'],
    } as AgentConversation),
})
useIdentity({ getTeamMembership: () => Promise.resolve({ role: 'EDITOR' } as TeamMembership) })
useAutoModeStore({ getSessionBypass: () => Promise.resolve(false) })
useAgentRunStore({ getActiveAgentRunForSession: () => Promise.resolve(null) })

type Listener = (event: { data?: unknown }) => void

/** A device that answers each call with `respond`, recording what it was sent. */
function fakeDevice(respond: (call: Record<string, unknown>, socket: FakeSocket) => void) {
  const sockets: FakeSocket[] = []

  return {
    sockets,
    connect: () => {
      const socket = new FakeSocket(respond)

      sockets.push(socket)

      return socket
    },
  }
}

class FakeSocket {
  sent: Record<string, unknown>[] = []
  closed = false
  private listeners = new Map<string, Listener[]>()

  constructor(private respond: (call: Record<string, unknown>, socket: FakeSocket) => void) {}

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  emit(type: string, data?: unknown) {
    for (const listener of this.listeners.get(type) ?? [])
      listener(data === undefined ? {} : { data: JSON.stringify(data) })
  }

  send(data: string) {
    const message = JSON.parse(data) as Record<string, unknown>

    this.sent.push(message)
    this.respond(message, this)
  }

  close() {
    this.closed = true
  }

  async connect() {
    this.emit('open')
  }
}

const ctx: PreviewToolContext = {
  userId: 'u1',
  teamId: 't1',
  sessionId: 's1',
  turnKey: 'turn-1',
  locale: 'en',
}

function deps(overrides: Partial<LocalCuaDeps>): LocalCuaDeps {
  return {
    devices: async () => [{ deviceId: 'mac', label: 'MacBook' }],
    isMember: async () => true,
    owner: async () => 'host-owner',
    connect: fakeDevice(() => {}).connect,
    approve: async () => true,
    publish: async () => {},
    audit: async () => {},
    timeoutMs: 1_000,
    ...overrides,
  }
}

const image = { type: 'image' as const, data: 'cG5n', mimeType: 'image/png' }

describe('local_cua', () => {
  test('relays the call with the conversation and turn, and returns the device result as-is', async () => {
    const device = fakeDevice((message, socket) => {
      if (message.t === 'call')
        socket.emit('message', {
          t: 'result',
          result: { content: [{ type: 'text', text: 'ok' }, image] },
        })
    })
    const frames: Record<string, unknown>[] = []
    const result = await createLocalCuaHandler(
      ctx,
      deps({
        connect: device.connect,
        publish: async (_ctx, frame) => {
          frames.push(frame)
        },
      }),
    )({ code: 'await cua.getState()' })

    expect(device.sockets[0]?.sent[0]).toEqual({
      t: 'call',
      session: 's1',
      turn: 'turn-1',
      code: 'await cua.getState()',
    })
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }, image])
    expect(frames.at(-1)).toMatchObject({
      type: 'tool-output-available',
      output: [
        { type: 'text', text: 'ok' },
        { type: 'image', mimeType: 'image/png' },
      ],
    })
    expect(device.sockets[0]?.closed).toBe(true)
  })

  test.each([
    ['what the driver reports', {}, { delivery: { mode: 'background' } }, 'background'],
    [
      'a step that fell back',
      {},
      { steps: [{}, { delivery_fallback: 'foreground' }] },
      'foreground',
    ],
    ['the request, for a batch', { delivery_mode: 'foreground' }, { steps: [{}] }, 'foreground'],
    [
      'the request, for a batch that failed after a step ran',
      { delivery_mode: 'foreground' },
      { steps: [{ ok: true }, { ok: false }] },
      'foreground',
    ],
  ])('records the delivery mode from %s', async (_from, args, structuredContent, mode) => {
    const device = fakeDevice((message, socket) => {
      if (message.t === 'call')
        socket.emit('message', { t: 'result', result: { content: [], structuredContent } })
    })
    const frames: Record<string, unknown>[] = []
    const result = await createLocalCuaHandler(
      ctx,
      deps({
        connect: device.connect,
        publish: async (_ctx, frame) => {
          frames.push(frame)
        },
      }),
    )({ tool: 'run_steps', arguments: args })

    expect(result.content).toEqual([])
    expect(frames.at(-1)).toMatchObject({ output: [{ type: 'delivery', mode }] })
  })

  test('relays a Cua Driver tool call as the tool and its arguments', async () => {
    const device = fakeDevice((message, socket) => {
      if (message.t === 'call')
        socket.emit('message', { t: 'result', result: { content: [image] } })
    })
    const result = await createLocalCuaHandler(
      ctx,
      deps({ connect: device.connect }),
    )({ tool: 'click', arguments: { pid: 42, x: 10, y: 20 } })

    expect(device.sockets[0]?.sent[0]).toEqual({
      t: 'call',
      session: 's1',
      turn: 'turn-1',
      tool: 'click',
      arguments: { pid: 42, x: 10, y: 20 },
    })
    expect(result.content).toEqual([image])
  })

  test('a call needs exactly one of tool and code', async () => {
    const device = fakeDevice(() => {})
    const handler = createLocalCuaHandler(ctx, deps({ connect: device.connect }))

    for (const args of [{}, { tool: 'click', code: '1' }]) {
      const result = await handler(args)

      expect(result.isError).toBe(true)
      expect(result.content[0]).toMatchObject({ text: 'Pass either tool or code.' })
    }
    expect(device.sockets).toHaveLength(0)
  })

  test('a blank tool does not turn a code call into a tool call', async () => {
    const device = fakeDevice((message, socket) => {
      if (message.t === 'call') socket.emit('message', { t: 'result', result: { content: [] } })
    })

    await createLocalCuaHandler(ctx, deps({ connect: device.connect }))({ tool: ' ', code: '1' })

    expect(device.sockets[0]?.sent[0]).toMatchObject({ t: 'call', code: '1' })
    expect(device.sockets[0]?.sent[0]).not.toHaveProperty('tool')
  })

  test("answers the App's approval prompt with the user's decision", async () => {
    const asked: string[] = []
    const device = fakeDevice((message, socket) => {
      if (message.t === 'call')
        socket.emit('message', { t: 'elicit', id: 'e1', message: 'Allow Finder?', meta: {} })
      if (message.t === 'elicit-reply')
        socket.emit('message', {
          t: 'result',
          result: { content: [{ type: 'text', text: String(message.accept) }] },
        })
    })
    const result = await createLocalCuaHandler(
      ctx,
      deps({
        connect: device.connect,
        approve: async (_ctx, request) => {
          asked.push(request.message)

          return false
        },
      }),
    )({ code: 'let app = await cua.getApp("Finder")' })

    expect(asked).toEqual(['Allow Finder?'])
    expect(device.sockets[0]?.sent[1]).toEqual({ t: 'elicit-reply', id: 'e1', accept: false })
    expect(result.content).toEqual([{ type: 'text', text: 'false' }])
  })

  test('a shared turn still refuses a device whose conversation authority was revoked', async () => {
    const device = fakeDevice(() => {})
    const result = await createLocalCuaHandler(
      { ...ctx, conversationOwnerUserId: 'someone-else' },
      deps({ connect: device.connect, owner: async () => null }),
    )({ code: 'await cua.getState()' })

    expect(result.isError).toBe(true)
    expect(device.sockets).toHaveLength(0)
  })

  test('asks for a device when several are selected', async () => {
    const result = await createLocalCuaHandler(
      ctx,
      deps({
        devices: async () => [
          { deviceId: 'm1', label: 'M1' },
          { deviceId: 'm5', label: 'M5' },
        ],
      }),
    )({ code: 'await cua.getState()' })

    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('m1 (M1), m5 (M5)') })
  })

  test('a device that cannot serve Computer Use fails the call and is audited', async () => {
    const outcomes: string[] = []
    const device = fakeDevice(() => {})
    const result = await createLocalCuaHandler(
      ctx,
      deps({
        connect: () => {
          const socket = device.connect()

          socket.connect = async () => socket.emit('close')

          return socket
        },
        audit: async (entry) => {
          outcomes.push(entry.outcome)
        },
      }),
    )({ code: 'await cua.getState()' })

    expect(result.isError).toBe(true)
    expect(outcomes).toEqual(['unknown', 'device_offline'])
  })

  test('an actor without use on the device gets an error and nothing reaches the device', async () => {
    const device = fakeDevice(() => {})
    const result = await createLocalCuaHandler(
      ctx,
      deps({ owner: async () => null, connect: device.connect }),
    )({ code: 'await cua.getState()' })

    expect(result.isError).toBe(true)
    expect(device.sockets).toHaveLength(0)
  })

  test('the stream routes to the transport owner and carries the actor separately', async () => {
    const seen: string[] = []
    const device = fakeDevice((message, socket) => {
      if (message.t === 'call') socket.emit('message', { t: 'result', result: { content: [] } })
    })
    const audits: Record<string, unknown>[] = []

    await createLocalCuaHandler(
      ctx,
      deps({
        connect: (_ctx, _deviceId, owner) => {
          seen.push(owner)

          return device.connect()
        },
        audit: async (entry) => {
          audits.push(entry as Record<string, unknown>)
        },
      }),
    )({ code: 'await cua.getState()' })

    expect(seen).toEqual(['host-owner'])
    expect(audits[0]).toMatchObject({ ownerUserId: 'host-owner', actorUserId: ctx.userId })
  })
})

describe('local_cua description', () => {
  test('sends a sign-in, QR code or human check to a computer card with this device, not a blocked report', () => {
    const description = String(
      (localCuaToolModule.definitions[0] as { description?: string }).description,
    )

    expect(description).toContain(
      "request_user_decision with category computer and this call's device, not report_task",
    )
  })
})
