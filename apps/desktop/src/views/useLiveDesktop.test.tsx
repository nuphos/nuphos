import assert from 'node:assert/strict'

import { jest, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { DesktopPhase } from '../lib/desktopConnection'

// noVNC over a stream that opens but never completes the handshake: it neither
// connects nor disconnects until it is told to.
const views: { disconnected: boolean }[] = []
const rfbs: SilentRfb[] = []
const channels: {
  refused?: number
  reason?: string
  opened?: () => void
  onsignal?: ((rtc: unknown) => void) | null
}[] = []

class SilentRfb extends EventTarget {
  viewOnly = false
  scaleViewport = false
  background = ''
  readonly view = { disconnected: false }
  constructor() {
    super()
    views.push(this.view)
    rfbs.push(this)
  }
  disconnect() {
    this.view.disconnected = true
  }
}

mock.module('@novnc/novnc', () => ({ default: SilentRfb }))
mock.module('../lib/ipcVncChannel', () => ({
  IpcVncChannel: class {
    refused: number | undefined
    open() {
      channels.push(this)

      return this
    }
    signal() {}
  },
}))

function setUpDom() {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    navigator: dom.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  }

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })

  return dom
}

/** Renders a live desktop and records each phase it reports. */
async function renderDesktop() {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const { useLiveDesktop } = await import('./useLiveDesktop')
  const phases: DesktopPhase[] = []

  function View() {
    const { host, phase } = useLiveDesktop('desktop-1', {
      teamId: 'team-1',
      sessionId: 'session-1',
      display: 0,
    })

    phases.push(phase)

    return createElement('div', { ref: host })
  }
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  return { root, phases, View }
}

test('a stream whose handshake never completes fails in time and reconnects', async () => {
  const { root, phases, View } = await renderDesktop()

  jest.useFakeTimers()
  try {
    await act(async () => {
      root.render(createElement(View))
      // noVNC is imported when the first desktop shows.
      await import('@novnc/novnc')
    })
    assert.equal(views.length, 1)

    await act(async () => {
      jest.advanceTimersByTime(8_500)
      await Promise.resolve()
    })
    assert.equal(phases.at(-1)?.kind, 'reconnecting')
    assert.equal(views[0]?.disconnected, true)

    await act(async () => {
      jest.advanceTimersByTime(1_000)
      await Promise.resolve()
    })
    assert.equal(views.length, 2)
  } finally {
    await act(() => root.unmount())
    jest.useRealTimers()
  }
})

test('a stream the backend refused stops with its reason and does not reconnect', async () => {
  const { root, phases, View } = await renderDesktop()

  jest.useFakeTimers()
  try {
    await act(async () => {
      root.render(createElement(View))
      await import('@novnc/novnc')
    })
    const attempts = views.length

    await act(async () => {
      Object.assign(channels.at(-1)!, { refused: 409, reason: 'Sharing was stopped.' })
      rfbs.at(-1)!.dispatchEvent(new Event('disconnect'))
      await Promise.resolve()
    })
    assert.deepEqual(phases.at(-1), {
      kind: 'stopped',
      reason: 'denied',
      message: 'Sharing was stopped.',
    })

    await act(async () => {
      jest.advanceTimersByTime(30_000)
      await Promise.resolve()
    })
    assert.equal(views.length, attempts)
    assert.ok(!phases.some((phase) => phase.kind === 'reconnecting'))
  } finally {
    await act(() => root.unmount())
    jest.useRealTimers()
  }
})

test('a WebRTC picture that comes before noVNC has drawn one keeps its connection', async () => {
  const { root, phases, View } = await renderDesktop()
  const peers: { ondatachannel?: (event: unknown) => void }[] = []
  const before = { views: views.length, channels: channels.length }

  class Peer {
    ondatachannel?: (event: unknown) => void
    constructor() {
      peers.push(this)
    }
    close() {}
  }
  const real = { peer: globalThis.RTCPeerConnection, style: globalThis.getComputedStyle }

  Object.assign(globalThis, {
    RTCPeerConnection: Peer,
    getComputedStyle: () => ({ position: 'relative' }),
  })
  jest.useFakeTimers()
  try {
    await act(async () => {
      root.render(createElement(View))
      await import('@novnc/novnc')
    })
    const channel = channels[before.channels]

    channel?.opened?.()
    channel?.onsignal?.({ kind: 'config', iceServers: [] })
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
      peers[0]?.ondatachannel?.({ channel: { label: 'input', readyState: 'open' } })
      const video = document.querySelector('video')

      video?.dispatchEvent(new window.Event('playing'))
    })
    assert.equal(phases.at(-1)?.kind, 'connected')

    await act(async () => {
      jest.advanceTimersByTime(8_500)
      await Promise.resolve()
    })
    assert.equal(phases.at(-1)?.kind, 'connected')
    assert.equal(views.length, before.views + 1)
  } finally {
    await act(async () => root.unmount())
    jest.useRealTimers()
    Object.assign(globalThis, { RTCPeerConnection: real.peer, getComputedStyle: real.style })
  }
})
