// A key quoted in a post or a question is redacted in the pushes for it and in the Inbox, as it is
// in the chat.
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

  // A Bot asks in its one private chat with its owner.
  const { sessionId: asker } = await api<{ sessionId: string }>('POST', '/agent/bots', {
    teamId,
    title: 'E2E Asking Bot',
    avatar: '02-leonardo',
  })
  const chat = await room('E2E asks', 'agents', { sessionId: asker })

  await api('PATCH', `/agent/conversations/${chat}/access`, { teamId, generalAccess: 'none' })
  await askedKey(run, asker, chat)
}

/** A Bot asks its owner about a key; the answer picks an option as the Inbox shows it. */
async function askedKey(run: Parameters<typeof postedKeys>[0], asker: string, chat: string) {
  const { teamId, api, forSession } = run
  const ask = {
    label: 'Ask',
    category: 'preference',
    question: `Rotate ${KEY} now?`,
    body: `Found ${KEY} in the log.`,
    options: [`Rotate ${KEY}`, 'Keep it'],
  }
  const text = `E2E_CALL request_user_decision ${JSON.stringify(ask)} E2E_DELIVERY:key-ask`

  await api('POST', '/agent/chat', {
    teamId,
    id: asker,
    messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
  })
  const pushed = () =>
    forSession(chat).flatMap(({ request }) => request.payload.aps?.alert?.body ?? [])

  await until('the push for the question', async () => pushed().some((b) => b.startsWith('Rotate')))
  assert.deepEqual(
    pushed().filter((body) => body.startsWith('Rotate')),
    ['Rotate REDACTED:github-token now?'],
  )
  type Asked = { id: string; question: string; body: string; options: string[] }
  let asked: Asked | undefined

  await until('the question in the Inbox', async () => {
    const { conversations } = await api<{
      conversations: { sessionId: string; inputRequests?: Asked[] }[]
    }>('GET', `/agent/conversations?teamId=${teamId}&pendingDecision=true`)

    asked = conversations.find(({ sessionId }) => sessionId === asker)?.inputRequests?.[0]

    return Boolean(asked)
  })
  const shown = '[REDACTED:github-token]'

  assert.deepEqual(
    [asked!.question, asked!.body, asked!.options],
    [`Rotate ${shown} now?`, `Found ${shown} in the log.`, [`Rotate ${shown}`, 'Keep it']],
  )
  await api(
    'POST',
    `/agent/conversations/${asker}/decisions/${asked!.id}/answer?teamId=${teamId}`,
    {
      choices: [`Rotate ${shown}`],
      answeredIn: 'inbox',
    },
  )
}
