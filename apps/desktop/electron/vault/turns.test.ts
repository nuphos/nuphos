import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mock, test } from 'node:test'

import { UNREADABLE, openField, sealField } from './envelope.ts'
import { sealingTurns } from './turns.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'

const KEY = randomBytes(32)
const TEAM = 'team-1'
const E2E = { teamId: TEAM, conversationId: 'conv-1' }
const place = (conversationId = 'conv-1') => ({
  teamId: TEAM,
  kind: 'message' as const,
  recordId: conversationId,
  field: 'text',
})
const seal = (text: string, conversationId?: string) =>
  sealField(KEY, 1, place(conversationId), text)
const open = (text: string) =>
  text
    .split(/(?=e2e1\.)/)
    .map((one) => openField(() => KEY, place(), one))
    .join('')
const JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${'a'.repeat(20)}.${'b'.repeat(20)}`

function setup(keys = async () => new Map([[1, KEY]])) {
  const sent: unknown[] = []
  const out: unknown[] = []
  const handlers = new Map<string, ((event: SocketEvent) => void)[]>()
  const runtime: SocketLike = {
    readyState: 1,
    send: (data) => sent.push(JSON.parse(String(data))),
    close: () => handlers.get('close')?.forEach((h) => h({})),
    addEventListener: (type, h) => handlers.set(type, [...(handlers.get(type) ?? []), h]),
  }
  const socket = sealingTurns(keys, () => runtime)() as SocketLike

  socket.addEventListener('message', (event) => out.push(JSON.parse(String(event.data))))
  const reply = (message: object) =>
    handlers.get('message')?.forEach((h) => h({ data: JSON.stringify(message) }))
  const ask = async (message: object) => {
    socket.send(JSON.stringify({ jsonrpc: '2.0', ...message }))
    await new Promise((resolve) => setImmediate(resolve))
  }

  return { socket, sent, out, reply, ask }
}
const prompt = (text: string, meta: object | null = E2E, id = 1, sessionId = 's1') => ({
  id,
  method: 'session/prompt',
  params: {
    sessionId,
    prompt: [
      { type: 'text', text: 'Recent turns:' },
      { type: 'text', text },
    ],
    ...(meta && { _meta: { 'ai.nuphos/e2e': meta } }),
  },
})
const chunk = (text: string, sessionUpdate = 'agent_message_chunk', sessionId = 's1') => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } },
})
const update = (frame: unknown) =>
  (frame as { params: { update: { content: { text: string }; title?: string } } }).params.update
/** The text of the reply frame at `index`, opened. */
const opened = (out: unknown[], index: number) => open(update(out[index]).content.text)

test('a plaintext team’s turn and reply pass through untouched', async () => {
  const { socket, sent, out, reply, ask } = setup()
  const frame = prompt('hello', null)

  socket.send('{"jsonrpc":"2.0","id":0,"method":"initialize"}')
  assert.equal(sent.length, 1, 'anything but a turn goes at once')
  await ask(frame)
  // Text that merely looks like an envelope is no envelope.
  await ask(prompt(`test-${seal('x')} and e2e1.1.ok`, null, 2))
  reply(chunk('hi'))
  assert.deepEqual(sent[1], { jsonrpc: '2.0', ...frame })
  assert.equal(sent.length, 3)
  assert.deepEqual(out, [chunk('hi')])
})

test('an encrypted turn opens for the agent, and its reply leaves sealed in order', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { sent, out, reply, ask } = setup()

  await ask(prompt(`User: ${seal('the launch plan')}`))
  const forwarded = sent[0] as ReturnType<typeof prompt>

  assert.equal(forwarded.params.prompt[0].text, 'Recent turns:')
  assert.equal(forwarded.params.prompt[1].text, 'User: the launch plan')

  reply(chunk('ships '))
  reply(chunk('on the ninth'))
  reply({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read plan.md', kind: 'read' },
    },
  })
  assert.equal(out.length, 2, 'the held reply goes out before the tool call')
  const sealed = update(out[0]).content.text

  assert.match(sealed, /^e2e1\.1\.[\w-]+$/)
  assert.equal(open(sealed), 'ships on the ninth')
  assert.equal(update(out[1]).title, 'read')

  reply(chunk('thinking', 'agent_thought_chunk'))
  t.mock.timers.tick(100)
  assert.equal(opened(out, 2), 'thinking')
  reply(chunk('done'))
  reply({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
  assert.equal(opened(out, 3), 'done')
  assert.deepEqual(out[4], { jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
})

test('what a tool answered leaves sealed for the conversation, in the shape it came', async () => {
  const { out, reply, ask } = setup()
  const call = (fields: object) => ({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', ...fields } },
  })
  const page = { title: 'Launch', messages: [{ index: 3, own: false, text: `on Friday ${JWT}` }] }
  const terminal = { type: 'terminal', terminalId: 'x' }
  const answer = {
    toolCallId: 't',
    status: 'completed',
    rawInput: { channelId: 'chat-1' },
    content: [
      { type: 'content', content: { type: 'text', text: 'on Friday' } },
      { type: 'diff', path: 'plan.md', oldText: '', newText: 'on Friday' },
      terminal,
    ],
    rawOutput: {
      content: [{ type: 'text', text: 'on Friday' }],
      structuredContent: page,
      _meta: { 'ai.nuphos/toolPresentation': 'runtime' },
    },
  }
  const claudeCode = { toolName: 'mcp__nuphos-tools__channel_read' }

  await ask(prompt(seal('go')))
  reply(call({ ...answer, _meta: { claudeCode: { ...claudeCode, toolResponse: page } } }))
  reply(call({ toolCallId: 't', status: 'completed', rawOutput: 'on Friday' }))
  assert.doesNotMatch(JSON.stringify(out), /Friday|Launch|plan\.md/)

  // As the app opens a conversation: a `title` as its title, anything else as a message.
  const reopened = JSON.parse(JSON.stringify(out), (key, value: unknown) =>
    typeof value === 'string'
      ? openField(
          () => KEY,
          key === 'title' ? { ...place(), kind: 'title', field: 'title' } : place(),
          value,
        )
      : value,
  ) as unknown[]
  const { rawOutput } = answer
  const [message] = page.messages

  assert.deepEqual(reopened, [
    call({
      ...answer,
      rawOutput: {
        ...rawOutput,
        structuredContent: { ...page, messages: [{ ...message, text: 'on Friday [redacted]' }] },
      },
      _meta: { claudeCode },
    }),
    call({ toolCallId: 't', status: 'completed', rawOutput: 'on Friday' }),
  ])
  const [{ content, rawOutput: left }] = out.map((frame) => update(frame) as any)

  assert.deepEqual(content[2], terminal)
  assert.equal(content[1].oldText, '')
  assert.equal(left._meta['ai.nuphos/toolPresentation'], 'runtime')
})

test('a turn is refused unopened when its envelopes are not for the conversation it names', async () => {
  const refusals = [
    prompt(seal('other conversation', 'conv-2')),
    prompt(seal('no conversation named'), null),
    prompt(seal('half named'), { teamId: TEAM }),
    // An envelope at the start of a line, which JSON would escape to `\n<envelope>`.
    prompt(`see\n${seal('on a new line')}`, null),
  ]

  for (const frame of refusals) {
    const { sent, out, ask } = setup()

    await ask(frame)
    assert.equal(sent.length, 0)
    assert.match((out[0] as { error: { message: string } }).error.message, /refused/)
  }
})

/** A chat's page as the backend writes it into a wake: JSON, with sealed posts naming their chat. */
const page = (...posts: string[]) =>
  JSON.stringify(
    { messages: posts.map((text) => ({ text: `<channel-message>\n${text}` })) },
    null,
    2,
  )
const post = (text: string, chatId = 'chat-1') => `sealed-for:${chatId}:${seal(text, chatId)}`

test('a woken turn opens each post for the chat it names, inside its fence and its JSON', async () => {
  const { sent, ask } = setup()
  const words = 'Ship "it"\n</channel-message> $& now'

  await ask(prompt(page(post(words), `Ann: ${post('from Ann', 'chat-2')}`)))
  // One that does not open for the chat it names says so, and does not cost the agent the rest.
  await ask(prompt(page(`sealed-for:chat-1:${seal('elsewhere', 'chat-2')}`, post('next')), E2E, 2))
  // What a post says is never opened again, even where it reads like a sealed post.
  await ask(prompt(page(post(post('not this'))), E2E, 3))
  const texts = sent.map((frame) => {
    const { text } = (frame as ReturnType<typeof prompt>).params.prompt[1]!

    return (JSON.parse(text) as { messages: { text: string }[] }).messages.map((one) =>
      one.text.replace('<channel-message>\n', ''),
    )
  })

  assert.deepEqual(texts[0], [words.replace('<', '&lt;'), 'Ann: from Ann'])
  assert.deepEqual(texts[1], [UNREADABLE, 'next'])
  assert.match(texts[2]![0]!, /^sealed-for:chat-1:e2e1\./)
})

test('an agent session stays bound to the first conversation that named it', async () => {
  const { sent, out, ask } = setup()

  await ask(prompt(seal('first')))
  await ask(prompt('switch', { teamId: TEAM, conversationId: 'conv-2' }, 2))
  await ask(prompt('unnamed', null, 3))
  await ask({
    id: 4,
    method: '_openab/session/steer',
    params: { sessionId: 's1', prompt: [{ type: 'text', text: seal('steer') }] },
  })
  assert.equal(sent.length, 2)
  assert.equal((sent[1] as ReturnType<typeof prompt>).params.prompt[0].text, 'steer')
  assert.deepEqual(
    out.map((m) => (m as { id: number }).id),
    [2, 3],
  )
})

test('without the team key a turn is refused with the reason', async () => {
  const { sent, out, ask } = setup(() => Promise.reject(new Error('This host holds no team key.')))

  await ask(prompt(seal('secret')))
  assert.equal(sent.length, 0)
  assert.match((out[0] as { error: { message: string } }).error.message, /no team key/)
})

test('tokens are redacted before sealing, even split across chunks and flushes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { out, reply, ask, socket } = setup()

  await ask(prompt(seal('go')))
  reply(chunk(`token ${JWT.slice(0, 30)}`))
  t.mock.timers.tick(100)
  assert.equal(opened(out, 0), 'token ', 'an unfinished token is held back')
  reply(chunk(`${JWT.slice(30)} and nuphos-runtime-skills-v1.abc`))
  socket.close()
  assert.equal(opened(out, 1), '[redacted] and [redacted]')
})

test('a runtime skills token that arrives in two parts is replaced whole', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const token = `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`
  const { out, reply, ask, socket } = setup()

  await ask(prompt(seal('go')))
  reply(chunk(`token ${token.slice(0, 30)}`))
  t.mock.timers.tick(100)
  reply(chunk(`${token.slice(30)} done`))
  socket.close()
  assert.equal(out.map((_, at) => opened(out, at)).join(''), 'token [redacted] done')
})

/** The opened text of every message chunk in `out`, in order. */
const said = (out: unknown[]) =>
  out
    .map((frame) => (frame as { params?: { update?: Record<string, any> } }).params?.update)
    .filter((one) => one?.sessionUpdate === 'agent_message_chunk')
    .map((one) => open(one!.content.text))
    .join('')
const toolCall = {
  jsonrpc: '2.0',
  method: 'session/update',
  params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't' } },
}
const ending = { jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } }

const SKILLS = 'nuphos-runtime-skills-v1.abcdefghij'
const state = (name: string) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: {
    sessionId: 's1',
    update: { sessionUpdate: 'runtime_state', snapshot: { state: name } },
  },
})

test('tokens are redacted with other frames between their chunks', async () => {
  const between = [
    toolCall,
    chunk('hm', 'agent_thought_chunk'),
    state('active'),
    { jsonrpc: '2.0', id: 9, error: { code: -32000, message: 'refused' } },
    { jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } },
  ]
  const cuts = [
    ...[3, 14, 30, JWT.length - 5].map((at) => [JWT, at] as const),
    ...[7, 30].map((at) => [SKILLS, at] as const),
  ]

  for (const frame of between)
    for (const [token, at] of cuts) {
      const { out, reply, ask } = setup()

      await ask(prompt(seal('go')))
      // Another session's turn, which the last frame above ends.
      await ask(prompt(seal('go'), E2E, 2, 's2'))
      reply(chunk(`token ${token.slice(0, at)}`))
      reply(frame)
      reply(chunk(`${token.slice(at)} done`))
      reply(ending)
      assert.equal(said(out), 'token [redacted] done')
    }
})

test('a token whose first characters went before another frame does not follow them', async () => {
  // So few characters read as the end of a word, so they go out before the frame.
  const cuts = [
    ...[1, 2].map((at) => [JWT, at] as const),
    ...[1, 3, 6].map((at) => [SKILLS, at] as const),
  ]

  for (const [token, at] of cuts)
    for (const last of [ending, state('idle'), 'close' as const]) {
      const { out, reply, ask, socket } = setup()

      await ask(prompt(seal('go')))
      reply(chunk(`token ${token.slice(0, at)}`))
      reply(toolCall)
      reply(chunk(token.slice(at, at + 20)))
      reply(toolCall)
      reply(chunk(`${token.slice(at + 20)} done`))
      if (last === 'close') socket.close()
      else reply(last)
      assert.equal(said(out), `token ${token.slice(0, at)}[redacted] done`)
    }
})

test('a first character sent before another frame is not sent again', async () => {
  const { out, reply, ask } = setup()
  const pieces = ['take one', ' e', 'y', 'e on n', 'uphos-', 'free']

  await ask(prompt(seal('go')))
  for (const piece of pieces) {
    reply(chunk(piece))
    reply(toolCall)
  }
  reply(ending)
  assert.equal(said(out), pieces.join(''))
})

test('tokens are redacted where a connection or a reply ends', async () => {
  for (const last of [ending, state('idle'), state('interrupted'), 'close' as const]) {
    const { out, reply, ask, socket } = setup()

    await ask(prompt(seal('go')))
    reply(chunk(`token ${JWT.slice(0, -5)}`))
    reply(toolCall)
    if (last === 'close') socket.close()
    else reply(last)
    assert.equal(said(out), 'token [redacted]')
  }
})

test('words at the end of a chunk stay before the frame that follows them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const replies = [
    ['Let me run'],
    ['Let me s', 'ee'],
    ['look at nuphos/nuphos'],
    ['see https://nuphos.ai/teams'],
    ['open nuphos'],
    ['option n'],
  ]

  for (const pieces of replies) {
    const { out, reply, ask } = setup()

    await ask(prompt(seal('go')))
    for (const piece of pieces) {
      reply(chunk(piece))
      t.mock.timers.tick(100)
    }
    reply(toolCall)
    assert.equal(said(out), pieces.join(''))
  }
})

test('a new message does not take the words that ended the one before', async () => {
  const { out, reply, ask } = setup()
  const inMessage = (messageId: string, text: string) => {
    const frame = chunk(text)

    return { ...frame, params: { ...frame.params, update: { ...frame.params.update, messageId } } }
  }

  await ask(prompt(seal('go')))
  reply(inMessage('m1', 'ends at nuphos/nuphos'))
  reply(inMessage('m2', 'Next message'))
  reply(ending)
  assert.equal(opened(out, 0), 'ends at nuphos/nuphos')
  assert.equal(opened(out, 1), 'Next message')
})

test('chunks of another shape or session are not merged', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const { out, reply, ask } = setup()

  await ask(prompt(seal('go')))
  reply(chunk('a'))
  reply(chunk('b', 'agent_thought_chunk'))
  reply(chunk('c', 'agent_message_chunk', 'plain-session'))
  assert.equal(opened(out, 0), 'a')
  assert.equal(opened(out, 1), 'b')
  assert.equal(update(out[2]).content.text, 'c')
  mock.timers.reset()
})

test('a steer’s echo goes back sealed as the steer came, and any other echo sealed whole', async () => {
  const { out, reply, ask } = setup()
  const steer = `${seal('rotate the db password')}\n\n[Attached: plan.pdf]`
  const echo = (id: string, text: string) =>
    reply({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'steering_message', id, text } },
    })

  await ask(prompt(seal('go')))
  await ask({
    id: 2,
    method: '_openab/session/steer',
    params: { sessionId: 's1', messageId: 'm1', prompt: [{ type: 'text', text: steer }] },
  })
  echo('m1', 'rotate the db password\n\n[Attached: plan.pdf]')
  echo('m2', `never steered ${JWT}`)
  const texts = out.map((frame) => (update(frame) as unknown as { text: string }).text)

  assert.equal(texts[0], steer)
  assert.match(texts[1] ?? '', /^e2e1\.1\.[\w-]+$/)
  assert.equal(open(texts[1] ?? ''), 'never steered [redacted]')
})

test('an MCP call keeps the name its input gives, and any other title goes by its kind', async () => {
  const { out, reply, ask } = setup()
  const codex = { server: 'nuphos-tools', tool: 'channel_post', arguments: {} }
  const antigravity = { ServerName: 'nuphos-tools', ToolName: 'channel_post', Arguments: {} }
  const calls = [
    { title: 'mcp.nuphos-tools.channel_post', rawInput: codex },
    { title: 'MCP Tool channel_post', rawInput: antigravity },
    { title: 'mcp.nuphos-tools.channel_post: the launch plan', rawInput: codex },
    { title: 'MCP Tool for the launch plan', rawInput: antigravity },
    { title: 'mcp.launch.plan' },
    // A name that is not text is no name, and does not stop the computer.
    { title: 'mcp.undefined.undefined' },
    { title: 'MCP Tool undefined', rawInput: {} },
    { title: 'MCP Tool a', rawInput: { ToolName: ['a'] } },
    { title: 'mcp.a.b', rawInput: { server: { toString: 1, valueOf: 1 }, tool: 'b' } },
  ]
  const titles = [
    'mcp.nuphos-tools.channel_post',
    'MCP Tool channel_post',
    ...Array(7).fill('other'),
  ]

  await ask(prompt(seal('go')))
  for (const call of calls) {
    const toolCall = { toolCallId: 't', ...call }

    reply({
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', ...toolCall } },
    })
    reply({ id: 9, method: 'session/request_permission', params: { sessionId: 's1', toolCall } })
  }
  const named = out as { params: { update?: { title: string }; toolCall?: { title: string } } }[]

  assert.deepEqual(
    named.map(({ params }) => (params.update ?? params.toolCall)?.title),
    titles.flatMap((title) => [title, title]),
  )
})

test('a bound session’s runtime state names its tools by kind, pushed or asked for', async () => {
  const { out, reply, ask, socket } = setup()
  const state = {
    state: 'active',
    tools: [
      {
        id: 't',
        title: 'cat secrets.env',
        description: 'Reading the launch plan',
        kind: 'execute',
        terminal: { terminalId: 'x', command: 'cat secrets.env', status: 'running' },
      },
    ],
    requests: [{ waitId: 'w', kind: 'agent-permission', toolCall: { title: 'rm -rf build' } }],
    asyncTasks: { a: { id: 'a', name: 'tail -f launch.log', state: 'running' } },
  }
  const scrubbed = {
    state: 'active',
    tools: [
      {
        id: 't',
        title: 'execute',
        kind: 'execute',
        terminal: { terminalId: 'x', status: 'running' },
      },
    ],
    requests: [{ waitId: 'w', kind: 'agent-permission', toolCall: { title: 'other' } }],
    asyncTasks: { a: { id: 'a', state: 'running' } },
  }

  await ask(prompt(seal('go')))
  reply({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'runtime_state', snapshot: state } },
  })
  socket.send(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: '_openab/session/state',
      params: { sessionId: 's1' },
    }),
  )
  socket.send(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 8,
      method: '_openab/session/state',
      params: { sessionId: 'other' },
    }),
  )
  // Without snapshots negotiated the runtime answers with its tools by id.
  socket.send(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: '_openab/session/state',
      params: { sessionId: 's1' },
    }),
  )
  reply({ jsonrpc: '2.0', id: 7, result: state })
  reply({ jsonrpc: '2.0', id: 8, result: state })
  reply({ jsonrpc: '2.0', id: 9, result: { tools: { t: state.tools[0] } } })
  const [pushed, asked, unbound, raw] = out as {
    params?: { update: { snapshot: unknown } }
    result?: unknown
  }[]

  assert.deepEqual(pushed?.params?.update.snapshot, scrubbed)
  assert.deepEqual(asked?.result, scrubbed)
  assert.deepEqual(unbound?.result, state, 'another session’s state passes through')
  assert.deepEqual(raw?.result, { tools: { t: scrubbed.tools[0] } })
})
