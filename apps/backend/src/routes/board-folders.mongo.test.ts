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

const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const VIEWER = new ObjectId()
const OUTSIDER = new ObjectId()
const BOT = `board-test-${TEAM.toHexString()}`
const path = `/teams/${TEAM.toHexString()}/boards`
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

function request(method: string, url: string, body?: object, actor = EDITOR) {
  return app.request(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': actor.toHexString() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

const folderPath = path.replace(/boards$/u, 'board-folders')
const other = (url: string) => url.replace(TEAM.toHexString(), OTHER_TEAM.toHexString())

async function folder(name: string, url = folderPath) {
  const response = await request('POST', url, { name })

  expect(response.status).toBe(201)

  return (await response.json()) as { id: string }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team Board folders on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    await ensureBoardIndexes()
    await ensureBoardFolderIndexes()
    const now = new Date()

    await teams().insertMany(
      [TEAM, OTHER_TEAM].map((id) => ({
        _id: id,
        name: 'Acme test team',
        avatarUrl: '',
        ownerID: ADMIN,
        contactEmails: [],
        members: [
          { userId: ADMIN, role: 'ADMINISTRATOR', joinedAt: now },
          { userId: EDITOR, role: 'EDITOR', joinedAt: now },
          { userId: VIEWER, role: 'VIEWER', joinedAt: now },
        ],
        createdAt: now,
        updatedAt: now,
      })),
    )
    await agentConversations().insertOne({
      teamId: TEAM.toHexString(),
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
    await boardFolders().deleteMany({
      teamId: { $in: [TEAM.toHexString(), OTHER_TEAM.toHexString()] },
    })
    await boards().deleteMany({ teamId: { $in: [TEAM.toHexString(), OTHER_TEAM.toHexString()] } })
    await agentConversations().deleteMany({ sessionId: BOT })
    await teams().deleteMany({ _id: { $in: [TEAM, OTHER_TEAM] } })
    await closeDb()
  })

  test('names are unique within a team and mutations require an editor', async () => {
    const { id } = await folder('Planning')
    const url = `${folderPath}/${id}`

    await folder('planning', other(folderPath))
    expect((await request('POST', folderPath, { name: ' PLANNING ' })).status).toBe(409)
    const another = await folder('Reviews')

    expect(
      (await request('PATCH', `${folderPath}/${another.id}`, { name: 'Planning' })).status,
    ).toBe(409)
    expect((await request('PATCH', url, { name: 'Roadmap' }, ADMIN)).status).toBe(200)
    expect((await request('GET', folderPath, undefined, OUTSIDER)).status).toBe(403)
    const visible = await request('GET', folderPath, undefined, VIEWER)

    expect(visible.status).toBe(200)
    await expect(visible.json()).resolves.toMatchObject({
      folders: expect.arrayContaining([expect.objectContaining({ id, name: 'Roadmap' })]),
    })
    expect((await request('POST', folderPath, { name: 'Viewer' }, VIEWER)).status).toBe(403)
    expect((await request('PATCH', url, { name: 'Viewer' }, VIEWER)).status).toBe(403)
    expect((await request('DELETE', url, undefined, VIEWER)).status).toBe(403)
    expect((await request('PATCH', other(url), { name: 'Other' })).status).toBe(404)
    expect((await request('DELETE', other(url))).status).toBe(404)

    const token = await mintPreviewMcpToken({
      userId: EDITOR.toHexString(),
      sessionId: BOT,
      teamId: TEAM.toHexString(),
      apiOrigin: 'https://backend.test',
    })
    const viaAgent = await app.request(folderPath, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Agent folder' }),
    })

    expect(viaAgent.status).toBe(201)
  })

  test('legacy boards read at top level and explicit null clears placement', async () => {
    const now = new Date()
    const _id = new ObjectId()
    const url = `${path}/${_id.toHexString()}`
    const { id } = await folder('Placement')
    const folderUrl = `${folderPath}/${id}`

    await boards().insertOne({
      _id,
      teamId: TEAM.toHexString(),
      title: 'Legacy',
      html: '',
      items: [],
      botId: null,
      createdAt: now,
      updatedAt: now,
    })
    await expect((await request('GET', url)).json()).resolves.toMatchObject({ folderId: null })
    await expect((await request('GET', path)).json()).resolves.toMatchObject({
      boards: expect.arrayContaining([
        expect.objectContaining({ id: _id.toHexString(), folderId: null }),
      ]),
    })
    const foreignFolder = await folder('Other placement', other(folderPath))

    expect((await request('PATCH', url, { folderId: foreignFolder.id })).status).toBe(404)
    expect(
      (await request('POST', other(path), { title: 'Other', html: '', folderId: id })).status,
    ).toBe(404)
    expect((await request('PATCH', url, { folderId: id }, VIEWER)).status).toBe(403)
    const placed = await request('PATCH', url, { folderId: id.toUpperCase() })

    expect(placed.status).toBe(200)
    await expect(placed.json()).resolves.toMatchObject({ folderId: id })
    await expect((await request('PATCH', url, { title: 'Renamed' })).json()).resolves.toMatchObject(
      { folderId: id },
    )
    const occupied = await request('DELETE', folderUrl)

    expect(occupied.status).toBe(409)
    await expect(occupied.json()).resolves.toMatchObject({ error: { code: 'folder_not_empty' } })
    await expect((await request('PATCH', url, { folderId: null })).json()).resolves.toMatchObject({
      folderId: null,
    })
    expect((await request('DELETE', folderUrl)).status).toBe(204)
    expect((await request('GET', url)).status).toBe(200)
    await folder('Placement')
  })

  test('assignment and empty-folder deletion cannot both commit', async () => {
    const { id } = await folder('Concurrent')
    const created = await request('POST', path, { title: 'Moving board', html: '' })
    const { id: boardId } = (await created.json()) as { id: string }
    const url = `${path}/${boardId}`
    const [move, remove] = await Promise.all([
      request('PATCH', url, { folderId: id }),
      request('DELETE', `${folderPath}/${id}`),
    ])

    expect(created.status).toBe(201)
    expect([
      [200, 409],
      [404, 204],
    ]).toContainEqual([move.status, remove.status])
    await expect((await request('GET', url)).json()).resolves.toMatchObject({
      folderId: move.status === 200 ? id : null,
    })
  })

  test('SSE invalidates both clients in the team, including folder deletion', async () => {
    const { id } = await folder('Live')
    const { id: warmupId } = await folder('Warmup')
    const url = `${folderPath}/${id}`
    const sse = path.replace(/boards$/u, 'agent-changes')
    const [one, two] = await Promise.all([
      request('GET', sse),
      request('GET', sse, undefined, VIEWER),
    ])

    expect(one.status).toBe(200)
    expect(two.status).toBe(200)
    if (!one.body || !two.body) throw new Error('Missing SSE response')
    const readers = [one.body.getReader(), two.body.getReader()]
    const readChanges = async (folderId: string) => {
      const expected = `event: board-folder-change\ndata: ${JSON.stringify({ folderId })}\n\n`

      return Promise.all(
        readers.map(async (reader) => {
          for (;;) {
            const chunk = await reader.read()

            if (chunk.done) return false
            if (new TextDecoder().decode(chunk.value) === expected) return true
          }
        }),
      ).then((results) => results.every(Boolean))
    }

    try {
      const observed = readChanges(warmupId)
      let bothReady = false

      for (let i = 0; i < 8; i += 1) {
        expect(
          (await request('PATCH', `${folderPath}/${warmupId}`, { name: `Warmup ${String(i)}` }))
            .status,
        ).toBe(200)
        bothReady = await Promise.race([observed, Bun.sleep(150).then(() => false)])
        if (bothReady) break
      }
      expect(bothReady).toBe(true)
      const deleted = readChanges(id)

      expect((await request('DELETE', url)).status).toBe(204)
      expect(await Promise.race([deleted, Bun.sleep(2000).then(() => false)])).toBe(true)
      expect((await request('PATCH', url, { name: 'After deletion' })).status).toBe(404)
    } finally {
      await Promise.all(readers.map((reader) => reader.cancel()))
    }
  })
})
