import { afterEach, expect, spyOn, test } from 'bun:test'

import { runtimeDesktopEvents } from './runtime-desktop-stream'

import type { WebrtcConfig } from '@/config/webrtc'
import type { HolderMessage, LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'
import type { WSContext, WSEvents } from 'hono/ws'

import { createLocalTunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { createMemoryPresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { holderChannel, streamChannel } from '@/lib/agent/devices/local-runtime/protocol'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'
import { metricsRegistry } from '@/otel/metrics'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/runtime-desktop-webrtc.test.ts

// A viewer sets up WebRTC through the same stream that carries the desktop: the backend hands
// both ends the ICE servers and passes their signals on, and only when the computer can serve it.

useAgentDeviceStore({})
useAgentDb({})
useRuntimeCatalog({})

const target = {
  userId: 'owner',
  deviceId: 'pc',
  teamId: 'team',
  sessionId: 'chat',
  display: 2,
  viewer: 'owner',
}
const webrtc: WebrtcConfig = {
  stunUrls: ['stun:stun.example.test:3478'],
  turnUrls: [],
  turnTtlSeconds: 600,
}
const hello = '{"rtc":{"kind":"hello"}}'
const offer = '{"rtc":{"kind":"offer","sdp":"v=0"}}'
const closers: (() => void)[] = []

afterEach(() => {
  while (closers.length > 0) closers.pop()?.()
})

async function connect(
  status: Partial<LocalRuntimeStatus>,
  config = webrtc,
  extra: Record<string, unknown> = {},
  openAfter = 0,
) {
  const presence = createMemoryPresenceStore()
  const bus = createLocalTunnelBus()
  const toHost: string[] = []
  const toViewer: unknown[] = []
  let streamId = ''
  let openTimer: ReturnType<typeof setTimeout> | undefined
  const ws = { send: (data: unknown) => toViewer.push(data), close() {} } as unknown as WSContext

  await presence.claim('owner', 'pc', 'conn')
  await presence.put('owner', 'pc', {
    conn: 'conn',
    status: { agents: {}, desktopOpen: true, ...status },
    seenAt: Date.now(),
  })
  await bus.subscribe(holderChannel('owner', 'pc'), (raw) => {
    const message = JSON.parse(raw) as HolderMessage

    if (message.t === 'open') streamId = message.s
    if (message.t === 'open') {
      const opened = () =>
        void bus.publish(streamChannel(message.s), JSON.stringify({ t: 'opened', s: message.s }))

      // A timer here, even at 0 ms, can fire after the test's own sleep on a stalled runner.
      if (openAfter > 0) openTimer = setTimeout(opened, openAfter)
      else opened()
    }
    if (message.t === 'data') toHost.push(message.d)
  })
  const events = runtimeDesktopEvents(
    { ...target, ...extra },
    {
      bus,
      presence,
      webrtc: config,
    },
  ) as Required<WSEvents>
  const send = async (data: string) => {
    events.onMessage(new MessageEvent('message', { data }), ws)
    await Bun.sleep(20)
  }
  // The computer's end sends text to the viewer through the bus, as a Desktop does.
  const fromHost = async (d: string) => {
    await bus.publish(streamChannel(streamId), JSON.stringify({ t: 'data', s: streamId, d }))
    await Bun.sleep(20)
  }

  events.onOpen(new Event('open'), ws)
  closers.push(() => {
    clearTimeout(openTimer)
    events.onClose(new CloseEvent('close'), ws)
  })
  await Bun.sleep(20)

  return { send, fromHost, toHost, toViewer }
}

test('a computer that serves WebRTC gets the ICE servers, as does the viewer, then signals cross both ways', async () => {
  const { send, fromHost, toHost, toViewer } = await connect({ webrtc: true })
  const servers = [{ urls: webrtc.stunUrls }]

  await send(hello)
  expect(toViewer).toEqual([JSON.stringify({ rtc: { kind: 'config', iceServers: servers } })])
  const config = JSON.stringify({ t: 'rtc', rtc: { kind: 'config', iceServers: servers } })

  expect(toHost.at(-1)).toBe(config)
  await send(offer)
  expect(toHost.at(-1)).toBe(JSON.stringify({ t: 'rtc', rtc: JSON.parse(offer).rtc }))
  await fromHost('{"rtc":{"kind":"answer","sdp":"v=0"}}')
  await fromHost('{"rtc":{"kind":"config"}}')
  await fromHost('AAEC')
  expect(toViewer.slice(1)).toEqual(['{"rtc":{"kind":"answer","sdp":"v=0"}}', 'AAEC'])
  // A signal never reads as the owner handing over control.
  expect(toHost.some((frame) => frame.includes('"control"'))).toBe(false)
})

test('a computer that cannot serve WebRTC, or a deployment with no servers, stays on the stream', async () => {
  for (const [status, config] of [
    [{}, webrtc],
    [{ webrtc: true }, { ...webrtc, stunUrls: [] }],
  ] as [Partial<LocalRuntimeStatus>, WebrtcConfig][]) {
    const { send, toHost, toViewer } = await connect(status, config)
    const before = toHost.length

    await send(hello)
    await send(offer)
    expect(toViewer).toEqual(['{"rtc":{"kind":"unsupported"}}'])
    expect(toHost).toHaveLength(before)
  }
})

test('a browser view never serves WebRTC, and signals before the hello go nowhere', async () => {
  const tab = await connect({ webrtc: true }, webrtc, { tab: { id: 't', width: 1, height: 1 } })

  await tab.send(hello)
  expect(tab.toViewer).toEqual(['{"rtc":{"kind":"unsupported"}}'])
  const early = await connect({ webrtc: true })
  const before = early.toHost.length

  await early.send(offer)
  expect(early.toHost).toHaveLength(before)
})

test('a teammate invited to the desktop gets WebRTC too, and holds control only while the card lets them', async () => {
  const rtc = { kind: 'config', iceServers: [{ urls: webrtc.stunUrls }] }

  for (const invited of ['view', 'control']) {
    const { send, toHost, toViewer } = await connect({ webrtc: true }, webrtc, { invited })

    await send(hello)
    expect(toViewer).toEqual([JSON.stringify({ rtc })])
    expect(toHost.at(-1)).toBe(JSON.stringify({ t: 'rtc', rtc }))
    // The computer takes input over the data channel only while it holds this control.
    await send('{"owner":"human"}')
    expect(toHost.at(-1)).toBe(
      JSON.stringify({ t: 'control', owner: invited === 'control' ? 'human' : 'agent' }),
    )
  }
})

test('only the first hello of a stream is answered', async () => {
  const { send, toHost, toViewer } = await connect({ webrtc: true })

  await send(hello)
  await send(hello)
  expect(toViewer).toHaveLength(1)
  expect(toHost.filter((frame) => frame.includes('"config"'))).toHaveLength(1)
})

test('a hello that comes before the computer’s stream is open still gets its config to both ends', async () => {
  const { send, toHost, toViewer } = await connect({ webrtc: true }, webrtc, {}, 100)
  const config = { rtc: { kind: 'config', iceServers: [{ urls: webrtc.stunUrls }] } }

  await send(hello)
  await Bun.sleep(150)
  expect(toViewer).toEqual([JSON.stringify(config)])
  expect(toHost.at(-1)).toBe(JSON.stringify({ t: 'rtc', ...config }))
})

test('each stream counts what the backend answered and the signals it passed on, by sender', async () => {
  const add = spyOn(metricsRegistry().desktopWebrtcSignals, 'add')
  const counts = () =>
    add.mock.calls.map(
      ([, attributes]) => `${String(attributes?.from)}:${String(attributes?.kind)}`,
    )

  try {
    const served = await connect({ webrtc: true })

    await served.send(hello)
    await served.fromHost('{"rtc":{"kind":"offer","sdp":"v=0"}}')
    await served.send('{"rtc":{"kind":"answer","sdp":"v=0"}}')
    await served.send('{"rtc":{"kind":"bye"}}')
    expect(counts()).toEqual(['backend:config', 'computer:offer', 'viewer:answer', 'viewer:bye'])
    add.mockClear()
    const refused = await connect({})

    await refused.send(hello)
    await refused.send(offer)
    expect(counts()).toEqual(['backend:unsupported'])
  } finally {
    add.mockRestore()
  }
})
