// #8697: a mention reaches a phone of its own accord: a Bot's post just before it does not hold it
// back, the next one does not replace it, and a Bot's own mention does not push twice.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { artifacts, until } from './processes.ts'

type Api = <T = unknown>(method: string, path: string, body?: object) => Promise<T>
type Push = {
  at: number
  request: {
    collapseId?: string
    payload: { aps?: { alert?: { body?: string }; 'thread-id'?: string } }
  }
}

// The backend's limits on one person's pushes, in lib/push/admit.ts.
const CONVERSATION_WINDOW_MS = 20_000
const PERSON_WINDOW_MS = 60_000
// Stands in for the conversation's own ID, so what each run received can be compared.
const SESSION = '<sessionId>'
const LATER = 'Build finished'

export async function mentionPushes(run: {
  teamId: string
  botId: string
  ownerId: string
  api: Api
  teammate: { id: string; api: Api }
  forSession: (id: string) => Push[]
}) {
  const { teamId, api, teammate, forSession } = run
  const me = await api<{ name?: string; email: string }>('GET', '/auth/me')
  // A group the owner watches, with the Bot and a teammate in it.
  const group = async (title: string) => {
    const { sessionId } = await api<{ sessionId: string }>('POST', '/agent/channels', {
      teamId,
      title,
    })
    const path = `/agent/conversations/${sessionId}`

    await api('POST', `${path}/agents`, { teamId, sessionId: run.botId })
    await api('POST', `${path}/participants`, { teamId, userIds: [teammate.id] })

    return sessionId
  }
  /** One Bot turn that makes these posts, in order. */
  const botPosts = (marker: string, ...posts: { channelId: string; text: string }[]) => {
    const text = posts
      .map(
        (post) => `E2E_CALL channel_post ${JSON.stringify({ label: 'Post', ...post })} ${marker}`,
      )
      .join('\n')

    return api('POST', '/agent/chat', {
      teamId,
      id: run.botId,
      messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
    })
  }
  const pushed = (id: string) =>
    forSession(id).map(({ request: { collapseId, payload } }) => ({
      body: payload.aps?.alert?.body,
      collapseId: collapseId?.replace(id, SESSION),
      threadId: payload.aps?.['thread-id']?.replace(id, SESSION),
    }))
  const busy = await group('E2E busy group')
  const fresh = await group('E2E fresh group')
  const named = `@${me.name || me.email} the build is ready`

  // The scenarios before this one used up some of the owner's pushes for this minute.
  await Bun.sleep(PERSON_WINDOW_MS)
  await botPosts(
    'E2E_DELIVERY:mention-first',
    { channelId: busy, text: 'Build started' },
    { channelId: fresh, text: named },
  )
  await until("the push for the Bot's post", async () => forSession(busy).length > 0)
  const first = forSession(busy)[0]!.at

  await teammate.api('POST', `/agent/conversations/${busy}/channel-messages`, {
    teamId,
    text: 'Can you check the build?',
    mentions: [run.ownerId],
  })
  const mentionedAfterMs = Date.now() - first

  await Bun.sleep(first + CONVERSATION_WINDOW_MS + 1_000 - Date.now())
  await botPosts('E2E_DELIVERY:mention-later', { channelId: busy, text: LATER })
  // A push that never comes is a result to compare below, so the other checks still run.
  await until('the last push in each group', async () => {
    const later = pushed(busy).some(({ body }) => body === LATER)

    return later && forSession(fresh).length > 0
  }).catch(() => null)
  // Time for a push that should not come.
  await Bun.sleep(3_000)

  const mention = { collapseId: `mention:${SESSION}`, threadId: SESSION }
  const post = { collapseId: SESSION, threadId: SESSION }
  const checks = [
    {
      name: "a mention within 20 s of a Bot's post is pushed too, under its own ID",
      received: pushed(busy).filter(({ body }) => body !== LATER),
      expected: [
        { body: 'Build started', ...post },
        { body: 'Can you check the build?', ...mention },
      ],
    },
    {
      name: "the Bot's next post does not take the mention's ID",
      received: pushed(busy).filter(({ body }) => body === LATER),
      expected: [{ body: LATER, ...post }],
    },
    {
      name: "a Bot's own mention is one push",
      received: pushed(fresh),
      expected: [{ body: named, ...mention }],
    },
  ].map((check) => ({ ...check, passed: isDeepStrictEqual(check.received, check.expected) }))
  const evidence = { mentionedAfterMs, checks }

  writeFileSync(join(artifacts, 'mention-push.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence, null, 2))
  assert(
    mentionedAfterMs < CONVERSATION_WINDOW_MS,
    `mentioned after ${String(mentionedAfterMs)} ms`,
  )
  assert.deepEqual(
    checks.map(({ name, received }) => ({ name, received })),
    checks.map(({ name, expected }) => ({ name, received: expected })),
  )
}
