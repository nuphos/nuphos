import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, mock, test } from 'node:test'

import { delegationThreadId } from '../../../backend/src/lib/agent/delegation-id.ts'

import { openField, sealField, sealName } from './envelope.ts'
import { sealedTeams } from './sealed-teams.ts'
import { sealedTool } from './tool-streams.ts'
import { sealingTurns } from './turns.ts'

import type { SocketEvent, SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { Keys } from './turns.ts'
import type { AddressInfo } from 'node:net'

const KEY = randomBytes(32)
const NEWER = randomBytes(32)
const TEAM = 'team-1'

// The desktop app's side of the same team, which seals what it sends back.
mock.module('../account-request.ts', {
  namedExports: { signedIn: async () => ({ signal: new AbortController().signal }) },
})
mock.module('../atlas/client.ts', {
  namedExports: { call: async () => ({ encryption: { state: 'on' } }) },
})
mock.module('./team.ts', { namedExports: { teamKeys: async () => new Map([[1, KEY]]) } })
const { sealMessages } = await import('./conversation.ts')

// The backend's nuphos-tools endpoint: it keeps what reaches it and answers each call.
let answering: string | ((body: Record<string, any>) => Promise<string>) = '{"result":"done"}'
// While a call waits, the backend answers with spaces.
let waiting: Promise<void> | undefined
const reached: { url?: string; authorization?: string; body: Record<string, any> }[] = []
const backend = createServer((request, response) => {
  let body = ''

  request.on('data', (chunk: Buffer) => {
    body += chunk.toString()
  })
  request.on('end', async () => {
    reached.push({
      url: request.url,
      authorization: request.headers.authorization,
      // As the backend reads it, a leading byte order mark dropped.
      body: JSON.parse(body.replace(/^\uFEFF/, '')),
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    if (waiting) response.write(' ')
    await waiting
    response.end(typeof answering === 'string' ? answering : await answering(reached.at(-1)!.body))
  })
})
const listening = new Promise<number>((resolve) =>
  backend.listen(0, '127.0.0.1', () => resolve((backend.address() as AddressInfo).port)),
)

after(() => backend.close())

const servers = (port: number) => [
  { name: 'nuphos-credentials', type: 'http', url: `http://127.0.0.1:${port}/mcp`, headers: [] },
  { name: 'nuphos-tools', type: 'http', url: `http://127.0.0.1:${port}/mcp-tools?tools=2` },
]

const teamsWith = (keys: Keys) =>
  sealedTeams(keys, mkdtempSync(path.join(tmpdir(), 'sealed-teams-')), () => 'mac')

/** The `_meta` of each prompt the runtime got, for turns that name `e2e`, or none. */
async function admitted(...turns: (object | null)[]) {
  return admittedWith(async () => new Map([[1, KEY]]), ...turns)
}

async function admittedWith(keys: Keys, ...turns: (object | null)[]) {
  const sent: { params: { _meta: Record<string, any> } }[] = []
  const runtime = {
    readyState: 1,
    send: (data: string) => sent.push(JSON.parse(data)),
    addEventListener: () => {},
  } as unknown as SocketLike
  const socket = sealingTurns(teamsWith(keys))(runtime)
  const port = await listening

  for (const [id, e2e] of turns.entries()) {
    const _meta = { 'dev.openab/mcpServers': servers(port), 'ai.nuphos/e2e': e2e }
    const params = { sessionId: 's1', prompt: [], _meta }

    socket.send(JSON.stringify({ id, method: 'session/prompt', params }))
  }
  await new Promise((resolve) => setTimeout(resolve, 20))

  return sent.map((frame) => frame.params._meta)
}

const call = async (url: string, name: string, args: object) => {
  const params = { name, arguments: args }
  const answer = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer agent', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params }),
  })

  return [answer.status, await answer.text()] as const
}
const open = (value: string, recordId: string) =>
  openField(() => KEY, { teamId: TEAM, kind: 'message', recordId, field: 'text' }, value)

test('a call is passed on without the headers the app’s own fetch throws on', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint = meta!['dev.openab/mcpServers'][1].url as string
  const node = globalThis.fetch
  // In the app this is Chromium's fetch (chromium-fetch.ts), which refuses these.
  const chromium = mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    const names = [...new Headers(init.headers).keys()]
    const bad = names.filter((name) =>
      ['sec-fetch-mode', 'te', 'trailer', 'upgrade'].includes(name),
    )

    return bad.length ? Promise.reject(new Error('net::ERR_INVALID_ARGUMENT')) : node(url, init)
  })
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  // An agent on Node: its fetch adds `sec-fetch-mode` to every request.
  const answer = await node(endpoint, { method: 'POST', headers: { te: 'trailers' }, body })

  chromium.mock.restore()
  assert.deepEqual([answer.status, await answer.text()], [200, '{"result":"done"}'])
})

test('an encrypted turn’s messaging text reaches the backend sealed', async () => {
  const e2e = { teamId: TEAM, conversationId: 'task-1', parentId: 'parent-1' }
  const [meta, again] = await admitted(e2e, e2e)
  const [credentials, { url: endpoint }] = meta!['dev.openab/mcpServers']

  assert.deepEqual(credentials, servers(await listening)[0], 'other servers stay direct')
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}$/)
  assert.equal(again!['dev.openab/mcpServers'][1].url, endpoint, 'so the agent is not respawned')
  assert.equal((await fetch(new URL('/elsewhere', endpoint))).status, 404)
  reached.length = 0
  const answer = await call(endpoint, 'send_message_to_thread', { threadId: 'other', prompt: 'hi' })

  assert.deepEqual(answer, [200, '{"result":"done"}'])
  await call(endpoint, 'channel_post', { channelId: 'channel-1', text: 'posted' })
  await call(endpoint, 'report_task', { report_id: 'r', status: 'ready', summary: 'done it' })
  await call(endpoint, 'channel_read', { channelId: 'channel-1' })

  assert.deepEqual(
    reached.map(({ url, authorization }) => [url, authorization]),
    Array(4).fill(['/mcp-tools?tools=2', 'Bearer agent']),
  )
  const [thread, post, report, read] = reached.map(({ body }) => body.params.arguments)

  assert.equal(open(thread.prompt, 'other'), 'hi')
  assert.equal(open(post.text, 'channel-1'), 'posted')
  assert.equal(open(report.summary, 'parent-1'), 'done it')
  assert.throws(() => open(post.text, 'other'), 'it opens only where it is stored')
  assert.deepEqual(read, { channelId: 'channel-1' })
})

test('a new Task’s prompt is sealed for the Task its request key names, and its title as a name', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]
  const start = { title: 'Fix the "blue" one', prompt: 'the work', runtimeId: 'r-1' }

  reached.length = 0
  await call(url, 'create_thread', { ...start, requestId: ' key-1 ', modelReason: 'It is hard.' })
  await call(url, 'create_thread', { ...start, requestId: 'key-1' })
  await call(url, 'create_thread', { ...start, requestId: 'key-1', prompt: 'other work' })
  await call(url, 'create_thread', start)
  await call(url, 'create_thread', start)
  const sent = reached.map(({ body }) => body.params.arguments)
  const words = sent.map(({ requestId, prompt }) =>
    open(prompt, delegationThreadId('task-1', requestId)),
  )

  assert.deepEqual(words, ['the work', 'the work', 'other work', 'the work', 'the work'])
  for (const { title, prompt: _, requestId, ...rest } of sent) {
    assert.equal(open(title.slice('sealed-for:name:'.length), 'name'), start.title)
    assert.ok(requestId)
    assert.deepEqual(rest, { runtimeId: 'r-1' })
  }
  assert.equal(sent[0].requestId, 'key-1')
  assert.equal(sent[1].prompt, sent[0].prompt, 'the backend knows a retry by its text')
  const others = sent.slice(1)

  assert.equal(new Set(others.map(({ prompt }) => prompt)).size, 4)
  assert.equal(new Set(others.map(({ requestId }) => requestId)).size, 3)
})

test('a report sent again under its id is sealed the same, and another one is not', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1', parentId: 'parent-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]

  reached.length = 0
  for (const [report_id, summary] of [
    ['r-1', 'done'],
    ['r-1', 'done'],
    ['r-1', 'not done'],
    ['r-2', 'done'],
  ])
    await call(url, 'report_task', { report_id, status: 'ready', summary })
  const [first, again, ...others] = reached.map(({ body }) => body.params.arguments.summary)

  assert.equal(again, first)
  assert.equal(new Set([first, ...others]).size, 3)
  assert.equal(open(others[0], 'parent-1'), 'not done')
})

test('two Tasks’ reports to one parent are never sealed the same', async () => {
  const [one] = await admitted({ teamId: TEAM, conversationId: 'task-1', parentId: 'parent-1' })
  const [two] = await admitted({ teamId: TEAM, conversationId: 'task-2', parentId: 'parent-1' })
  const report = { report_id: ' r-1 ', status: 'ready', summary: 'done' }

  reached.length = 0
  for (const meta of [one, one, two])
    await call(meta!['dev.openab/mcpServers'][1].url, 'report_task', report)
  const sent = reached.map(({ body }) => body.params.arguments)
  const [first, again, other] = sent.map(({ summary }) => summary)

  assert.deepEqual(
    sent.map(({ report_id, summary }) => [report_id, open(summary, 'parent-1')]),
    Array(3).fill(['r-1', 'done']),
  )
  assert.equal(again, first)
  assert.notEqual(other, first)
})

test('a tool and a field it does not know stay here, and a step title is blank', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]
  const problem = async (name: string, args: unknown) =>
    JSON.parse((await call(url, name, args as object))[1]).error.message

  reached.length = 0
  assert.match(await problem('new_tool', { text: 'the plan' }), /needs an update/)
  assert.match(await problem('todos', { action: 'list', why: 'the plan' }), /`why` cannot/)
  assert.match(await problem('local_exec', { device: 'mac', command: 'ls', why: 'x' }), /`why`/)
  assert.match(await problem('update_user_decision', { requestId: 'q', why: 'x' }), /`why`/)
  assert.match(await problem('todos', 'the plan'), /as an object/)
  for (const requestId of [' ', 7])
    assert.match(
      await problem('create_thread', { title: 'x', prompt: 'the plan', requestId }),
      /`requestId` must be text/,
    )
  // A field inside another, and a step title for a tool that has none.
  const inside = [
    ['get_kubeconfig', { label: 'x' }, 'label'],
    [
      'channel_post',
      { channelId: 'c', text: 'x', refs: [{ kind: 'todo', note: 'x' }] },
      'refs.note',
    ],
    ['bind_session_resource', { resource: { provider: 'github', note: 'x' } }, 'resource.note'],
    ['channel_post', { channelId: 'c', text: 'x', 'refs.kind': 'x' }, 'refs.kind'],
    ['render_chart', { type: 'bar', 'data.*': 'x' }, 'data.*'],
    ['channel_read', { channelId: { note: 'x' } }, 'channelId.note'],
    ['channel_read', { channelId: [['x', { note: 'x' }]] }, 'channelId.note'],
    ['request_user_decision', { questions: [{ question: 'x', name: 'x' }] }, 'questions.name'],
  ] as const

  for (const [name, args, field] of inside)
    assert.ok((await call(url, name, args))[1].includes(`\`${field}\` cannot be sealed`), field)
  assert.equal(reached.length, 0)

  const label = 'Ask Olive for the plan'

  await call(url, 'todos', { label, action: 'list' })
  await call(url, 'team_directory', { label })
  await call(url, 'local_exec', { label, device: 'mac', command: 'ls' })
  await call(url, 'withdraw_user_decision', { label, requestId: 'q' })
  await call(url, 'get_kubeconfig', { description: label })
  // One that takes nothing may leave its arguments out.
  assert.equal((await call(url, 'list_computers', undefined as never))[0], 200)
  assert.equal(JSON.stringify(reached).includes('Olive'), false)
  assert.deepEqual(
    reached.map(({ body: { params } }) => params.arguments.label ?? params.arguments.description),
    [...Array(5).fill('-'), undefined],
  )
})

test('an agent reads another conversation and its Tasks’ reports in words', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]
  const text = (words: string, recordId: string) =>
    sealField(KEY, 1, { teamId: TEAM, kind: 'message', recordId, field: 'text' }, words)
  const read = async (name: string, args: object, page: object) => {
    answering = JSON.stringify({ id: 7, result: { structuredContent: page } })
    const [, body] = await call(url, name, args).finally(() => {
      answering = '{"result":"done"}'
    })

    return JSON.parse(body).result.structuredContent
  }
  const transcript = (words: string) => ({ transcript: `#0 user: ${words}\n#1 assistant: …` })

  assert.deepEqual(
    await read(
      'read_conversation',
      { session_id: 'task-2' },
      transcript(text('say "hi"\n', 'task-2')),
    ),
    transcript('say "hi"\n'),
  )
  assert.deepEqual(
    await read(
      'read_conversation',
      { session_id: 'task-2' },
      transcript(`sealed-for:chat-1:${text('posted there', 'chat-1')}`),
    ),
    transcript('posted there'),
  )
  // A person's message stands on its own line, after who sent it.
  assert.deepEqual(
    await read(
      'read_conversation',
      { session_id: 'task-2' },
      transcript(`<sender>\n\n${text('on its own line', 'task-2')}`),
    ),
    transcript('<sender>\n\non its own line'),
  )
  // Only so much of a long message reaches the agent, a post of another chat's too.
  for (const [chatId, named] of [
    ['task-2', ''],
    ['chat-1', 'sealed-for:chat-1:'],
  ] as const)
    assert.deepEqual(
      await read(
        'read_conversation',
        { session_id: 'task-2' },
        transcript(named + text('"'.repeat(8001), chatId)),
      ),
      transcript('"'.repeat(8000) + '… [truncated]'),
    )
  assert.deepEqual(
    await read('list_tasks', {}, { tasks: [{ report: { summary: text('all done', 'task-1') } }] }),
    { tasks: [{ report: { summary: 'all done' } }] },
  )
})

test('words the backend would only search titles by stay here', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]

  reached.length = 0
  const [, refusal] = await call(url, 'list_recent_conversations', { search: 'the launch' })

  assert.match(JSON.parse(refusal).error.message, /`search` cannot be sealed/)
  assert.equal(reached.length, 0)
})

test('a group’s instructions leave sealed for that group, and an empty text clears them', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]

  reached.length = 0
  for (const instructions of ['Ada leads.', ''])
    await call(url, 'channel_set_instructions', { channelId: 'group-1', instructions })
  const [kept, cleared] = reached.map(({ body }) => body.params.arguments)

  assert.equal(open(kept.instructions, 'group-1'), 'Ada leads.')
  assert.deepEqual(cleared, { channelId: 'group-1', instructions: '' })
})

test('a note is sealed for the Task that keeps it, and listed to its agent in words', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]
  const key = `ghp_${'x9Y2'.repeat(9)}` // Made up.

  reached.length = 0
  await call(url, 'todos', { action: 'add', title: `chase "blue" with ${key}` })
  await call(url, 'todos', { action: 'done', id: 'note-1' })
  const [{ title, ...rest }, done] = reached.map(({ body }) => body.params.arguments) as any[]

  assert.equal(open(title, 'task-1'), 'chase "blue" with [REDACTED:github-token]')
  assert.deepEqual([rest, done], [{ action: 'add' }, { action: 'done', id: 'note-1' }])
  const page = (kept: string) => ({ todos: [{ id: 'note-1', title: kept }] })

  answering = JSON.stringify({ id: 7, result: { structuredContent: page(title) } })
  const [, listed] = await call(url, 'todos', { action: 'list' }).finally(() => {
    answering = '{"result":"done"}'
  })

  assert.deepEqual(
    JSON.parse(listed).result.structuredContent,
    page('chase "blue" with [REDACTED:github-token]'),
  )
})

test('a question card leaves with its words sealed as names, and its answer comes back in words', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]
  const kept = {
    label: 'Ask for the details',
    category: 'credential',
    secretName: 'CLINIC',
    site: 'example.com',
    providers: ['github'],
  }

  reached.length = 0
  await call(url, 'request_user_decision', {
    ...kept,
    question: 'Which clinic?',
    body: ` by ghp_${'x9Y2'.repeat(9)}\n`, // Made up.
    options: ['North', ''],
    questions: [{ question: 'When?', options: ['Now'], multiSelect: true }],
    fields: [{ name: 'BIRTH', label: 'Date of birth' }],
  })
  await call(url, 'update_user_decision', { requestId: 'q-1', question: 'Which one?' })
  const [asked, updated] = reached.map(({ body }) => body.params.arguments) as any[]
  const named = (value: string) => {
    assert.match(value, /^sealed-for:name:e2e1\./)

    return open(value.slice('sealed-for:name:'.length), 'name')
  }
  const { question, body, options, questions, fields, ...rest } = asked

  assert.deepEqual(rest, { ...kept, label: '-' })
  assert.deepEqual(
    [question, body, options[0], questions[0].question, questions[0].options[0]].map(named),
    ['Which clinic?', 'by [REDACTED:github-token]', 'North', 'When?', 'Now'],
  )
  assert.equal(options[1], '')
  assert.equal(questions[0].multiSelect, true)
  assert.deepEqual([fields[0].name, named(fields[0].label)], ['BIRTH', 'Date of birth'])
  assert.deepEqual([updated.requestId, named(updated.question)], ['q-1', 'Which one?'])

  const place = { teamId: TEAM, kind: 'message', recordId: 'task-1', field: 'text' } as const
  const notice = `They answered “${question}”: ${sealField(KEY, 1, place, 'the "north" one')}`

  answering = JSON.stringify({ id: 7, result: { structuredContent: { notice } } })
  for (const name of ['update_user_decision', 'withdraw_user_decision', 'list_user_decisions']) {
    const [, told] = await call(url, name, name.startsWith('list') ? {} : { requestId: 'q-1' })

    assert.equal(
      JSON.parse(told).result.structuredContent.notice,
      'They answered “Which clinic?”: the "north" one',
      name,
    )
  }
  answering = '{"result":"done"}'
})

test('a provider key is redacted from messaging text and names before it is sealed', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-2', parentId: 'parent-1' })
  const { url } = meta!['dev.openab/mcpServers'][1]
  const key = `ghp_${'x9Y2'.repeat(9)}` // Made up.

  reached.length = 0
  await call(url, 'send_message_to_thread', { threadId: 'other', prompt: `use ${key}` })
  await call(url, 'channel_post', { channelId: 'channel-1', text: `use ${key}` })
  await call(url, 'report_task', { report_id: 'r', status: 'ready', summary: `use ${key}` })
  await call(url, 'create_bot', { name: `use ${key}` })
  const [thread, post, report, bot] = reached.map(({ body }) => body.params.arguments)

  assert.deepEqual(
    [
      open(thread.prompt, 'other'),
      open(post.text, 'channel-1'),
      open(report.summary, 'parent-1'),
      open(bot.name.slice('sealed-for:name:'.length), 'name'),
    ],
    Array(4).fill('use [REDACTED:github-token]'),
  )
})

test('a chat read by an encrypted turn’s agent answers with that chat’s posts opened', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const post = (text: string, recordId: string) =>
    `sealed-for:${recordId}:${sealField(KEY, 1, { teamId: TEAM, kind: 'message', recordId, field: 'text' }, text)}`
  const asked = post('say "hi" <now>\n', 'channel-1')
  const elsewhere = post('another chat', 'channel-2')
  const bare = elsewhere.slice('sealed-for:channel-2:'.length)
  // The backend's `toolResult`: the page as JSON text, and as the object.
  const answer = (...texts: string[]) => {
    const page = { messages: texts.map((text) => ({ text })) }
    const content = [{ type: 'text', text: JSON.stringify(page, null, 2) }]

    return { content, structuredContent: page }
  }
  const read = async (name: string, args: object, ...texts: string[]) => {
    answering = JSON.stringify({ jsonrpc: '2.0', id: 7, result: answer(...texts) })
    const [, body] = await call(endpoint, name, args).finally(() => {
      answering = '{"result":"done"}'
    })

    return JSON.parse(body).result
  }
  const posts = [asked, `<channel-message>\n${asked}`, elsewhere, bare]

  assert.deepEqual(
    await read('channel_read', { channelId: 'channel-1' }, ...posts),
    answer('say "hi" &lt;now>\n', '<channel-message>\nsay "hi" &lt;now>\n', elsewhere, bare),
  )
  for (const name of ['message_react', 'channel_invite', 'channel_post'])
    assert.deepEqual(await read(name, { channelId: 'channel-1' }, ...posts), answer(...posts), name)
  assert.deepEqual(await read('channel_read', {}, ...posts), answer(...posts))
})

test('a name an agent gives leaves sealed, and names reach it in words', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url

  reached.length = 0
  for (const name of ['update_self', 'create_bot'])
    await call(endpoint, name, {
      name: ' Olive ',
      avatar: '07-ada',
      instructions: 'Watch the "deploys".\nBe brief.',
    })
  await call(endpoint, 'channel_create', { name: ' Olive ' })
  for (const { body } of reached) {
    const { name, avatar = '07-ada', instructions } = body.params.arguments

    assert.match(name, /^sealed-for:name:/, body.params.name)
    assert.equal(open(name.slice('sealed-for:name:'.length), 'name'), 'Olive')
    assert.equal(avatar, '07-ada')
    if (body.params.name === 'channel_create') continue
    assert.match(instructions, /^sealed-for:name:/, body.params.name)
    assert.equal(
      open(instructions.slice('sealed-for:name:'.length), 'name'),
      'Watch the "deploys".\nBe brief.',
    )
  }
  reached.length = 0
  // The backend refuses a blank name itself, a call may give none, and empty clears instructions.
  for (const args of [{ name: ' ' }, { instructions: '' }, { avatar: '07-ada' }])
    await call(endpoint, 'update_self', args)
  assert.deepEqual(
    reached.map(({ body }) => body.params.arguments),
    [{ name: ' ' }, { instructions: '' }, { avatar: '07-ada' }],
  )
  const [status, refusal] = await call(endpoint, 'channel_create', { name: 7 })

  assert.equal(status, 200)
  assert.match(refusal, /could not be sealed here/)

  const page = (title: string, text: string) => ({ title, messages: [{ text }] })
  const answer = (value: object) => ({
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  })
  const post = `sealed-for:chat-9:${sealField(KEY, 1, { teamId: TEAM, kind: 'message', recordId: 'chat-9', field: 'text' }, 'hi')}`

  answering = JSON.stringify({
    id: 7,
    result: answer(page(sealName(KEY, 1, TEAM, 'The "blue" team'), post)),
  })
  const [, body] = await call(endpoint, 'list_recent_conversations', {}).finally(() => {
    answering = '{"result":"done"}'
  })

  assert.deepEqual(JSON.parse(body).result, answer(page('The "blue" team', post)))
})

test('a chart and an artifact leave as their shape, with only their title, sealed', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const sent = async (name: string, args: object) => {
    reached.length = 0
    await call(endpoint, name, { label: 'x', title: 'Runway', ...args })
    const { title, ...rest } = reached[0]!.body.params.arguments

    assert.match(title, /^sealed-for:name:/)
    assert.equal(open(title.slice('sealed-for:name:'.length), 'name'), 'Runway')

    return rest
  }

  assert.deepEqual(
    await sent('render_artifact', {
      artifactId: 'runway',
      kind: 'code',
      language: 'the plan',
      content: 'the plan',
    }),
    { label: '-', artifactId: 'runway', kind: 'code', content: '--------' },
  )
  assert.deepEqual(
    await sent('render_chart', {
      type: 'bar',
      description: 'plan',
      xKey: 'month',
      series: [{ key: 'cash', label: 'Cash' }],
      data: [
        { month: 'Jan', cash: 4711 },
        { month: 'Feb', cash: null, note: { its: 'plan' } },
      ],
    }),
    {
      label: '-',
      type: 'bar',
      description: '----',
      xKey: 'column 1',
      series: [{ key: 'column 2', label: '----' }],
      data: [
        { 'column 1': '---', 'column 2': 0 },
        { 'column 1': '---', 'column 2': null, 'column 3': false },
      ],
    },
  )
  // The backend says what is wrong with it.
  assert.deepEqual(await sent('render_chart', { xKey: 7, series: 'plan' }), {
    label: '-',
    xKey: null,
  })
})

test('what the desktop app answered a waiting call with reaches its agent in words', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const output = { ok: true, info: { id: 'pf-1', podName: 'api "blue"', localPort: 8080 } }
  // The app sends its result back in the call's part, and the backend answers the call with it.
  const answered = async (conversationId: string) => {
    const parts = [{ type: 'tool', toolName: 'port_forward_start', output }]
    const [message] = await sealMessages(TEAM, conversationId, [{ role: 'assistant', parts }])
    const page = { tool: 'port_forward_start', output: (message as any).parts[0].output }
    const content = [{ type: 'text', text: JSON.stringify(page, null, 2) }]

    return { content, structuredContent: page }
  }
  const read = async (name: string, result: object) => {
    answering = JSON.stringify({ jsonrpc: '2.0', id: 7, result })
    const [, body] = await call(endpoint, name, {}).finally(() => {
      answering = '{"result":"done"}'
    })

    return JSON.parse(body).result
  }
  const ours = await answered('task-1')

  assert.doesNotMatch(JSON.stringify(ours), /pf-1|blue/)
  for (const name of ['port_forward_start', 'port_forward_stop', 'port_forward_list']) {
    const { content, structuredContent } = await read(name, ours)

    assert.deepEqual(structuredContent, { tool: 'port_forward_start', output }, name)
    assert.deepEqual(JSON.parse(content[0].text), structuredContent, name)
  }
  assert.deepEqual(await read('list_computers', ours), ours, 'another tool’s answer stays as it is')
  assert.doesNotMatch(
    JSON.stringify(await read('port_forward_list', await answered('task-2'))),
    /pf-1|blue/,
    'another conversation’s does not open',
  )
})

test('a call that waits for the desktop app is kept alive', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  let answer = () => {}

  waiting = new Promise((resolve) => {
    answer = resolve
  })
  const params = { name: 'port_forward_start', arguments: {} }
  const reply = fetch(meta!['dev.openab/mcpServers'][1].url, {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params }),
  })
  const late = new Promise((resolve) => setTimeout(resolve, 1000, 'nothing yet'))
  const first = await Promise.race([reply.then(({ status }) => status), late])

  answer()
  waiting = undefined
  assert.equal(first, 200)
  assert.deepEqual(await (await reply).json(), { result: 'done' })
})

test('a chat page that cannot be read is an error, not an empty success', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })

  answering = '{"result": sealed-for:channel-1:'
  const [status] = await call(meta!['dev.openab/mcpServers'][1].url, 'channel_read', {
    channelId: 'channel-1',
  })

  answering = '{"result":"done"}'
  assert.equal(status, 502)
})

test('a plaintext team’s tools stay direct', async () => {
  const [meta] = await admitted(null)

  assert.deepEqual(meta!['dev.openab/mcpServers'], servers(await listening))
})

test('a messaging call it cannot seal is answered here and never sent', async () => {
  // A Task's turn names its parent; this one does not, as before the backend sent it.
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const batch = [{ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'channel_read' } }]
  const params = { name: 'channel_post', arguments: { channelId: 'channel-1', text: 'marked' } }
  const marked = `\uFEFF${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params })}`
  const raw = (body: string) =>
    fetch(endpoint, { method: 'POST', body }).then(
      async (answer) => [answer.status, await answer.text()] as const,
    )

  reached.length = 0
  const answers = [
    await call(endpoint, 'report_task', { report_id: 'r', status: 'ready', summary: 'no parent' }),
    await call(endpoint, 'report_task', { report_id: 'r', status: 'ready', data: { a: 1 } }),
    await call(endpoint, 'channel_post', {
      channelId: 'channel-1',
      text: 'card',
      decision: { question: 'q' },
    }),
    await call(endpoint, 'send_message_to_thread', { prompt: 'no thread' }),
    await call(endpoint, 'channel_post', { channelId: 'channel-1', text: ['not text'] }),
    await raw(JSON.stringify(batch)),
    await raw(marked),
  ]

  assert.deepEqual(reached, [], 'nothing reaches the backend')
  assert.deepEqual(
    answers.map(([status, text]) => [status, JSON.parse(text).id, JSON.parse(text).error.code]),
    [...Array(5).fill([200, 7, -32602]), ...Array(2).fill([200, null, -32602])],
  )
})

test('a call for a computer is sealed for its conversation, exactly as the agent wrote it', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const key = `ghp_${'x9Y2'.repeat(9)}` // Made up. The computer needs the command as it is.
  const sent = async (name: string, args: object) => {
    reached.length = 0
    await call(endpoint, name, { device: 'mac', ...args })
    const { device, call: whole, ...rest } = reached[0]!.body.params.arguments
    const { id, sentAt, ...made } = JSON.parse(openField(() => KEY, CALL, whole))

    assert.equal(device, 'mac')
    assert.ok(id && Math.abs(Date.now() - sentAt) < 5_000)
    assert.throws(() => open(whole, 'task-1'), 'no text of the conversation')
    assert.deepEqual([made.device, made.tool], ['mac', name])
    calls.push(made.args)

    return rest
  }
  const CALL = { teamId: TEAM, kind: 'message', recordId: 'task-1', field: 'call' } as const
  const calls: object[] = []
  const { command, ...exec } = await sent('local_exec', {
    label: 'List files',
    command: `ls && echo ${key}`,
  })

  assert.deepEqual(calls, [{ device: 'mac', label: 'List files', command: `ls && echo ${key}` }])
  assert.equal(open(command, 'task-1'), `ls && echo ${key}`)
  assert.throws(() => open(command, 'other'), 'it opens only for its conversation')
  assert.deepEqual(exec, { label: '-' })
  const { data, cwd, ...terminal } = await sent('local_terminal', {
    action: 'write',
    terminalId: 't-1',
    data: 'make "all"\r\n',
    cwd: '/srv',
  })

  assert.deepEqual([open(data, 'task-1'), open(cwd, 'task-1')], ['make "all"', '/srv'])
  assert.deepEqual(terminal, { action: 'write', terminalId: 't-1' })
  assert.deepEqual(calls[1], {
    device: 'mac',
    action: 'write',
    terminalId: 't-1',
    data: 'make "all"',
    cwd: '/srv',
  })
  assert.deepEqual(await sent('local_terminal', { action: 'list' }), { action: 'list' })
  assert.deepEqual(await sent('local_terminal', { action: 'write', data: '\n' }), {
    action: 'write',
    data: '',
  })
  const { url, ...browser } = await sent('local_browser', { action: 'open', url: 'https://a.b' })

  assert.deepEqual([open(url, 'task-1'), browser], ['https://a.b', { action: 'open' }])
  const cua = await sent('local_cua', {
    tool: 'click',
    title: 'Send it',
    arguments: { app: 'Notes', at: [3, 4], note: { title: 'Plan' } },
  })
  const { title, tool, arguments: told } = cua
  const heading = (value: string) =>
    openField(() => KEY, { teamId: TEAM, kind: 'title', recordId: 'task-1', field: 'title' }, value)

  assert.deepEqual([tool, told.at], ['click', [3, 4]])
  assert.deepEqual([heading(title), heading(told.note.title)], ['Send it', 'Plan'])
  assert.equal(open(told.app, 'task-1'), 'Notes')
  const [, refusal] = await call(endpoint, 'local_browser', { action: 'fill', fields: [] })

  assert.match(refusal, /`fields` cannot be sealed/)
  const [, unnamed] = await call(endpoint, 'local_exec', { command: 'ls' })

  assert.match(unnamed, /pass its `device`/)
  assert.equal(reached.length, 1, 'it is never sent')
})

test('what a computer answered with reaches its agent in words, pictures too', async () => {
  const [meta] = await admitted({ teamId: TEAM, conversationId: 'task-1' })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const seal = (text: string, recordId = 'task-1') =>
    sealField(KEY, 1, { teamId: TEAM, kind: 'message', recordId, field: 'text' }, text)
  const read = async (name: string, content: object[]) => {
    answering = JSON.stringify({ jsonrpc: '2.0', id: 7, result: { content } })
    const [, body] = await call(
      endpoint,
      name,
      name === 'list_computers' ? {} : { device: 'mac' },
    ).finally(() => {
      answering = '{"result":"done"}'
    })

    return JSON.parse(body).result.content
  }
  const text = (value: string) => ({ type: 'text', text: value })
  const picture = randomBytes(1 << 20).toString('base64')
  const said = 'said "hi"\nand left'

  // local_exec answers with JSON text, which stays JSON.
  const [exec] = await read('local_exec', [
    text(JSON.stringify({ stdout: seal(said), stderr: '', exitCode: 0 }, null, 2)),
  ])

  assert.deepEqual(JSON.parse(exec.text), { stdout: said, stderr: '', exitCode: 0 })
  assert.deepEqual(
    await read('local_cua', [
      text(seal(said)),
      { type: 'image', mimeType: 'image/png', data: seal(picture) },
    ]),
    [text(said), { type: 'image', mimeType: 'image/png', data: picture }],
  )
  const [elsewhere] = await read('local_browser', [text(seal(said, 'task-2'))])

  assert.match(elsewhere.text, /^Can’t decrypt/, 'another conversation’s does not open')
  const foreign = [text(seal(said))]

  assert.deepEqual(await read('list_computers', foreign), foreign, 'another tool’s stays as it is')
})

/** The keys as the app keeps them: the first answer, until it is asked for a version it lacks. */
function kept(first: number[]): Keys {
  const all = new Map([
    [1, KEY],
    [2, NEWER],
  ])
  let held = new Map([...all].filter(([version]) => first.includes(version)))

  return async (_teamId, version) => {
    if (version && !held.has(version)) held = all

    return held
  }
}

/**
 * What a `local_cua` call reads in its agent's words, and what the computer that runs it was
 * asked, when each side keeps its own key versions.
 */
async function run(agent: Keys, computer: Keys, args: object, result: object) {
  const [meta] = await admittedWith(agent, { teamId: TEAM, conversationId: 'task-1' })
  const got: string[] = []

  answering = ({ params }) =>
    new Promise((resolve) => {
      let hear: (event: SocketEvent) => void
      const stream = sealedTool(
        {
          readyState: 1,
          send: (data) => {
            got.push(String(data))
            hear({ data: JSON.stringify({ t: 'result', result }) })
          },
          close: () => {},
          addEventListener: (_type, listener) => {
            hear = listener
          },
        } as SocketLike,
        'cua',
        { teamId: TEAM, conversationId: 'task-1', call: params.arguments.call },
        teamsWith(computer),
      )

      stream.addEventListener('message', ({ data }) => {
        resolve(JSON.stringify({ jsonrpc: '2.0', id: 7, result: JSON.parse(String(data)).result }))
      })
      stream.send(JSON.stringify({ t: 'call' }))
    })
  const endpoint: string = meta!['dev.openab/mcpServers'][1].url
  const [, body] = await call(endpoint, 'local_cua', { device: 'mac', ...args }).finally(() => {
    answering = '{"result":"done"}'
  })

  assert.equal(got.length, 1)

  return { got: JSON.parse(got[0]!), answer: JSON.parse(body).result }
}

const WINDOWS = {
  content: [{ type: 'text', text: JSON.stringify({ title: 'Budget' }) }],
  structuredContent: { windows: [{ title: 'Budget', app: 'Numbers', pid: 3 }] },
  _meta: { title: 'Windows' },
}

test('a call and its result come through both computers as they were, titles too', async () => {
  const args = { tool: 'click', title: 'Send it', arguments: { note: { title: 'Plan' } } }
  const { got, answer } = await run(kept([1]), kept([1]), args, WINDOWS)

  assert.deepEqual({ ...got, ...args }, got)
  assert.deepEqual(answer.structuredContent, WINDOWS.structuredContent)
  assert.deepEqual(answer.content, WINDOWS.content)
})

test('after a key change, the computer that kept the older keys looks again', async () => {
  for (const [agent, computer] of [
    [[1, 2], [1]],
    [[1], [1, 2]],
  ] as const) {
    const { got, answer } = await run(
      kept([...agent]),
      kept([...computer]),
      { code: 'windows()' },
      WINDOWS,
    )

    assert.equal(got.code, 'windows()', `the agent holds ${agent.join()}`)
    assert.deepEqual(answer.structuredContent, WINDOWS.structuredContent)
  }
})
