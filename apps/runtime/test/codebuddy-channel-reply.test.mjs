import assert from 'node:assert/strict'
import { test } from 'node:test'

import { permissionRequests } from './permission-requests.mjs'

// The permission request CodeBuddy 2.190.0 sends for a deferred call, one per `<caller>:<tool>`
// in the prompt.
const FAKE_CODEBUDDY = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method !== 'session/prompt')
    return m.method && out({ id: m.id, result: { sessionId: 's1' } })
  for (const asked of m.params.prompt[0].text.split(' ')) {
    const [caller, toolName] = asked.split(':')
    out({ id: asked, method: 'session/request_permission', params: { sessionId: 's1', options: [], toolCall: {
      toolCallId: asked,
      rawInput: { toolName, params: { channelId: 'c1' } },
      _meta: { 'codebuddy.ai/toolName': caller },
    } } })
  }
})
`

const CODEBUDDY = { provider: 'codebuddy', agent: FAKE_CODEBUDDY }

test('CodeBuddy’s channel calls reach the backend as the tool and its input', async () => {
  const tools = ['channel_read', 'channel_post', 'channel_set_instructions', 'message_react'].map(
    (tool) => `mcp__nuphos-tools__${tool}`,
  )
  const calls = await permissionRequests(
    CODEBUDDY,
    tools.map((tool) => `DeferExecuteTool:${tool}`),
  )

  assert.deepEqual(
    calls.map(({ name, title, rawInput }) => ({ name, title, rawInput })),
    tools.map((name) => ({ name, title: name, rawInput: { channelId: 'c1' } })),
  )
})

test('CodeBuddy’s other calls are passed on as they are', async () => {
  const asked = [
    'DeferExecuteTool:mcp__nuphos-tools__local_exec',
    'DeferExecuteTool:mcp__nuphos-tools__channel_post_all',
    'DeferExecuteTool:mcp__other__channel_post',
    'DeferExecuteTool:CronCreate',
    'Bash:mcp__nuphos-tools__channel_post',
  ]
  const calls = await permissionRequests(CODEBUDDY, asked)

  assert.deepEqual(
    calls,
    asked.map((toolCallId) => {
      const [caller, toolName] = toolCallId.split(':')

      return {
        toolCallId,
        rawInput: { toolName, params: { channelId: 'c1' } },
        _meta: { 'codebuddy.ai/toolName': caller },
      }
    }),
  )
})
