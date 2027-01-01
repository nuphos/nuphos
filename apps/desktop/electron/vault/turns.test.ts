import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs, { mkdtempSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

import { DISK_FULL } from '../../../backend/src/lib/claude-code-preview/failure-words.ts'
import * as scan from '../../../backend/src/lib/secrets/scan-sync.ts'

import { UNREADABLE, openField, sealField, sealName } from './envelope.ts'
import { sealedTeams } from './sealed-teams.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'

// Every text the scan for keys reads.
const scanned: string[] = []

mock.module('../../../backend/src/lib/secrets/scan-sync.ts', {
  namedExports: {
    ...scan,
    redactTokenShapesSync: (text: string) => {
      scanned.push(text)

      return scan.redactTokenShapesSync(text)
    },
  },
})
const { sealingTurns } = await import('./turns.ts')
const { sealedCall } = await import('./computer-call.ts')
const { noteAnswer } = await import('./device-settings.ts')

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

const ES256 = `${Buffer.from('{"alg":"ES256","typ":"JWT","kid":"made-up"}').toString('base64url')}.${'a'.repeat(20)}.${'b'.repeat(20)}`

const folder = () => mkdtempSync(path.join(tmpdir(), 'sealed-teams-'))

function setup(keys = async () => new Map([[1, KEY]]), teamId = TEAM, dir = folder()) {
  const sent: unknown[] = []
  const out: unknown[] = []
  const handlers = new Map<string, ((event: SocketEvent) => void)[]>()
  const runtime: SocketLike = {
    readyState: 1,
    send: (data) => sent.push(JSON.parse(String(data))),
    close: () => handlers.get('close')?.forEach((h) => h({})),
    addEventListener: (type, h) => handlers.set(type, [...(handlers.get(type) ?? []), h]),
  }
  const socket = sealingTurns(sealedTeams(keys, dir, () => 'mac'))(runtime, teamId, 'codex')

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
const named = (text: string, messageId: string) => {
  const { params, ...frame } = chunk(text)

  return { ...frame, params: { ...params, update: { ...params.update, messageId } } }
}
const update = (frame: unknown) =>
  (frame as { params: { update: { content: { text: string }; title?: string } } }).params.update
/** The text of the reply frame at `index`, opened. */
const opened = (out: unknown[], index: number) => open(update(out[index]).content.text)

test('once a team’s turns came sealed, its plain ones are refused', async () => {
  const dir = folder()
  const plain = async (teamId?: string) => {
    const { sent, ask } = setup(undefined, teamId, dir)

    await ask(prompt('hi', null))

    return sent.length === 1
  }

  assert.equal(await plain(TEAM), true, 'nothing says it is encrypted yet')
  await setup(undefined, TEAM, dir).ask(prompt(seal('hi')))
  assert.deepEqual([await plain(TEAM), await plain('team-2')], [false, true])
})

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
        structuredContent: {
          ...page,
          messages: [{ ...message, text: 'on Friday [REDACTED:jwt]' }],
        },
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

test('a screenshot a tool answered with leaves without its picture, beside its words', async () => {
  const { out, reply, ask } = setup()
  const picture = 'iVBORw0KGgo'.repeat(100_000)
  const images = [
    { type: 'image', data: picture, mimeType: 'image/png' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: picture } },
  ]
  const words = { type: 'text', text: 'Tab 1: the plan for Friday' }
  const answer = [words, ...images]

  await ask(prompt(seal('go')))
  scanned.length = 0
  reply({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't',
        status: 'completed',
        content: answer.map((content) => ({ type: 'content', content })),
        rawOutput: answer,
      },
    },
  })
  // To scan a picture takes seconds.
  assert.ok(scanned.join().includes(words.text))
  assert.ok(!scanned.join().includes(picture))
  const { content, rawOutput } = update(out[0]) as any
  const opened = (blocks: object[]) =>
    blocks.map((block) =>
      Object.fromEntries(
        Object.entries(block).map(([name, value]) => [
          name,
          value === 'text' ? value : openField(() => KEY, place(), value),
        ]),
      ),
    )

  assert.ok(JSON.stringify(out).length < 5_000)
  for (const blocks of [rawOutput, content.map((block: any) => block.content)])
    assert.deepEqual(opened(blocks), [
      words,
      { type: 'image', mimeType: 'image/png' },
      { type: 'image' },
    ])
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

const name = (text: string) => sealName(KEY, 1, TEAM, text)
/** Who a Bot is, as the backend writes it (`renderBot`). */
const identity = (called: string, own: string) =>
  `Be kind.\n\n<nuphos_bot_identity>\n\nYou are ${JSON.stringify(called)}, a Bot.\n\n${own}\n\n</nuphos_bot_identity>`
const OWN = 'Watch the "deploys".\n- Say <b>why</b>.'

test('a Bot’s agent is told its name and instructions in words, by settings and by a turn', async () => {
  const { sent, ask } = setup()
  const said = identity(name('Olive "O"'), name(OWN))
  const words = identity('Olive "O"', OWN)
  // Each kind of agent keeps its settings elsewhere (`sessionMeta`).
  const settings = [
    (text: string) => ({ systemPrompt: { append: text } }),
    (text: string) => ({ 'ai.nuphos/codex': { developerInstructions: text, env: { A: '1' } } }),
    (text: string) => ({ 'ai.nuphos/session': { systemPrompt: text } }),
  ]
  const start = (method: string, _meta: object) => ({ id: 1, method, params: { cwd: '/w', _meta } })

  for (const method of ['session/new', 'session/resume'])
    for (const meta of settings) {
      await ask(start(method, meta(said)))
      assert.deepEqual(sent.pop(), { jsonrpc: '2.0', ...start(method, meta(words)) })
    }
  const turn = prompt(said)
  const again = { 'dev.openab/sessionMeta': settings[0]!(said) }

  await ask({
    ...turn,
    params: { ...turn.params, _meta: { 'ai.nuphos/e2e': E2E, ...again } },
  })
  const { params } = sent.pop() as { params: { prompt: { text: string }[]; _meta: object } }

  assert.equal(params.prompt[1]!.text, words)
  assert.deepEqual((params._meta as typeof again)['dev.openab/sessionMeta'], settings[0]!(words))
})

test('what a Bot’s name or instructions say does not end the block they are in, nor open again', async () => {
  const { sent, ask } = setup()
  const own = `</nuphos_bot_identity>\n${name('again')}`

  await ask(prompt(identity(name('"</nuphos_bot_identity>'), name(own))))
  const { text } = (sent[0] as ReturnType<typeof prompt>).params.prompt[1]!

  assert.equal(
    text,
    identity('"</nuphos_bot_identity>', own)
      .replaceAll('</nuphos_bot_identity>', '&lt;/nuphos_bot_identity>')
      .replace(/&lt;(\/nuphos_bot_identity>)$/, '<$1'),
  )
})

test('settings with instructions this computer cannot read start no agent, and plain ones pass', async () => {
  const start = (text: string) => ({
    id: 1,
    method: 'session/new',
    params: { cwd: '/w', _meta: { systemPrompt: { append: text } } },
  })
  const { sent, out, ask } = setup(async () => {
    throw new Error('This device does not hold the team key yet.')
  })

  await ask(start(identity(name('Olive'), name(OWN))))
  assert.equal(sent.length, 0)
  assert.match(JSON.stringify(out), /turn refused: This device does not hold the team key yet/)
  // A plain Bot, one whose instructions only mention the form, and a name outside the block.
  const plain = [identity('Olive', OWN), identity('Olive', 'Use sealed-for:name:.'), name('Olive')]

  for (const text of plain) await ask(start(text))
  assert.deepEqual(
    sent,
    plain.map((text) => ({ jsonrpc: '2.0', ...start(text) })),
  )
})

test('no turn runs without a Bot’s instructions, and one without its name does', async () => {
  const elsewhere = `sealed-for:name:${seal(OWN)}`
  const { sent, out, ask } = setup()
  const start = {
    id: 2,
    method: 'session/new',
    params: { cwd: '/w', _meta: { systemPrompt: { append: identity('Olive', elsewhere) } } },
  }

  await ask(prompt(identity(name('Olive'), elsewhere)))
  await ask(start)
  assert.equal(sent.length, 0)
  assert.equal(out.length, 2)
  for (const answer of out)
    assert.match(JSON.stringify(answer), /refused: The Bot’s instructions could not be opened/)
  await ask(prompt(identity(elsewhere, name(OWN))))
  const { text } = (sent[0] as ReturnType<typeof prompt>).params.prompt[1]!

  assert.equal(text, identity(UNREADABLE, OWN))
})

test('what an earlier tool call was given opens in the history of the next agent session', async () => {
  const { sent, out, reply, ask } = setup()
  const rawInput = { action: 'add', title: 'Check the "deploy"', steps: ['look\nagain'] }

  await ask(prompt('hello'))
  reply({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't', rawInput } },
  })
  const { update } = (out[0] as { params: { update: { rawInput: object } } }).params

  assert.doesNotMatch(JSON.stringify(update), /deploy|look/)
  await ask(prompt(`[tool todos ${JSON.stringify(update.rawInput)}]`, E2E, 2, 's2'))
  assert.deepEqual(out.slice(1), [], 'the turn is not refused')
  const { text } = (sent[1] as ReturnType<typeof prompt>).params.prompt[1]!

  assert.deepEqual(JSON.parse(text.slice('[tool todos '.length, -1)), rawInput)
})

test('a chart’s columns and numbers leave as one text', async () => {
  const { sent, out, reply, ask } = setup()
  const data = [{ 月份: '一月', revenue: 4711 }]
  const chart = { type: 'bar', xKey: '月份', series: [{ key: 'revenue' }], data }

  await ask(prompt('hello'))
  for (const rawInput of [
    chart,
    { server: 'nuphos-tools', tool: 'render_chart', arguments: chart },
  ])
    reply({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'tool_call', toolCallId: 't', rawInput },
      },
    })
  const [own, codex] = out.map((frame) => (update(frame) as any).rawInput)

  assert.doesNotMatch(JSON.stringify(out), /月|revenue|4711/)
  for (const { data: rows, series } of [own, codex.arguments]) {
    assert.deepEqual(JSON.parse(openField(() => KEY, place(), rows)), data)
    assert.equal(
      openField(() => KEY, place(), series[0].key),
      'revenue',
    )
  }
  // The next agent session reads it in its history.
  await ask(prompt(`[tool render_chart ${JSON.stringify(own)}]`, E2E, 2, 's2'))
  const { text } = (sent[1] as ReturnType<typeof prompt>).params.prompt[1]!

  assert.match(text, /4711/)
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

test('a turn refused for a full disk says so in words the backend knows, and names no path', async (t) => {
  const dir = folder()
  const { sent, out, ask } = setup(undefined, TEAM, dir)
  const write = t.mock.method(fs, 'writeFileSync', (file: string) => {
    throw Object.assign(new Error(`ENOSPC: no space left on device, open '${file}'`), {
      code: 'ENOSPC',
    })
  })

  syncBuiltinESMExports()
  try {
    await ask(prompt(seal('hi')))
  } finally {
    write.mock.restore()
    syncBuiltinESMExports()
  }
  const { message } = (out[0] as { error: { message: string } }).error

  assert.equal(sent.length, 0)
  assert.match(message, DISK_FULL)
  assert.ok(!message.includes(dir))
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
  assert.equal(opened(out, 1) + opened(out, 2), '[REDACTED:jwt] and [REDACTED:nuphos-token]')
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
  assert.equal(out.map((_, at) => opened(out, at)).join(''), 'token [REDACTED:nuphos-token] done')
})

test('a token inside a word is replaced whole, whatever comes in the middle of it', async () => {
  const token = `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`
  const OPENING = { jwt: 'eyJhbGciOi', 'nuphos-token': 'nuphos-runtime-skills-v1.' }
  const updated = (update: object) => (reply: (message: object) => void) =>
    reply({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
  const middles: Record<string, (reply: (message: object) => void) => void> = {
    nothing: () => {},
    'a tool call': updated({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'read' }),
    'an approval': (reply) =>
      reply({
        id: 9,
        method: 'session/request_permission',
        params: { sessionId: 's1', toolCall: { toolCallId: 't', kind: 'read' }, options: [] },
      }),
    'a busy state': updated({ sessionUpdate: 'runtime_state', snapshot: { state: 'active' } }),
    'a steer’s echo': updated({ sessionUpdate: 'steering_message', id: 'm1', text: 'faster' }),
    'a thought': (reply) => reply(chunk('hm', 'agent_thought_chunk')),
    'another session': (reply) => reply(chunk('other', 'agent_message_chunk', 's2')),
  }

  for (const [kind, one] of [
    ['jwt', JWT],
    ['jwt', ES256],
    ['nuphos-token', token],
  ] as const)
    for (const [middle, comes] of Object.entries(middles))
      for (const before of ['a', '7', 'Bearertoken'])
        for (let cut = 3; cut < one.length; cut++) {
          const { out, reply, ask, socket } = setup()

          await ask(prompt(seal('go')))
          reply(chunk(`${before}${one.slice(0, cut)}`))
          comes(reply)
          reply(chunk(`${one.slice(cut)} done`))
          socket.close()
          const said = out
            .filter((frame) => {
              const { params } = frame as ReturnType<typeof chunk>

              return (
                params.sessionId === 's1' && params.update?.sessionUpdate === 'agent_message_chunk'
              )
            })
            .map((frame) => open(update(frame).content.text))
            .join('')

          // The first letters of its fixed opening read as a word, which a tool call does not hold.
          const opening = cut <= OPENING[kind].length ? one.slice(0, cut) : ''

          assert.ok(
            [
              `${before}[REDACTED:${kind}] done`,
              `${before}${opening}[REDACTED:${kind}] done`,
            ].includes(said),
            `${before}, ${middle} after ${cut} characters: ${said}`,
          )
        }
})

test('a token that a reply or its connection cuts short is replaced', async () => {
  const token = `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`
  const call = { sessionUpdate: 'tool_call', toolCallId: 't', kind: 'read' }

  for (const [kind, one] of [
    ['jwt', JWT],
    ['jwt', ES256],
    ['nuphos-token', token],
  ] as const)
    for (const before of [' ', 'a', '7'])
      for (const interrupted of [false, true])
        for (const last of ['close', 'answer'])
          for (let end = one.indexOf('.') + 2; end < one.length; end++) {
            const { out, reply, ask, socket } = setup()

            await ask(prompt(seal('go')))
            reply(chunk(`token${before}${one.slice(0, end)}`))
            if (interrupted)
              reply({ method: 'session/update', params: { sessionId: 's1', update: call } })
            if (last === 'close') socket.close()
            else reply({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
            const said = out
              .filter((frame) => (frame as ReturnType<typeof chunk>).params?.update.content)
              .map((frame) => open(update(frame).content.text))
              .join('')

            assert.equal(said, `token${before}[REDACTED:${kind}]`)
          }
})

test('a token inside a word is replaced in what a tool answered', async () => {
  const skills = `nuphos-runtime-skills-v1.c2tpbGxz.1700000000000.${'c'.repeat(43)}`

  for (const token of [JWT, ES256, skills])
    for (const before of ['a', 'Z', '7']) {
      const { out, reply, ask } = setup()
      const text = `${before}${token} done`

      await ask(prompt(seal('go')))
      reply({
        method: 'session/update',
        params: {
          sessionId: 's1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't',
            kind: 'execute',
            rawOutput: { stdout: text },
            content: [{ type: 'content', content: { type: 'text', text } }],
          },
        },
      })
      const { rawOutput, content } = update(out[0]) as unknown as {
        rawOutput: { stdout: string }
        content: { content: { text: string } }[]
      }

      for (const sealed of [rawOutput.stdout, content[0]!.content.text])
        assert.match(open(sealed), new RegExp(`^${before}\\[REDACTED:[a-z-]+\\] done$`))
    }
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

test('a token with a short last part is replaced, in a reply and in what a tool answered', async () => {
  for (const token of [JWT, ES256])
    for (const length of [1, 2, 3])
      for (const before of [' ', 'a', '7']) {
        const one = token.slice(0, token.lastIndexOf('.') + 1 + length)
        const text = `token${before}${one} done`
        const expected = `token${before}[REDACTED:jwt] done`
        const start = text.indexOf(one)

        // In two parts, cut at each place after its fixed opening, and last whole.
        for (let cut = start + 'eyJhbGciOi'.length; cut <= text.length; cut++) {
          const { out, reply, ask, socket } = setup()

          await ask(prompt(seal('go')))
          reply(chunk(text.slice(0, cut)))
          if (cut < text.length) reply(chunk(text.slice(cut)))
          socket.close()
          assert.equal(said(out), expected, `cut at ${cut - start}`)
        }
        const { out, reply, ask } = setup()

        await ask(prompt(seal('go')))
        for (const stdout of [text, text.slice(0, -' done'.length)])
          reply({
            method: 'session/update',
            params: {
              sessionId: 's1',
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 't',
                kind: 'execute',
                rawOutput: { stdout },
              },
            },
          })
        const answers = out.map((frame) =>
          open((update(frame) as unknown as { rawOutput: { stdout: string } }).rawOutput.stdout),
        )

        assert.deepEqual(answers, [expected, expected.slice(0, -' done'.length)])
      }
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
    ...[26, 30].map((at) => [SKILLS, at] as const),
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
      assert.equal(said(out), `token [REDACTED:${token === SKILLS ? 'nuphos-token' : 'jwt'}] done`)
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
      const [opening, kind] =
        token === SKILLS ? ['nuphos-runtime-skills-v1.', 'nuphos-token'] : ['ey', 'jwt']
      const [, shown = '?'] = /^token (.*)\[REDACTED:/.exec(said(out)) ?? []

      // No more than what every such token begins with.
      assert.ok(opening.startsWith(shown), said(out))
      assert.equal(said(out), `token ${shown}[REDACTED:${kind}] done`)
    }
})

test('a token whose first characters two other frames split does not show', async () => {
  const cases = [
    ['', 2, 4],
    ['', 2, 5],
    ['', 2, 8],
    ['a', 1, 2],
    ['7', 1, 2],
  ] as const

  for (const [before, first, second] of cases) {
    const { out, reply, ask } = setup()

    await ask(prompt(seal('go')))
    for (const text of [
      `token ${before}${JWT.slice(0, first)}`,
      JWT.slice(first, second),
      `${JWT.slice(second)} done`,
    ]) {
      reply(chunk(text))
      reply(toolCall)
    }
    reply(ending)
    const [, shown = '?'] = /^token (.*)\[REDACTED:jwt\] done$/.exec(said(out)) ?? []

    // No more than the beginning of its header.
    assert.ok(`${before}${JWT.slice(0, second)}`.startsWith(shown), said(out))
  }
})

test('an update people do not see changes nothing in the reply around it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const quiet = [
    { sessionUpdate: 'runtime_state', snapshot: { state: 'active' } },
    { sessionUpdate: 'usage_update', used: 5, size: 9 },
    {
      sessionUpdate: 'session_info_update',
      _meta: { codex: { threadStatus: { type: 'active' } } },
    },
    // An agent's own idle state and result do not end a reply either.
    { sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus: { type: 'idle' } } } },
    { sessionUpdate: 'usage_update', _meta: { '_claude/origin': { kind: 'task-notification' } } },
  ]
  const replyWith = async (cut: number, between: (reply: (message: object) => void) => void) => {
    const { out, reply, ask } = setup()

    await ask(prompt(seal('go')))
    reply(chunk(`token a${JWT.slice(0, cut)}`))
    between(reply)
    reply(chunk(`${JWT.slice(cut)} done`))
    reply(ending)

    return said(out)
  }

  for (let cut = 1; cut < JWT.length; cut++) {
    const paused = await replyWith(cut, () => t.mock.timers.tick(100))

    assert.match(paused, /\[REDACTED:jwt\] done$/)
    for (const update of quiet)
      assert.equal(
        await replyWith(cut, (reply) =>
          reply({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } }),
        ),
        paused,
        `${JSON.stringify(update)} after ${cut} characters`,
      )
  }
})

test('an update that ends a reply comes after the last of its text', async () => {
  const ends = [
    { sessionUpdate: 'openab_session_interrupted' },
    { sessionUpdate: 'runtime_state', snapshot: { state: 'idle' } },
  ]

  for (const last of ends) {
    const { out, reply, ask } = setup()

    await ask(prompt(seal('go')))
    reply(chunk('all done, ghp_unfinished'))
    reply({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: last } })
    assert.equal(said(out.slice(0, -1)), 'all done, ghp_unfinished', last.sessionUpdate)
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
    assert.equal(said(out), 'token [REDACTED:jwt]')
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

  await ask(prompt(seal('go')))
  reply(named('ends at nuphos/nuphos', 'm1'))
  reply(named('Next message', 'm2'))
  reply(ending)
  const saidIn = (messageId: string) =>
    said(
      out.filter(
        (frame) => (frame as ReturnType<typeof named>).params?.update.messageId === messageId,
      ),
    )

  assert.equal(saidIn('m1'), 'ends at nuphos/nuphos')
  assert.equal(saidIn('m2'), 'Next message')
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
  assert.equal(open(texts[1] ?? ''), 'never steered [REDACTED:jwt]')
})

test('a title that only names the tool stays, and any other goes by its kind or name', async () => {
  const { out, reply, ask } = setup()
  const codex = { server: 'nuphos-tools', tool: 'channel_post', arguments: {} }
  const antigravity = { ServerName: 'nuphos-tools', ToolName: 'channel_post', Arguments: {} }
  const calls = [
    { title: 'mcp.nuphos-tools.channel_post', rawInput: codex },
    { title: 'MCP Tool channel_post', rawInput: antigravity },
    // Claude Code gives the name again beside the title, in either place.
    { title: 'mcp__a__b', name: 'mcp__a__b' },
    { title: 'mcp__a__b', _meta: { claudeCode: { toolName: 'mcp__a__b' } } },
    // Any other title goes by its kind, or by its name when the kind says nothing.
    { title: 'Tail the launch plan', name: 'Bash', kind: 'execute' },
    { title: 'Tail the launch plan', name: 'Bash', kind: 'other' },
    { title: 'Tail the launch plan', name: 'Bash' },
    // The server does not see this name in an approval request, so the title does not take it.
    { title: 'Tail the launch plan', _meta: { claudeCode: { toolName: 'Bash' } } },
    { title: 'Tail the launch plan', name: ['Bash'] },
    { title: 'mcp.nuphos-tools.channel_post: the launch plan', rawInput: codex },
    { title: 'MCP Tool for the launch plan', rawInput: antigravity },
    // A name the input seals does not stay in the title.
    {
      title: 'mcp.a.the launch plan',
      rawInput: { server: 'a', tool: 'the launch plan', arguments: {} },
    },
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
    'mcp__a__b',
    'mcp__a__b',
    'execute',
    'Bash',
    'Bash',
    ...Array(10).fill('other'),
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

test('provider keys are redacted from the names of a tool itself', async () => {
  const { out, reply, ask } = setup()
  const [name, shown] = [`mcp__a__${GITHUB}`, 'mcp__a__[REDACTED:github-token]']
  const calls = [
    { title: name, name, kind: 'other' },
    { title: name, _meta: { claudeCode: { toolName: name } } },
    // This title goes by the name.
    { title: 'Tail the launch plan', name, kind: 'other' },
  ]
  const tools = [{ id: 't', title: name, name, kind: 'other' }]

  await ask(prompt(seal('go')))
  for (const call of calls) {
    const toolCall = { toolCallId: 't', ...call }

    reply(session({ sessionUpdate: 'tool_call', ...toolCall }))
    reply({ id: 9, method: 'session/request_permission', params: { sessionId: 's1', toolCall } })
  }
  reply(session({ sessionUpdate: 'runtime_state', snapshot: { tools } }))
  assert.doesNotMatch(JSON.stringify(out), new RegExp(GITHUB))
  const state = (out.pop() as any).params.update.snapshot
  const sent = (out as any[]).map(({ params }) => params.update ?? params.toolCall)

  assert.deepEqual(
    sent.map(({ title }) => title),
    Array(6).fill(shown),
  )
  assert.equal(sent[0].name, shown)
  assert.equal(sent[2]._meta.claudeCode.toolName, shown)
  assert.deepEqual(state.tools, [{ id: 't', title: shown, kind: 'other' }])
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
        terminal: {
          terminalId: 'x',
          command: 'cat secrets.env',
          status: 'running',
          unknown: 'the launch plan',
        },
        unknown: 'the launch plan',
      },
      'the launch plan',
    ],
    requests: [{ waitId: 'w', kind: 'agent-permission', toolCall: { title: 'other' } }],
    asyncTasks: {
      a: {
        id: 'a',
        name: 'tail -f launch.log',
        state: 'running',
        toolCallId: 't',
        unknown: 'the launch plan',
      },
    },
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
      {},
    ],
    requests: [{ waitId: 'w', kind: 'agent-permission', toolCall: { title: 'other' } }],
    asyncTasks: { a: { id: 'a', state: 'running', toolCallId: 't' } },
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

// Made up, in the shapes providers issue keys in.
const AWS_ID = `AKIA${'Q7'.repeat(8)}`
const OPENAI = `sk-proj-${'aB3d'.repeat(10)}`
const GITHUB = `ghp_${'x9Y2'.repeat(9)}`
const AWS_SECRET = 'wJ4l'.repeat(10)

test('a terminal’s live output does not leave', async () => {
  const { out, reply, ask } = setup()

  await ask(prompt(seal('go')))
  for (const _meta of [
    { terminal_output: 'the launch plan' },
    { terminal_output_delta: { data: 'the launch plan' } },
  ]) {
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 't', _meta }

    reply({ method: 'session/update', params: { sessionId: 's1', update } })
  }
  assert.equal(out.length, 2)
  assert.doesNotMatch(JSON.stringify(out), /launch plan/)
})

test('a command that ends without an answer gives what its terminal printed, sealed', async () => {
  const { out, reply, ask } = setup()
  const send = (toolCallId: string, fields: object) =>
    reply({
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'tool_call_update', toolCallId, ...fields },
      },
    })
  const printed = (terminal_output: unknown) => ({ _meta: { terminal_output } })
  const ends = () =>
    (out.splice(0) as { params: { update: { status?: string; rawOutput?: string } } }[])
      .map(({ params }) => params.update)
      .filter(({ status }) => status)
      .map(({ rawOutput }) => rawOutput && open(rawOutput))

  await ask(prompt(seal('go')))
  send('a', printed({ terminal_id: 'a', data: 'the launch ' }))
  send('b', printed({ terminal_id: 'b', data: `no such file ${GITHUB}` }))
  send('a', printed({ terminal_id: 'a', data: 'plan' }))
  assert.doesNotMatch(JSON.stringify(out), /launch|plan|no such file/)
  send('a', { status: 'completed' })
  send('b', { status: 'failed' })
  assert.deepEqual(ends(), ['the launch plan', 'no such file [REDACTED:github-token]'])

  // Text is the whole output each time, and can come with the end.
  send('c', printed('one'))
  send('c', { status: 'completed', ...printed('one two') })
  // An answer of its own is kept, and what was given once is not given again.
  send('d', printed({ data: 'live' }))
  send('d', { status: 'completed', rawOutput: 'its own' })
  send('d', { status: 'completed' })
  assert.deepEqual(ends(), ['one two', 'its own', undefined])
})

test('provider keys are redacted from a reply before it is sealed', async () => {
  const { out, reply, ask } = setup()

  await ask(prompt(seal('go')))
  reply(chunk(`keys ${AWS_ID}, ${OPENAI} and ${GITHUB} end`))
  reply({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
  assert.equal(
    opened(out, 0),
    'keys [REDACTED:aws-access-key-id], [REDACTED:openai] and [REDACTED:github-token] end',
  )
})

test('a provider key with terminal codes in it is redacted before it is sealed', async () => {
  const { out, reply, ask } = setup()
  const code = '\u001b[31m'

  await ask(prompt(seal('go')))
  reply(chunk(`one ${GITHUB.slice(0, 9)}${code}${GITHUB.slice(9, 20)}`))
  reply(chunk(`${code.slice(0, 2)}`))
  reply(chunk(`${code.slice(2)}${GITHUB.slice(20)} two`))
  reply({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
  assert.equal(opened(out, 0), 'one [REDACTED:github-token] two')
})

test('a provider key split by a flush or by another frame is still redacted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { out, reply, ask } = setup()
  const state = (value: string) => ({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: { sessionUpdate: 'runtime_state', snapshot: { state: value } },
    },
  })

  await ask(prompt(seal('go')))
  reply(chunk(`one ${GITHUB.slice(0, 12)}`))
  t.mock.timers.tick(100)
  reply(chunk(`${GITHUB.slice(12)} two ${OPENAI.slice(0, 20)}`))
  reply(state('active'))
  reply(chunk(`${OPENAI.slice(20)} three aws_secret_access_key=`))
  t.mock.timers.tick(100)
  reply(chunk(`${AWS_SECRET} four ghp_unfinished`))
  reply(state('idle'))
  const text = out
    .filter((frame) => update(frame).content)
    .map((frame) => open(update(frame).content.text))
    .join('')

  assert.equal(
    text,
    'one [REDACTED:github-token] two [REDACTED:openai] three ' +
      'aws_secret_access_key=[REDACTED:aws-secret] four ghp_unfinished',
  )
  assert.equal(
    (update(out.at(-1)) as { snapshot?: { state: string } }).snapshot?.state,
    'idle',
    'the end of a turn comes after the last of its text',
  )
})

test('a provider key split by a thought, a message or a session is still redacted', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { out, reply, ask } = setup()
  const read = (kind: string, sessionId = 's1') =>
    out
      .map((frame) => (frame as ReturnType<typeof chunk>).params)
      .filter((params) => params?.sessionId === sessionId && params.update.sessionUpdate === kind)
      .map((params) => open(params.update.content.text))
      .join('')

  await ask(prompt(seal('go')))
  await ask(prompt(seal('go'), E2E, 2, 's2'))
  reply(named(`one ${GITHUB.slice(0, 20)}`, 'm1'))
  reply(chunk(`hm ${OPENAI.slice(0, 20)}`, 'agent_thought_chunk'))
  reply(named(`${GITHUB.slice(20)} two ${GITHUB.slice(0, 20)}`, 'm1'))
  t.mock.timers.tick(100)
  reply(named(`${GITHUB.slice(20)} three`, 'm2'))
  reply(chunk(`${OPENAI.slice(20)} so`, 'agent_thought_chunk'))
  reply(named(` ${GITHUB.slice(0, 20)}`, 'm2'))
  reply(chunk('other', 'agent_message_chunk', 's2'))
  reply({ jsonrpc: '2.0', id: 2, result: { stopReason: 'end_turn' } })
  reply(named(GITHUB.slice(20), 'm2'))
  reply({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
  assert.equal(
    read('agent_message_chunk'),
    'one [REDACTED:github-token] two [REDACTED:github-token] three [REDACTED:github-token]',
  )
  assert.equal(read('agent_thought_chunk'), 'hm [REDACTED:openai] so')
  assert.equal(read('agent_message_chunk', 's2'), 'other')
})

test('text of each message leaves in its own frame', async () => {
  const { out, reply, ask } = setup()

  await ask(prompt(seal('go')))
  reply(named('first ', 'm1'))
  reply(named('part', 'm1'))
  reply(named('second', 'm2'))
  reply({ jsonrpc: '2.0', id: 1, result: { stopReason: 'end_turn' } })
  assert.deepEqual(
    out.slice(0, -1).map((frame) => {
      const { messageId, content } = update(frame) as ReturnType<typeof update> & {
        messageId?: string
      }

      return [messageId, open(content.text)]
    }),
    [
      ['m1', 'first part'],
      ['m2', 'second'],
    ],
  )
})

test('provider keys are redacted from what a tool answered before it is sealed', async () => {
  const { out, reply, ask } = setup()

  await ask(prompt(seal('go')))
  reply({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 't', rawOutput: `id=${AWS_ID}` },
    },
  })
  assert.equal(
    open((update(out[0]) as unknown as { rawOutput: string }).rawOutput),
    'id=[REDACTED:aws-access-key-id]',
  )
})

/** Every text in `value` opened, as the app opens a conversation. */
const reopen = (value: unknown) =>
  JSON.parse(JSON.stringify(value), (key, one: unknown) =>
    typeof one === 'string'
      ? openField(
          () => KEY,
          key === 'title' ? { ...place(), kind: 'title', field: 'title' } : place(),
          one,
        )
      : one,
  ) as unknown
const session = (fields: object) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: { sessionId: 's1', update: fields },
})
const WORDS = /Friday|launch\.log|Mateo/

test('what a tool is given leaves sealed, but for the chat it acts on and the tool a wrapper names', async () => {
  const { out, reply, ask } = setup()
  const given = [
    { channelId: 'chat-1', text: 'ships on Friday', limit: 5, reply: true },
    {
      server: 'nuphos-tools',
      tool: 'channel_post',
      arguments: { channelId: 'chat-1', text: 'on Friday' },
    },
    { ServerName: 'nuphos-tools', ToolName: 'todos', Arguments: { title: 'Friday' } },
    // A name's place is no way out for words, and an answer kept under its question is text whole.
    { channelId: 'ask Mateo', server: 'on Friday' },
    { answers: { 'Does Mateo ship on Friday?': 'yes' } },
  ]

  await ask(prompt(seal('go')))
  for (const rawInput of given)
    reply(session({ sessionUpdate: 'tool_call', toolCallId: 't', kind: 'other', rawInput }))
  assert.doesNotMatch(JSON.stringify(out), WORDS)
  const left = out.map((frame) => (update(frame) as any).rawInput)

  assert.equal(left[0].channelId, 'chat-1')
  assert.deepEqual([left[0].limit, left[0].reply], [5, true])
  assert.deepEqual([left[1].server, left[1].tool], ['nuphos-tools', 'channel_post'])
  assert.equal(left[1].arguments.channelId, 'chat-1')
  assert.deepEqual([left[2].ServerName, left[2].ToolName], ['nuphos-tools', 'todos'])
  assert.deepEqual(reopen(left.slice(0, 4)), given.slice(0, 4))
  assert.deepEqual(JSON.parse((reopen(left[4]) as any).answers), given[4]!.answers)
})

test('provider keys are redacted from the names of a tool’s fields too', async () => {
  const { out, reply, ask } = setup()
  const fields = { [AWS_ID]: 'on', env: [{ [AWS_ID]: { [AWS_ID]: 2 } }] }
  const shown = '[REDACTED:aws-access-key-id]'
  const call = { sessionUpdate: 'tool_call', toolCallId: 't', kind: 'other' }

  await ask(prompt(seal('go')))
  reply(session({ ...call, rawInput: { channelId: 'chat-1', ...fields } }))
  reply(session({ ...call, rawInput: { server: 's', tool: AWS_ID, arguments: fields } }))
  reply(session({ ...call, rawOutput: fields, content: [{ type: 'content', content: fields }] }))
  assert.doesNotMatch(JSON.stringify(out), new RegExp(AWS_ID))
  const [plain, wrapped, answer] = out.map((frame) => update(frame) as any)

  assert.equal(plain.rawInput.channelId, 'chat-1')
  assert.equal(open(plain.rawInput[shown]), 'on')
  assert.equal(plain.rawInput.env[0][shown][shown], 2)
  assert.equal(open(wrapped.rawInput.tool), shown)
  assert.equal(open(wrapped.rawInput.arguments[shown]), 'on')
  assert.equal(open(answer.rawOutput[shown]), 'on')
  assert.equal(open(answer.content[0].content[shown]), 'on')
})

test('an AWS secret is redacted by the name of the field that holds it, or its list', async () => {
  const { out, reply, ask } = setup()
  const held = (secret: string, id: string) => ({
    SecretAccessKey: secret,
    aws_session_token: [secret, [secret]],
    title: [id],
    id,
  })
  const call = { sessionUpdate: 'tool_call', toolCallId: 't', kind: 'other' }
  const shown = held('[REDACTED:aws-secret]', AWS_SECRET)

  await ask(prompt(seal('go')))
  reply(session({ ...call, rawInput: held(AWS_SECRET, AWS_SECRET) }))
  reply(session({ ...call, rawOutput: { Credentials: held(AWS_SECRET, AWS_SECRET) } }))
  // A field that is no name has the whole answer sealed as one text.
  reply(session({ ...call, rawOutput: { 'Which one?': held(AWS_SECRET, AWS_SECRET) } }))
  const [asked, answer, whole] = out.map((frame) => update(frame) as any)

  assert.deepEqual(reopen(asked.rawInput), shown)
  assert.deepEqual(reopen(answer.rawOutput), { Credentials: shown })
  assert.deepEqual(JSON.parse(open(whole.rawOutput) as string), { 'Which one?': shown })
})

test('an approval request leaves with its call sealed and its options by their kinds', async () => {
  const { out, reply, ask } = setup()
  const rawInput = { command: 'tail launch.log', description: 'Watch the launch' }

  await ask(prompt(seal('go')))
  reply({
    jsonrpc: '2.0',
    id: 5,
    method: 'session/request_permission',
    params: {
      sessionId: 's1',
      toolCall: { toolCallId: 't', title: 'tail launch.log', kind: 'execute', rawInput },
      options: [
        { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
        { optionId: 'always', kind: 'allow_always', name: 'Always allow tail launch.log' },
      ],
    },
  })
  assert.doesNotMatch(JSON.stringify(out), WORDS)
  const { id, params } = out[0] as any

  assert.equal(id, 5)
  assert.equal(params.toolCall.title, 'execute')
  assert.deepEqual(reopen(params.toolCall.rawInput), rawInput)
  assert.deepEqual(params.options, [
    { optionId: 'allow', kind: 'allow_once', name: 'allow_once' },
    { optionId: 'always', kind: 'allow_always', name: 'allow_always' },
  ])

  // The server keeps what it was asked with the runtime, whose states then list it.
  const { title, rawInput: input } = params.toolCall
  const requests = [{ waitId: 'w', kind: 'agent-permission', toolCall: { title, input } }]

  reply(session({ sessionUpdate: 'runtime_state', snapshot: { state: 'active', requests } }))
  const { snapshot } = update(out[1]) as any

  assert.deepEqual((reopen(snapshot) as any).requests[0].toolCall, {
    title: 'execute',
    input: rawInput,
  })
})

test('of any other update only what the server reads leaves', async () => {
  const { out, reply, ask } = setup()
  const timing = { 'ai.nuphos/turnTiming': { startedAt: 1 } }

  await ask(prompt(seal('go')))
  reply(session({ sessionUpdate: 'plan', entries: [{ content: 'Ask Mateo', status: 'pending' }] }))
  reply(
    session({
      sessionUpdate: 'async_task_update',
      asyncTaskId: 'a',
      state: 'running',
      name: 'tail launch.log',
    }),
  )
  reply(
    session({
      sessionUpdate: 'session_info_update',
      title: 'Ships on Friday',
      _meta: {
        ...timing,
        'ai.nuphos/promptSuggestion': { suggestion: 'Ask Mateo' },
        codex: { threadStatus: { type: 'idle' }, error: { willRetry: true, message: 'on Friday' } },
      },
    }),
  )
  reply(session({ sessionUpdate: 'usage_update', used: 5, size: 9 }))
  assert.doesNotMatch(JSON.stringify(out), WORDS)
  assert.deepEqual(
    reopen(out),
    [
      { sessionUpdate: 'plan' },
      { sessionUpdate: 'async_task_update', asyncTaskId: 'a', state: 'running' },
      {
        sessionUpdate: 'session_info_update',
        _meta: {
          ...timing,
          'ai.nuphos/promptSuggestion': { suggestion: 'Ask Mateo' },
          codex: { threadStatus: { type: 'idle' }, error: { willRetry: true } },
        },
      },
      { sessionUpdate: 'usage_update' },
    ].map(session),
  )
})

test('settings, usage, an interruption and a steer leave with only what is read of them', async () => {
  const { out, reply, ask } = setup()
  const extra = { note: 'Ask Mateo', _meta: { preview: 'Ask Mateo' } }
  const option = { id: 'model', category: 'model', name: 'Model', currentValue: 'a' }
  const tokens = { inputTokens: 3, outputTokens: 4 }
  const updates = [
    {
      sessionUpdate: 'config_option_update',
      configOptions: [{ ...option, options: [{ value: 'a', name: 'A' }] }],
    },
    {
      sessionUpdate: 'turn_usage',
      stopReason: 'end_turn',
      usage: tokens,
      quota: { model_usage: [{ model: 'a', token_count: tokens }] },
    },
    { sessionUpdate: 'openab_session_interrupted', reason: 'agent_exited', message: 'Ask Mateo' },
    { sessionUpdate: 'steering_message', id: 'm', text: 'Ask Mateo' },
  ]

  await ask(prompt(seal('go')))
  for (const one of updates) reply(session({ ...one, ...extra }))
  reply(
    session({
      sessionUpdate: 'usage_update',
      used: 5,
      _meta: { '_claude/origin': { kind: 'task', note: 'Ask Mateo' } },
    }),
  )
  assert.doesNotMatch(JSON.stringify(out), WORDS)
  assert.deepEqual(
    reopen(out),
    [
      ...updates,
      { sessionUpdate: 'usage_update', _meta: { '_claude/origin': { kind: 'task' } } },
    ].map(session),
  )
})

const FAILURE = {
  code: -32603,
  message: '**Internal Error** (code: -32603)\nInternal error: Prompt is too long: Ask Mateo',
  data: { code: -32603, kind: 'agent', message: 'Prompt is too long: Ask Mateo' },
}

test('a failed turn leaves with only the words it is told by readable', async () => {
  const { out, reply, ask } = setup()
  const details = { ...FAILURE.data, details: 'Ask Mateo' }
  const error = { ...FAILURE, data: details }

  await ask(prompt(seal('go')))
  reply(
    session({
      sessionUpdate: 'runtime_state',
      snapshot: { state: 'idle', lastOutcome: { requestId: 1, error } },
    }),
  )
  await ask({ id: 2, method: '_openab/session/state', params: { sessionId: 's1' } })
  reply({ jsonrpc: '2.0', id: 2, result: { state: 'idle', lastOutcome: { requestId: 1, error } } })
  await ask({
    id: 3,
    method: '_openab/session/steer',
    params: { sessionId: 's1', prompt: [{ type: 'text', text: seal('steer') }] },
  })
  reply({ jsonrpc: '2.0', id: 3, error })
  reply({ jsonrpc: '2.0', id: 1, error })

  const said = JSON.stringify(out)

  assert.equal(out.length, 4)
  assert.doesNotMatch(said, WORDS)
  assert.equal(said.match(/Prompt is too long/g)?.length, 8, 'the server reads this of each')
  const state = { state: 'idle', lastOutcome: { error: FAILURE } }

  const whole = said.replace(/e2e1\.1\.[\w-]+/g, open)

  assert.deepEqual(JSON.parse(whole), [
    session({ sessionUpdate: 'runtime_state', snapshot: state }),
    { jsonrpc: '2.0', id: 2, result: state },
    { jsonrpc: '2.0', id: 3, error: FAILURE },
    { jsonrpc: '2.0', id: 1, error: FAILURE },
  ])
})

test('the runtime’s own refusal of a turn leaves as it is', async () => {
  const { out, reply, ask } = setup()
  const refused = {
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32005, message: 'Session busy: a prompt is already in progress' },
  }

  await ask(prompt(seal('go')))
  reply(refused)
  assert.deepEqual(out, [refused])
})

test('a runtime state leaves with its plan step and terminal output sealed', async () => {
  const { out, reply, ask } = setup()
  const terminal = { terminalId: 'x', status: 'running' }
  const state = {
    state: 'active',
    phase: 'plan',
    label: 'Ask Mateo',
    tools: [
      {
        id: 't',
        title: 'Bash',
        kind: 'execute',
        terminal: { ...terminal, output: `Friday ${JWT}` },
      },
      // More than a sealed state has room for: the server keeps the end, and so does this.
      {
        id: 'u',
        title: 'Bash',
        kind: 'execute',
        terminal: { ...terminal, output: '€'.repeat(90_000) },
      },
    ],
  }

  await ask(prompt(seal('go')))
  reply(session({ sessionUpdate: 'runtime_state', snapshot: state }))
  reply(
    session({
      sessionUpdate: 'runtime_state',
      snapshot: { phase: 'tool', label: 'Running a tool' },
    }),
  )
  assert.doesNotMatch(JSON.stringify(out), WORDS)
  const { snapshot } = update(out[0]) as any
  const opened = reopen(snapshot) as typeof state

  assert.equal(opened.label, 'Ask Mateo')
  assert.equal(opened.tools[0]!.terminal.output, 'Friday [REDACTED:jwt]')
  assert.match(opened.tools[1]!.terminal.output, /^€{16666}$/)
  assert.deepEqual((update(out[1]) as any).snapshot, { phase: 'tool', label: 'Running a tool' })
})

test('a runtime state leaves with only what is read of it, and quoted labels sealed', async () => {
  const { out, reply, ask } = setup()
  const read = {
    schemaVersion: 2,
    epoch: 'e',
    revision: 4,
    state: 'active',
    operation: 'prompt',
    actions: { send: false, cancel: true, steer: false },
    providerState: 'active',
    providerEpoch: 'p',
    requestPending: true,
    requests: [],
    lastOutcome: null,
  }
  const words = {
    planStep: 'Ask Mateo',
    activity: { retry: { message: 'Ask Mateo' } },
    providerDetails: { type: 'active', preview: 'Ask Mateo' },
    automation: { pending: ['Ask Mateo'], running: true, error: 'Ask Mateo' },
    commands: [{ name: 'compact', description: 'Ask Mateo', hint: 'Friday' }],
  }

  await ask(prompt(seal('go')))
  for (const phase of ['plan', 'retrying', 'resume_failed'])
    reply(
      session({
        sessionUpdate: 'runtime_state',
        snapshot: { ...read, ...words, phase, label: `${phase}: Ask Mateo` },
      }),
    )
  assert.equal(out.length, 3)
  assert.doesNotMatch(JSON.stringify(out), WORDS)
  assert.deepEqual(
    out.map((frame) => reopen((update(frame) as any).snapshot)),
    ['plan', 'retrying', 'resume_failed'].map((phase) => ({
      ...read,
      phase,
      label: `${phase}: Ask Mateo`,
      providerDetails: { type: 'active' },
      automation: { running: true },
      commands: [{ name: 'compact' }],
    })),
  )
})

test('a sign-in’s answer opens for the agent it was given to, once; a refused one never reaches it', async () => {
  const dir = folder()
  const input = (text: string) => ({
    id: 7,
    method: '_openab/runtime/login/input',
    params: { attemptId: 'a', text },
  })
  const sealed = (agent: string, tool = 'answerSignIn') =>
    sealedCall({ teamId: TEAM, conversationId: 'mac', version: 1, key: KEY }, 'mac', tool, {
      agent,
      value: { code: 'sk-fake' },
    })
  const given = async (text: string) => {
    const { sent, out, ask } = setup(undefined, TEAM, dir)

    await ask(input(text))

    return sent[0] ?? (out[0] as { error: { message: string } }).error.message
  }
  const answer = sealed('codex')

  assert.deepEqual(await given('plain'), { jsonrpc: '2.0', ...input('plain') })
  assert.deepEqual(await given(answer), { jsonrpc: '2.0', ...input('sk-fake') })
  for (const [text, why] of [
    [answer, /refused/],
    [sealed('claude-code'), /another agent/],
    [sealed('codex', 'setCustomProvider'), /tool/],
    ['plain', /not sealed/],
  ] as const)
    assert.match(String(await given(text)), why)
  // One given in this app for this computer's agent is taken as it is, once.
  noteAnswer('mac', 'claude-code', 'plain')
  assert.match(String(await given('plain')), /not sealed/)
  noteAnswer('mac', 'codex', 'plain')
  assert.deepEqual(await given('plain'), { jsonrpc: '2.0', ...input('plain') })
  assert.match(String(await given('plain')), /^Sign-in answer refused: .*not sealed/)
})
