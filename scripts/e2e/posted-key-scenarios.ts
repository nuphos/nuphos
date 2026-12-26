// A key quoted in a post is redacted in the pushes for it, as it is in the chat.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { until } from './processes.ts'

type Api = <T = unknown>(method: string, path: string, body?: object) => Promise<T>
type Push = { request: { payload: { aps?: { alert?: { body?: string } } } } }

// Fictional.
const KEY = `ghp_${'e2eFakePush0'.repeat(3)}`

export async function postedKeys(run: {
  teamId: string
  ownerId: string
  botId: string
  api: Api
  teammate: { id: string; api: Api }
  forSession: (id: string) => Push[]
}) {
  const { teamId, api, teammate, forSession } = run
  const room = async (title: string, path: string, member: object) => {
    const body = { teamId, title }
    const { sessionId } = await api<{ sessionId: string }>('POST', '/agent/channels', body)

    await api('POST', `/agent/conversations/${sessionId}/${path}`, { teamId, ...member })

    return sessionId
  }
  const bodies = async (id: string) => {
    await until('the push for a post', async () => forSession(id).length > 0)

    return forSession(id).map((push) => push.request.payload.aps?.alert?.body)
  }

  // A teammate mentions the owner.
  const mentions = await room('E2E mentions', 'participants', { userIds: [teammate.id] })

  await teammate.api('POST', `/agent/conversations/${mentions}/channel-messages`, {
    teamId,
    text: `the key is ${KEY} ok`,
    mentions: [run.ownerId],
  })
  assert.deepEqual(await bodies(mentions), ['the key is [REDACTED:github-token] ok'])

  // A Bot posts in a channel the owner watches.
  const posts = await room('E2E posts', 'agents', { sessionId: run.botId })
  const call = { label: 'Post', channelId: posts, text: `rotated: ${KEY} done` }
  const text = `E2E_CALL channel_post ${JSON.stringify(call)} E2E_DELIVERY:bot-post`

  await api('POST', '/agent/chat', {
    teamId,
    id: run.botId,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
  })
  assert.deepEqual(await bodies(posts), ['rotated: REDACTED:github-token done'])
}
