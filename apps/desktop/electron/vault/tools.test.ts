import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { after, test } from 'node:test'

import { openField, sealField } from './envelope.ts'
import { sealingTurns } from './turns.ts'

import type { SocketLike } from '../main/local-runtime/tunnel-streams.ts'
import type { AddressInfo } from 'node:net'

const KEY = randomBytes(32)
const TEAM = 'team-1'
// The backend's nuphos-tools endpoint: it keeps what reaches it and answers each call.
let answering = '{"result":"done"}'
const reached: { url?: string; authorization?: string; body: Record<string, any> }[] = []
const backend = createServer((request, response) => {
  let body = ''

  request.on('data', (chunk: Buffer) => {
    body += chunk.toString()
  })
  request.on('end', () => {
    reached.push({
      url: request.url,
      authorization: request.headers.authorization,
      // As the backend reads it, a leading byte order mark dropped.
      body: JSON.parse(body.replace(/^\uFEFF/, '')),
    })
    response.writeHead(200, { 'content-type': 'application/json' }).end(answering)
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

/** The `_meta` of each prompt the runtime got, for turns that name `e2e`, or none. */
async function admitted(...turns: (object | null)[]) {
  const sent: { params: { _meta: Record<string, any> } }[] = []
  const runtime = {
    readyState: 1,
    send: (data: string) => sent.push(JSON.parse(data)),
    addEventListener: () => {},
  } as unknown as SocketLike
  const socket = sealingTurns(
    async () => new Map([[1, KEY]]),
    () => runtime,
  )() as SocketLike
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
  for (const name of ['slack_read', 'read_conversation', 'channel_post'])
    assert.deepEqual(await read(name, { channelId: 'channel-1' }, ...posts), answer(...posts), name)
  assert.deepEqual(await read('channel_read', {}, ...posts), answer(...posts))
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
    await call(endpoint, 'send_message_to_thread', { prompt: 'no thread' }),
    await call(endpoint, 'channel_post', { channelId: 'channel-1', text: ['not text'] }),
    await raw(JSON.stringify(batch)),
    await raw(marked),
  ]

  assert.deepEqual(reached, [], 'nothing reaches the backend')
  assert.deepEqual(
    answers.map(([status, text]) => [status, JSON.parse(text).id, JSON.parse(text).error.code]),
    [...Array(4).fill([200, 7, -32602]), ...Array(2).fill([200, null, -32602])],
  )
})
