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

import { agent } from './agent'

const PLAIN = new ObjectId()
const ENCRYPTED = new ObjectId()
const USER = new ObjectId()
const SEALED = `e2e1.1.${'c2VhbGVk'.repeat(8)}`
const app = new Hono()
let token = ''

app.route('/agent', agent)
app.onError(errorHandler)

const upload = (teamId: ObjectId, parts: object[]) => {
  const sessionId = crypto.randomUUID()
  const send = app.request(
    `/agent/conversations/${sessionId}/transcript?teamId=${teamId.toHexString()}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: '',
        agentRuntime: 'claude-code',
        import: true,
        messages: [{ id: 'imported-0', role: 'user', parts }],
      }),
    },
  )

  return Promise.resolve(send).then(async (response) => ({
    status: response.status,
    stored: await agentMessages().countDocuments({ sessionId }),
    conversation: await agentConversations().countDocuments({ sessionId }),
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
  ])('refuses plaintext %o and stores nothing', async (part) => {
    expect(await upload(ENCRYPTED, [part])).toEqual({ status: 409, stored: 0, conversation: 0 })
  })

  test('takes sealed text, and plaintext from a team that does not encrypt', async () => {
    const stored = { status: 200, stored: 1, conversation: 1 }

    const sealed = [
      { type: 'step-start' },
      { type: 'text', text: SEALED },
      { type: 'tool', toolName: 'Bash', toolCallId: 'b', state: 'output-available', input: {} },
      { type: 'tool-Bash', toolCallId: 'c', state: 'output-available', input: {}, output: 'x' },
      { type: 'memory-provenance', id: 'p', personalIds: [], teamIds: [] },
    ]

    expect(await upload(ENCRYPTED, sealed)).toEqual(stored)
    expect(await upload(PLAIN, [{ type: 'text', text: 'fictional words' }])).toEqual(stored)
  })
})
