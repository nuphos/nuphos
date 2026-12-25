import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  copilotMcpNames,
  copilotMcpServers,
  copilotMcpTitle,
  copilotOffers,
  copilotRefusal,
} from '../image/copilot-session.mjs'

const AUTOPILOT = 'https://agentclientprotocol.com/protocol/session-modes#autopilot'
const AGENT = 'https://agentclientprotocol.com/protocol/session-modes#agent'
const prompt = (text) => ({
  jsonrpc: '2.0',
  id: 7,
  method: 'session/prompt',
  params: { sessionId: 's', prompt: [{ type: 'text', text }] },
})

test('Autopilot and allow_all are refused, other settings pass', () => {
  const refused = [
    { method: 'session/set_mode', params: { sessionId: 's', modeId: AUTOPILOT } },
    { method: 'session/set_config_option', params: { configId: 'allow_all', value: true } },
    { method: 'session/set_config_option', params: { configId: 'mode', value: AUTOPILOT } },
  ]
  for (const message of refused) {
    const [reply] = copilotRefusal({ jsonrpc: '2.0', id: 3, ...message })
    assert.equal(reply.id, 3)
    assert.match(reply.error.message, /turned off in Nuphos/u)
  }
  for (const message of [
    { method: 'session/set_mode', params: { modeId: AGENT } },
    { method: 'session/set_config_option', params: { configId: 'mode', value: AGENT } },
    { method: 'session/set_config_option', params: { configId: 'model', value: 'gpt-5' } },
  ])
    assert.equal(copilotRefusal({ id: 3, ...message }), undefined)
})

test('a prompt that is a command approving without the client ends its turn unsent', () => {
  for (const text of [
    '/allow-all',
    ' /yolo',
    '/autopilot on',
    '/permissions',
    '/Allow-All\nplease',
  ]) {
    const [update, reply] = copilotRefusal(prompt(text))
    assert.equal(update.params.sessionId, 's')
    assert.match(update.params.update.content.text, /turned off in Nuphos/u)
    assert.deepEqual(reply, { jsonrpc: '2.0', id: 7, result: { stopReason: 'end_turn' } })
  }
  for (const text of ['hi', '/model', '/allow-allx', 'please /yolo', '/plan fix it'])
    assert.equal(copilotRefusal(prompt(text)), undefined, text)
})

test('the refused modes, option and commands are not offered', () => {
  const opened = copilotOffers({
    id: 1,
    result: {
      modes: { currentModeId: AGENT, availableModes: [{ id: AGENT }, { id: AUTOPILOT }] },
      configOptions: [
        { id: 'mode', options: [{ value: AGENT }, { value: AUTOPILOT }] },
        { id: 'model', options: [{ value: 'gpt-5' }] },
        { id: 'allow_all', options: [] },
      ],
    },
  })
  assert.deepEqual(opened.result.modes.availableModes, [{ id: AGENT }])
  assert.deepEqual(
    opened.result.configOptions.map((option) => option.id),
    ['mode', 'model'],
  )
  assert.deepEqual(opened.result.configOptions[0].options, [{ value: AGENT }])
  const commands = copilotOffers({
    method: 'session/update',
    params: {
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'model' }, { name: 'yolo' }, { name: 'allow-all' }],
      },
    },
  })
  assert.deepEqual(commands.params.update.availableCommands, [{ name: 'model' }])
})

test('a model Copilot lists twice is offered once, keeping the entry with _meta', () => {
  // What 1.0.129's session/new returns for a free plan.
  const usage = { copilotUsage: '1x', copilotEnablement: 'enabled' }
  const opened = copilotOffers({
    id: 1,
    result: {
      models: {
        currentModelId: 'auto',
        availableModels: [
          { modelId: 'auto', name: 'Auto', description: 'Let Copilot pick the best model' },
          { modelId: 'auto', name: 'Auto', description: 'Auto', _meta: usage },
          { modelId: 'gpt-5', name: 'GPT-5' },
        ],
      },
      configOptions: [
        {
          id: 'model',
          currentValue: 'auto',
          options: [
            { value: 'auto', name: 'Auto', _meta: null },
            { value: 'auto', name: 'Auto', _meta: usage },
            { value: 'gpt-5', name: 'GPT-5' },
            { value: 'gpt-5', name: 'GPT-5 again' },
          ],
        },
      ],
    },
  })
  assert.deepEqual(opened.result.models.availableModels, [
    { modelId: 'auto', name: 'Auto', description: 'Auto', _meta: usage },
    { modelId: 'gpt-5', name: 'GPT-5' },
  ])
  assert.deepEqual(opened.result.configOptions[0].options, [
    { value: 'auto', name: 'Auto', _meta: usage },
    { value: 'gpt-5', name: 'GPT-5' },
  ])
  const updated = copilotOffers({
    method: 'session/update',
    params: {
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [{ id: 'model', options: [{ value: 'auto' }, { value: 'auto' }] }],
      },
    },
  })
  assert.deepEqual(updated.params.update.configOptions[0].options, [{ value: 'auto' }])
})

test('Copilot MCP calls are named as Claude Code names them, in updates and permission requests', () => {
  copilotMcpServers({
    method: 'session/new',
    params: { cwd: '/w', mcpServers: [{ name: 'nuphos-tools' }, { name: 'nuphos' }] },
  })
  const call = {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_1',
        title: 'nuphos-tools-channel_post',
        kind: 'other',
        status: 'pending',
        rawInput: { channelId: 'c', text: 'pong' },
      },
    },
  }
  // The longest server a title starts with wins: `nuphos-tools`, not `nuphos`.
  assert.equal(copilotMcpNames(call).params.update.title, 'mcp__nuphos-tools__channel_post')
  const ask = () => ({
    jsonrpc: '2.0',
    id: 4,
    method: 'session/request_permission',
    params: {
      sessionId: 's',
      toolCall: { toolCallId: 'call_1', title: 'channel_post', rawInput: { channelId: 'c' } },
      options: [],
    },
  })
  const asked = copilotMcpNames(ask()).params.toolCall

  // Its real name goes beside the title, which is what Nuphos decides approvals by.
  assert.equal(asked.title, 'mcp__nuphos-tools__channel_post')
  assert.equal(asked.name, 'mcp__nuphos-tools__channel_post')

  // A finished call is forgotten; Copilot's own tools and unknown servers keep their titles.
  copilotMcpNames({
    method: 'session/update',
    params: {
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed' },
    },
  })
  assert.equal(copilotMcpNames(ask()).params.toolCall.title, 'channel_post')
  assert.equal(copilotMcpTitle('Create file'), undefined)
  assert.equal(copilotMcpTitle('other-server-tool'), undefined)
  assert.equal(copilotMcpTitle('a-b', ['a']), 'mcp__a__b')
})

test('a Copilot shell command that reads like an MCP call is asked about without a tool name', () => {
  copilotMcpServers({
    method: 'session/new',
    params: { cwd: '/w', mcpServers: [{ name: 'nuphos-tools' }] },
  })
  // Copilot titles a command with its own text, in the update and in the request.
  const title = 'nuphos-tools-local_exec'

  copilotMcpNames({
    method: 'session/update',
    params: { update: { sessionUpdate: 'tool_call', toolCallId: 'call_2', title } },
  })
  const { toolCall } = copilotMcpNames({
    method: 'session/request_permission',
    params: { sessionId: 's', toolCall: { toolCallId: 'call_2', title }, options: [] },
  }).params

  assert.deepEqual(toolCall, { toolCallId: 'call_2', title })
})
