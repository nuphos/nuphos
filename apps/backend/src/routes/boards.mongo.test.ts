import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { agentConversations } from '@/lib/agent/db/shared'
import {
  artifactBoardId,
  editableArtifactBoard,
  updateArtifactBoard,
} from '@/lib/agent/board-artifact-source'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { closeDb, connectDb, db } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { requireTeamMember } from '@/middleware/auth'
import { boards, ensureBoardIndexes } from '@/models/boards'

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

const exchange = (method: string, target: string, token: string) =>
  app.request(target, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(method === 'POST' ? { body: JSON.stringify({ title: 'From agent', html: '' }) } : {}),
  })

async function create(actor = EDITOR) {
  const response = await request('POST', path, { title: 'Acme', html: '<h1>Tasks</h1>' }, actor)

  expect(response.status).toBe(201)

  return (await response.json()) as { id: string }
}

/** Board documents MongoDB examined for the operations `run` sends. */
async function boardsExamined(run: () => Promise<unknown>) {
  await db().command({ profile: 0 })
  await db().collection('system.profile').drop()
  await db().command({ profile: 2 })
  try {
    await run()
  } finally {
    await db().command({ profile: 0 })
  }
  // A findOneAndUpdate is recorded with op `command`, a find with op `query`.
  const ops = await db()
    .collection('system.profile')
    .find({ ns: `${db().databaseName}.boards`, docsExamined: { $exists: true } })
    .toArray()

  expect(ops).toHaveLength(1)

  return Number(ops[0]?.docsExamined)
}

const boardEvent = (id: string) =>
  `event: board-change\ndata: ${JSON.stringify({ boardId: id })}\n\n`

describe.skipIf(!process.env.TEST_MONGODB_URI)('team Boards on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    await ensureBoardIndexes()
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
    await boards().deleteMany({ teamId: { $in: [TEAM.toHexString(), OTHER_TEAM.toHexString()] } })
    await agentConversations().deleteMany({ sessionId: { $in: [BOT, `${BOT}-shared`] } })
    await teams().deleteMany({ _id: { $in: [TEAM, OTHER_TEAM] } })
    await closeDb()
  })

  test('roles and team ownership apply to each board and its items', async () => {
    const board = await create(ADMIN)
    const url = `${path}/${board.id}`
    const newItem = await request('POST', `${url}/items`, { data: { status: 'open' } })
    const { id } = (await newItem.json()) as { id: string }
    const other = url.replace(TEAM.toHexString(), OTHER_TEAM.toHexString())

    expect(newItem.status).toBe(201)
    for (const suffix of ['', '/items', `/items/${id}`]) {
      expect((await request('GET', url + suffix, undefined, VIEWER)).status).toBe(200)
      expect((await request('GET', url + suffix, undefined, OUTSIDER)).status).toBe(403)
      expect((await request('GET', other + suffix)).status).toBe(404)
    }
    for (const [method, target, body] of [
      ['POST', path, { title: 'Denied', html: '' }],
      ['PATCH', url, { title: 'Denied' }],
      ['DELETE', url, undefined],
      ['POST', `${url}/items`, { data: {} }],
      ['PATCH', `${url}/items/${id}`, { version: 1, data: {} }],
      ['DELETE', `${url}/items/${id}`, { version: 1 }],
    ] as const) {
      expect((await request(method, target, body, VIEWER)).status).toBe(403)
      if (target !== path) {
        expect(
          (
            await request(
              method,
              target.replace(TEAM.toHexString(), OTHER_TEAM.toHexString()),
              body,
            )
          ).status,
        ).toBe(404)
      }
    }
    const botBoard = { title: 'Board with Bot', html: '', botId: BOT }

    expect((await request('POST', path, botBoard, ADMIN)).status).toBe(404)
    expect((await request('POST', path, botBoard)).status).toBe(201)
    expect(
      (await request('POST', path.replace(TEAM.toHexString(), OTHER_TEAM.toHexString()), botBoard))
        .status,
    ).toBe(404)
    expect((await request('PATCH', url, { botId: BOT }, ADMIN)).status).toBe(404)
    const attached = await request('PATCH', url, { botId: BOT })

    expect(attached.status).toBe(200)
    await expect(attached.json()).resolves.toMatchObject({ botId: BOT })
    expect((await request('PATCH', url, { botId: BOT }, VIEWER)).status).toBe(403)
    expect(
      (await request('PATCH', `${url}/items/${id}`, { version: 1, data: {} }, ADMIN)).status,
    ).toBe(200)
    expect((await request('PATCH', url, { botId: null })).status).toBe(200)
    expect((await request('DELETE', url)).status).toBe(204)
    expect((await request('GET', url)).status).toBe(404)
  })

  test('concurrent edits and deletes compare the exact item and version atomically', async () => {
    const board = await create()
    const url = `${path}/${board.id}/items`
    const initial = { _bsontype: 'ObjectId', fields: ['status', { 'a.b': true }] }
    const add = async () =>
      (await (await request('POST', url, { data: initial })).json()) as { id: string }
    const [first, second] = await Promise.all([add(), add()])
    const item = `${url}/${first.id}`
    const writes = await Promise.all([
      request('PATCH', item, { version: 1, data: { status: 'first' } }),
      request('PATCH', item, { version: 1, data: { status: 'second' } }),
    ])
    const saved = await writes.find(({ status }) => status === 200)?.json()

    expect(writes.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409])
    expect(saved).toMatchObject({ id: first.id, version: 2 })
    const stale = await request('DELETE', item, { version: 1 })

    expect(stale.status).toBe(409)
    await expect((await request('GET', item)).json()).resolves.toEqual(saved)
    await expect((await request('GET', `${url}/${second.id}`)).json()).resolves.toEqual({
      id: second.id,
      version: 1,
      data: initial,
    })
    expect((await request('DELETE', item, { version: 2 })).status).toBe(204)
    expect((await request('PATCH', item, { version: 2, data: {} })).status).toBe(409)
  })

  test('the list counts each Board runners without reading their scripts', async () => {
    const board = await create()
    const runner = { id: new ObjectId().toHexString(), code: 'x', cadence: null, authoredBy: 'a' }
    const listed = async () => {
      const body = await (await request('GET', path)).json()

      return (body as { boards: { id: string; runnerCount: number }[] }).boards.find(
        (entry) => entry.id === board.id,
      )
    }

    expect((await listed())?.runnerCount).toBe(0)
    await boards().updateOne(
      { _id: new ObjectId(board.id) },
      { $set: { runners: [{ ...runner, createdAt: new Date(), updatedAt: new Date() }] } },
    )
    expect((await listed())?.runnerCount).toBe(1)
    expect(await listed()).not.toHaveProperty('runners')
  })

  test('saving the same artifact again updates its Board instead of adding a copy', async () => {
    const source = { sessionId: BOT, artifactId: 'tracker' }
    const save = (html: string, actor = EDITOR) =>
      request('POST', path, { title: 'Tracker', html, source }, actor)
    const first = await save('<p>v1</p>')
    const board = (await first.json()) as { id: string; source: unknown }

    expect(first.status).toBe(201)
    expect(board.source).toEqual(source)
    await request('PATCH', `${path}/${board.id}`, { title: 'Renamed' })
    await request('POST', `${path}/${board.id}/items`, { data: { done: true } })

    const second = await save('<p>v2</p>')

    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({
      id: board.id,
      title: 'Renamed',
      html: '<p>v2</p>',
      updated: true,
    })
    const items = (await (await request('GET', `${path}/${board.id}/items`)).json()) as {
      items: unknown[]
    }

    expect(items.items).toHaveLength(1)
    // Only someone who can read the chat may name it as a source.
    expect((await save('<p>x</p>', ADMIN)).status).toBe(404)
    expect((await request('DELETE', `${path}/${board.id}`)).status).toBe(204)
    const third = await save('<p>v3</p>')

    expect(third.status).toBe(201)
    expect(((await third.json()) as { id: string }).id).not.toBe(board.id)
  })

  test('finding the Board of an artifact reads none of the team’s other Boards', async () => {
    const teamId = TEAM.toHexString()
    const now = new Date()
    const board = (source?: { sessionId: string; artifactId: string }) => ({
      _id: new ObjectId(),
      teamId,
      title: 'Acme',
      html: '',
      botId: null,
      items: [],
      createdAt: now,
      updatedAt: now,
      ...(source ? { source } : {}),
    })
    const source = { sessionId: BOT, artifactId: 'indexed' }
    const missing = { sessionId: BOT, artifactId: 'never-saved' }
    // Older than the others, so a scan from the newest Board reads them all first.
    const saved = { ...board(source), updatedAt: new Date(0) }

    await boards().insertMany([
      saved,
      ...Array.from({ length: 50 }, () => board()),
      ...Array.from({ length: 50 }, (_, i) =>
        board({ sessionId: BOT, artifactId: `other-${String(i)}` }),
      ),
    ])
    const member = EDITOR.toHexString()
    const editor = { userId: member, role: 'EDITOR' as const }
    const examined = {
      findMissing: await boardsExamined(() => artifactBoardId(teamId, missing)),
      findSaved: await boardsExamined(() => artifactBoardId(teamId, source)),
      findReadable: await boardsExamined(() => artifactBoardId(teamId, source, member)),
      editMissing: await boardsExamined(() => editableArtifactBoard(teamId, missing, editor)),
      editSaved: await boardsExamined(() => editableArtifactBoard(teamId, source, editor)),
    }

    expect(examined).toEqual({
      findMissing: 0,
      findSaved: 1,
      findReadable: 1,
      editMissing: 0,
      editSaved: 1,
    })
    // The page is then put on the Board by its id.
    await updateArtifactBoard(teamId, saved._id, 'v2')
    expect((await boards().findOne({ _id: saved._id }))?.html).toBe('v2')
  })

  test('a conversation bearer can create and read Boards in its own team', async () => {
    const mint = (credentialLimit?: Record<string, string[]>) =>
      mintPreviewMcpToken({
        userId: EDITOR.toHexString(),
        sessionId: BOT,
        teamId: TEAM.toHexString(),
        apiOrigin: 'https://backend.test',
        credentialLimit,
      })
    const token = await mint()
    const response = await exchange('POST', path, token)
    const board = (await response.json()) as { id: string }

    expect(response.status).toBe(201)
    expect((await exchange('GET', `${path}/${board.id}`, token)).status).toBe(200)
    expect(
      (await exchange('GET', path.replace(TEAM.toHexString(), OTHER_TEAM.toHexString()), token))
        .status,
    ).toBe(403)
    expect((await exchange('GET', path, await mint({}))).status).toBe(403)
  })

  test('the bundled Boards skill script calls the canonical API with a conversation token', async () => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })

    try {
      const token = await mintPreviewMcpToken({
        userId: EDITOR.toHexString(),
        sessionId: BOT,
        teamId: TEAM.toHexString(),
        apiOrigin: server.url.origin,
      })
      const script = new URL(
        '../lib/agent/builtin-skills/skills/nuphos-boards/scripts/boards-api.sh',
        import.meta.url,
      )
      const child = Bun.spawn(
        [
          'bash',
          fileURLToPath(script),
          TEAM.toHexString(),
          'POST',
          '',
          JSON.stringify({ title: 'From built-in skill', html: '<p>Acme</p>' }),
        ],
        {
          env: { ...process.env, NUPHOS_TOKEN: token },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )
      const [code, output, error] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])

      expect(error).toBe('')
      expect(code).toBe(0)
      expect(JSON.parse(output)).toMatchObject({
        title: 'From built-in skill',
        html: '<p>Acme</p>',
      })
    } finally {
      await server.stop(true)
    }
  })

  test('team SSE scopes board events by team and conversation tokens receive only boards', async () => {
    const board = await create()
    const otherPath = path.replace(TEAM.toHexString(), OTHER_TEAM.toHexString())
    const otherBoard = (await (
      await request('POST', otherPath, {
        title: 'Other team',
        html: '',
      })
    ).json()) as { id: string }
    const streamPath = `/teams/${TEAM.toHexString()}/agent-changes`
    const token = await mintPreviewMcpToken({
      userId: EDITOR.toHexString(),
      sessionId: BOT,
      teamId: TEAM.toHexString(),
      apiOrigin: 'https://backend.test',
    })
    const chatId = `${BOT}-shared`
    const now = new Date()

    await agentConversations().insertOne({
      sessionId: chatId,
      userId: EDITOR.toHexString(),
      teamId: TEAM.toHexString(),
      kind: 'channel',
      generalAccess: 'view',
      title: 'Shared chat',
      firstMessage: '',
      messageCount: 0,
      createdAt: now,
      lastActiveAt: now,
    })
    const responses = await Promise.all([
      request('GET', streamPath, undefined, VIEWER),
      request(
        'GET',
        streamPath.replace(TEAM.toHexString(), OTHER_TEAM.toHexString()),
        undefined,
        VIEWER,
      ),
      exchange('GET', streamPath, token),
    ])
    const readers = responses.map((response) => {
      expect(response.status).toBe(200)
      if (!response.body) throw new Error('Missing SSE body')

      return response.body.getReader()
    })
    const [viewer, other, agent] = readers as [
      (typeof readers)[number],
      (typeof readers)[number],
      (typeof readers)[number],
    ]
    const nextData = async (reader: typeof viewer) => {
      for (;;) {
        const chunk = await reader.read()

        if (chunk.done) return null
        const message = new TextDecoder().decode(chunk.value)

        if (message.includes('data: ')) return message
      }
    }

    try {
      const chat = nextData(viewer)
      const forAgent = nextData(agent)
      const forOther = nextData(other)
      const chatRevision = new Date()

      // The first cursor starts asynchronously. Retry until the regular stream sees a chat event
      // that the conversation principal would also have permission to read.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await agentConversations().updateOne(
          { sessionId: chatId },
          {
            $set: { transcriptUpdatedAt: new Date(chatRevision.getTime() + attempt) },
          },
        )
        const message = await Promise.race([chat, Bun.sleep(250)])

        if (message) break
        if (attempt === 3) throw new Error('No chat event received')
      }
      expect(await chat).toContain(`"sessionId":"${chatId}"`)

      const forViewer = nextData(viewer)

      const events = Promise.all([forViewer, forAgent, forOther])

      for (let attempt = 0; attempt < 4; attempt += 1) {
        const update = { title: `Updated ${String(attempt)}` }

        expect((await request('PATCH', `${path}/${board.id}`, update)).status).toBe(200)
        expect((await request('PATCH', `${otherPath}/${otherBoard.id}`, update)).status).toBe(200)
        const result = await Promise.race([events, Bun.sleep(250)])

        if (result) {
          expect(result).toEqual([
            boardEvent(board.id),
            boardEvent(board.id),
            boardEvent(otherBoard.id),
          ])

          return
        }
      }

      throw new Error('Missing board events')
    } finally {
      await Promise.all(readers.map((reader) => reader.cancel()))
    }
  })
})
