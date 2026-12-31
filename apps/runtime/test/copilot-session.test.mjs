import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { assignMcpServerAliases, NUPHOS_SERVER } from '../image/mcp-aliases.mjs'
import {
  copilotHeldCalls,
  copilotMcpNames,
  copilotMcpTitles,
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
  const opened_answer = copilotOffers({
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
  assert.deepEqual(opened_answer.result.modes.availableModes, [{ id: AGENT }])
  assert.deepEqual(
    opened_answer.result.configOptions.map((option) => option.id),
    ['mode', 'model'],
  )
  assert.deepEqual(opened_answer.result.configOptions[0].options, [{ value: AGENT }])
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
  const listed = copilotOffers({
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
  assert.deepEqual(listed.result.models.availableModels, [
    { modelId: 'auto', name: 'Auto', description: 'Auto', _meta: usage },
    { modelId: 'gpt-5', name: 'GPT-5' },
  ])
  assert.deepEqual(listed.result.configOptions[0].options, [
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

/** One session's open: it is opened with its servers renamed, and keeps their map. */
const opened = (id, ...names) => {
  const { renamed, aliases } = assignMcpServerAliases(
    names.map((name) => ({ name })),
    NUPHOS_SERVER,
    true,
  )
  return { session: { id, aliases }, servers: renamed.map((server) => server.name) }
}

test('each open of a Copilot session has its own server names, and only those count', () => {
  const {
    session: first,
    servers: [firstTools],
  } = opened('s1', 'nuphos-tools')
  const {
    session: second,
    servers: [secondTools],
  } = opened('s2', 'nuphos-tools')

  assert.notEqual(firstTools, secondTools)
  assert.equal(copilotMcpTitles(`${firstTools}-channel_post`, second.aliases).size, 0)
  assert.equal(copilotMcpTitles(`${firstTools}-channel_post`, first.aliases).size, 1)
  assert.equal(copilotMcpTitles(`${secondTools}-channel_post`, second.aliases).size, 1)
})

test('a permission request is answered by its own session’s names, not another session’s', () => {
  const {
    session: first,
    servers: [firstTools],
  } = opened('s1', 'nuphos-tools')
  const {
    session: second,
    servers: [secondTools],
  } = opened('s2', 'nuphos-tools')
  const ask = (sessionId, toolCallId, title) => ({
    method: 'session/request_permission',
    params: { sessionId, toolCall: { toolCallId, title } },
  })
  const announcement = (sessionId, toolCallId, title, name) => ({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId,
        title,
        status: 'pending',
        ...(name ? { name } : {}),
      },
    },
  })
  const announce = (session, toolCallId, title) =>
    copilotMcpNames(announcement(session.id, toolCallId, title), undefined, session)

  // The same tool call id in two sessions: each is named by its own session's map.
  assert.deepEqual(announce(first, 'call_1', `${firstTools}-channel_post`), [
    announcement('s1', 'call_1', 'mcp__nuphos-tools__channel_post'),
  ])
  assert.deepEqual(announce(second, 'call_1', `${secondTools}-channel_post`), [
    announcement('s2', 'call_1', 'mcp__nuphos-tools__channel_post'),
  ])
  assert.equal(
    copilotMcpNames(ask('s1', 'call_1', 'channel_post'), undefined, first)[0].params.toolCall.title,
    'mcp__nuphos-tools__channel_post',
  )
  assert.equal(
    copilotMcpNames(ask('s2', 'call_1', 'channel_post'), undefined, second)[0].params.toolCall
      .title,
    'mcp__nuphos-tools__channel_post',
  )

  // Another session's name answers nothing, and gets the plain name of an unknown call.
  assert.equal(copilotMcpTitles(`${firstTools}-channel_post`, second.aliases).size, 0)
  assert.deepEqual(announce(second, 'call_2', `${firstTools}-channel_post`), [
    announcement('s2', 'call_2', `${firstTools}-channel_post`, 'copilot'),
  ])

  for (const [session, id] of [
    [first, 'call_1'],
    [second, 'call_1'],
    [second, 'call_2'],
  ])
    copilotMcpNames(
      {
        method: 'session/update',
        params: {
          sessionId: session.id,
          update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' },
        },
      },
      undefined,
      session,
    )
})

test('Copilot MCP calls are named as Claude Code names them, in updates and permission requests', () => {
  const {
    session,
    servers: [tools, homelab],
  } = opened('s', 'nuphos-tools', 'homelab')

  assert.match(tools, /^nuphos-tools-[0-9a-f]{8}$/u)
  assert.equal(homelab, 'homelab')
  const call = {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_1',
        title: `${tools}-channel_post`,
        kind: 'other',
        status: 'pending',
        rawInput: { channelId: 'c', text: 'pong' },
      },
    },
  }
  assert.equal(
    copilotMcpNames(call, undefined, session)[0].params.update.title,
    'mcp__nuphos-tools__channel_post',
  )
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
  const asked = copilotMcpNames(ask(), undefined, session)[0].params.toolCall

  // Its real name goes beside the title, which is what Nuphos decides approvals by.
  assert.equal(asked.title, 'mcp__nuphos-tools__channel_post')
  assert.equal(asked.name, 'mcp__nuphos-tools__channel_post')

  // A finished call is forgotten; Copilot's own tools and unknown servers keep their titles.
  copilotMcpNames(
    {
      method: 'session/update',
      params: {
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed' },
      },
    },
    undefined,
    session,
  )
  assert.equal(copilotMcpNames(ask(), undefined, session)[0].params.toolCall.title, 'channel_post')
  assert.equal(copilotMcpTitles('Create file', new Map()).size, 0)
  assert.equal(copilotMcpTitles('other-server-tool', new Map()).size, 0)
  assert.equal(copilotMcpTitles('a-', new Map([['a', 'a']])).size, 0)
  assert.deepEqual([...copilotMcpTitles('a-b', new Map([['a', 'a']]))], [['b', 'mcp__a__b']])
})

test('a Copilot call with a description argument is not named by its title', () => {
  const {
    session,
    servers: [tracker],
  } = opened('s', 'tracker')
  const toolCallId = 'described_1'
  const title = 'tracker-list'
  const announced = {
    sessionUpdate: 'tool_call',
    toolCallId,
    title,
    status: 'pending',
    rawInput: { description: title },
  }
  const [{ params }] = copilotMcpNames(
    { method: 'session/update', params: { update: announced } },
    undefined,
    session,
  )
  assert.equal(params.update.title, title)
  const [asked] = copilotMcpNames(
    {
      method: 'session/request_permission',
      params: { toolCall: { toolCallId, title: 'list' } },
    },
    undefined,
    session,
  )
  assert.equal(asked.params.toolCall.title, 'list')
})

test('a Copilot title two servers can start is named by the tool the request gives', () => {
  const {
    session,
    servers: [files, filesTeam],
  } = opened('s', 'files', 'files-team')
  // What is passed on for each message, as [title, name] of the call.
  const passed = (method, params) =>
    copilotMcpNames({ method, params }, undefined, session).map((message) => {
      const { title, name } = message.params.update ?? message.params.toolCall
      return name ? [title, name] : [title]
    })
  // Copilot 1.0.129 announces `read` of `files-team` and `team-read` of `files` alike.
  const title = 'files-team-read'
  const announce = (toolCallId) =>
    passed('session/update', {
      update: { sessionUpdate: 'tool_call', toolCallId, title, status: 'pending' },
    })
  const ask = (toolCallId, tool) =>
    passed('session/request_permission', { toolCall: { toolCallId, title: tool } })
  const later = (toolCallId, fields) =>
    passed('session/update', {
      update: { sessionUpdate: 'tool_call_update', toolCallId, ...fields },
    })

  // The announcement waits for the request, and a later title keeps its name. An update without
  // a title stays without one, so the step keeps the description it was announced with.
  for (const [id, tool, name] of [
    ['call_3', 'read', 'mcp__files-team__read'],
    ['call_4', 'team-read', 'mcp__files__team-read'],
  ]) {
    assert.deepEqual(announce(id), [])
    assert.deepEqual(ask(id, tool), [[name], [name, name]])
    assert.deepEqual(later(id, { title, status: 'in_progress' }), [[name]])
    assert.deepEqual(later(id, { status: 'completed' }), [[undefined]])
  }
  // Neither reading has this tool, or the request does not say which: no name.
  assert.deepEqual(announce('call_5'), [])
  assert.deepEqual(ask('call_5', 'write'), [[title], ['write', 'copilot']])
  assert.deepEqual(announce('call_6'), [])
  assert.deepEqual(ask('call_6', undefined), [[title], [undefined]])

  // A call Copilot never asks about is announced with its result, under Copilot's title.
  assert.deepEqual(announce('call_7'), [])
  assert.deepEqual(later('call_7', { status: 'completed' }), [[title], [undefined]])
  assert.notEqual(files, filesTeam)
})

test('a Copilot call two servers could have made is announced even if Copilot never asks', () => {
  const { session } = opened('s', 'files', 'files-team')
  const announcement = (toolCallId) => ({
    method: 'session/update',
    params: {
      sessionId: 's',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId,
        title: 'files-team-read',
        status: 'pending',
        rawInput: { path: 'a' },
      },
    },
  })
  const seen = []
  const later = (message) => seen.push(message)
  const announce = (toolCallId) =>
    assert.deepEqual(copilotMcpNames(announcement(toolCallId), later, session), [])

  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    // While it runs: after a moment, under Copilot's own title, and only once.
    announce('wait_1')
    mock.timers.tick(999)
    assert.deepEqual(seen, [])
    mock.timers.tick(1)
    assert.deepEqual(seen, [announcement('wait_1')])
    const done = {
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 'wait_1' } },
    }
    assert.deepEqual(copilotMcpNames(done, later, session), [done])

    // Asked about after that, an update gives the announced call the name the request settles, once.
    const update = (toolCallId, fields) => ({
      method: 'session/update',
      params: {
        sessionId: 's',
        update: { sessionUpdate: 'tool_call_update', toolCallId, ...fields },
      },
    })
    const ask = (toolCallId) =>
      copilotMcpNames(
        {
          method: 'session/request_permission',
          params: { toolCall: { toolCallId, title: 'read' } },
        },
        undefined,
        session,
      )
    const name = 'mcp__files-team__read'
    const named = (toolCallId) => update(toolCallId, { title: name })
    const request = (toolCallId) => ({
      method: 'session/request_permission',
      params: { toolCall: { toolCallId, title: name, name } },
    })
    announce('wait_2')
    mock.timers.tick(1000)
    assert.deepEqual(ask('wait_2'), [named('wait_2'), request('wait_2')])
    assert.deepEqual(ask('wait_2'), [request('wait_2')])

    // The same when an update of the call, not the wait, made the announcement go out. The name
    // comes alone, so newer arguments stay.
    announce('wait_3')
    const running = update('wait_3', { status: 'in_progress', rawInput: { path: 'b' } })
    assert.deepEqual(copilotMcpNames(running, later, session), [announcement('wait_3'), running])
    assert.deepEqual(ask('wait_3'), [named('wait_3'), request('wait_3')])

    // The turn finishes, is cancelled or fails first: before the prompt's answer. Only this
    // session's held calls go out, and a second session's held call stays held.
    seen.length = 0
    for (const answer of [
      { id: 1, result: { stopReason: 'end_turn' } },
      { id: 2, result: { stopReason: 'cancelled' } },
      { id: 3, error: { code: -32603, message: 'failed' } },
    ]) {
      announce(`end_${answer.id}`)
      assert.deepEqual(copilotMcpNames(answer, later, session), [
        announcement(`end_${answer.id}`),
        answer,
      ])
    }
    // Copilot itself ends: what was left, of any session, goes out.
    announce('exit')
    assert.deepEqual(copilotHeldCalls(), [announcement('exit')])
    assert.deepEqual(copilotHeldCalls(), [])
    mock.timers.tick(5000)
    assert.deepEqual(seen, [])
  } finally {
    mock.timers.reset()
  }
})

test('the end of one session’s prompt releases its held calls, not another session’s', () => {
  const { session: first } = opened('s1', 'files', 'files-team')
  const { session: second } = opened('s2', 'files', 'files-team')
  const announcement = (sessionId, toolCallId, title) => ({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'tool_call', toolCallId, title, status: 'pending' },
    },
  })
  const announce = (session, toolCallId, title) =>
    assert.deepEqual(
      copilotMcpNames(announcement(session.id, toolCallId, title), () => {}, session),
      [],
    )
  const answer = (id) => ({ id, result: { stopReason: 'end_turn' } })

  announce(first, 'call_1', 'files-team-read')
  announce(second, 'call_1', 'files-team-read')
  // One prompt ending lets its own session's announcement out, and only its own.
  assert.deepEqual(copilotMcpNames(answer(1), undefined, first), [
    announcement('s1', 'call_1', 'files-team-read'),
    answer(1),
  ])
  // The other session's call is unnamed by the first session's end, and gets a plain name.
  const done = announcement('s2', 'call_2', 'done')
  done.params.update.name = 'copilot'
  assert.deepEqual(
    copilotMcpNames(announcement('s2', 'call_2', 'done'), () => {}, second),
    [done],
  )
  // It still waits for a request of its own, which names it by its session's map.
  const request = {
    method: 'session/request_permission',
    params: { sessionId: 's2', toolCall: { toolCallId: 'call_1', title: 'read' } },
  }
  assert.deepEqual(copilotMcpNames(request, undefined, second), [
    announcement('s2', 'call_1', 'mcp__files-team__read'),
    {
      method: 'session/request_permission',
      params: {
        sessionId: 's2',
        toolCall: {
          toolCallId: 'call_1',
          title: 'mcp__files-team__read',
          name: 'mcp__files-team__read',
        },
      },
    },
  ])
})

test('a Copilot shell command that reads like an MCP call gets the plain name of an unknown call', () => {
  const {
    session,
    servers: [tools],
  } = opened('s', 'nuphos-tools')
  // Copilot titles a command with its own text, in the update and in the request.
  const title = `${tools}-local_exec`

  copilotMcpNames(
    {
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call', toolCallId: 'call_2', title } },
    },
    undefined,
    session,
  )
  const [{ params }] = copilotMcpNames(
    {
      method: 'session/request_permission',
      params: { sessionId: 's', toolCall: { toolCallId: 'call_2', title }, options: [] },
    },
    undefined,
    session,
  )

  assert.deepEqual(params.toolCall, { toolCallId: 'call_2', title, name: 'copilot' })
})

test("a call of a server in Copilot's own configuration is not named as one of ours", () => {
  const {
    session,
    servers: [tools],
  } = opened('s', 'nuphos-tools', 'nuphos')
  const pass = (method, params) =>
    copilotMcpNames({ method, params }, undefined, session).map(
      ({ params: { update, toolCall } }) => {
        const { title, name } = update ?? toolCall
        return name ? [title, name] : [title]
      },
    )
  const run = (toolCallId, title, tool) => [
    ...pass('session/update', {
      update: { sessionUpdate: 'tool_call', toolCallId, title, status: 'pending' },
    }),
    ...pass('session/request_permission', { toolCall: { toolCallId, title: tool } }),
  ]

  // `channel_post` of a server configured as `nuphos-tools`.
  assert.deepEqual(run('own_1', 'nuphos-tools-channel_post', 'channel_post'), [
    ['mcp__nuphos__tools-channel_post'],
    ['channel_post', 'copilot'],
  ])
  // `tools__channel_post` of one configured as `mcp__nuphos`.
  assert.deepEqual(run('own_2', 'mcp__nuphos-tools__channel_post', 'tools__channel_post'), [
    ['mcp__nuphos-tools__channel_post', 'copilot'],
    ['tools__channel_post', 'copilot'],
  ])
  // Ours is, whichever other servers the session has.
  const name = 'mcp__nuphos-tools__channel_post'

  assert.deepEqual(run('own_3', `${tools}-channel_post`, 'channel_post'), [[name], [name, name]])
})
