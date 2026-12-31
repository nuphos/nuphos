import { createHmac } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { Collection, ObjectId } from 'mongodb'

import { config } from '@/config'
import { closeDb, connectDb } from '@/lib/db'
import { errorHandler } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { resetMonidCatalog } from '@/lib/monid/catalog'
import { requireTeamMember } from '@/middleware/auth'
import { ensureMonidIndexes, monidRuns, monidSpend } from '@/models/monid'

import { monidRoutes, monidWebhookRoutes } from './monid'

import type { TeamAuthVariables } from '@/middleware/auth'

const TEAM = new ObjectId()
const UNPLANNED = new ObjectId()
const MEMBER = new ObjectId()
const OUTSIDER = new ObjectId()
const KEY = 'monid_platform_test_key_do_not_log'
const SIGNING_KEY = Buffer.from('monid-webhook-test-key').toString('base64')
const READ_ONLY = { provider: 'duckduckgo', endpoint: '/duckduckgo/maps' }
const RUN_A = '01JZ8Y3K4M5N6P7Q8R9S0T1V2A'

type Seen = { method: string; path: string; headers: Headers; body: string }
type Handler = () => Response | Promise<Response>

let seen: Seen[] = []
let onRun: Handler = () => Response.json({})
let onRunGet: Handler = () => Response.json({})
let onControls: Handler = () => Response.json({})
let catalogFails = false
let catalogAsked: (string | null)[] = []
let server: ReturnType<typeof Bun.serve>
const saved = { ...config.monid }
const logged: string[] = []

const app = new Hono<{ Variables: TeamAuthVariables }>()
const scoped = new Hono<{ Variables: TeamAuthVariables }>()

app.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-test-user') ?? MEMBER.toHexString())
  await next()
})
scoped.use('*', requireTeamMember())
scoped.route('/monid', monidRoutes)
app.route('/teams/:teamId', scoped)
app.route('/monid', monidWebhookRoutes)
app.onError(errorHandler)

const base = (team = TEAM) => `/teams/${team.toHexString()}/monid`

function request(method: string, path: string, body?: unknown, init: RequestInit = {}) {
  return app.request(path, {
    method,
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers as object) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

const run = (body: object, team = TEAM) => request('POST', `${base(team)}/proxy/v1/run`, body)
const finished = (runId: string, microUsd: number) => ({
  runId,
  status: 'COMPLETED',
  billing: { reportedCost: { currency: 'USD', value: microUsd, unit: 'MICRO_DOLLAR' } },
})
// `GET /v1/runs/:id` reports the cost in USD rather than as `billing.reportedCost`.
const polled = (runId: string, usd: number) => ({
  runId,
  status: 'COMPLETED',
  cost: { value: usd, currency: 'USD' },
})
const runIds = (n: number) => `01JZ8Y3K4M5N6P7Q8R9S0T1V${String(n).padStart(2, '0')}`

async function usage(team = TEAM) {
  const res = await request('GET', `${base(team)}/usage`)

  expect(res.status).toBe(200)

  return (await res.json()) as { includedUsd: number; spentUsd: number; heldUsd: number }
}

async function code(res: Response) {
  return ((await res.json()) as { error?: { code?: string } }).error?.code
}

let delivery = 0

function webhook(event: object, key = SIGNING_KEY) {
  const body = JSON.stringify(event)
  const id = `msg_${String(delivery++)}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', Buffer.from(key, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64')

  return app.request('/monid/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${signature}`,
    },
    body,
  })
}

const runEvent = (runId: string, microUsd: number, tenantId: string = TEAM.toHexString()) => ({
  id: `evt_${runId}`,
  type: 'run.completed',
  timestamp: new Date().toISOString(),
  workspaceId: 'ws_test',
  data: { ...finished(runId, microUsd), tenantId, ...READ_ONLY },
})

const upstreamRuns = () => seen.filter((s) => s.path === '/v1/run')

describe.skipIf(!process.env.TEST_MONGODB_URI)('Monid proxy on MongoDB', () => {
  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        const entry = {
          method: req.method,
          path: url.pathname,
          headers: req.headers,
          body: await req.text(),
        }

        if (url.pathname === '/public/v1/endpoints') {
          if (catalogFails) return new Response('down', { status: 500 })

          const provider = url.searchParams.get('provider')

          catalogAsked.push(provider)
          if (provider === null || provider === READ_ONLY.provider)
            return Response.json({ items: [READ_ONLY] })
          if (provider === 'exa') {
            return url.searchParams.get('cursor') === 'p2'
              ? Response.json({ items: [{ provider: 'exa', endpoint: '/search' }] })
              : Response.json({ items: [], cursor: 'p2' })
          }

          return Response.json({ items: [] })
        }
        seen.push(entry)
        if (req.headers.get('authorization') !== `Bearer ${KEY}`) {
          return Response.json({ error: 'Invalid API key' }, { status: 401 })
        }
        if (url.pathname === '/v1/run') return onRun()
        if (url.pathname.endsWith('/controls')) return onControls()
        if (url.pathname.startsWith('/v1/runs/')) return onRunGet()

        return Response.json({ ok: true, path: url.pathname, search: url.search })
      },
    })
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      })
    }
    await connectDb()
    await ensureMonidIndexes()
    const now = new Date()

    await teams().insertMany(
      [TEAM, UNPLANNED].map((id) => ({
        _id: id,
        name: 'Monid test team',
        avatarUrl: '',
        ownerID: MEMBER,
        contactEmails: [],
        members: [{ userId: MEMBER, role: 'EDITOR' as const, joinedAt: now }],
        ...(id === TEAM ? { monidMonthlyIncludedUsd: 3 } : {}),
        createdAt: now,
        updatedAt: now,
      })),
    )
  })

  beforeEach(async () => {
    config.monid = {
      apiKey: KEY,
      upstreamUrl: `http://127.0.0.1:${String(server.port)}`,
      defaultMonthlyIncludedUsd: 0,
      maxRunCostUsd: 1,
      webhookSecret: `whsec_${SIGNING_KEY}`,
    }
    seen = []
    catalogFails = false
    onRun = () => Response.json(finished(RUN_A, 0))
    onRunGet = () => Response.json({})
    onControls = () =>
      Response.json({
        items: [
          {
            controlType: 'WORKSPACE_WALLET_BALANCE',
            controlId: 'control-test',
            runId: 'run-test',
            status: 'BLOCKED',
            holdAmount: 0.5,
            settledAmount: null,
            snapshot: {
              type: 'WORKSPACE_WALLET_BALANCE',
              limitAmount: 10,
              availableAmount: 0.25,
              heldAmount: 0.75,
              syncedAt: '2026-01-01T00:00:00.000Z',
            },
            createdAt: '2026-01-01T00:00:00.000Z',
            settledAt: null,
          },
        ],
        cursor: null,
      })
    const teamIds = [TEAM, UNPLANNED].map((id) => id.toHexString())

    await monidSpend().deleteMany({ teamId: { $in: teamIds } })
    await monidRuns().deleteMany({ teamId: { $in: teamIds } })
  })

  afterAll(async () => {
    config.monid = saved
    await server.stop(true)
    const teamIds = [TEAM, UNPLANNED].map((id) => id.toHexString())

    await monidSpend().deleteMany({ teamId: { $in: teamIds } })
    await monidRuns().deleteMany({ teamId: { $in: teamIds } })
    await teams().deleteMany({ _id: { $in: [TEAM, UNPLANNED] } })
    await closeDb()
  })

  test('is unavailable without a platform key and closed to outsiders', async () => {
    config.monid = { ...config.monid, apiKey: undefined }
    const off = await request('GET', `${base()}/usage`)

    expect(off.status).toBe(503)
    expect(await code(off)).toBe('monid_not_configured')
    config.monid = { ...config.monid, apiKey: KEY }
    const outsider = await request('GET', `${base()}/usage`, undefined, {
      headers: { 'x-test-user': OUTSIDER.toHexString() },
    })

    expect(outsider.status).toBe(403)
  })

  test('refuses everything outside the allowlist without calling Monid', async () => {
    for (const [method, path] of [
      ['GET', '/v1/resources'],
      ['POST', '/v1/resources'],
      ['GET', '/v1/wallet'],
      ['POST', '/v1/keys'],
      ['POST', '/v1/webhooks'],
      ['GET', '/v1/run'],
      ['POST', '/v1/discover/../resources'],
      ['POST', '/v1/discover/%2e%2e/resources'],
      ['POST', '/v1/discover/%2E%2E%2Fresources'],
      ['POST', '/v1/discover%2f..%2fresources'],
      ['POST', '/v1/discover%5c..%5cresources'],
      ['POST', '/v1//discover'],
      ['POST', '/v1/discover%00'],
    ] as const) {
      const res = await request(method, `${base()}/proxy${path}`, {})

      expect(res.status).toBe(403)
      expect(await code(res)).toBe('monid_route_not_allowed')
    }
    expect(seen).toHaveLength(0)
  })

  test('forwards discovery with the platform key as the team tenant and nothing else', async () => {
    const res = await request(
      'POST',
      `${base()}/proxy/v1/discover?limit=5`,
      { query: 'maps' },
      {
        headers: {
          cookie: 'session=secret',
          'x-forwarded-for': 'client.example',
          'x-monid-tenant': 'someone-else',
          'x-monid-client': 'nuphos-skill',
        },
      },
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, path: '/v1/discover', search: '?limit=5' })
    const [call] = seen

    expect(call!.headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(call!.headers.get('x-monid-tenant')).toBe(TEAM.toHexString())
    expect(call!.headers.get('x-monid-client')).toBe('nuphos-skill')
    expect(call!.headers.get('cookie')).toBeNull()
    expect(call!.headers.get('x-forwarded-for')).toBeNull()
    expect(JSON.parse(call!.body)).toEqual({ query: 'maps' })
  })

  test('runs a read-only endpoint with maxCost capped and settles its reported cost', async () => {
    const res = await run({ ...READ_ONLY, input: { q: 'coffee' }, maxCost: 5, tag: 't' })

    expect(res.status).toBe(200)
    expect(JSON.parse(upstreamRuns()[0]!.body)).toEqual({
      ...READ_ONLY,
      input: { q: 'coffee' },
      maxCost: 1,
      tag: 't',
    })
    onRun = () => Response.json(finished(runIds(1), 250_000))
    await run({ ...READ_ONLY, input: {}, maxCost: 0.5 })
    expect(JSON.parse(upstreamRuns()[1]!.body).maxCost).toBe(0.5)
    expect(await usage()).toMatchObject({ includedUsd: 3, spentUsd: 0.25, heldUsd: 0 })
  })

  test('refuses endpoints Monid does not list as read-only and malformed runs', async () => {
    const write = await run({ provider: 'twilio', endpoint: '/numbers/buy', input: {} })

    expect(write.status).toBe(403)
    expect(await code(write)).toBe('monid_endpoint_not_allowed')
    const extra = await run({ ...READ_ONLY, input: {}, webhookUrl: 'https://x.test' })

    expect(extra.status).toBe(400)
    expect(upstreamRuns()).toHaveLength(0)
    expect((await usage()).heldUsd).toBe(0)
  })

  test('refuses teams without an included budget and teams that used it up', async () => {
    const none = await run({ ...READ_ONLY, input: {} }, UNPLANNED)

    expect(none.status).toBe(402)
    expect(await code(none)).toBe('monid_not_included')
    onRun = () => Response.json(finished(runIds(2), 2_600_000))
    await run({ ...READ_ONLY, input: {}, maxCost: 1 })
    onRun = () => Response.json(finished(runIds(3), 0))
    await run({ ...READ_ONLY, input: {} })
    // 3 USD included, 2.6 spent: the next run may spend only what is left.
    expect(JSON.parse(upstreamRuns()[1]!.body).maxCost).toBeCloseTo(0.4)
    await monidSpend().updateOne(
      { teamId: TEAM.toHexString() },
      { $set: { spentMicroUsd: 3_000_000 } },
    )
    const out = await run({ ...READ_ONLY, input: {} })

    expect(out.status).toBe(402)
    const body = (await out.json()) as { error: { code: string; details: { resetsAt: string } } }

    expect(body.error.code).toBe('monid_budget_exhausted')
    expect(new Date(body.error.details.resetsAt).getUTCDate()).toBe(1)
    expect(upstreamRuns()).toHaveLength(2)
    expect(none.status).toBe(402)
  })

  test('releases the hold when Monid fails before creating a run', async () => {
    onRun = () => Response.json({ error: { code: 'internal' } }, { status: 500 })
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(500)
    onRun = () => Response.json({ error: { code: 'timeout' } }, { status: 408 })
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(408)
    onRun = () => new Response('not json', { status: 400 })
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(400)
    // Monid becomes unreachable once the endpoint list is cached.
    config.monid = { ...config.monid, upstreamUrl: 'http://127.0.0.1:9' }
    const down = await run({ ...READ_ONLY, input: {} })

    expect(down.status).toBe(503)
    expect(await code(down)).toBe('monid_unreachable')
    expect(await usage()).toMatchObject({ spentUsd: 0, heldUsd: 0 })
  })

  test('keeps the hold when a sent run goes unanswered', async () => {
    // Load the read-only list first, while the stand-in Monid still answers.
    await run({ ...READ_ONLY, input: {} })
    // Monid takes the request and drops the connection: the run may exist and be billed.
    const drop = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        data(socket) {
          socket.end()
        },
      },
    })

    config.monid = { ...config.monid, upstreamUrl: `http://127.0.0.1:${String(drop.port)}` }
    const lost = await run({ ...READ_ONLY, input: {}, maxCost: 0.7 })

    drop.stop(true)
    expect(await code(lost)).toBe('monid_no_answer')
    expect(lost.status).toBe(503)
    expect(await usage()).toMatchObject({ spentUsd: 0, heldUsd: 0.7 })
  })

  test('refuses a run that could not hold any budget', async () => {
    for (const maxCost of [0, 0.0000004]) {
      const res = await run({ ...READ_ONLY, input: {}, maxCost })

      expect(res.status).toBe(402)
      expect(await code(res)).toBe('monid_max_cost_too_low')
    }
    config.monid = { ...config.monid, maxRunCostUsd: 0 }
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(402)
    expect(upstreamRuns()).toHaveLength(0)
    expect((await usage()).heldUsd).toBe(0)
  })

  test('charges the whole hold of a run it could not record', async () => {
    onRun = () => Response.json({ runId: runIds(5), status: 'RUNNING' }, { status: 202 })
    const insert = spyOn(Collection.prototype, 'insertOne').mockRejectedValueOnce(
      new Error('write failed'),
    )
    const res = await run({ ...READ_ONLY, input: {}, maxCost: 0.4 })

    insert.mockRestore()
    expect(res.status).toBe(202)
    expect(await usage()).toMatchObject({ spentUsd: 0.4, heldUsd: 0 })
    expect(logged.some((line) => line.includes('monid.run_untracked'))).toBe(true)
  })

  test('keeps an asynchronous run held until it reports a cost, and charges it once', async () => {
    const id = runIds(4)

    onRun = () => Response.json({ runId: id, status: 'RUNNING' }, { status: 202 })
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(202)
    expect(await usage()).toMatchObject({ spentUsd: 0, heldUsd: 1 })
    onRunGet = () => Response.json({ runId: id, status: 'RUNNING' })
    await request('GET', `${base()}/proxy/v1/runs/${id}`)
    expect((await usage()).heldUsd).toBe(1)
    onRunGet = () => Response.json(polled(id, 0.3))
    for (let i = 0; i < 2; i++) {
      expect((await request('GET', `${base()}/proxy/v1/runs/${id}`)).status).toBe(200)
    }
    expect(await usage()).toMatchObject({ spentUsd: 0.3, heldUsd: 0 })
    // A report for a run another team started is ignored.
    onRunGet = () => Response.json(polled(id, 0.9))
    await request('GET', `${base(UNPLANNED)}/proxy/v1/runs/${id}`)
    expect(await usage()).toMatchObject({ spentUsd: 0.3, heldUsd: 0 })
  })

  test('never holds more than the budget across concurrent runs', async () => {
    let n = 10

    onRun = () => Response.json({ runId: runIds(n++), status: 'RUNNING' }, { status: 202 })
    const statuses = await Promise.all(
      Array.from({ length: 6 }, () => run({ ...READ_ONLY, input: {}, maxCost: 1 })),
    ).then((all) => all.map((res) => res.status))

    expect(statuses.filter((s) => s === 202)).toHaveLength(3)
    expect(statuses.filter((s) => s === 402)).toHaveLength(3)
    expect(await usage()).toMatchObject({ heldUsd: 3 })
  })

  test('refuses runs while the read-only list has never loaded', async () => {
    resetMonidCatalog()
    catalogFails = true
    const res = await run({ ...READ_ONLY, input: {} })

    expect(res.status).toBe(503)
    expect(await code(res)).toBe('monid_catalog_unavailable')
    expect(upstreamRuns()).toHaveLength(0)
    expect((await usage()).heldUsd).toBe(0)
    catalogFails = false
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(200)
    // The second catalog page of a provider is part of its list too.
    expect((await run({ provider: 'exa', endpoint: '/search', input: {} })).status).toBe(200)
  })

  test("loads only the list of the run's provider, once", async () => {
    resetMonidCatalog()
    catalogAsked = []
    await run({ ...READ_ONLY, input: {} })
    await run({ ...READ_ONLY, input: {} })

    expect(catalogAsked).toEqual([READ_ONLY.provider])
  })

  test('answers a run blocked by a workspace control as unavailable and alerts', async () => {
    const before = logged.length

    // Monid answers a blocked run with 200 and words meant for the workspace's members.
    onRun = () =>
      Response.json({ runId: runIds(40), status: 'BLOCKED', reason: 'Ask the workspace owner.' })
    const res = await run({ ...READ_ONLY, input: {} })
    const text = await res.text()

    expect(res.status).toBe(503)
    expect(text).toContain('monid_unavailable')
    expect(text).toContain('Nuphos Vault')
    expect(text).not.toContain('workspace owner')
    expect(await usage()).toMatchObject({ spentUsd: 0, heldUsd: 0 })
    const alerts = logged.slice(before).filter((line) => line.includes('monid.account_unavailable'))

    expect(alerts).toHaveLength(1)
    expect(JSON.parse(alerts[0] ?? '')).toMatchObject({
      level: 'error',
      event: 'monid.account_unavailable',
      reason: 'run_blocked',
      runId: runIds(40),
      teamId: TEAM.toHexString(),
      controlType: 'WORKSPACE_WALLET_BALANCE',
      availableUsd: 0.25,
      holdUsd: 0.5,
    })
    const lookup = seen.find((s) => s.path === `/v1/runs/${runIds(40)}/controls`)

    expect(lookup?.headers.get('x-monid-tenant')).toBeNull()
  })

  test('alerts on a run.blocked webhook, even when its controls cannot be read', async () => {
    const before = logged.length

    onControls = () => new Response('down', { status: 500 })
    const data = { runId: runIds(42), tenantId: TEAM.toHexString(), status: 'BLOCKED' }

    expect((await webhook({ type: 'run.blocked', data })).status).toBe(200)
    const alerts = logged.slice(before).filter((line) => line.includes('monid.account_unavailable'))

    expect(alerts).toHaveLength(1)
    expect(JSON.parse(alerts[0] ?? '')).toMatchObject({
      reason: 'run_blocked',
      runId: runIds(42),
      teamId: TEAM.toHexString(),
    })
  })

  test("logs a webhook event's type, run and status, and nothing else from it", async () => {
    const before = logged.length
    const data = { runId: runIds(41), status: 'BLOCKED', reason: 'private-reason' }

    expect((await webhook({ type: 'run.blocked', data })).status).toBe(200)
    const lines = logged.slice(before).join('\n')

    expect(lines).toContain('run.blocked')
    expect(lines).toContain(runIds(41))
    expect(lines).toContain('BLOCKED')
    expect(lines).not.toContain('private-reason')
  })

  test('charges a run reported by the webhook once, even one the proxy never recorded', async () => {
    const id = runIds(30)

    for (let i = 0; i < 2; i++) expect((await webhook(runEvent(id, 400_000))).status).toBe(200)
    expect(await usage()).toMatchObject({ spentUsd: 0.4, heldUsd: 0 })
    onRunGet = () => Response.json(finished(id, 400_000))
    await request('GET', `${base()}/proxy/v1/runs/${id}`)
    expect(await usage()).toMatchObject({ spentUsd: 0.4, heldUsd: 0 })
  })

  test('settles a held run from the webhook and ignores the same run for another tenant', async () => {
    const id = runIds(31)

    onRun = () => Response.json({ runId: id, status: 'RUNNING' }, { status: 202 })
    await run({ ...READ_ONLY, input: {} })
    expect((await webhook(runEvent(id, 0, UNPLANNED.toHexString()))).status).toBe(200)
    expect(await usage(UNPLANNED)).toMatchObject({ spentUsd: 0, heldUsd: 0 })
    expect(await usage()).toMatchObject({ spentUsd: 0, heldUsd: 1 })
    expect((await webhook(runEvent(id, 150_000))).status).toBe(200)
    expect(await usage()).toMatchObject({ spentUsd: 0.15, heldUsd: 0 })
  })

  test('charges a run once when the webhook arrives before the run response', async () => {
    const id = runIds(32)

    onRun = async () => {
      expect((await webhook(runEvent(id, 200_000))).status).toBe(200)

      return Response.json(finished(id, 200_000))
    }
    expect((await run({ ...READ_ONLY, input: {} })).status).toBe(200)
    expect(await usage()).toMatchObject({ spentUsd: 0.2, heldUsd: 0 })
  })

  test('refuses unsigned webhooks and ignores runs outside a team tenant', async () => {
    const forged = await webhook(runEvent(runIds(33), 900_000), Buffer.from('x').toString('base64'))

    expect(forged.status).toBe(401)
    expect((await webhook(runEvent(runIds(34), 900_000, 'main'))).status).toBe(200)
    expect((await webhook({ type: 'run.started', data: { runId: runIds(35) } })).status).toBe(200)
    expect(await usage()).toMatchObject({ spentUsd: 0, heldUsd: 0 })
    config.monid = { ...config.monid, webhookSecret: undefined }
    expect((await webhook(runEvent(runIds(36), 900_000))).status).toBe(503)
    expect(await usage()).toMatchObject({ spentUsd: 0 })
  })

  test("hides the deployment's key and wallet failures from teams and alerts on them", async () => {
    const before = logged.length

    onRun = () => Response.json({ error: 'Payment required' }, { status: 402 })
    const broke = await run({ ...READ_ONLY, input: {} })

    expect(broke.status).toBe(503)
    expect(await code(broke)).toBe('monid_unavailable')
    expect((await usage()).heldUsd).toBe(0)
    config.monid = { ...config.monid, apiKey: 'monid_revoked_key' }
    const revoked = await request('POST', `${base()}/proxy/v1/discover`, {})

    expect(revoked.status).toBe(503)
    expect(await code(revoked)).toBe('monid_unavailable')
    await webhook({ type: 'wallet.balance_exhausted', data: { blockedRunId: RUN_A } })
    const alerts = logged.slice(before).filter((line) => line.includes('monid.account_unavailable'))

    expect(alerts.filter((line) => line.includes('wallet_exhausted'))).toHaveLength(2)
    expect(alerts.filter((line) => line.includes('key_rejected'))).toHaveLength(1)
  })

  test('never logs the platform key or an authorization header', () => {
    const lines = logged.join('\n')

    // The failed catalog refresh above was logged, so logs were captured.
    expect(lines).toContain('monid.catalog_refresh_failed')
    expect(lines).not.toContain(KEY)
    expect(lines).not.toContain(SIGNING_KEY)
    expect(lines.toLowerCase()).not.toContain('bearer')
    expect(lines.toLowerCase()).not.toContain('authorization')
  })
})
