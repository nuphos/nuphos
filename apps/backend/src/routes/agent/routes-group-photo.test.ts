import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { channelFacesField } from '@/lib/agent/channel-faces'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { agent } from './router'
import { serializeConversationDoc } from './transcript'

import type { AgentConversation } from '@/lib/agent/db'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const owner = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const member = 'cccccccccccccccccccccccc'
const outsider = 'dddddddddddddddddddddddd'
const sessionId = 'group-chat'
const image = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
)
const people = new Map([
  [owner, { id: owner, name: 'Owner' }],
  [member, { id: member, name: 'Member' }],
])
let chat: AgentConversation
let caller = owner
let writes = 0

useIdentity({
  authenticateToken: () => Promise.resolve({ user: { id: caller } }),
  getTeamMembership: () => Promise.resolve({ role: 'MEMBER' }),
})
useAgentDb({
  getConversationBySessionId: async () => null,
  getReadableConversation: (id, _viewer, team) =>
    Promise.resolve(id === sessionId && team === teamId ? chat : null),
})
useDb({
  db: () => ({
    collection: () => ({
      find: () => {
        const cursor = {
          sort: () => cursor,
          limit: () => cursor,
          project: () => cursor,
          toArray: () => Promise.resolve([]),
        }

        return cursor
      },
      updateOne: (
        filter: { userId: string; teamId: string; sessionId: string },
        update: { $set?: { groupPhoto: string }; $unset?: { groupPhoto: string } },
      ) => {
        expect(filter).toMatchObject({ userId: owner, teamId, sessionId })
        writes++
        if (update.$set) chat.groupPhoto = update.$set.groupPhoto
        if (update.$unset) delete chat.groupPhoto

        return Promise.resolve({ matchedCount: 1 })
      },
    }),
  }),
})

const app = new Hono().route('/agent', agent)

app.onError((error, c) =>
  c.json({ error: error.message }, (error as { status?: ContentfulStatusCode }).status ?? 500),
)

beforeEach(() => {
  caller = owner
  writes = 0
  chat = {
    _id: new ObjectId(),
    sessionId,
    teamId,
    userId: owner,
    participantIds: [member],
    kind: 'channel',
    title: 'Legacy group',
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(0),
    lastActiveAt: new Date(0),
  }
})

function request(method: string, body?: Uint8Array<ArrayBuffer>) {
  return app.request(`/agent/conversations/${sessionId}/group-photo?teamId=${teamId}`, {
    method,
    headers: { authorization: 'Bearer test' },
    body,
  })
}

test('a legacy group can upload and remove a member-only WebP', async () => {
  const res = await request('PUT', image)

  expect(res.status).toBe(200)
  expect(chat.groupPhoto).toBeTruthy()
  expect(
    Buffer.from(chat.groupPhoto ?? '', 'base64')
      .subarray(8, 12)
      .toString(),
  ).toBe('WEBP')
  expect((await channelFacesField(chat, member, people)).groupPhoto).toBe(chat.groupPhoto)
  expect((await channelFacesField(chat, outsider, people)).groupPhoto).toBeUndefined()
  expect(serializeConversationDoc(chat)).not.toHaveProperty('groupPhoto')

  expect((await request('DELETE')).status).toBe(200)
  const removed = await channelFacesField(chat, member, people)

  expect(removed.groupPhoto).toBeUndefined()
  expect(removed.faces).toEqual([{ id: owner, name: 'Owner' }])
})

test('a member and a team outsider cannot upload or delete a group photo', async () => {
  for (const viewer of [member, outsider]) {
    caller = viewer
    expect((await request('PUT', image)).status).toBe(404)
    expect((await request('DELETE')).status).toBe(404)
  }
  expect(writes).toBe(0)
})

test('invalid images and Bot chats never change the stored photo', async () => {
  expect((await request('PUT', new Uint8Array([1, 2, 3]))).status).toBe(415)
  chat.title = ''
  chat.participantIds = []
  chat.agentSessionIds = ['bot']
  expect((await request('PUT', image)).status).toBe(404)
  expect(writes).toBe(0)
})
