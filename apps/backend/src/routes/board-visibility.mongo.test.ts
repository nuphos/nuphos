import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { boardFolders, ensureBoardFolderIndexes } from '@/models/board-folders'
import { boards, ensureBoardIndexes } from '@/models/boards'

import { boardFoldersRoutes } from './board-folders'
import { boardsRoutes } from './boards'
import { teamAgentChanges } from './teams/agent-changes'
import {
  dispatchConversationTeamApi,
  requireUserOrConversationAuth,
} from './teams/conversation-auth'

import type { ConversationTeamAuthVariables } from './teams/conversation-auth'
import type { TeamAuthVariables } from '@/middleware/auth'

type Variables = TeamAuthVariables & ConversationTeamAuthVariables
type Shared = {
  id: string
  visibility: string
  createdBy: string | null
  members: { userId: string; access: string }[]
  access: string
  canShare: boolean
}

const TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const VIEWER = new ObjectId()
const WRITER = new ObjectId()
const GONE = new ObjectId()
const BOT = `board-visibility-${TEAM.toHexString()}`
const team = TEAM.toHexString()
const path = `/teams/${team}/boards`
const app = new Hono<{ Variables: ConversationTeamAuthVariables }>()
const scoped = new Hono<{ Variables: Variables }>()

app.use('*', async (c, next) => {
  if (c.req.header('Authorization')) return requireUserOrConversationAuth(c, next)
  c.set('userId', c.req.header('x-test-user') ?? EDITOR.toHexString())
  await next()
})
scoped.use('*', requireTeamMember())
scoped.use('*', dispatchConversationTeamApi)
scoped.route('/board-folders', boardFoldersRoutes)
scoped.route('/boards', boardsRoutes)
scoped.get('/agent-changes', teamAgentChanges)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

function request(method: string, url: string, body: object | undefined, actor: ObjectId) {
  return app.request(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': actor.toHexString() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

const status = async (method: string, url: string, body: object | undefined, actor: ObjectId) =>
  (await request(method, url, body, actor)).status

async function create(actor: ObjectId, sharing: object = {}) {
  const response = await request('POST', path, { title: 'Acme', html: '', ...sharing }, actor)

  expect(response.status).toBe(201)

  return (await response.json()) as Shared
}

async function listed(actor: ObjectId) {
  const response = await request('GET', path, undefined, actor)
  const body = (await response.json()) as { boards: Shared[] }

  return body.boards.map(({ id }) => id)
}

const grant = (user: ObjectId, access: 'view' | 'edit') => ({ userId: user.toHexString(), access })

/** Board ids the team stream names to `actor`, and a way to wait for one. */
async function watchStream(actor: ObjectId) {
  const response = await request('GET', `/teams/${team}/agent-changes`, undefined, actor)

  if (!response.body) throw new Error('Missing SSE body')
  const reader = response.body.getReader()
  const seen: string[] = []
  const pump = (async () => {
    for (;;) {
      const chunk = await reader.read()

      if (chunk.done) return
      const text = new TextDecoder().decode(chunk.value)

      for (const match of text.matchAll(/"boardId":"([a-f0-9]+)"/gu)) seen.push(match[1] ?? '')
    }
  })()
  const until = async (id: string, write: (attempt: number) => Promise<unknown>) => {
    for (let attempt = 0; attempt < 12 && !seen.includes(id); attempt += 1) {
      await write(attempt)
      await Bun.sleep(250)
    }
    expect(seen).toContain(id)
  }
  const stop = async () => {
    await reader.cancel()
    await pump
  }

  return { seen, until, stop }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Board visibility on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    await ensureBoardIndexes()
    await ensureBoardFolderIndexes()
    const now = new Date()

    await teams().insertOne({
      _id: TEAM,
      name: 'Acme test team',
      avatarUrl: '',
      ownerID: ADMIN,
      contactEmails: [],
      members: [
        { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: now },
        { userId: EDITOR, role: 'EDITOR', joinedAt: now },
        { userId: VIEWER, role: 'VIEWER', joinedAt: now },
        { userId: WRITER, role: 'EDITOR', joinedAt: now },
      ],
      createdAt: now,
      updatedAt: now,
    })
    await agentConversations().insertOne({
      teamId: team,
      sessionId: BOT,
      userId: EDITOR.toHexString(),
      title: 'Acme Bot',
      avatar: '07-ada',
      firstMessage: '',
      messageCount: 0,
      createdAt: now,
      lastActiveAt: now,
    })
  })

  afterAll(async () => {
    await boards().deleteMany({ teamId: team })
    await boardFolders().deleteMany({ teamId: team })
    await agentConversations().deleteMany({ sessionId: { $in: [BOT, `${BOT}-shared`] } })
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('a board is shared with the team unless it says otherwise', async () => {
    const board = await create(EDITOR)
    const url = `${path}/${board.id}`

    expect(board).toMatchObject({
      visibility: 'team',
      createdBy: EDITOR.toHexString(),
      members: [],
      access: 'edit',
      canShare: true,
      canDelete: true,
    })
    await expect((await request('GET', url, undefined, VIEWER)).json()).resolves.toMatchObject({
      visibility: 'team',
      access: 'view',
      canShare: false,
      canDelete: false,
    })
    for (const actor of [ADMIN, EDITOR, VIEWER]) expect(await listed(actor)).toContain(board.id)
    expect(await status('PATCH', url, { title: 'By admin' }, ADMIN)).toBe(200)
    expect(await status('PATCH', url, { title: 'Denied' }, VIEWER)).toBe(403)
    // Its creator chooses who sees it; an Administrator's role alone does not.
    expect(await status('PATCH', url, { visibility: 'private' }, ADMIN)).toBe(403)
    expect(await status('DELETE', url, undefined, ADMIN)).toBe(204)
  })

  test('a board saved before visibility existed stays the team’s, held by Administrators', async () => {
    const _id = new ObjectId()
    const now = new Date()

    await boards().insertOne({
      _id,
      teamId: team,
      title: 'Legacy',
      html: '',
      botId: null,
      items: [],
      createdAt: now,
      updatedAt: now,
    })
    const url = `${path}/${_id.toHexString()}`

    await expect((await request('GET', url, undefined, VIEWER)).json()).resolves.toMatchObject({
      visibility: 'team',
      createdBy: null,
      access: 'view',
    })
    expect(await status('PATCH', url, { title: 'Still editable' }, EDITOR)).toBe(200)
    expect(await status('PATCH', url, { visibility: 'private' }, EDITOR)).toBe(403)
    const taken = await request('PATCH', url, { visibility: 'private' }, ADMIN)

    expect(taken.status).toBe(200)
    await expect(taken.json()).resolves.toMatchObject({
      visibility: 'private',
      createdBy: ADMIN.toHexString(),
      canShare: true,
    })
    expect(await status('GET', url, undefined, EDITOR)).toBe(404)
  })

  test('a private board is hidden from everyone but its creator, on every route', async () => {
    const board = await create(EDITOR, { visibility: 'private' })
    const url = `${path}/${board.id}`
    const added = await request('POST', `${url}/items`, { data: { status: 'open' } }, EDITOR)
    const { id } = (await added.json()) as { id: string }

    expect(board).toMatchObject({ visibility: 'private', access: 'edit', canShare: true })
    expect(added.status).toBe(201)
    expect(await listed(EDITOR)).toContain(board.id)
    for (const other of [ADMIN, VIEWER]) {
      expect(await listed(other)).not.toContain(board.id)
      for (const [method, target, body] of [
        ['GET', url, undefined],
        ['GET', `${url}/items`, undefined],
        ['GET', `${url}/items/${id}`, undefined],
        ['GET', `${url}/runners`, undefined],
        ['PATCH', url, { title: 'Denied' }],
        ['PATCH', url, { visibility: 'team' }],
        ['POST', `${url}/items`, { data: {} }],
        ['PATCH', `${url}/items/${id}`, { version: 1, data: {} }],
        ['DELETE', `${url}/items/${id}`, { version: 1 }],
        ['PUT', `${url}/pin`, undefined],
        ['DELETE', `${url}/pin`, undefined],
        ['PUT', `${url}/position`, { before: null }],
        ['DELETE', url, undefined],
      ] as const) {
        const response = await request(method, target, body, other)

        expect([method, target, response.status]).toEqual([method, target, 404])
        await expect(response.json()).resolves.toMatchObject({ error: { code: 'board_not_found' } })
      }
    }
    await expect(
      (await request('GET', `${url}/items/${id}`, undefined, EDITOR)).json(),
    ).resolves.toMatchObject({ id, version: 1 })
    // Another member's move cannot name it as the place to land.
    const mine = await create(ADMIN)

    expect(await status('PUT', `${path}/${mine.id}/position`, { before: board.id }, ADMIN)).toBe(
      409,
    )
  })

  test('a Viewer who holds a team board cannot change who sees it', async () => {
    const _id = new ObjectId()
    const now = new Date()

    await boards().insertOne({
      _id,
      teamId: team,
      title: 'Held by a Viewer',
      html: '',
      botId: null,
      items: [],
      visibility: 'team',
      createdBy: VIEWER.toHexString(),
      createdAt: now,
      updatedAt: now,
    })
    const url = `${path}/${_id.toHexString()}`

    await expect((await request('GET', url, undefined, VIEWER)).json()).resolves.toMatchObject({
      visibility: 'team',
      access: 'view',
      canShare: false,
      canDelete: false,
    })
    expect(await status('PATCH', url, { visibility: 'private' }, VIEWER)).toBe(403)
    expect(await status('PATCH', url, { visibility: 'members', members: [] }, VIEWER)).toBe(403)
    expect(await status('GET', url, undefined, EDITOR)).toBe(200)

    const mine = await create(EDITOR)
    const taken = await request('PATCH', `${path}/${mine.id}`, { visibility: 'private' }, EDITOR)

    expect(taken.status).toBe(200)
    await expect(taken.json()).resolves.toMatchObject({ visibility: 'private', canShare: true })
  })

  test('a member of any role creates a private board; the team’s takes a write role', async () => {
    expect(await status('POST', path, { title: 'Denied', html: '' }, VIEWER)).toBe(403)
    const board = await create(VIEWER, { visibility: 'private' })
    const url = `${path}/${board.id}`

    expect(await status('PATCH', url, { title: 'Mine' }, VIEWER)).toBe(200)
    expect(await status('PATCH', url, { visibility: 'team' }, VIEWER)).toBe(403)
    expect(await status('PATCH', url, { visibility: 'members', members: [] }, VIEWER)).toBe(200)
    expect(await status('DELETE', url, undefined, VIEWER)).toBe(204)
  })

  test('named members read, and only those granted edit change the board', async () => {
    const members = [grant(ADMIN, 'view'), grant(WRITER, 'edit')]
    const board = await create(EDITOR, { visibility: 'members', members })
    const url = `${path}/${board.id}`

    expect(board).toMatchObject({ visibility: 'members', members, canShare: true })
    await expect((await request('GET', url, undefined, ADMIN)).json()).resolves.toMatchObject({
      members,
      access: 'view',
      canShare: false,
    })
    // A named editor changes the board, yet only its holder shares or deletes it.
    await expect((await request('GET', url, undefined, WRITER)).json()).resolves.toMatchObject({
      access: 'edit',
      canShare: false,
      canDelete: false,
    })
    for (const member of [ADMIN, WRITER]) expect(await listed(member)).toContain(board.id)
    // View: every read, no write, whatever the team role.
    expect(await status('GET', `${url}/items`, undefined, ADMIN)).toBe(200)
    expect(await status('POST', `${url}/items`, { data: {} }, ADMIN)).toBe(403)
    expect(await status('PATCH', url, { title: 'Denied' }, ADMIN)).toBe(403)
    expect(await status('PUT', `${url}/pin`, undefined, ADMIN)).toBe(403)
    // Edit: the page and its items, not who sees it, and not its removal.
    expect(await status('POST', `${url}/items`, { data: {} }, WRITER)).toBe(201)
    expect(await status('PATCH', url, { title: 'By a named member' }, WRITER)).toBe(200)
    for (const member of [ADMIN, WRITER]) {
      expect(await status('PATCH', url, { visibility: 'team' }, member)).toBe(403)
      expect(await status('PATCH', url, { members: [] }, member)).toBe(403)
      expect(await status('DELETE', url, undefined, member)).toBe(403)
    }
    // Dropping a member takes the board away from them at once.
    const narrowed = await request('PATCH', url, { members: [grant(WRITER, 'view')] }, EDITOR)

    expect(narrowed.status).toBe(200)
    await expect(narrowed.json()).resolves.toMatchObject({ members: [grant(WRITER, 'view')] })
    expect(await status('GET', url, undefined, ADMIN)).toBe(404)
    expect(await status('POST', `${url}/items`, { data: {} }, WRITER)).toBe(403)
    // Back with the team, the list of members is gone and roles apply again.
    const shared = await request('PATCH', url, { visibility: 'team' }, EDITOR)

    await expect(shared.json()).resolves.toMatchObject({ visibility: 'team', members: [] })
    expect(await status('PATCH', url, { title: 'By admin' }, ADMIN)).toBe(200)
    expect(await status('PATCH', url, { title: 'Denied' }, VIEWER)).toBe(403)
    await expect(boards().findOne({ _id: new ObjectId(board.id) })).resolves.not.toHaveProperty(
      'members',
    )
  })

  test('an edit grant does not lift a team Viewer: they read the board and change nothing', async () => {
    const members = [grant(VIEWER, 'edit')]
    const board = await create(EDITOR, { visibility: 'members', members })
    const url = `${path}/${board.id}`

    // The grant is stored as given; the cap applies when access is checked.
    expect(board).toMatchObject({ visibility: 'members', members })
    await expect((await request('GET', url, undefined, VIEWER)).json()).resolves.toMatchObject({
      access: 'view',
      canShare: false,
      canDelete: false,
    })
    expect(await listed(VIEWER)).toContain(board.id)
    expect(await status('GET', `${url}/items`, undefined, VIEWER)).toBe(200)
    expect(await status('POST', `${url}/items`, { data: {} }, VIEWER)).toBe(403)
    expect(await status('PATCH', url, { title: 'Denied' }, VIEWER)).toBe(403)
    expect(await status('PUT', `${url}/pin`, undefined, VIEWER)).toBe(403)
    expect(await status('DELETE', url, undefined, VIEWER)).toBe(403)
  })

  test('saving an artifact again updates only a Board its saver can edit', async () => {
    const source = { sessionId: `${BOT}-shared`, artifactId: 'tracker' }
    const now = new Date()

    // A chat every member of the team can read.
    await agentConversations().insertOne({
      teamId: team,
      sessionId: source.sessionId,
      userId: EDITOR.toHexString(),
      kind: 'channel',
      generalAccess: 'view',
      title: 'Shared chat',
      firstMessage: '',
      messageCount: 0,
      createdAt: now,
      lastActiveAt: now,
    })
    const save = async (actor: ObjectId, html: string) => {
      const body = { title: 'Tracker', html, source, visibility: 'private' }
      const response = await request('POST', path, body, actor)
      const board = (await response.json()) as { id: string; html?: string }

      return { status: response.status, id: board.id, html: board.html }
    }
    const mine = await save(EDITOR, 'v1')
    // Another member's save neither changes the private Board nor learns of it.
    const theirs = await save(WRITER, 'w1')

    expect([mine.status, theirs.status]).toEqual([201, 201])
    expect(theirs.id).not.toBe(mine.id)
    expect((await boards().findOne({ _id: new ObjectId(mine.id) }))?.html).toBe('v1')
    // Each later save lands on its saver's own Board, whichever was saved last.
    expect(await save(EDITOR, 'v2')).toEqual({ status: 200, id: mine.id, html: 'v2' })
    expect(await save(WRITER, 'w2')).toEqual({ status: 200, id: theirs.id, html: 'w2' })
    expect(await save(EDITOR, 'v3')).toEqual({ status: 200, id: mine.id, html: 'v3' })
    expect(await listed(VIEWER)).not.toContain(mine.id)
  })

  test('members must be other current members of the team, each named once', async () => {
    const board = await create(EDITOR, { visibility: 'private' })
    const url = `${path}/${board.id}`

    for (const body of [
      { visibility: 'members', members: [grant(GONE, 'view')] },
      { visibility: 'members', members: [grant(EDITOR, 'edit')] },
      { visibility: 'members', members: [grant(ADMIN, 'view'), grant(ADMIN, 'edit')] },
      { visibility: 'members', members: [{ userId: 'nobody', access: 'view' }] },
      { visibility: 'members', members: [{ userId: ADMIN.toHexString(), access: 'own' }] },
      // A private or team board lists nobody.
      { members: [grant(ADMIN, 'view')] },
      { visibility: 'team', members: [grant(ADMIN, 'view')] },
    ]) {
      expect([body, await status('PATCH', url, body, EDITOR)]).toEqual([body, 400])
      expect(await status('POST', path, { title: 'Denied', html: '', ...body }, EDITOR)).toBe(400)
    }
    await expect((await request('GET', url, undefined, EDITOR)).json()).resolves.toMatchObject({
      visibility: 'private',
      members: [],
    })
  })

  test('an Administrator takes over the board of someone no longer in the team', async () => {
    const _id = new ObjectId()
    const now = new Date()

    await boards().insertOne({
      _id,
      teamId: team,
      title: 'Left behind',
      html: '',
      botId: null,
      items: [],
      createdBy: GONE.toHexString(),
      visibility: 'private',
      createdAt: now,
      updatedAt: now,
    })
    const url = `${path}/${_id.toHexString()}`

    for (const other of [EDITOR, VIEWER]) {
      expect(await listed(other)).not.toContain(_id.toHexString())
      expect(await status('GET', url, undefined, other)).toBe(404)
    }
    expect(await listed(ADMIN)).toContain(_id.toHexString())
    await expect((await request('GET', url, undefined, ADMIN)).json()).resolves.toMatchObject({
      visibility: 'private',
      access: 'edit',
      canShare: true,
    })
    const shared = await request('PATCH', url, { visibility: 'team' }, ADMIN)

    await expect(shared.json()).resolves.toMatchObject({
      visibility: 'team',
      createdBy: ADMIN.toHexString(),
    })
    expect(await status('GET', url, undefined, VIEWER)).toBe(200)
  })

  test('a Bot reaches only the boards its owner can', async () => {
    const [own, hidden, viewOnly] = await Promise.all([
      create(EDITOR, { visibility: 'private' }),
      create(ADMIN, { visibility: 'private' }),
      create(ADMIN, { visibility: 'members', members: [grant(EDITOR, 'view')] }),
    ])
    const token = await mintPreviewMcpToken({
      userId: EDITOR.toHexString(),
      sessionId: BOT,
      teamId: team,
      apiOrigin: 'https://backend.test',
    })
    const asBot = (method: string, url: string, body?: object) =>
      app.request(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    const list = (await (await asBot('GET', path)).json()) as { boards: Shared[] }
    const ids = list.boards.map(({ id }) => id)

    expect(ids).toContain(own.id)
    expect(ids).toContain(viewOnly.id)
    expect(ids).not.toContain(hidden.id)
    expect((await asBot('GET', `${path}/${hidden.id}`)).status).toBe(404)
    expect((await asBot('POST', `${path}/${hidden.id}/items`, { data: {} })).status).toBe(404)
    expect((await asBot('GET', `${path}/${viewOnly.id}/items`)).status).toBe(200)
    expect((await asBot('POST', `${path}/${viewOnly.id}/items`, { data: {} })).status).toBe(403)
    expect((await asBot('POST', `${path}/${own.id}/items`, { data: {} })).status).toBe(201)
    const made = await asBot('POST', path, { title: 'By Bot', html: '', visibility: 'private' })

    expect(made.status).toBe(201)
    await expect(made.json()).resolves.toMatchObject({
      visibility: 'private',
      createdBy: EDITOR.toHexString(),
    })
  })

  test('deleting a folder leaves the boards its caller cannot see at the top level', async () => {
    const folders = `/teams/${team}/board-folders`
    const made = await request('POST', folders, { name: `Folder ${team}` }, EDITOR)
    const { id: folderId } = (await made.json()) as { id: string }
    const hidden = await create(ADMIN, { visibility: 'private', folderId })
    const seen = await create(ADMIN, { folderId })

    expect(await status('DELETE', `${folders}/${folderId}`, undefined, EDITOR)).toBe(409)
    expect(await status('PATCH', `${path}/${seen.id}`, { folderId: null }, EDITOR)).toBe(200)
    expect(await status('DELETE', `${folders}/${folderId}`, undefined, EDITOR)).toBe(204)
    const kept = await boards().findOne({ _id: new ObjectId(hidden.id) })

    expect(kept).toMatchObject({ folderId: null, visibility: 'private' })
    expect(kept?.deletedAt).toBeUndefined()
  })

  test('the team stream names a board only to those who can read it', async () => {
    const [hidden, open] = await Promise.all([
      create(EDITOR, { visibility: 'private' }),
      create(EDITOR),
    ])
    const { seen, until, stop } = await watchStream(ADMIN)

    try {
      // The cursor starts asynchronously: write to both until the readable one arrives.
      await until(open.id, async (attempt) => {
        const update = { title: `Updated ${String(attempt)}` }

        expect(await status('PATCH', `${path}/${hidden.id}`, update, EDITOR)).toBe(200)
        expect(await status('PATCH', `${path}/${open.id}`, update, EDITOR)).toBe(200)
      })
      expect(seen).not.toContain(hidden.id)
      // A change to who sees a board reaches the whole team, so those who lost it drop it.
      await until(hidden.id, async (attempt) => {
        await request(
          'PATCH',
          `${path}/${hidden.id}`,
          { visibility: 'members', members: attempt % 2 ? [] : [grant(VIEWER, 'view')] },
          EDITOR,
        )
      })
      expect(await status('GET', `${path}/${hidden.id}`, undefined, ADMIN)).toBe(404)
    } finally {
      await stop()
    }
  })

  test('the team stream tells Administrators of a board whose creator left', async () => {
    const [left, kept] = [new ObjectId(), new ObjectId()]
    const now = new Date()
    const board = (_id: ObjectId, createdBy: ObjectId) => ({
      _id,
      teamId: team,
      title: 'Left behind',
      html: '',
      botId: null,
      items: [],
      createdBy: createdBy.toHexString(),
      visibility: 'private' as const,
      createdAt: now,
      updatedAt: now,
    })

    await boards().insertMany([board(left, GONE), board(kept, EDITOR)])
    const { seen, until, stop } = await watchStream(ADMIN)

    try {
      // A title change is not a sharing change, so only those who read the board hear of it.
      await until(left.toHexString(), async (attempt) => {
        const $set = { title: `Still left ${String(attempt)}` }

        await boards().updateOne({ _id: kept }, { $set })
        await boards().updateOne({ _id: left }, { $set })
      })
      expect(seen).not.toContain(kept.toHexString())
    } finally {
      await stop()
    }
  })
})
