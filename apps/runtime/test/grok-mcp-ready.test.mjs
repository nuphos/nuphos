import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

import { runShim } from '../image/acp-shim.mjs'

// Grok 1.0.46 stand-in. Opening with servers it is not connected to reports progress, then
// after MCP_DELAY (empty: never) that they settled; a new session reports progress after its
// answer. A prompt answers with the ms since the last opening and every prompt text so far.
const FAKE_GROK = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const delays = (process.env.MCP_DELAY ?? '').split(',')
let opened = 0
let openings = 0
let connected = '[]'
const texts = []
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (['session/new', 'session/load', 'session/resume'].includes(m.method)) {
    opened = performance.now()
    const delay = delays[Math.min(openings++, delays.length - 1)]
    const servers = JSON.stringify(m.params.mcpServers)
    const total = m.params.mcpServers.length
    const answer = () => out({ id: m.id, result: { sessionId: 's1', configOptions: [] } })
    const ready = () => out({ method: '_x.ai/mcp_initialized', params: { sessionId: 's1' } })
    const progress = (n) =>
      out({ method: '_x.ai/mcp/init_progress', params: { sessionId: 's1', total, connected: n } })
    const settle = () => {
      if (delay) setTimeout(() => (progress(total), ready()), Number(delay))
    }
    if (m.method === 'session/new') {
      answer()
      if (total) progress(0), settle()
      else ready()
    } else if (servers === connected) answer()
    else if (total) progress(0), answer(), settle()
    else ready(), answer()
    connected = servers
    return
  }
  if (m.method !== 'session/prompt') return out({ id: m.id, result: {} })
  texts.push(m.params.prompt[0].text)
  out({ id: m.id, result: { stopReason: 'end_turn', after: performance.now() - opened, texts: [...texts] } })
})
`

async function withGrok(mcpDelay, run, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-grok-mcp-test-'))
  const input = new PassThrough()
  const output = new PassThrough()
  const children = []
  const replies = new Map()
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line)
    replies.get(message.id)?.(message)
  })
  runShim({
    provider: 'grok',
    input,
    output,
    runtimeEnv: { HOME: home, PATH: process.env.PATH },
    spawnAgent: (command, env) => {
      const child = spawn(process.execPath, ['-e', FAKE_GROK], {
        env: { ...env, MCP_DELAY: mcpDelay ?? '' },
        stdio: ['pipe', 'pipe', 'inherit'],
      })
      children.push(child)
      return child
    },
    onExit: () => {},
    settleMs: 20,
    log: () => {},
    ...options,
  })
  let id = 0
  const call = (method, params) =>
    new Promise((resolve) => {
      replies.set(++id, resolve)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const notify = (method, params) =>
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  try {
    await call('initialize', { protocolVersion: 1 })
    await run({ call, notify })
  } finally {
    for (const child of children) child.kill()
    await rm(home, { recursive: true, force: true })
  }
}

const server = (name) => [{ type: 'http', name, url: 'http://127.0.0.1:9/mcp', headers: [] }]
const say = (text) => ({ sessionId: 's1', prompt: [{ type: 'text', text }] })
const open = (call, method, mcpServers) =>
  call(method, {
    cwd: '/workspace',
    mcpServers,
    ...(method === 'session/new' ? {} : { sessionId: 's1' }),
  })
// A timer can fire a millisecond before its delay on the clock that reads it.
const within = (reply, min, max) =>
  assert(
    reply.result.after >= min - 2 && reply.result.after < max,
    `answered ${reply.result.after} ms after the session opened, expected ${min}-${max}`,
  )

test('the first Grok prompts wait until its MCP servers are connected, in order', async () => {
  await withGrok('300', async ({ call }) => {
    await open(call, 'session/new', server('tools'))
    const [first, second] = await Promise.all([
      call('session/prompt', say('one')),
      call('session/prompt', say('two')),
    ])
    within(first, 300, 2000)
    assert.deepEqual(first.result.texts, ['one'])
    assert.deepEqual(second.result.texts, ['one', 'two'])
    const later = await call('session/prompt', say('three'))
    assert.deepEqual(later.result.texts, ['one', 'two', 'three'])
  })
})

test('a session without MCP servers prompts at once', async () => {
  await withGrok(undefined, async ({ call }) => {
    await open(call, 'session/new', [])
    within(await call('session/prompt', say('one')), 0, 300)
  })
})

test('the wait for MCP servers that never connect is bounded', async () => {
  await withGrok(
    undefined,
    async ({ call }) => {
      await open(call, 'session/new', server('tools'))
      within(await call('session/prompt', say('one')), 200, 2000)
    },
    { mcpReadyMs: 200 },
  )
})

test('a stop while the first prompt waits for MCP servers cancels it', async () => {
  await withGrok(undefined, async ({ call, notify }) => {
    await open(call, 'session/new', server('tools'))
    const waiting = call('session/prompt', say('one'))
    notify('session/cancel', { sessionId: 's1' })
    assert.deepEqual((await waiting).result, { stopReason: 'cancelled' })
  })
})

test('a load with the servers already connected does not wait', async () => {
  await withGrok('100', async ({ call }) => {
    await open(call, 'session/new', server('tools'))
    await call('session/prompt', say('one'))
    await open(call, 'session/load', server('tools'))
    within(await call('session/prompt', say('two')), 0, 100)
  })
})

test('a load with other servers waits until they are connected', async () => {
  await withGrok('300', async ({ call }) => {
    await open(call, 'session/new', [])
    await open(call, 'session/load', server('other'))
    within(await call('session/prompt', say('one')), 300, 2000)
  })
})

test('an opening whose notice never arrives does not hold the next opening', async () => {
  await withGrok(
    ',100',
    async ({ call }) => {
      await open(call, 'session/new', server('tools'))
      within(await call('session/prompt', say('one')), 400, 2000)
      await open(call, 'session/resume', server('other'))
      within(await call('session/prompt', say('two')), 100, 400)
      await open(call, 'session/load', server('other'))
      within(await call('session/prompt', say('three')), 0, 100)
    },
    { mcpReadyMs: 400 },
  )
})
