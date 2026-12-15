import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { buildAtlasError } from '../../../electron/atlas/error.ts'

import { RENEW_LEAD_MS, createLiveCall } from './liveCall.ts'

import type { VoiceCallGrant } from '../../types/voice-call.ts'
import type { LiveCallEnd, LiveCallState, OpenSocket } from './liveCall.ts'
import type { LiveEvent } from './protocol.ts'

const T0 = Date.parse('2026-12-14T10:00:00Z')
const MINUTE = 60_000
const SOCKET = 'wss://live.test/ws'

type Connection = {
  url: string
  sent: Record<string, unknown>[]
  closed?: number
  push(message: unknown, binary?: boolean): void
  drop(): void
}

/**
 * A stand-in for the Live API's WebSocket: it opens on the next tick, answers the
 * setup message with `setupComplete`, records what the client sends, and lets a test
 * push server messages or drop the connection.
 */
function fakeLiveServer() {
  const connections: Connection[] = []
  const server = { connections, refuse: false, open: undefined as unknown as OpenSocket }
  const open: OpenSocket = (url, on) => {
    const connection: Connection = {
      url,
      sent: [],
      push: (message, binary) => {
        const text = JSON.stringify(message)

        on.message(binary ? new TextEncoder().encode(text).buffer : text)
      },
      drop: () => on.close(),
    }

    connections.push(connection)
    setImmediate(() => on.open())

    return {
      send(data) {
        const message = JSON.parse(data) as Record<string, unknown>

        connection.sent.push(message)
        if (message.setup && !server.refuse)
          setImmediate(() => connection.push({ setupComplete: {} }))
      },
      close(code) {
        connection.closed = code
      },
    }
  }

  server.open = open

  return server
}

/**
 * The backend's voice call routes: each grant is a fresh token for `grantMs`, ten
 * minutes unless a test changes it, or until `expiresAt` when a test sets one.
 */
function fakeBackend() {
  let tokens = 0
  const grant = (): VoiceCallGrant => ({
    callId: 'call-1',
    token: `auth_tokens/t${String(++tokens)}`,
    websocketUrl: SOCKET,
    model: 'models/gemini-4-live',
    expiresAt: backend.expiresAt ?? new Date(Date.now() + backend.grantMs).toISOString(),
    remainingSeconds: null,
  })
  const backend = {
    grantMs: 10 * MINUTE,
    expiresAt: undefined as string | undefined,
    renewals: 0,
    ended: [] as { callId: string; usage?: Record<string, number> }[],
    startError: undefined as unknown,
    renewError: undefined as unknown,
    start: () =>
      backend.startError ? Promise.reject(backend.startError) : Promise.resolve(grant()),
    renew: () => {
      backend.renewals++

      return backend.renewError ? Promise.reject(backend.renewError) : Promise.resolve(grant())
    },
    end: (callId: string, usage?: Record<string, number>) => {
      backend.ended.push({ callId, usage })

      return Promise.resolve({ chargedSeconds: 0 })
    },
  }

  return backend
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

function setup(grantMs = 10 * MINUTE) {
  const server = fakeLiveServer()
  const backend = fakeBackend()

  backend.grantMs = grantMs
  const events: LiveEvent[] = []
  const states: [LiveCallState, LiveCallEnd?][] = []
  const call = createLiveCall({
    api: backend,
    openSocket: server.open,
    onEvent: (event) => events.push(event),
    onState: (state, end) => states.push(end ? [state, end] : [state]),
  })

  return { server, backend, events, states, call }
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 })
})

afterEach(() => {
  mock.timers.reset()
})

test('connects with the granted token and sends only the model and resumption in its setup', async () => {
  const { server, states, call } = setup()

  call.sendAudio('early')
  await settle()
  const [connection] = server.connections

  assert.equal(server.connections.length, 1)
  assert.equal(connection?.url, `${SOCKET}?access_token=auth_tokens%2Ft1`)
  assert.deepEqual(connection?.sent[0], {
    setup: { model: 'models/gemini-4-live', sessionResumption: {} },
  })
  assert.deepEqual(states, [['live']])
  call.sendAudio('AAAA')
  // Audio from before the session was ready is dropped, not queued.
  assert.deepEqual(connection?.sent.slice(1), [
    { realtimeInput: { audio: { data: 'AAAA', mimeType: 'audio/pcm;rate=16000' } } },
  ])
})

test('hands over the model audio, transcripts, interruptions and tool calls', async () => {
  const { server, events, call } = setup()

  await settle()
  const connection = server.connections[0] as Connection

  connection.push(
    {
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'UklG' } }] },
        outputTranscription: { text: 'Checking' },
      },
    },
    true,
  )
  connection.push({ serverContent: { inputTranscription: { text: 'stop' }, interrupted: true } })
  connection.push({
    toolCall: { functionCalls: [{ id: 'f1', name: 'ask_nuphos', args: { request: 'pods?' } }] },
  })
  call.sendToolResponse([
    { id: 'f1', name: 'ask_nuphos', response: { result: 'Started.' }, scheduling: 'WHEN_IDLE' },
  ])
  assert.deepEqual(events.slice(1), [
    { type: 'audio', data: 'UklG' },
    { type: 'transcript', speaker: 'model', text: 'Checking' },
    { type: 'transcript', speaker: 'caller', text: 'stop' },
    { type: 'interrupted' },
    { type: 'toolCall', calls: [{ id: 'f1', name: 'ask_nuphos', args: { request: 'pods?' } }] },
  ])
  assert.deepEqual(connection.sent.at(-1), {
    toolResponse: {
      functionResponses: [
        { id: 'f1', name: 'ask_nuphos', response: { result: 'Started.' }, scheduling: 'WHEN_IDLE' },
      ],
    },
  })
})

test('renews before the stretch ends and resumes the session from the latest handle', async () => {
  const { server, backend, states } = setup()

  await settle()
  const first = server.connections[0] as Connection

  first.push({ sessionResumptionUpdate: { newHandle: 'h1', resumable: true } })
  first.push({ sessionResumptionUpdate: { newHandle: '', resumable: false } })
  mock.timers.tick(10 * MINUTE - RENEW_LEAD_MS - 1)
  assert.equal(backend.renewals, 0)
  mock.timers.tick(1)
  await settle()
  const second = server.connections[1] as Connection

  assert.equal(backend.renewals, 1)
  assert.equal(first.closed, 1000)
  assert.equal(second.url, `${SOCKET}?access_token=auth_tokens%2Ft2`)
  assert.deepEqual(second.sent[0], {
    setup: { model: 'models/gemini-4-live', sessionResumption: { handle: 'h1' } },
  })
  assert.deepEqual(states, [['live'], ['reconnecting'], ['live']])
})

test('reconnects at once when the server says it will close, and renews only once', async () => {
  const { server, backend } = setup()

  await settle()
  mock.timers.tick(MINUTE)
  ;(server.connections[0] as Connection).push({ goAway: { timeLeft: '50s' } })
  ;(server.connections[0] as Connection).push({ goAway: { timeLeft: '49s' } })
  await settle()
  assert.equal(backend.renewals, 1)
  assert.equal(server.connections.length, 2)
  // The first stretch's renewal no longer fires: the new one replaced it.
  mock.timers.tick(10 * MINUTE - RENEW_LEAD_MS)
  await settle()
  assert.equal(backend.renewals, 2)
})

test('a dropped connection reconnects, and the call fails after drops in a row', async () => {
  const { server, backend, states } = setup()

  await settle()
  mock.timers.tick(MINUTE)
  ;(server.connections[0] as Connection).drop()
  await settle()
  assert.equal(server.connections.length, 2)
  assert.deepEqual(states.at(-1), ['live'])
  // From here no connection gets ready: each drop counts toward the limit.
  server.refuse = true
  for (let i = 0; i < 3; i++) {
    mock.timers.tick(MINUTE)
    ;(server.connections.at(-1) as Connection).drop()
    await settle()
  }
  assert.equal(server.connections.length, 4)
  assert.deepEqual(states.at(-1), ['ended', { reason: 'failed' }])
  assert.deepEqual(backend.ended, [{ callId: 'call-1', usage: undefined }])
})

test('when the minutes run out, the call talks on until the server closes, then ends', async () => {
  const { server, backend, states } = setup()

  await settle()
  const connection = server.connections[0] as Connection

  connection.push({
    usageMetadata: { totalTokenCount: 120, promptTokenCount: 100, responseTokensDetails: [] },
  })
  connection.push({ usageMetadata: { totalTokenCount: 30, promptTokenCount: 10 } })
  backend.renewError = buildAtlasError(
    "This month's voice minutes are used up.",
    'voice_minutes_exhausted',
  )
  connection.push({ goAway: {} })
  await settle()
  // The token is still good: the connection stays until the server closes it.
  assert.deepEqual(states.at(-1), ['live'])
  assert.equal(connection.closed, undefined)
  connection.push({ goAway: {} })
  connection.drop()
  await settle()
  assert.equal(backend.renewals, 1)
  assert.equal(server.connections.length, 1)
  assert.equal(states.at(-1)?.[0], 'ended')
  assert.equal(states.at(-1)?.[1]?.reason, 'minutes')
  assert.deepEqual(backend.ended, [
    { callId: 'call-1', usage: { totalTokenCount: 150, promptTokenCount: 110 } },
  ])
})

test('a call that reached its longest length runs out its token, then ends with the limit', async () => {
  const { server, backend, states } = setup()

  await settle()
  const connection = server.connections[0] as Connection

  backend.renewError = buildAtlasError(
    'This call has reached its maximum length.',
    'voice_call_too_long',
  )
  mock.timers.tick(10 * MINUTE - RENEW_LEAD_MS)
  await settle()
  assert.equal(backend.renewals, 1)
  assert.deepEqual(states.at(-1), ['live'])
  mock.timers.tick(RENEW_LEAD_MS - 1)
  assert.deepEqual(states.at(-1), ['live'])
  mock.timers.tick(1)
  assert.equal(states.at(-1)?.[1]?.reason, 'limit')
  assert.equal(connection.closed, 1000)
  assert.equal(backend.ended.length, 1)
})

test('a renewal that does not extend the call keeps the current connection', async () => {
  const { server, backend, states } = setup()

  await settle()
  backend.expiresAt = new Date(T0 + 10 * MINUTE).toISOString()
  mock.timers.tick(10 * MINUTE - RENEW_LEAD_MS)
  await settle()
  assert.equal(backend.renewals, 1)
  assert.equal(server.connections.length, 1)
  assert.equal((server.connections[0] as Connection).closed, undefined)
  mock.timers.tick(RENEW_LEAD_MS)
  await settle()
  assert.equal(backend.renewals, 1)
  assert.deepEqual(states, [['live'], ['ended', { reason: 'limit' }]])
})

test('a grant shorter than the renewal lead renews at once', async () => {
  const { server, backend } = setup(RENEW_LEAD_MS / 2)

  await settle()
  backend.grantMs = 10 * MINUTE
  // Node runs a zero delay after a millisecond.
  mock.timers.tick(1)
  await settle()
  assert.equal(backend.renewals, 1)
  assert.equal(server.connections.length, 2)
  assert.equal((server.connections[0] as Connection).closed, 1000)
})

test('a dropped connection whose renewal is refused ends at once', async () => {
  const { server, backend, states } = setup()

  await settle()
  backend.renewError = buildAtlasError(
    "This month's voice minutes are used up.",
    'voice_minutes_exhausted',
  )
  ;(server.connections[0] as Connection).drop()
  await settle()
  assert.equal(server.connections.length, 1)
  assert.equal(states.at(-1)?.[1]?.reason, 'minutes')
  assert.equal(backend.ended.length, 1)
})

test('a refused start fails without ending anything on the server', async () => {
  const server = fakeLiveServer()
  const backend = fakeBackend()
  const states: [LiveCallState, LiveCallEnd?][] = []
  const refused = buildAtlasError(
    'Live voice is included with a Nuphos subscription.',
    'subscription_required',
  )

  backend.startError = refused
  createLiveCall({
    api: backend,
    openSocket: server.open,
    onState: (s, end) => states.push([s, end]),
  })
  await settle()
  assert.deepEqual(states, [['ended', { reason: 'failed', error: refused }]])
  assert.equal(server.connections.length, 0)
  assert.deepEqual(backend.ended, [])
})

test('hanging up while the call starts ends it on the server without connecting', async () => {
  const { server, backend, states, call } = setup()

  call.hangUp()
  await settle()
  assert.deepEqual(states, [['ended', { reason: 'hangup' }]])
  assert.equal(server.connections.length, 0)
  assert.deepEqual(backend.ended, [{ callId: 'call-1', usage: undefined }])
})

test('a tool result that comes in between connections is sent once the next one is ready', async () => {
  const { server, call } = setup()

  await settle()
  mock.timers.tick(MINUTE)
  ;(server.connections[0] as Connection).drop()
  call.sendToolResponse([{ id: 'f1', name: 'ask_nuphos', response: { result: 'Done.' } }])
  await settle()
  const second = server.connections[1] as Connection

  assert.deepEqual(second.sent.at(-1), {
    toolResponse: {
      functionResponses: [{ id: 'f1', name: 'ask_nuphos', response: { result: 'Done.' } }],
    },
  })
})

test('hanging up closes the connection and ends the call once', async () => {
  const { server, backend, states, call } = setup()

  await settle()
  call.hangUp()
  call.hangUp()
  await settle()
  assert.equal((server.connections[0] as Connection).closed, 1000)
  assert.deepEqual(states, [['live'], ['ended', { reason: 'hangup' }]])
  assert.equal(backend.ended.length, 1)
  assert.equal(call.state(), 'ended')
})
