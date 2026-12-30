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
      name: `mcp__nuphos-tools__${tool}`,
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

  for (const { title, rawInput, name } of calls) {
    assert.equal(title, rawInput.tool_name)
    assert.equal(name, undefined)
  }
})

test('a later open without our tools server recognizes no earlier name', async () => {
  const calls = await permissionRequests(
    ['$own__channel_post', 'undefined__channel_post'],
    [[TOOLS_SERVER], []],
  )

  for (const { title, rawInput, name } of calls) {
    assert.equal(title, rawInput.tool_name)
    assert.equal(name, undefined)
  }
})
