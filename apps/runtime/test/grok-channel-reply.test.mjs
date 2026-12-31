import assert from 'node:assert/strict'
import { test } from 'node:test'

import { permissionRequests, TOOLS_SERVER } from './permission-requests.mjs'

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

const GROK = { provider: 'grok', agent: FAKE_GROK }
const CHANNEL_TOOLS = ['channel_read', 'channel_post', 'message_react']
test('Grok’s channel calls reach the backend as the tool and its input', async () => {
  const calls = await permissionRequests(
    GROK,
    CHANNEL_TOOLS.map((tool) => `$own__${tool}`),
  )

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
  const calls = await permissionRequests(GROK, [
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
    GROK,
    ['$own__channel_post', 'undefined__channel_post'],
    [[TOOLS_SERVER], []],
  )

  for (const { title, rawInput, name } of calls) {
    assert.equal(title, rawInput.tool_name)
    assert.equal(name, undefined)
  }
})
