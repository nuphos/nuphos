import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { CuaHost } from './cua-host.ts'
import { CUA_PLUGIN_CACHE } from './cua-paths.ts'
import { LocalCuaStream, cuaDriverConfig, cuaServerConfig, localToolStreams } from './cua-stream.ts'
import { CUA_RESULT_MAX_CHARS, fitFrame } from './cua-result.ts'

import type { CuaElicitation } from './cua-result.ts'

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * A stand-in `cua_repl`: each `js` call first pings the client, then asks one
 * approval, then echoes what it got. `turn_ended` is answered like the App does.
 */
const FAKE_SERVER = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const calls = new Map()
const pings = new Map()
const seen = []
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: {} })
  if (m.method === 'tools/call' && m.params.name === 'turn_ended') send({ jsonrpc: '2.0', id: m.id, result: {} })
  if (m.method === 'tools/call' && m.params.name === 'js') {
    calls.set('e' + m.id, m)
    seen.push(m.params.arguments.code)
    send({ jsonrpc: '2.0', id: 'p' + m.id, method: 'ping' })
    send({ jsonrpc: '2.0', id: 'e' + m.id, method: 'elicitation/create', params: { message: 'Allow?', _meta: { tool_params: { app: 'finder' }, persist: ['session'] } } })
  }
  if (!m.method && String(m.id).startsWith('p')) pings.set('e' + String(m.id).slice(1), m.error?.code)
  if (!m.method && calls.has(m.id)) {
    const call = calls.get(m.id)
    calls.delete(m.id)
    const echo = { action: m.result.action, meta: call.params._meta, code: call.params.arguments.code, ping: pings.get(m.id), seen }
    send({ jsonrpc: '2.0', id: call.id, result: { content: [{ type: 'text', text: JSON.stringify(echo) }] } })
  }
})
`

function fakeServer() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cua-'))
  const script = path.join(dir, 'server.cjs')

  writeFileSync(script, FAKE_SERVER)

  return { command: process.execPath, args: [script], env: {} }
}

const host = () => new CuaHost('s1', fakeServer(), () => {}, { HOME: os.tmpdir() })
const signal = () => new AbortController().signal
const echo = (result: { content: unknown[] }) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>

test('finds the newest enabled cua_repl the App installed', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'codex-'))
  const write = (version: string, server: Record<string, unknown>) => {
    const dir = path.join(home, CUA_PLUGIN_CACHE, version)

    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: server } }))
  }

  assert.equal(cuaServerConfig({ CODEX_HOME: home }), null)
  write('26.9.1', { command: process.execPath, args: ['old'] })
  write('26.10.1', { command: process.execPath, args: ['new'], env: { A: '1' } })
  assert.deepEqual(cuaServerConfig({ CODEX_HOME: home }), {
    command: process.execPath,
    args: ['new'],
    env: { A: '1' },
  })
  write('26.11.1', { command: '/missing/node', args: [] })
  assert.equal(cuaServerConfig({ CODEX_HOME: home }), null)
})

test('the App’s codex starts cua_repl, since Computer Use only answers a caller it trusts (#3838)', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'codex-'))
  const dir = path.join(home, CUA_PLUGIN_CACHE, '26.11.1')
  const env = { CODEX_CLI_PATH: process.execPath }

  mkdirSync(dir, { recursive: true })
  writeFileSync(
    path.join(dir, '.mcp.json'),
    JSON.stringify({ mcpServers: { cua_repl: { command: '/bin/sh', args: ['repl'], env } } }),
  )
  assert.deepEqual(cuaServerConfig({ CODEX_HOME: home }), {
    command: process.execPath,
    args: [
      'sandbox',
      '-c',
      'sandbox_mode="danger-full-access"',
      '-c',
      'shell_environment_policy.inherit="all"',
      '--',
      '/bin/sh',
      'repl',
    ],
    env,
  })
})

test('a Computer Use that refuses its caller says so instead of failing vaguely', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cua-'))
  const script = path.join(dir, 'server.cjs')

  writeFileSync(
    script,
    `require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  const text = 'Native apps: Error: Sky Computer Use native pipe startup failed'
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text }] } }) + '\\n')
})`,
  )
  const cua = new CuaHost('s1', { command: process.execPath, args: [script], env: {} }, () => {}, {
    HOME: os.tmpdir(),
  })
  const result = await cua.run({ session: 's1', turn: 't1', code: '1' }, signal(), () =>
    Promise.resolve(false),
  )

  await cua.close()
  assert.match(JSON.stringify(result.content), /refused Nuphos as its caller/u)
})

test('a call carries Codex turn metadata, and only approval requests get an approval answer', async () => {
  const cua = host()
  const asked: string[] = []
  const result = await cua.run({ session: 's1', turn: 't1', code: '1' }, signal(), (request) => {
    asked.push(request.message)

    return Promise.resolve(true)
  })

  await cua.close()
  assert.deepEqual(asked, ['Allow?'])
  assert.deepEqual(echo(result), {
    action: 'accept',
    meta: { 'x-codex-turn-metadata': { session_id: 's1', turn_id: 't1' } },
    code: '1',
    ping: -32601,
    seen: ['1'],
  })
})

test('an app allowed for the session is not asked again while the process lives', async () => {
  const cua = host()
  let asked = 0
  const allow = () => {
    asked++

    return Promise.resolve(true)
  }

  await cua.run({ session: 's1', turn: 't1', code: '1' }, signal(), allow)
  const second = await cua.run({ session: 's1', turn: 't1', code: '2' }, signal(), allow)

  await cua.close()
  assert.equal(asked, 1)
  assert.equal(echo(second).action, 'accept')
  const fresh = host()
  const denied = await fresh.run({ session: 's1', turn: 't1', code: '3' }, signal(), () =>
    Promise.resolve(false),
  )

  await fresh.close()
  assert.equal(echo(denied).action, 'decline')
})

test('parallel calls run one at a time, each asking its own approver', async () => {
  const cua = host()
  const order: string[] = []
  const approver =
    (name: string) =>
    async (_request: CuaElicitation): Promise<boolean> => {
      order.push(name)
      await new Promise((resolve) => setTimeout(resolve, 20))

      return name === 'second'
    }
  const [first, second] = await Promise.all([
    cua.run({ session: 's1', turn: 't1', code: 'a' }, signal(), approver('first')),
    cua.run({ session: 's1', turn: 't1', code: 'b' }, signal(), approver('second')),
  ])

  await cua.close()
  assert.deepEqual(order, ['first', 'second'])
  assert.deepEqual(
    [first, second].map((result) => [echo(result).code, echo(result).action]),
    [
      ['a', 'decline'],
      ['b', 'accept'],
    ],
  )
})

test('a call cancelled while queued never reaches the App', async () => {
  const cua = host()
  const cancelled = new AbortController()
  const first = cua.run({ session: 's1', turn: 't1', code: 'a' }, signal(), () =>
    Promise.resolve(true),
  )
  const second = cua.run({ session: 's1', turn: 't1', code: 'b' }, cancelled.signal, () =>
    Promise.resolve(true),
  )

  cancelled.abort()
  const third = await cua.run({ session: 's1', turn: 't1', code: 'c' }, signal(), () =>
    Promise.resolve(true),
  )

  await cua.close()
  assert.equal(echo(await first).code, 'a')
  assert.deepEqual(await second, {
    content: [{ type: 'text', text: 'The call was cancelled before it ran.' }],
    isError: true,
  })
  assert.deepEqual(echo(third).seen, ['a', 'c'])
})

test('the stream forwards approval prompts and returns one result', async () => {
  const fake = {
    run: async (
      _call: unknown,
      _signal: AbortSignal,
      elicit: (request: CuaElicitation) => Promise<boolean>,
    ) => ({
      content: [{ type: 'text', text: String(await elicit({ message: 'Allow?', meta: {} })) }],
    }),
  } as unknown as CuaHost
  const stream = new LocalCuaStream({ config: () => fakeServer(), host: () => fake })
  const sent: Record<string, unknown>[] = []

  stream.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as Record<string, unknown>

    sent.push(message)
    if (message.t === 'elicit')
      stream.send(JSON.stringify({ t: 'elicit-reply', id: message.id, accept: true }))
  })
  await tick()
  stream.send(JSON.stringify({ t: 'call', session: 'stream-s', turn: 't', code: '1' }))
  await tick()
  await tick()
  assert.equal(sent[0]?.t, 'elicit')
  assert.deepEqual(sent[1], { t: 'result', result: { content: [{ type: 'text', text: 'true' }] } })
  assert.equal(stream.readyState, 3)
})

test('without the App the call fails with an explanation', async () => {
  const stream = new LocalCuaStream({ config: () => null, host: () => assert.fail('no host') })
  const sent: { t: string; result: { isError: boolean } }[] = []

  stream.addEventListener('message', (event) => sent.push(JSON.parse(String(event.data))))
  await tick()
  stream.send(JSON.stringify({ t: 'call', session: 'none', turn: 't', code: '1' }))
  await tick()
  assert.equal(sent[0]?.result.isError, true)
})

/** A stand-in Cua Driver: answers each tool call with its name and arguments. */
const FAKE_DRIVER = `
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  const send = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  if (m.method === 'initialize') send({})
  if (m.method === 'tools/call') send({ content: [{ type: 'text', text: JSON.stringify(m.params) }] })
})
`

test('without the Codex App a tool call runs on the bundled Cua Driver', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cua-driver-'))

  writeFileSync(path.join(dir, 'driver.cjs'), FAKE_DRIVER)
  let driver: CuaHost | undefined
  const stream = new LocalCuaStream({
    config: () => null,
    driver: () => ({ command: process.execPath, args: [path.join(dir, 'driver.cjs')], env: {} }),
    host: (_key, session, config) => {
      driver = new CuaHost(session, config, () => {})

      return driver
    },
  })
  const result = new Promise<Record<string, unknown>>((resolve) =>
    stream.addEventListener('message', (event) => resolve(JSON.parse(String(event.data)))),
  )

  await tick()
  stream.send(
    JSON.stringify({
      t: 'call',
      session: 'driver-s',
      turn: 't',
      tool: 'click',
      arguments: { pid: 1, x: 2, y: 3 },
    }),
  )
  assert.deepEqual(await result, {
    t: 'result',
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ name: 'click', arguments: { pid: 1, x: 2, y: 3 } }),
        },
      ],
    },
  })
  await driver?.close()
})

test('Desktop runs the Cua Driver embedded in its own grants; the CLI does not', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bundle-'))

  assert.equal(cuaDriverConfig(dir, true, 'darwin'), null)
  writeFileSync(path.join(dir, 'cua-driver'), '')
  const desktop = cuaDriverConfig(dir, true, 'darwin')
  const cli = cuaDriverConfig(dir, false, 'darwin')

  assert.deepEqual(desktop?.args, ['mcp', '--direct', '--embedded'])
  assert.equal(desktop?.env.CUA_DRIVER_EMBEDDED, '1')
  assert.deepEqual(cli?.args, ['mcp', '--direct'])
  assert.equal(cli?.env.CUA_DRIVER_EMBEDDED, undefined)
  assert.equal(cli?.env.CUA_DRIVER_RS_TELEMETRY_ENABLED, '0')
})

test('a Windows computer runs the bundle’s cua-driver.exe, never embedded', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bundle-'))

  writeFileSync(path.join(dir, 'cua-driver'), '')
  // The Mac's binary is not this computer's.
  assert.equal(cuaDriverConfig(dir, false, 'win32'), null)
  writeFileSync(path.join(dir, 'cua-driver.exe'), '')
  const windows = cuaDriverConfig(dir, false, 'win32')

  assert.equal(windows?.command, path.join(dir, 'cua-driver.exe'))
  assert.deepEqual(windows?.args, ['mcp', '--direct'])
  assert.equal(windows?.env.CUA_DRIVER_EMBEDDED, undefined)
  assert.equal(windows?.env.CUA_DRIVER_RS_UPDATE_CHECK, '0')
})

test('Computer Use is served where the bundle ships a driver: a Mac and a Windows computer', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bundle-'))
  const asked: string[] = []
  const ask = () => asked.push('asked')

  assert.ok(localToolStreams(dir, ask, 'darwin').connectCua)
  assert.ok(localToolStreams(dir, undefined, 'win32').connectCua)
  assert.equal(localToolStreams(dir, ask, 'linux').connectCua, undefined)
  // Windows grants nothing to ask for, so a tool call there raises no macOS prompt.
  const stream = localToolStreams(dir, ask, 'win32').connectCua?.()

  assert.ok(stream)
  const result = new Promise<{ result: { isError?: boolean; content: { text: string }[] } }>(
    (resolve) =>
      stream.addEventListener('message', (event) => resolve(JSON.parse(String(event.data)))),
  )

  await tick()
  stream.send(JSON.stringify({ t: 'call', session: 'win', turn: 't', tool: 'get_guide' }))
  const { result: failure } = await result

  assert.equal(failure.isError, true)
  assert.match(failure.content[0]?.text ?? '', /Update Nuphos on this computer/u)
  assert.deepEqual(asked, [])
})

test('a result too large for one tunnel frame keeps its text and drops the image', () => {
  const small = { content: [{ type: 'image', data: 'cG5n', mimeType: 'image/png' }] }
  const huge = {
    content: [
      { type: 'text', text: 'state' },
      { type: 'image', data: 'x'.repeat(CUA_RESULT_MAX_CHARS), mimeType: 'image/png' },
    ],
  }

  assert.equal(fitFrame(small), small)
  const fitted = fitFrame(huge)

  assert.equal((fitted.content[0] as { text: string }).text, 'state')
  assert.match(
    (fitted.content[1] as { text: string }).text,
    /^The result was 6\.0 MB, too large to send, so its 1 screenshot\(s\) were dropped/,
  )
  assert.equal(
    fitted.content.some((part) => (part as { type: string }).type === 'image'),
    false,
  )
  assert.ok(JSON.stringify(fitted).length < CUA_RESULT_MAX_CHARS)
})
