import '@/routes/agent'

import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useIdentity } from '@/lib/test/doubles/identity'

import { agent } from './router'

import type { teamBot } from '@/lib/agent/db'

const teamId = 'aaaaaaaaaaaaaaaaaaaaaaaa'
const caller = 'bbbbbbbbbbbbbbbbbbbbbbbb'
const plan = 'cccccccccccccccccccccccc'
const notes = 'dddddddddddddddddddddddd'
const titles: Record<string, string> = { [plan]: 'Plan', [notes]: 'Notes' }

let owner = caller
let avatar: string | undefined = '07-ada'
let isPublic = true
let pinned: string[] = []
let full = false
let unreadable: string[] = []
const writes: [string, boolean][] = []
const forgotten: string[][] = []
const viewers: unknown[] = []

useIdentity({
  authenticateToken: () => Promise.resolve({ user: { id: caller } }),
  getTeamMembership: () => Promise.resolve({ role: 'MEMBER' }),
})
useAgentDb({
  // The conversation routes first ask whether the record is an external one.
  getConversationBySessionId: () => Promise.resolve(null),
  // Like the real query: a Bot of the team, whoever owns it; the route decides who sees it.
  teamBot: (sessionId, team) =>
    Promise.resolve(
      team === teamId && avatar
        ? ({
            sessionId,
            userId: owner,
            teamId,
            pinnedBoardIds: pinned,
            ...(isPublic ? { public: true } : {}),
          } as Awaited<ReturnType<typeof teamBot>>)
        : null,
    ),
  // Like the real query: the Boards that are live and that the viewer it is given can read.
  pinnedBoards: (_team, ids, viewer) => {
    viewers.push(viewer)

    return Promise.resolve(
      ids
        .filter((id) => titles[id] && !unreadable.includes(id))
        .map((id) => ({ id, title: titles[id]! })),
    )
  },
  forgetDeletedPins: (_session, _team, ids) => {
    forgotten.push([...ids])

    return Promise.resolve()
  },
  setBotPinnedBoard: (_session, _user, _team, boardId, pin) => {
    if (pin && full && !pinned.includes(boardId)) return Promise.resolve(false)
    writes.push([boardId, pin])

    return Promise.resolve(true)
  },
})

const app = new Hono().route('/agent', agent)

app.onError((error, c) =>
  c.json({ error: error.message }, (error as { status?: 404 }).status ?? 500),
)

const call = (method: string, path = '') =>
  app.request(`/agent/conversations/s1/pinned-boards${path}?teamId=${teamId}`, {
    method,
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: '{}' }),
  })

beforeEach(() => {
  owner = caller
  avatar = '07-ada'
  isPublic = true
  pinned = [plan]
  full = false
  unreadable = []
  writes.length = 0
  viewers.length = 0
})

test("every member sees a public Bot's pinned Boards; a Task has none", async () => {
  owner = 'someone-else'
  const response = await call('GET')

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ boards: [{ id: plan, title: 'Plan' }] })

  avatar = undefined
  expect((await call('GET')).status).toBe(404)
})

test("only its owner reads a private Bot's pinned Boards", async () => {
  isPublic = false
  const own = await call('GET')

  expect(own.status).toBe(200)
  expect(await own.json()).toEqual({ boards: [{ id: plan, title: 'Plan' }] })

  // To a teammate the private Bot is not there, the same answer as for a chat id that is no Bot.
  owner = 'someone-else'
  const other = await call('GET')

  expect(other.status).toBe(404)
  expect(await other.json()).toEqual({ error: 'Bot not found' })
})

test('the owner pins and unpins a Board, and gets the new list back', async () => {
  const added = await call('PUT', `/${notes}`)

  expect(added.status).toBe(200)
  expect(await added.json()).toEqual({
    boards: [
      { id: plan, title: 'Plan' },
      { id: notes, title: 'Notes' },
    ],
  })

  const removed = await call('DELETE', `/${plan}`)

  expect(await removed.json()).toEqual({ boards: [] })
  expect(writes).toEqual([
    [notes, true],
    [plan, false],
  ])
})

test('a reader who does not own the Bot cannot change its pins', async () => {
  owner = 'someone-else'

  expect((await call('PUT', `/${notes}`)).status).toBe(404)
  expect((await call('DELETE', `/${plan}`)).status).toBe(404)
  expect(writes).toEqual([])
})

test('only a live Board of the team can be pinned, up to the limit', async () => {
  expect((await call('PUT', '/eeeeeeeeeeeeeeeeeeeeeeee')).status).toBe(404)
  expect((await call('PUT', '/not-an-id')).status).toBe(404)

  full = true
  expect((await call('PUT', `/${notes}`)).status).toBe(409)
  expect(writes).toEqual([])
})

test('a Board the caller cannot read is neither listed nor pinned', async () => {
  unreadable = [plan, notes]

  expect(await (await call('GET')).json()).toEqual({ boards: [] })
  const hidden = await call('PUT', `/${notes}`)

  expect(hidden.status).toBe(404)
  expect(await hidden.json()).toEqual({ error: 'Board not found' })
  expect(writes).toEqual([])
  // Every read of the pins is made as the caller, so the Board's own sharing decides.
  expect(viewers).toEqual([
    { userId: caller, role: 'MEMBER' },
    { userId: caller, role: 'MEMBER' },
  ])
})

test('pinning first forgets the pins whose Board is gone', async () => {
  pinned = ['eeeeeeeeeeeeeeeeeeeeeeee', plan]
  forgotten.length = 0

  expect((await call('DELETE', `/${plan}`)).status).toBe(200)
  expect(forgotten).toEqual([])
  expect((await call('PUT', `/${notes}`)).status).toBe(200)
  expect(forgotten).toEqual([['eeeeeeeeeeeeeeeeeeeeeeee', plan]])
})
