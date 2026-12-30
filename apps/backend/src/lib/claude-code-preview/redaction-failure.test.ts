import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import * as observability from '@/lib/observability'
import * as scan from '@/lib/secrets/scan-sync'
import * as values from '@/lib/secrets/scan-value'
import { body } from '@/lib/secrets/terminal-codes.fixture'

import { OpenAbAcpClient } from './openab-acp-client'
import { observeOpenAbSessionUpdates, routeOpenAbSessionUpdate } from './openab-acp-updates'
import {
  holdRuntimeState,
  readRuntimeStates,
  rememberPushedRuntimeState,
} from './runtime-state-store'
import * as signed from './signed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

const KEY = `ghp_${body(36)}`
const JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ${body(40)}.${body(43)}`

const snapshot = (output: string) => ({
  state: 'active',
  schemaVersion: 2,
  phase: 'running',
  label: 'Running',
  actions: { send: false, cancel: true, steer: true },
  tools: [{ id: 't1', terminal: { terminalId: 'x1', status: 'running', output } }],
  epoch: 'runtime-1',
  revision: 1,
})
const stateUpdate = (sessionId: string, state: unknown) => ({
  sessionId,
  update: { sessionUpdate: 'runtime_state', snapshot: state },
})

const lines: string[] = []
const spies: { mockRestore: () => void }[] = []

beforeEach(() => {
  lines.length = 0
  for (const level of ['log', 'warn', 'error'] as const)
    spies.push(
      spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.join(' '))
      }),
    )
})
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

/** Makes `name` throw an error that quotes what it was given. */
function failing(module: object, name: string) {
  spies.push(
    spyOn(module as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(
      (...args: unknown[]) => {
        throw new RangeError(`too much: ${JSON.stringify(args)}`)
      },
    ),
  )
}

/** One line, with nothing in it but when, what and the error's name. */
function expectOnlyTheName() {
  expect(lines).toHaveLength(1)
  const { ts, ...rest } = JSON.parse(lines[0]!) as Record<string, unknown>

  expect(typeof ts).toBe('string')
  expect(rest).toEqual({
    level: 'error',
    event: 'agent.chat.redaction_failed',
    error_name: 'RangeError',
  })
}

/** A connected client, what reaches it, and a way to send it a frame. */
async function connected() {
  const listeners = new Map<string, (event: { data?: string }) => void>()
  const seen: OpenAbSessionUpdate[] = []
  const socket = {
    protocol: '',
    readyState: 1,
    addEventListener(type: string, listener: (event: { data?: string }) => void) {
      listeners.set(type, listener)
    },
    removeEventListener: () => undefined,
    send: () => undefined,
    close: () => undefined,
  }
  const client = await OpenAbAcpClient.connect({
    url: 'wss://runtime.example/acp',
    authKey: 'transport-key',
    socketFactory: (_url: string, protocols: string[]) => {
      socket.protocol = protocols.at(-1) ?? ''
      queueMicrotask(() => listeners.get('open')?.({}))

      return socket
    },
  } as never)

  client.onSessionUpdate('s1', (update) => seen.push(update))

  return { seen, receive: (data: string) => listeners.get('message')?.({ data }) }
}

const frame = (text: string) =>
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'steering_message', id: 'm1', text } },
  })

const routed = (state: unknown) => {
  const seen: OpenAbSessionUpdate[] = []
  const handlers = new Map() as Parameters<typeof observeOpenAbSessionUpdates>[0]

  observeOpenAbSessionUpdates(handlers, new Set(), 's1', (update) => seen.push(update))
  routeOpenAbSessionUpdate({
    params: stateUpdate('s1', state),
    pending: [],
    handlers,
    cancelledSessions: new Set(),
  } as never)

  return seen
}

async function remembered(state: unknown) {
  const connection = {}
  const release = holdRuntimeState(connection, 'team-f', 'sess-f', 'conv-f')

  rememberPushedRuntimeState(connection, stateUpdate('sess-f', state))
  release()

  return readRuntimeStates('team-f', ['sess-f'])
}

test('a frame that cannot be checked is dropped and logs only the name of the error', async () => {
  const { seen, receive } = await connected()

  failing(signed, 'redactSignedTokens')
  receive(frame(`TOKEN=${JWT}`))

  expect(seen).toEqual([])
  expectOnlyTheName()
})

test('a frame that redaction leaves unreadable is dropped and logs only the name', async () => {
  const { seen, receive } = await connected()

  spies.push(spyOn(signed, 'redactSignedTokens').mockImplementation((text) => text.slice(0, -9)))
  receive(frame(`TOKEN=${JWT}`))

  expect(seen).toEqual([])
  expect(lines).toHaveLength(1)
  expect(JSON.parse(lines[0]!)).toMatchObject({
    event: 'agent.chat.redaction_failed',
    error_name: 'SyntaxError',
  })
  expect(lines[0]).not.toContain('eyJ')
})

test('a pushed state that cannot be checked is not kept and logs only the name', async () => {
  failing(values, 'redactTokenShapesIn')

  expect(await remembered(snapshot(`TOKEN=${KEY}`))).toEqual([null])
  expectOnlyTheName()
})

test('a state update that cannot be checked is dropped and logs only the name', () => {
  expect(routed(snapshot('ready'))).toHaveLength(1)
  failing(scan, 'redactTokenShapesSync')

  // Long enough that its end is cut out, which checks the text around the cut.
  expect(routed(snapshot(`TOKEN=${KEY} `.repeat(3_000)))).toEqual([])
  expectOnlyTheName()
})

test('a log line that cannot be written changes nothing for what follows', async () => {
  const { seen, receive } = await connected()

  failing(observability, 'logEvent')
  failing(values, 'redactTokenShapesIn')
  expect(await remembered(snapshot(KEY))).toEqual([null])
  const checked = spyOn(signed, 'redactSignedTokens').mockImplementationOnce(() => {
    throw new RangeError('too much')
  })

  expect(() => {
    receive(frame('first'))
  }).not.toThrow()
  checked.mockRestore()
  receive(frame('second'))

  expect(seen).toEqual([{ kind: 'agent', update: { kind: 'steering', id: 'm1', text: 'second' } }])
  expect(lines).toEqual([])
})

test('what the runtime sends in a form this backend does not read is not logged', async () => {
  const { seen, receive } = await connected()

  for (const data of ['', 'ping', '{"jsonrpc":', frame(JWT).slice(0, -3), 'null']) receive(data)
  for (const state of [
    null,
    'text',
    [],
    {},
    { ...snapshot(KEY), state: 'other' },
    { ...snapshot(KEY), epoch: '' },
    { ...snapshot(KEY), tools: 'none' },
    { ...snapshot(KEY), tools: [null] },
    { ...snapshot(KEY), actions: null },
  ]) {
    expect(await remembered(state)).toEqual([null])
    expect(routed(state)).toEqual([])
  }

  expect(seen).toEqual([])
  expect(lines).toEqual([])
})
