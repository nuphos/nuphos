import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { runDueBoardRunners } from '@/lib/agent/board-runners'
import { PanelExecError } from '@/lib/dashboards/exec/errors'
import { runOnRuntime } from '@/lib/dashboards/exec/runtime-run'
import { OUTPUT_SENTINEL } from '@/lib/dashboards/panel-output'
import { dashboardPanelAgent, scriptCredentialSource } from '@/lib/dashboards/panel-principal'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { useDashboardScheduler } from '@/lib/test/doubles/dashboards-scheduler'
import { requireTeamMember } from '@/middleware/auth'
import { boards, ensureBoardIndexes } from '@/models/boards'

import { boardsRoutes } from './boards'

import type { runScript } from '@/lib/dashboards/exec/scheduler'
import type { TeamAuthVariables } from '@/middleware/auth'

type Job = Parameters<typeof runScript>[0]
type Runner = { id: string; code: string; cadence: string | null; nextRunAt: string | null }
type Item = { id: string; version: number; data: Record<string, unknown> }

const TEAM = new ObjectId()
const OTHER_TEAM = new ObjectId()
const ADMIN = new ObjectId()
const EDITOR = new ObjectId()
const VIEWER = new ObjectId()
const OUTSIDER = new ObjectId()
const path = `/teams/${TEAM.toHexString()}/boards`
const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? EDITOR.toHexString())
  await next()
})
scoped.use('*', requireTeamMember())
scoped.route('/boards', boardsRoutes)
app.route('/teams/:teamId', scoped)
app.onError(errorHandler)

const jobs: Job[] = []
const succeed = (job: Job) => ({
  output: job.parse(`log line\n${OUTPUT_SENTINEL}${JSON.stringify({ value: 42 })}\n`),
  durationMs: 5,
})
/** May throw, or return a promise; either way the run sees what `runScript` would give it. */
let script: (job: Job) => unknown = succeed

useDashboardScheduler({
  runScript: (job) => {
    jobs.push(job)

    return Promise.resolve().then(() => script(job))
  },
})

function request(method: string, url: string, body?: object, actor = EDITOR) {
  return app.request(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': actor.toHexString() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
}

async function createBoard() {
  const response = await request('POST', path, { title: 'Acme ops', html: '<h1>Ops</h1>' })

  expect(response.status).toBe(201)

  return `${path}/${((await response.json()) as { id: string }).id}`
}

async function createRunner(board: string, body: object = { code: 'emit({ value: 1 })' }) {
  const response = await request('POST', `${board}/runners`, body)

  expect(response.status).toBe(201)

  return (await response.json()) as Runner
}

async function item(board: string, id: string) {
  return (await (await request('GET', `${board}/items/${id}`)).json()) as Item
}

/** Runs finish in the background; wait until the lease is released. */
async function settled(board: string) {
  const _id = new ObjectId(board.split('/').at(-1))

  for (let i = 0; i < 100; i++) {
    const doc = await boards().findOne({ _id })

    if (!doc?.runners?.some((runner) => runner.runningUntil)) return
    await Bun.sleep(20)
  }
  throw new Error('runner did not finish')
}

async function run(board: string, runnerId: string) {
  const response = await request('POST', `${board}/runners/${runnerId}/run`)

  expect(response.status).toBe(202)
  await settled(board)
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Board runners on MongoDB', () => {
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
  })

  beforeEach(() => {
    jobs.length = 0
    script = succeed
  })

  afterAll(async () => {
    await boards().deleteMany({ teamId: { $in: [TEAM.toHexString(), OTHER_TEAM.toHexString()] } })
    await teams().deleteMany({ _id: { $in: [TEAM, OTHER_TEAM] } })
    await closeDb()
  })

  test('a runner comes with its empty item, and editing needs an Editor or Administrator', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)

    expect(runner).toMatchObject({ code: 'emit({ value: 1 })', cadence: null, nextRunAt: null })
    expect(await item(board, runner.id)).toMatchObject({ id: runner.id, version: 1, data: {} })

    const listed = await request('GET', `${board}/runners`, undefined, VIEWER)

    expect(listed.status).toBe(200)
    // Members who cannot edit a script do not read it.
    expect(((await listed.json()) as { runners: Runner[] }).runners).toMatchObject([
      { id: runner.id, code: '' },
    ])
    const runnerUrl = `${board}/runners/${runner.id}`

    for (const [method, url, body] of [
      ['POST', `${board}/runners`, { code: 'emit({})' }],
      ['PATCH', runnerUrl, { code: 'emit({})' }],
      ['DELETE', runnerUrl, undefined],
      ['POST', `${runnerUrl}/run`, undefined],
    ] as const) {
      expect((await request(method, url, body, VIEWER)).status).toBe(403)
    }
    expect((await request('GET', `${board}/runners`, undefined, OUTSIDER)).status).toBe(403)
    const elsewhere = board.replace(TEAM.toHexString(), OTHER_TEAM.toHexString())

    expect((await request('GET', `${elsewhere}/runners`)).status).toBe(404)
    expect((await request('POST', `${elsewhere}/runners/${runner.id}/run`)).status).toBe(404)
    expect(jobs).toHaveLength(0)
  })

  test('a script that embeds a password is refused', async () => {
    const board = await createBoard()
    const refused = await request('POST', `${board}/runners`, {
      code: "emit('postgres://admin:hunter2secret@db.example.test/app')",
    })

    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain('panel_code_has_key')
  })

  test('saving a runner drops credentials its author does not have, on create and edit', async () => {
    const board = await createBoard()
    const selection = () => ({ awsRoleIds: [new ObjectId().toHexString()] })
    const runner = await createRunner(board, { code: 'emit({})', credentialAccess: selection() })
    const _id = new ObjectId(board.split('/').at(-1))
    const stored = async () => (await boards().findOne({ _id }))?.runners?.[0]?.credentialAccess

    expect((await stored())?.awsRoleIds).toEqual([])
    const patched = await request('PATCH', `${board}/runners/${runner.id}`, {
      credentialAccess: selection(),
    })

    expect(patched.status).toBe(200)
    expect((await stored())?.awsRoleIds).toEqual([])
  })

  test('an edit that embeds a password is refused and changes nothing', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)
    const refused = await request('PATCH', `${board}/runners/${runner.id}`, {
      code: "emit('postgres://admin:hunter2secret@db.example.test/app')",
    })

    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain('panel_code_has_key')
    await expect(
      (await request('GET', `${board}/runners/${runner.id}`)).json(),
    ).resolves.toMatchObject({ code: runner.code })
  })

  test('a run writes what the script emits into its item, as the runner author', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)

    await run(board, runner.id)
    const written = await item(board, runner.id)

    expect(written).toMatchObject({ version: 2, data: { output: { value: 42 } } })
    expect(Date.parse(written.data.ranAt as string)).not.toBeNaN()
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
      teamId: TEAM.toHexString(),
      scriptId: runner.id,
      userId: EDITOR.toHexString(),
      code: 'emit({ value: 1 })',
      params: { teamId: TEAM.toHexString(), boardId: board.split('/').at(-1), runnerId: runner.id },
    })

    // Saving makes the saver the author it runs as.
    expect(
      (await request('PATCH', `${board}/runners/${runner.id}`, { code: 'emit({})' }, ADMIN)).status,
    ).toBe(200)
    await run(board, runner.id)
    expect(jobs[1]).toMatchObject({ userId: ADMIN.toHexString(), code: 'emit({})' })
  })

  test('a result larger than a hand-written item is stored, and kept through a failure', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)
    const blob = 'x'.repeat(100_000)

    script = (job) => ({
      output: job.parse(`${OUTPUT_SENTINEL}${JSON.stringify({ blob })}\n`),
      durationMs: 1,
    })
    await run(board, runner.id)
    expect((await item(board, runner.id)).data).toMatchObject({ output: { blob } })

    script = () => {
      throw new PanelExecError('timeout', 'panel exceeded 300s', false)
    }
    await run(board, runner.id)
    expect((await item(board, runner.id)).data).toMatchObject({
      output: { blob },
      error: { kind: 'timeout' },
    })
  })

  test('a result over the output limit is refused by the runtime job, keeping the last one', async () => {
    const board = await createBoard()
    const { id } = await createRunner(board)

    await run(board, id)
    // Three bytes a character: over the limit in bytes, well under it in characters.
    const value = '鑽'.repeat(Math.ceil(config.dashboards.maxOutputBytes / 3))

    script = (job) =>
      runOnRuntime({
        ...job,
        nuphosToken: 'token',
        runtime: {
          endpoint: { url: 'wss://rt.example/acp', authKey: 'k', runtimeId: 'rt', external: true },
          client: {
            supportsRuntimeJob: () => true,
            runJob: () =>
              Promise.resolve({
                exitCode: 0,
                stdout: `${OUTPUT_SENTINEL}${JSON.stringify({ value })}\n`,
              }),
          },
        },
      })
    await run(board, id)

    expect((await item(board, id)).data).toMatchObject({
      output: { value: 42 },
      error: { kind: 'oversize' },
    })
  })

  /** A Board with one stored result and `spare` bytes left under MongoDB's 16 MB cap. */
  async function nearlyFullBoard(spare: number) {
    const board = await createBoard()
    const { id } = await createRunner(board)

    await run(board, id)
    const _id = new ObjectId(board.split('/').at(-1))
    const fill = (length: number) =>
      boards().updateOne(
        { _id, 'items.id': 'filler' },
        { $set: { 'items.$.dataJson': 'x'.repeat(length) } },
      )

    await boards().updateOne(
      { _id },
      { $push: { items: { id: 'filler', version: 1, dataJson: '' } } },
    )
    const [size] = await boards()
      .aggregate<{ bytes: number }>([
        { $match: { _id } },
        { $project: { bytes: { $bsonSize: '$$ROOT' } } },
      ])
      .toArray()

    await fill(16 * 1024 * 1024 - size!.bytes - spare)

    return { board, id }
  }

  // Just over the cap and far over it are different server errors.
  for (const [name, spare, length] of [
    ['a few hundred bytes', 9_600, 10_000],
    ['far', 9_600, 200_000],
  ] as const) {
    test(`a result ${name} over the Board's room is reported, and the runner is free`, async () => {
      const { board, id } = await nearlyFullBoard(spare)

      script = (job) => ({
        output: job.parse(`${OUTPUT_SENTINEL}${JSON.stringify({ text: 'y'.repeat(length) })}\n`),
        durationMs: 5,
      })
      await run(board, id)

      expect((await item(board, id)).data).toMatchObject({
        output: { value: 42 },
        error: { kind: 'oversize' },
      })
    })
  }

  test('a Board with no room even for the error keeps its item and frees the runner', async () => {
    const { board, id } = await nearlyFullBoard(40)

    script = (job) => ({
      output: job.parse(`${OUTPUT_SENTINEL}${JSON.stringify({ text: 'y'.repeat(500) })}\n`),
      durationMs: 5,
    })
    await run(board, id)

    expect(await item(board, id)).toMatchObject({ version: 2, data: { output: { value: 42 } } })
  })

  test('a failed run keeps the last output and records error.kind on the same item', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)

    await run(board, runner.id)
    script = () => {
      throw new PanelExecError('timeout', 'panel exceeded 300s', false)
    }
    await run(board, runner.id)
    expect((await item(board, runner.id)).data).toMatchObject({
      output: { value: 42 },
      error: { kind: 'timeout', message: 'panel exceeded 300s' },
    })

    script = () => {
      throw new Error('stderr may carry secrets')
    }
    await run(board, runner.id)
    expect((await item(board, runner.id)).data.error).toEqual({
      kind: 'internal',
      message: 'Runner execution failed',
    })

    // Success clears the error.
    script = (job) => ({
      output: job.parse(`${OUTPUT_SENTINEL}{"value":7}\n`),
      durationMs: 1,
    })
    await run(board, runner.id)
    expect((await item(board, runner.id)).data).not.toHaveProperty('error')
  })

  test('a runner whose author is no longer an Editor fails without running', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)

    await boards().updateOne(
      { 'runners.id': runner.id },
      { $set: { 'runners.$.authoredBy': VIEWER.toHexString() } },
    )
    await run(board, runner.id)
    expect((await item(board, runner.id)).data).toMatchObject({
      error: { kind: 'author_unavailable' },
    })
    expect(jobs).toHaveLength(0)
  })

  test('a runner follows who may edit its board, and its scripts still take a write role', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)
    const grants = (access: string) => ({
      visibility: 'members',
      members: [ADMIN, VIEWER].map((user) => ({ userId: user.toHexString(), access })),
    })
    const start = (actor = EDITOR) =>
      request('POST', `${board}/runners/${runner.id}/run`, undefined, actor)

    // A member the board names with view sees the runner, not its script, and cannot run it.
    expect((await request('PATCH', board, grants('view'))).status).toBe(200)
    const listed = await request('GET', `${board}/runners`, undefined, ADMIN)

    await expect(listed.json()).resolves.toMatchObject({ runners: [{ id: runner.id, code: '' }] })
    expect((await start(ADMIN)).status).toBe(403)
    // Edit is capped at the team role: a Viewer changes neither the items nor the scripts.
    expect((await request('PATCH', board, grants('edit'))).status).toBe(200)
    expect((await request('POST', `${board}/items`, { data: {} }, VIEWER)).status).toBe(403)
    for (const [method, url, body] of [
      ['POST', `${board}/runners`, { code: 'emit(1)' }],
      ['PATCH', `${board}/runners/${runner.id}`, { cadence: null }],
      ['POST', `${board}/runners/${runner.id}/run`, undefined],
      ['DELETE', `${board}/runners/${runner.id}`, undefined],
    ] as const) {
      expect((await request(method, url, body, VIEWER)).status).toBe(403)
    }
    expect((await start(ADMIN)).status).toBe(202)
    await settled(board)
    expect(jobs).toHaveLength(1)
    // The script runs as its author, so it stops once they can no longer edit the board.
    await boards().updateOne(
      { 'runners.id': runner.id },
      { $set: { 'runners.$.authoredBy': ADMIN.toHexString() } },
    )
    expect((await request('PATCH', board, { visibility: 'private' })).status).toBe(200)
    expect((await start(ADMIN)).status).toBe(404)
    expect((await start()).status).toBe(202)
    await settled(board)
    expect((await item(board, runner.id)).data).toMatchObject({
      error: { kind: 'author_unavailable' },
    })
    expect(jobs).toHaveLength(1)
  })

  test('one run at a time, and a deleted item comes back on the next run', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)
    let release: (() => void) | undefined

    script = (job) =>
      new Promise((resolve) => {
        release = () => {
          resolve({ output: job.parse(`${OUTPUT_SENTINEL}{"value":1}\n`), durationMs: 1 })
        }
      })
    expect((await request('POST', `${board}/runners/${runner.id}/run`)).status).toBe(202)
    const second = await request('POST', `${board}/runners/${runner.id}/run`)

    expect(second.status).toBe(409)
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe(
      'board_runner_running',
    )
    while (jobs.length === 0) await Bun.sleep(10)
    release?.()
    await settled(board)

    const { version } = await item(board, runner.id)

    expect((await request('DELETE', `${board}/items/${runner.id}`, { version })).status).toBe(204)
    script = succeed
    await run(board, runner.id)
    expect(await item(board, runner.id)).toMatchObject({
      version: 1,
      data: { output: { value: 42 } },
    })
  })

  test('the script token reaches its own runner only, with the runner’s credentials', async () => {
    const board = await createBoard()
    const runner = await createRunner(board, {
      code: 'emit({})',
      // Not among the author's connected credentials, so it is dropped.
      credentialAccess: { awsRoleIds: [new ObjectId().toHexString()] },
    })
    const id = new ObjectId(runner.id)
    const source = await scriptCredentialSource(id, TEAM.toHexString())

    expect(source?.credentialAccess?.awsRoleIds ?? []).toEqual([])
    expect(await scriptCredentialSource(id, OTHER_TEAM.toHexString())).toBeNull()
    const iat = Math.floor(Date.now() / 1000)
    const claims = {
      aud: 'nuphos-dashboard-panel' as const,
      sub: EDITOR.toHexString(),
      tid: TEAM.toHexString(),
      pid: runner.id,
      iat,
      exp: iat + 60,
    }

    expect(await dashboardPanelAgent(claims)).toMatchObject({ userId: EDITOR.toHexString() })
    expect(await dashboardPanelAgent({ ...claims, tid: OTHER_TEAM.toHexString() })).toBeNull()

    expect((await request('DELETE', `${board}/runners/${runner.id}`)).status).toBe(204)
    expect(await scriptCredentialSource(id, TEAM.toHexString())).toBeNull()
    expect((await request('GET', `${board}/items/${runner.id}`)).status).toBe(404)

    const again = await createRunner(board)

    expect((await request('DELETE', board)).status).toBe(204)
    expect(await scriptCredentialSource(new ObjectId(again.id), TEAM.toHexString())).toBeNull()
  })

  test('due runners run once per cadence slot', async () => {
    const board = await createBoard()
    const runner = await createRunner(board, { code: 'emit({})', cadence: 'daily' })

    expect(Date.parse(runner.nextRunAt ?? '')).toBeGreaterThan(Date.now())
    const past = new Date(Date.now() - 60_000)

    await boards().updateOne({ 'runners.id': runner.id }, { $set: { 'runners.$.nextRunAt': past } })
    expect(await runDueBoardRunners()).toBe(1)
    await settled(board)
    expect(await runDueBoardRunners()).toBe(0)
    expect((await item(board, runner.id)).data).toMatchObject({ output: { value: 42 } })
    const doc = await boards().findOne({ 'runners.id': runner.id })

    expect(doc?.runners?.[0]?.nextRunAt?.getTime()).toBeGreaterThan(Date.now())

    // Manual only: no slot at all.
    const patched = await request('PATCH', `${board}/runners/${runner.id}`, { cadence: null })

    expect(((await patched.json()) as Runner).nextRunAt).toBeNull()
  })
  test('a Board holds at most 25 runners and 200 items, and a full Board drops a deleted item', async () => {
    const board = await createBoard()
    const _id = new ObjectId(board.split('/').at(-1))
    const runner = await createRunner(board)

    for (let i = 1; i < 25; i++) await createRunner(board)
    const tooMany = await request('POST', `${board}/runners`, { code: 'emit({})' })

    expect(tooMany.status).toBe(409)
    expect(((await tooMany.json()) as { error: { code: string } }).error.code).toBe(
      'board_runner_limit',
    )
    await request('DELETE', `${board}/runners/${runner.id}`)

    // Fill the Board's remaining item slots.
    const doc = await boards().findOne({ _id })
    const filler = Array.from({ length: 200 - (doc?.items.length ?? 0) }, () => ({
      id: new ObjectId().toHexString(),
      version: 1,
      dataJson: '{}',
    }))

    await boards().updateOne({ _id }, { $push: { items: { $each: filler } } })
    const full = await request('POST', `${board}/runners`, { code: 'emit({})' })

    expect(full.status).toBe(409)
    expect(((await full.json()) as { error: { code: string } }).error.code).toBe('board_item_limit')

    // A runner whose item was removed cannot put it back on a full Board: the run
    // still releases its lease.
    const [kept] = doc?.runners ?? []

    await boards().updateOne({ _id }, { $pull: { items: { id: kept!.id } } })
    await boards().updateOne(
      { _id },
      { $push: { items: { id: new ObjectId().toHexString(), version: 1, dataJson: '{}' } } },
    )
    expect((await boards().findOne({ _id }))?.items).toHaveLength(200)
    await run(board, kept!.id)
    const after = await boards().findOne({ _id })

    expect(after?.items.some((entry) => entry.id === kept!.id)).toBe(false)
    expect(after?.runners?.find((entry) => entry.id === kept!.id)?.runningUntil).toBeUndefined()
  })

  test('a run that outlived its lease writes nothing', async () => {
    const board = await createBoard()
    const runner = await createRunner(board)
    let release: (() => void) | undefined

    script = (job) =>
      new Promise((resolve) => {
        release = () => {
          resolve({ output: job.parse(`${OUTPUT_SENTINEL}{"value":1}\n`), durationMs: 1 })
        }
      })
    expect((await request('POST', `${board}/runners/${runner.id}/run`)).status).toBe(202)
    while (jobs.length === 0) await Bun.sleep(10)
    // The lease expired and another run took it.
    const next = new Date(Date.now() + 600_000)

    await boards().updateOne(
      { 'runners.id': runner.id },
      { $set: { 'runners.$.runningUntil': next } },
    )
    release?.()
    await Bun.sleep(100)
    const doc = await boards().findOne({ 'runners.id': runner.id })

    expect(doc?.runners?.[0]?.runningUntil).toEqual(next)
    expect(await item(board, runner.id)).toMatchObject({ version: 1, data: {} })
  })
})
