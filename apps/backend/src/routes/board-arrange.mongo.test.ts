import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { compareOrder } from '@/lib/agent/board-order-placement'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { boardFolders, ensureBoardFolderIndexes } from '@/models/board-folders'
import { boardOrderLocks } from '@/models/board-order-locks'
import { boards, ensureBoardIndexes } from '@/models/boards'

import { boardArrangeRoutes } from './board-arrange'
import { boardFoldersRoutes } from './board-folders'
import { boardsRoutes } from './boards'
import { teamAgentChanges } from './teams/agent-changes'

import type { OrderEntry } from '@/lib/agent/board-order-placement'
import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const VIEWER = new ObjectId()
const OUTSIDER = new ObjectId()
const path = `/teams/${TEAM.toHexString()}/boards`
const folderPath = `/teams/${TEAM.toHexString()}/board-folders`
const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? EDITOR.toHexString())
  await next()
})
scoped.use('*', requireTeamMember())
scoped.route('/board-folders', boardFoldersRoutes)
scoped.route('/boards', boardArrangeRoutes)
scoped.route('/boards', boardsRoutes)
scoped.get('/agent-changes', teamAgentChanges)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

type Summary = {
  id: string
  position: number | null
  pinnedAt: string | null
  folderId: string | null
}

function request(method: string, url: string, body?: object, actor = EDITOR) {
  return app.request(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': actor.toHexString() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

async function created(url: string, body: object) {
  const response = await request('POST', url, body)

  expect(response.status).toBe(201)

  return (await response.json()) as { id: string }
}

type FolderRow = { id: string; name: string; position: number | null }
type BoardRow = Summary & { title: string }

const entry = (id: string, kind: OrderEntry['kind'], label: string, position: number | null) =>
  ({ id, kind, label, ...(position === null ? {} : { position }) }) satisfies OrderEntry

/** The top level as a client lays it out, by the documented order. */
async function topLevel() {
  const boardList = (await (await request('GET', path)).json()) as { boards: BoardRow[] }
  const folderList = (await (await request('GET', folderPath)).json()) as { folders: FolderRow[] }
  const rows = [
    ...folderList.folders.map((f) => entry(f.id, 'folder', f.name, f.position)),
    ...boardList.boards
      .filter((b) => !b.folderId)
      .map((b) => entry(b.id, 'board', b.title, b.position)),
  ]

  return rows.toSorted(compareOrder).map((row) => row.label)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team Board order and pins on MongoDB', () => {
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
  })

  afterAll(async () => {
    const ids = [TEAM.toHexString(), OTHER_TEAM.toHexString()]

    await boardFolders().deleteMany({ teamId: { $in: ids } })
    await boards().deleteMany({ teamId: { $in: ids } })
    await boardOrderLocks().deleteMany({ _id: { $in: ids } })
    await teams().deleteMany({ _id: { $in: [TEAM, OTHER_TEAM] } })
    await closeDb()
  })

  test('legacy boards and folders keep the default order until moved, then follow it', async () => {
    const now = new Date()

    await boards().insertMany(
      ['Gamma', 'Alpha'].map((title) => ({
        _id: new ObjectId(),
        teamId: TEAM.toHexString(),
        title,
        html: '',
        items: [],
        botId: null,
        createdAt: now,
        updatedAt: now,
      })),
    )
    const plans = await created(folderPath, { name: 'Plans' })
    const beta = await created(path, { title: 'Beta', html: '' })

    expect(await topLevel()).toEqual(['Plans', 'Alpha', 'Beta', 'Gamma'])
    const moved = await request('PUT', `${path}/${beta.id}/position`, { before: plans.id })

    expect(moved.status).toBe(200)
    await expect(moved.json()).resolves.toMatchObject({ id: beta.id, folderId: null })
    expect(await topLevel()).toEqual(['Beta', 'Plans', 'Alpha', 'Gamma'])
    expect(
      (await request('PUT', `${folderPath}/${plans.id}/position`, { before: null })).status,
    ).toBe(200)
    expect(await topLevel()).toEqual(['Beta', 'Alpha', 'Gamma', 'Plans'])
    await created(path, { title: 'Aardvark', html: '' })
    expect(await topLevel()).toEqual(['Beta', 'Alpha', 'Gamma', 'Plans', 'Aardvark'])
  })

  test('a board is placed inside a folder in one move, and leaves its position on PATCH', async () => {
    const folder = await created(folderPath, { name: 'Inside' })
    const first = await created(path, { title: 'First', html: '', folderId: folder.id })
    const loose = await created(path, { title: 'Loose', html: '' })
    const into = await request('PUT', `${path}/${loose.id}/position`, {
      folderId: folder.id,
      before: first.id,
    })

    expect(into.status).toBe(200)
    const placed = (await into.json()) as Summary
    const anchor = (await (await request('GET', `${path}/${first.id}`)).json()) as Summary

    expect(placed.folderId).toBe(folder.id)
    expect(placed.position).toBeLessThan(anchor.position ?? 0)
    expect((await request('DELETE', `${folderPath}/${folder.id}`)).status).toBe(409)
    const out = await request('PATCH', `${path}/${loose.id}`, { folderId: null })

    await expect(out.json()).resolves.toMatchObject({ folderId: null, position: null })
  })

  test('anchors outside the scope, stale moves and other teams are refused', async () => {
    const folder = await created(folderPath, { name: 'Elsewhere' })
    const inside = await created(path, { title: 'Inside', html: '', folderId: folder.id })
    const top = await created(path, { title: 'Top', html: '' })
    const url = `${path}/${top.id}/position`

    expect((await request('PUT', url, { before: inside.id })).status).toBe(409)
    expect((await request('PUT', url, { before: top.id })).status).toBe(400)
    expect((await request('PUT', url, { before: new ObjectId().toHexString() })).status).toBe(409)
    expect((await request('PUT', url, { before: 'nope' })).status).toBe(400)
    expect(
      (
        await request('PUT', url.replace(TEAM.toHexString(), OTHER_TEAM.toHexString()), {
          before: null,
        })
      ).status,
    ).toBe(404)
    expect(
      (await request('PUT', url, { before: null, folderId: new ObjectId().toHexString() })).status,
    ).toBe(404)
  })

  test('only editors and administrators arrange or pin; viewers read the result', async () => {
    const board = await created(path, { title: 'Pinned', html: '' })
    const folder = await created(folderPath, { name: 'Viewer folder' })
    const pin = `${path}/${board.id}/pin`

    expect((await request('PUT', pin, undefined, VIEWER)).status).toBe(403)
    expect((await request('DELETE', pin, undefined, VIEWER)).status).toBe(403)
    expect(
      (await request('PUT', `${path}/${board.id}/position`, { before: null }, VIEWER)).status,
    ).toBe(403)
    expect(
      (await request('PUT', `${folderPath}/${folder.id}/position`, { before: null }, VIEWER))
        .status,
    ).toBe(403)
    expect((await request('PUT', pin, undefined, OUTSIDER)).status).toBe(403)
    const pinned = (await (await request('PUT', pin, undefined, ADMIN)).json()) as Summary

    expect(pinned.pinnedAt).not.toBeNull()
    const again = (await (await request('PUT', pin)).json()) as Summary

    expect(again.pinnedAt).toBe(pinned.pinnedAt)
    const seen = (await (await request('GET', path, undefined, VIEWER)).json()) as {
      boards: Summary[]
    }

    expect(seen.boards.find(({ id }) => id === board.id)?.pinnedAt).toBe(pinned.pinnedAt)
    await expect((await request('DELETE', pin)).json()).resolves.toMatchObject({ pinnedAt: null })
    expect((await request('DELETE', `${path}/${board.id}`)).status).toBe(204)
    expect((await request('PUT', pin)).status).toBe(404)
  })

  test('concurrent moves in one scope each land, without sharing a position', async () => {
    const folder = await created(folderPath, { name: 'Race' })
    const ids = await Promise.all(
      ['One', 'Two', 'Three', 'Four'].map(
        async (title) => (await created(path, { title, html: '', folderId: folder.id })).id,
      ),
    )
    const results = await Promise.all(
      ids.slice(1).map((id) => request('PUT', `${path}/${id}/position`, { before: ids[0] })),
    )

    expect(results.map(({ status }) => status)).toEqual([200, 200, 200])
    const listed = (await (await request('GET', path)).json()) as { boards: Summary[] }
    const positions = listed.boards
      .filter(({ folderId }) => folderId === folder.id)
      .map(({ position }) => position)

    expect(positions.every((position) => typeof position === 'number')).toBe(true)
    expect(new Set(positions).size).toBe(4)
  })

  test('moving a folder and pinning a board reach readers as change events', async () => {
    const folder = await created(folderPath, { name: 'Streamed' })
    const board = await created(path, { title: 'Streamed board', html: '' })
    const sse = await request('GET', path.replace(/boards$/u, 'agent-changes'), undefined, VIEWER)

    if (!sse.body) throw new Error('Missing SSE response')
    const reader = sse.body.getReader()
    const seen = new Set<string>()
    const until = async (line: string, act: () => Response | Promise<Response>) => {
      for (let i = 0; i < 8 && !seen.has(line); i += 1) {
        expect((await act()).status).toBe(200)
        const deadline = Bun.sleep(300).then(() => null)

        for (;;) {
          const chunk = await Promise.race([reader.read(), deadline])

          if (!chunk || chunk.done) break
          for (const event of new TextDecoder().decode(chunk.value).split('\n\n')) seen.add(event)
          if (seen.has(line)) break
        }
      }

      return seen.has(line)
    }

    try {
      const folderEvent = `event: board-folder-change\ndata: ${JSON.stringify({ folderId: folder.id })}`
      const boardEvent = `event: board-change\ndata: ${JSON.stringify({ boardId: board.id })}`
      let pinned = false

      expect(
        await until(folderEvent, () =>
          request('PUT', `${folderPath}/${folder.id}/position`, { before: null }),
        ),
      ).toBe(true)
      expect(
        await until(boardEvent, () => {
          pinned = !pinned

          return request(pinned ? 'PUT' : 'DELETE', `${path}/${board.id}/pin`)
        }),
      ).toBe(true)
    } finally {
      await reader.cancel()
    }
  })
})
