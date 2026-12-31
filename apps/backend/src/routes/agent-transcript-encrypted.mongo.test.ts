// An end-to-end encrypted team takes an uploaded transcript only with its text sealed
// (nuphos/nuphos#7259). Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same
// server.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import * as chatRuntime from '@/lib/claude-code-preview/agent-chat-runtime'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { mintCliToken } from '@/lib/identity/cli-tokens'
import { teams, users } from '@/lib/identity/shared'

import { answered } from '../../../desktop/electron/vault/turn-seal.ts'

import { agent } from './agent'

const PLAIN = new ObjectId()
const ENCRYPTED = new ObjectId()
const USER = new ObjectId()
const SEALED = `e2e1.1.${'c2VhbGVk'.repeat(8)}`
const app = new Hono()
let token = ''

app.route('/agent', agent)
app.onError(errorHandler)

const upload = (teamId: ObjectId, parts: object[], title = '') => {
  const sessionId = crypto.randomUUID()
  const send = app.request(
    `/agent/conversations/${sessionId}/transcript?teamId=${teamId.toHexString()}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title,
        agentRuntime: 'claude-code',
        import: true,
        messages: [{ id: 'imported-0', role: 'user', parts }],
      }),
    },
  )

  return Promise.resolve(send).then(async (response) => ({
    status: response.status,
    stored: await agentMessages().countDocuments({ sessionId }),
    parts: (await agentMessages().findOne({ sessionId }))?.parts,
    conversation: await agentConversations().countDocuments({ sessionId }),
    title: (await agentConversations().findOne({ sessionId }))?.title,
  }))
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('a transcript upload in an encrypted team', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()
    const team = {
      name: 'Acme test team',
      ownerID: USER,
      members: [{ userId: USER, role: 'OWNER', joinedAt: now }],
      createdAt: now,
      updatedAt: now,
    }

    await teams().insertMany([
      { _id: PLAIN, ...team },
      { _id: ENCRYPTED, ...team, encryption: { state: 'on', since: now } },
    ] as never[])
    await users().insertOne({
      _id: USER,
      email: 'fictional@example.test',
      name: 'Test',
      createdAt: new Date(),
    } as never)
    token = (await mintCliToken({ kind: 'personal', userId: USER.toHexString(), name: 'test' }))
      .token
  })
  afterAll(async () => {
    await users().deleteOne({ _id: USER })
    await teams().deleteMany({ _id: { $in: [PLAIN, ENCRYPTED] } })
    await agentConversations().deleteMany({ userId: USER.toHexString() })
    await agentMessages().deleteMany({ userId: USER.toHexString() })
    await closeDb()
  })

  test.each([
    ['fictional words', 409, 0],
    [`e2e1.1.${'A'.repeat(59)}`, 200, 1],
  ])('takes a chat turn saying %s with %i', async (text, status, stored) => {
    // Stands in for a signed-in computer, so an accepted turn gets as far as being saved.
    const runtime = spyOn(chatRuntime, 'resolveConversationChatRuntime').mockResolvedValue({
      runtime: 'claude-code',
    } as never)
    const sessionId = crypto.randomUUID()
    const response = await app.request(`/agent/chat?teamId=${ENCRYPTED.toHexString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        id: sessionId,
        messages: [{ id: sessionId, role: 'user', parts: [{ type: 'text', text }] }],
      }),
    })

    await response.text()
    runtime.mockRestore()
    expect(response.status).toBe(status)
    expect(await agentMessages().countDocuments({ sessionId })).toBe(stored)
  })

  test.each([
    [{ type: 'text', text: 'fictional words' }],
    [{ type: 'reasoning', text: 'fictional words' }],
    [{ type: 'data-steering', data: { text: 'fictional words' } }],
    [{ type: 'data-steering', data: { note: 'fictional words' } }],
    [{ type: 'text', content: 'fictional words' }],
    [{ type: ['step-start'] }],
    [{ type: 'data-steering', data: { text: SEALED, upload: { files: ['fictional.txt'] } } }],
    [{ type: 'file', mediaType: 'text/plain', filename: 'fictional.txt', url: 'data:,x' }],
    [{ type: 'data-attachment', data: { filename: 'fictional.txt' } }],
    [{ type: 'local-file', path: '/fictional/notes.txt' }],
    [{ type: 'memory-ingest', text: 'fictional note' }],
    [{ type: 'turn-interrupted', reason: 'error', message: 'fictional message' }],
    [{ type: 'tool-Bash', toolCallId: 'c', state: 'output-available', output: 'fictional words' }],
    [{ type: 'dynamic-tool', toolCallId: 'c', state: 'output-error', errorText: 'fictional' }],
    [{ type: 'tool', toolCallId: 'c', output: { exitCode: 0, lines: [SEALED, 'fictional'] } }],
    [{ type: 'tool', toolCallId: 'c', output: [{ type: 'fictional words', text: SEALED }] }],
    [{ type: 'tool', toolCallId: 'c', output: { note: 'text' }, errorText: SEALED }],
    [{ type: 'tool', toolCallId: 'c', output: { 'fictional words': 1 } }],
    [{ type: 'tool-Bash', toolCallId: 'c', input: { command: 'fictional words' } }],
    [{ type: 'tool-Bash', toolCallId: 'c', input: 'fictional words' }],
    [{ type: 'tool', toolCallId: 'c', input: { channelId: 'fictional words' } }],
    [{ type: 'tool', toolCallId: 'c', input: { note: 'chat-1', server: 's', tool: 't' } }],
    [
      {
        type: 'tool',
        toolCallId: 'c',
        input: { server: 'nuphos', tool: 'channel_read', arguments: { query: 'fictional' } },
      },
    ],
  ])('refuses plaintext %o and stores nothing', async (part) => {
    expect(await upload(ENCRYPTED, [part])).toMatchObject({
      status: 409,
      stored: 0,
      conversation: 0,
    })
  })

  test('keeps a sealed title whole, and drops one in words', async () => {
    const sealed = `sealed-for:name:e2e1.1.${'c2VhbGVk'.repeat(40)}`
    const parts = [{ type: 'text', text: SEALED }]

    expect(await upload(ENCRYPTED, parts, sealed)).toMatchObject({ status: 200, title: sealed })
    expect(await upload(ENCRYPTED, parts, 'Fictional')).toMatchObject({ status: 200, title: '' })
  })

  test('takes sealed text, and plaintext from a team that does not encrypt', async () => {
    const stored = { status: 200, stored: 1, conversation: 1 }

    const sealed = [
      { type: 'step-start' },
      { type: 'text', text: SEALED },
      { type: 'tool', toolName: 'Bash', toolCallId: 'b', state: 'output-available', input: {} },
      { type: 'tool-Bash', toolCallId: 'c', state: 'output-available', input: {}, output: SEALED },
      {
        type: 'dynamic-tool',
        toolCallId: 'd',
        state: 'output-error',
        input: {},
        errorText: SEALED,
      },
      {
        type: 'tool-Read',
        toolCallId: 'e',
        state: 'output-available',
        input: {},
        output: {
          content: [{ type: 'text', text: SEALED }],
          exitCode: 0,
          ok: true,
          note: '',
          at: null,
        },
      },
      {
        type: 'tool',
        toolCallId: 'f',
        state: 'input-available',
        input: {
          server: 'nuphos',
          tool: 'channel_read',
          arguments: { channelId: 'chat-1', query: SEALED, limit: 5 },
        },
      },
      { type: 'memory-provenance', id: 'p', personalIds: [], teamIds: [] },
    ]

    expect(await upload(ENCRYPTED, sealed)).toMatchObject(stored)
    expect(await upload(PLAIN, [{ type: 'text', text: 'fictional words' }])).toMatchObject(stored)
  })

  const extra = 'fictional words'
  const at = '2026-01-01T00:00:00.000Z'

  test.each([
    [
      { type: 'text', text: SEALED, note: extra, messageId: 'm', phase: 'commentary' },
      { type: 'text', text: SEALED, messageId: 'm', phase: 'commentary' },
    ],
    [
      { type: 'reasoning', text: SEALED, note: extra, startedAt: 1, completedAt: extra },
      { type: 'reasoning', text: SEALED, startedAt: 1 },
    ],
    [{ type: 'step-start', text: extra }, { type: 'step-start' }],
    [
      { type: 'data-steering', note: extra, data: { id: 's', text: SEALED, note: extra } },
      { type: 'data-steering', data: { id: 's', text: SEALED } },
    ],
    [
      {
        type: 'turn-interrupted',
        id: 'i',
        reason: 'error',
        cause: 'offline',
        createdAt: at,
        message: SEALED,
        diagnostics: { note: extra },
      },
      {
        type: 'turn-interrupted',
        id: 'i',
        reason: 'error',
        cause: 'offline',
        createdAt: at,
        message: SEALED,
      },
    ],
    [
      { type: 'local-file', path: SEALED, note: extra },
      { type: 'local-file', path: SEALED },
    ],
    [
      {
        type: 'dynamic-tool',
        toolCallId: 'c',
        toolName: 'Read',
        state: 'approval-responded',
        startedAt: 1,
        subagent: true,
        input: { threadId: 'task-1', path: SEALED },
        title: extra,
        callProviderMetadata: { cli: { title: extra } },
        approval: { id: 'a', approved: true, reason: extra, source: extra },
      },
      {
        type: 'dynamic-tool',
        toolCallId: 'c',
        toolName: 'Read',
        state: 'approval-responded',
        startedAt: 1,
        subagent: true,
        input: { threadId: 'task-1', path: SEALED },
        approval: { id: 'a', approved: true },
      },
    ],
    [
      {
        type: 'memory-ingest',
        id: 'n',
        sessionId: 'x',
        kind: 'ok',
        createdAt: at,
        text: SEALED,
        memories: [{ title: extra }],
        detailsLoadedAt: extra,
      },
      { type: 'memory-ingest', id: 'n', sessionId: 'x', kind: 'ok', createdAt: at, text: SEALED },
    ],
  ])('stores only the known fields of %o', async (sent, kept) => {
    expect((await upload(ENCRYPTED, [sent])).parts).toEqual([kept])
  })

  test('takes a tool answer with a picture as a computer seals it', async () => {
    const output = answered(
      [
        { type: 'text', text: 'fictional words' },
        { type: 'image', data: 'iVBORw0KGgo', mimeType: 'image/png' },
      ],
      () => SEALED,
    )

    expect(
      await upload(ENCRYPTED, [
        { type: 'tool-Bash', toolCallId: 'c', state: 'output-available', input: {}, output },
      ]),
    ).toMatchObject({ status: 200, stored: 1 })
  })

  test('takes memory labels from the server only', async () => {
    const label = { type: 'memory-provenance', id: 'p', labels: { m: extra } }
    const { parts } = await upload(ENCRYPTED, [{ type: 'text', text: SEALED }, label])

    expect(parts).toEqual([{ type: 'text', text: SEALED }])
  })

  test('leaves an upload alone in a team that does not encrypt', async () => {
    const part = { type: 'step-start', text: extra }

    expect((await upload(PLAIN, [part])).parts).toEqual([part])
  })
})
