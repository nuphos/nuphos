import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

import { runShim } from '../image/acp-shim.mjs'

// The permission request Grok 1.0.46 sends for an MCP call, one per tool named in the prompt.
// `$own` stands for the name the last open gave our tools server.
const FAKE_GROK = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
let own
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') own = m.params.mcpServers[0]?.name ?? own
  if (m.method !== 'session/prompt')
    return m.method && out({ id: m.id, result: { sessionId: 's1' } })
  for (const asked of m.params.prompt[0].text.split(' ')) {
    const name = asked.replace('$own', own)
    out({ id: name, method: 'session/request_permission', params: { sessionId: 's1', options: [], toolCall: {
      toolCallId: name, title: name,
      rawInput: { variant: 'UseTool', tool_name: name, tool_input: { channelId: 'c1' } },
      _meta: { 'x.ai/tool': { name: 'use_tool' } },
    } } })
  }
})
`

const TOOLS_SERVER = { type: 'http', name: 'nuphos-tools', url: 'http://127.0.0.1:1', headers: [] }

/** Opens a session once per list of servers, then asks for `names`. */
async function permissionRequests(names, opens = [[TOOLS_SERVER]]) {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-grok-reply-test-'))
  const input = new PassThrough()
  const output = new PassThrough()
  let child
  const replies = new Map()
  const seen = []
  let allSeen
  const asked = new Promise((resolve) => (allSeen = resolve))
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'session/request_permission') {
      if (seen.push(message.params.toolCall) === names.length) allSeen(seen)
    } else replies.get(message.id)?.(message)
  })
  const request = (id, method, params) =>
    new Promise((resolve) => {
      replies.set(id, resolve)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  runShim({
    provider: 'grok',
    input,
    output,
    runtimeEnv: { HOME: home, PATH: process.env.PATH },
    spawnAgent: (command, env) =>
      (child = spawn(process.execPath, ['-e', FAKE_GROK], {
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
      })),
    onExit: () => {},
    log: () => {},
  })
  try {
    for (const [index, mcpServers] of opens.entries())
      await request(index, 'session/new', { cwd: home, mcpServers })
    void request('prompt', 'session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: names.join(' ') }],
    })
    return await asked
  } finally {
    child.kill()
    await rm(home, { recursive: true, force: true })
  }
}

const CHANNEL_TOOLS = ['channel_read', 'channel_post', 'message_react']
test('Grok’s channel calls reach the backend as the tool and its input', async () => {
  const calls = await permissionRequests(CHANNEL_TOOLS.map((tool) => `$own__${tool}`))

  assert.deepEqual(
    calls.map(({ title, rawInput, name }) => ({ title, rawInput, name })),
    CHANNEL_TOOLS.map((tool) => ({
      title: `mcp__nuphos-tools__${tool}`,
      rawInput: { channelId: 'c1' },
      name: undefined,
    })),
  )
})

test('Grok’s other calls are passed on as they are', async () => {
  const calls = await permissionRequests([
    '$own__local_exec',
    '$own__channel_post_all',
    'other__channel_post',
    'nuphos-tools__channel_post',
  ])

  for (const { title, rawInput } of calls) assert.equal(title, rawInput.tool_name)
})

test('a later open without our tools server recognizes no earlier name', async () => {
  const calls = await permissionRequests(
    ['$own__channel_post', 'undefined__channel_post'],
    [[TOOLS_SERVER], []],
  )

  for (const { title, rawInput } of calls) assert.equal(title, rawInput.tool_name)
})

// A fake Grok with a session of its own per open, as the real one has: `$own` in a prompt
// is the name that prompt's session was opened under, even after another session opened.
const FAKE_GROK_SESSIONS = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
let counter = 0
const own = {}
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (['session/new', 'session/load', 'session/resume'].includes(m.method)) {
    if (m.params?.mcpServers?.some((server) => server.name === 'fail-open'))
      return out({ id: m.id, error: { code: -32603, message: 'failed to open' } })
    const sessionId = m.params?.sessionId ?? 's' + String(++counter)
    const first = m.params?.mcpServers?.[0]?.name
    if (first) own[sessionId] = first
    return out({ id: m.id, result: { sessionId } })
  }
  if (m.method !== 'session/prompt')
    return m.method && out({ id: m.id, result: { sessionId: 's1' } })
  const sessionId = m.params.sessionId
  for (const asked of m.params.prompt[0].text.split(' ')) {
    const name = asked.replace('$own', own[sessionId] ?? 'undefined')
    out({ id: name, method: 'session/request_permission', params: { sessionId, options: [], toolCall: {
      toolCallId: name, title: name,
      rawInput: { variant: 'UseTool', tool_name: name, tool_input: { channelId: 'c1' } },
      _meta: { 'x.ai/tool': { name: 'use_tool' } },
    } } })
  }
})
`

/** Opens each session in turn, then prompts each in turn and collects the permission calls. */
async function sessionPermissionRequests(opens, prompts) {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-grok-sessions-test-'))
  const input = new PassThrough()
  const output = new PassThrough()
  let child
  const replies = new Map()
  const seen = []
  let allSeen
  const asked = new Promise((resolve) => (allSeen = resolve))
  const expected = prompts.reduce((count, { text }) => count + text.split(' ').length, 0)
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'session/request_permission') {
      if (seen.push(message.params.toolCall) === expected) allSeen(seen)
    } else replies.get(message.id)?.(message)
  })
  const request = (id, method, params) =>
    new Promise((resolve) => {
      replies.set(id, resolve)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  runShim({
    provider: 'grok',
    input,
    output,
    runtimeEnv: { HOME: home, PATH: process.env.PATH },
    spawnAgent: (command, env) =>
      (child = spawn(process.execPath, ['-e', FAKE_GROK_SESSIONS], {
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
      })),
    onExit: () => {},
    log: () => {},
    mcpReadyMs: 100,
  })
  try {
    for (const [index, open] of opens.entries())
      await request(index, open.method ?? 'session/new', {
        cwd: home,
        ...(open.sessionId ? { sessionId: open.sessionId } : {}),
        mcpServers: open.mcpServers,
      })
    for (const [index, prompt] of prompts.entries())
      void request(`prompt-${index}`, 'session/prompt', {
        sessionId: prompt.sessionId,
        prompt: [{ type: 'text', text: prompt.text }],
      })
    return await asked
  } finally {
    child.kill()
    await rm(home, { recursive: true, force: true })
  }
}

test('two Grok sessions keep their own channel aliases', async () => {
  const calls = await sessionPermissionRequests(
    [{ mcpServers: [TOOLS_SERVER] }, { mcpServers: [TOOLS_SERVER] }],
    [
      { sessionId: 's1', text: '$own__channel_post' },
      {
        sessionId: 's2',
        text: '$own__channel_post other__channel_post nuphos-tools__channel_post',
      },
    ],
  )

  // Asked after the second session opened, the first session's alias still rewrites.
  assert.equal(calls[0].title, 'mcp__nuphos-tools__channel_post')
  assert.deepEqual(calls[0].rawInput, { channelId: 'c1' })
  assert.equal(calls[1].title, 'mcp__nuphos-tools__channel_post')
  assert.equal(calls[2].title, 'other__channel_post')
  assert.equal(calls[3].title, 'nuphos-tools__channel_post')
})

test('reopening one Grok session without our tools server clears only its alias', async () => {
  const calls = await sessionPermissionRequests(
    [
      { mcpServers: [TOOLS_SERVER] },
      { mcpServers: [TOOLS_SERVER] },
      { method: 'session/load', sessionId: 's1', mcpServers: [] },
    ],
    [
      { sessionId: 's1', text: '$own__channel_post' },
      { sessionId: 's2', text: '$own__channel_post' },
    ],
  )

  assert.match(calls[0].title, /^nuphos-tools-[0-9a-f]{8}__channel_post$/u)
  assert.equal(calls[0].title, calls[0].rawInput.tool_name)
  assert.equal(calls[1].title, 'mcp__nuphos-tools__channel_post')
})

test('a failed reopen leaves the working session’s channel alias intact', async () => {
  const failOpen = { type: 'http', name: 'fail-open', url: 'http://127.0.0.1:1', headers: [] }
  const calls = await sessionPermissionRequests(
    [
      { mcpServers: [TOOLS_SERVER] },
      { method: 'session/load', sessionId: 's1', mcpServers: [TOOLS_SERVER, failOpen] },
    ],
    [{ sessionId: 's1', text: '$own__channel_post' }],
  )

  assert.equal(calls[0].title, 'mcp__nuphos-tools__channel_post')
  assert.deepEqual(calls[0].rawInput, { channelId: 'c1' })
})
