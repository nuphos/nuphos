import assert from 'node:assert/strict'
import test from 'node:test'

import { DesktopRtc } from './desktopRtc.ts'

import type { DesktopRtcOptions } from './desktopRtc.ts'
import type { IpcVncChannel } from './ipcVncChannel'

class FakeChannel extends EventTarget {
  sent: Record<string, unknown>[] = []
  onsignal: ((rtc: unknown) => void) | null = null
  signal(rtc: Record<string, unknown>) {
    this.sent.push(rtc)
  }
}

const pcs: FakePc[] = []

function last(): FakePc {
  const pc = pcs.at(-1)

  assert.ok(pc)

  return pc
}

class FakePc {
  connectionState = 'new'
  iceConnectionState = 'new'
  localDescription = { sdp: 'answer-sdp' }
  remote: unknown
  candidates: unknown[] = []
  closed = false
  onicecandidate: unknown
  oniceconnectionstatechange: (() => void) | undefined
  ontrack: unknown
  ondatachannel: ((event: { channel: unknown }) => void) | undefined
  onconnectionstatechange: (() => void) | undefined
  stats = new Map<string, Record<string, unknown>>()
  statsError: Error | undefined
  config: unknown
  constructor(config: unknown) {
    this.config = config
    pcs.push(this)
  }
  getStats() {
    if (this.statsError) return Promise.reject(this.statsError)

    return Promise.resolve(this.stats)
  }
  setRemoteDescription(description: unknown) {
    this.remote = description

    return Promise.resolve()
  }
  createAnswer() {
    return Promise.resolve({ type: 'answer' })
  }
  setLocalDescription() {
    return Promise.resolve()
  }
  addIceCandidate(candidate: unknown) {
    this.candidates.push(candidate)

    return Promise.resolve()
  }
  close() {
    this.closed = true
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

function setUp(options?: DesktopRtcOptions) {
  Object.defineProperty(globalThis, 'RTCPeerConnection', { configurable: true, value: FakePc })
  const channel = new FakeChannel()
  const dataset: Record<string, string | undefined> = {}
  const video = Object.assign(new EventTarget(), {
    dataset,
    srcObject: undefined as unknown,
    play: () => Promise.resolve(),
  })
  const events: string[] = []
  const rtc = new DesktopRtc(
    channel as unknown as IpcVncChannel,
    video as unknown as HTMLVideoElement,
    () => events.push('live'),
    () => events.push('lost'),
    options,
  )

  return { channel, video, events, rtc }
}

async function connect(env: ReturnType<typeof setUp>) {
  env.rtc.hello()
  env.channel.onsignal?.({ kind: 'config', iceServers: [{ urls: 'stun:x' }] })
  env.channel.onsignal?.({ kind: 'offer', sdp: 'offer-sdp' })
  env.channel.onsignal?.({ kind: 'candidate', candidate: { candidate: 'c' } })
  await tick()
}

test('hello, then an offer is answered and candidates are added in order', async () => {
  const env = setUp()

  await connect(env)
  assert.deepEqual(env.channel.sent, [{ kind: 'hello' }, { kind: 'answer', sdp: 'answer-sdp' }])
  assert.deepEqual(last().remote, { type: 'offer', sdp: 'offer-sdp' })
  assert.deepEqual(last().candidates, [{ candidate: 'c' }])
  assert.deepEqual(last().config, { iceServers: [{ urls: 'stun:x' }] })
})

test('it is live only once the picture plays and the input channel is open', async () => {
  const env = setUp()
  const input = {
    readyState: 'connecting',
    onopen: undefined as (() => void) | undefined,
  }

  await connect(env)
  last().ondatachannel?.({ channel: input })
  env.video.dispatchEvent(new Event('playing'))
  assert.deepEqual(env.events, [])
  input.readyState = 'open'
  input.onopen?.()
  assert.deepEqual(env.events, ['live'])
})

test('input goes only over an open channel, as text', async () => {
  const env = setUp()
  const sent: string[] = []
  const input = { readyState: 'open', send: (text: string) => sent.push(text) }

  assert.equal(env.rtc.send({ k: 'p' }), false)
  await connect(env)
  last().ondatachannel?.({ channel: input })
  assert.equal(env.rtc.send({ k: 'p', x: 1, y: 2, b: 0 }), true)
  assert.deepEqual(sent, ['{"k":"p","x":1,"y":2,"b":0}'])
})

test('a move goes over the hover channel where the computer offers one, and anything else stays in order', async () => {
  const env = setUp()
  const reliable: string[] = []
  const lossy: string[] = []
  const input = { label: 'input', readyState: 'open', send: (text: string) => reliable.push(text) }
  const hover = { label: 'hover', readyState: 'open', send: (text: string) => lossy.push(text) }

  await connect(env)
  last().ondatachannel?.({ channel: input })
  // A computer without one: the move goes over the input channel.
  env.rtc.send({ k: 'p', x: 1, y: 1, b: 0 }, true)
  last().ondatachannel?.({ channel: hover })
  env.rtc.send({ k: 'p', x: 2, y: 2, b: 0 }, true)
  env.rtc.send({ k: 'p', x: 2, y: 2, b: 1 })
  assert.deepEqual(reliable, ['{"k":"p","x":1,"y":1,"b":0}', '{"k":"p","x":2,"y":2,"b":1}'])
  assert.deepEqual(lossy, ['{"k":"p","x":2,"y":2,"b":0}'])
})

test('a failure before the picture says nothing, after it the viewer is told', async () => {
  const early = setUp()

  await connect(early)
  last().connectionState = 'failed'
  last().onconnectionstatechange?.()
  assert.deepEqual(early.events, [])
  assert.equal(last().closed, true)
  assert.deepEqual(early.channel.sent.at(-1), { kind: 'bye' })

  const late = setUp()
  const input = { readyState: 'open', onopen: undefined }

  await connect(late)
  last().ondatachannel?.({ channel: input })
  late.video.dispatchEvent(new Event('playing'))
  last().connectionState = 'failed'
  last().onconnectionstatechange?.()
  assert.deepEqual(late.events, ['live', 'lost'])

  // The computer's peer ending says bye; the viewer does not wait for ICE to notice.
  const told = setUp()

  await connect(told)
  last().ondatachannel?.({ channel: { ...input } })
  told.video.dispatchEvent(new Event('playing'))
  told.channel.onsignal?.({ kind: 'bye' })
  await tick()
  assert.deepEqual(told.events, ['live', 'lost'])
  assert.equal(last().closed, true)
})

test('a backend without WebRTC leaves the desktop alone', async () => {
  const env = setUp()

  env.rtc.hello()
  env.channel.onsignal?.({ kind: 'unsupported' })
  await tick()
  assert.deepEqual(env.channel.sent, [{ kind: 'hello' }])
  assert.deepEqual(env.events, [])
})

test('the ICE path is logged on connect and RTT is refreshed on first input, never signaled', async (t) => {
  const info = t.mock.method(console, 'info', () => null)
  const env = setUp({ streamId: 'tab-42' })

  await connect(env)
  last().stats = new Map<string, Record<string, unknown>>([
    ['t1', { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' }],
    [
      'cp1',
      { id: 'cp1', type: 'candidate-pair', localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
    ],
    [
      'lc1',
      {
        id: 'lc1',
        type: 'local-candidate',
        candidateType: 'relay',
        relayProtocol: 'udp',
        address: '198.51.100.2',
      },
    ],
    [
      'rc1',
      { id: 'rc1', type: 'remote-candidate', candidateType: 'srflx', address: '203.0.113.5' },
    ],
  ])
  last().iceConnectionState = 'connected'
  last().oniceconnectionstatechange?.()
  await tick()

  assert.deepEqual(info.mock.calls[0]?.arguments, [
    '[desktop-rtc] stream=tab-42 ice=relay/udp (relay -> srflx) rtt=n/a',
  ])
  assert.equal(env.video.dataset.rtcIcePath, 'relay')
  assert.equal(env.video.dataset.rtcLocalCandidateType, 'relay')
  assert.equal(env.video.dataset.rtcRemoteCandidateType, 'srflx')
  assert.equal(env.video.dataset.rtcRelayProtocol, 'udp')
  assert.equal(env.video.dataset.rtcRttMs, undefined)

  last().ondatachannel?.({ channel: { readyState: 'open', send: t.mock.fn() } })
  env.video.dispatchEvent(new Event('playing'))
  await tick()
  assert.equal(info.mock.callCount(), 1)

  const pair = last().stats.get('cp1')

  assert.ok(pair)
  pair.currentRoundTripTime = 0.0274
  env.rtc.send({ k: 'p' })
  await tick()

  assert.deepEqual(info.mock.calls[1]?.arguments, [
    '[desktop-rtc] stream=tab-42 ice=relay/udp (relay -> srflx) rtt=27.4ms',
  ])
  assert.equal(env.video.dataset.rtcRttMs, '27.4')
  assert.deepEqual(env.channel.sent, [{ kind: 'hello' }, { kind: 'answer', sdp: 'answer-sdp' }])

  pair.currentRoundTripTime = 0.04
  env.rtc.send({ k: 'p' })
  await tick()
  assert.equal(info.mock.callCount(), 2)
  env.rtc.stop()
  assert.deepEqual(env.video.dataset, {})
})

test('a getStats failure does not disrupt the WebRTC desktop stream', async () => {
  const env = setUp()

  await connect(env)
  last().statsError = new Error('stats unavailable')
  last().iceConnectionState = 'connected'
  last().oniceconnectionstatechange?.()
  await tick()
  assert.equal(await env.rtc.readIcePath(), null)
  assert.deepEqual(env.video.dataset, {})
  assert.equal(last().closed, false)
})
