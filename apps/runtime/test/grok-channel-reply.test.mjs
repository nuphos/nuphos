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
const FAKE_GROK = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method !== 'session/prompt') return m.method && out({ id: m.id, result: {} })
  for (const name of m.params.prompt[0].text.split(' '))
    out({ id: name, method: 'session/request_permission', params: { sessionId: 's1', options: [], toolCall: {
      toolCallId: name, title: name,
      rawInput: { variant: 'UseTool', tool_name: name, tool_input: { channelId: 'c1' } },
      _meta: { 'x.ai/tool': { name: 'use_tool' } },
    } } })
})
`

async function permissionRequests(names) {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-grok-reply-test-'))
  const input = new PassThrough()
  const output = new PassThrough()
  let child
  const asked = new Promise((resolve) => {
    const seen = []
    createInterface({ input: output }).on('line', (line) => {
      const message = JSON.parse(line)
      if (message.method !== 'session/request_permission') return
      if (seen.push(message.params.toolCall) === names.length) resolve(seen)
    })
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
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: names.join(' ') }] } })}\n`,
    )
    return await asked
  } finally {
    child.kill()
    await rm(home, { recursive: true, force: true })
  }
}

test('Grok’s channel calls reach the backend as the tool and its input', async () => {
  const tools = ['channel_read', 'channel_post', 'message_react']
  const calls = await permissionRequests(tools.map((tool) => `nuphos-tools__${tool}`))

  assert.deepEqual(
    calls.map(({ title, rawInput, name }) => ({ title, rawInput, name })),
    tools.map((tool) => ({
      title: `mcp__nuphos-tools__${tool}`,
      rawInput: { channelId: 'c1' },
      name: undefined,
    })),
  )
})

test('Grok’s other calls are passed on as they are', async () => {
  const names = [
    'nuphos-tools__local_exec',
    'other__channel_post',
    'nuphos-tools__channel_post_all',
  ]
  const calls = await permissionRequests(names)

  assert.deepEqual(
    calls.map(({ title, rawInput }) => [title, rawInput.tool_name]),
    names.map((name) => [name, name]),
  )
})
