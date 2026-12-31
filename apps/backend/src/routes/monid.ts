import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { isReadOnlyMonidEndpoint } from '@/lib/monid/catalog'
import {
  MICRO_USD,
  chargeMonidRun,
  finishedMonidRun,
  monidUsage,
  releaseMonidHold,
  reserveMonidBudget,
  settleMonidRun,
  trackMonidRun,
} from '@/lib/monid/ledger'
import { monidUpstreamPath, rawRequestPath } from '@/lib/monid/proxy-path'
import { logEvent } from '@/lib/observability'
import { verifyStandardWebhook } from '@/lib/standard-webhooks'
import { createRouter } from '@/routes/registry/router'

import type { MonidHold } from '@/lib/monid/ledger'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

const MAX_BODY_BYTES = 1024 * 1024
// A synchronous run returns when it finishes; anything else answers at once.
const RUN_TIMEOUT_MS = 5 * 60_000
const TIMEOUT_MS = 30_000
// Connection errors raised before any of the request was sent.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND'])
const NO_RUN = new Set(['monid_unreachable', 'monid_unavailable'])
const FORWARD_REQUEST = ['content-type', 'accept', 'x-monid-client', 'idempotency-key']

const RunRequest = z
  .object({
    provider: z.string().min(1).max(200),
    endpoint: z.string().min(1).max(500),
    input: z.unknown().optional(),
    maxCost: z.number().nonnegative().optional(),
    tag: z.string().optional(),
  })
  .strict()

/**
 * Monid with the deployment's key (config.monid): every team is its own Monid
 * tenant and spends from its monthly budget. Only finding endpoints and one-off
 * runs of read-only ones are passed on; the key never leaves this backend.
 */
const router = createRouter('/teams/:teamId/monid', new Hono<{ Variables: TeamAuthVariables }>())

router.use(async (_c, next) => {
  if (!config.monid.apiKey) {
    throw new AppError(503, 'monid_not_configured', 'Monid is not available on this server.')
  }
  await next()
})

router.handle('teams.monid.usage.list', async (c) => c.json(await monidUsage(c.get('teamId'))))

const limitBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: () => {
    throw new AppError(413, 'monid_request_too_large', 'The Monid request body is too large.')
  },
})

async function proxy(c: Context<{ Variables: TeamAuthVariables }>): Promise<Response> {
  const teamId = c.get('teamId')
  const raw = rawRequestPath(c.req.raw.url)
  const marker = '/monid/proxy/'
  const at = raw.indexOf(marker)
  const path = at < 0 ? null : monidUpstreamPath(c.req.method, raw.slice(at + marker.length - 1))

  if (!path) {
    throw new AppError(
      403,
      'monid_route_not_allowed',
      'Only Monid discovery, inspection and runs are available with the included budget.',
    )
  }
  const headers = new Headers()

  for (const name of FORWARD_REQUEST) {
    const value = c.req.header(name)

    if (value) headers.set(name, value)
  }
  headers.set('authorization', `Bearer ${config.monid.apiKey ?? ''}`)
  headers.set('x-monid-tenant', teamId)
  const url = `${config.monid.upstreamUrl}${path}${new URL(c.req.url).search}`

  if (path === '/v1/run') return run(url, headers, teamId, await c.req.json().catch(() => null))
  const res = await upstream(url, {
    method: c.req.method,
    headers,
    body: c.req.method === 'POST' ? await c.req.arrayBuffer() : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  if (c.req.method === 'GET' && path.startsWith('/v1/runs/')) {
    const text = await res.text()
    const finished = finishedMonidRun(parseJson(text))

    if (finished) await settleMonidRun(teamId, finished.runId, finished.costMicroUsd)

    return reply(res, text)
  }

  return reply(res, res.body)
}

router.handle('teams.monid.proxy.any.list', limitBody, (c) => proxy(c))
router.handle('teams.monid.proxy.any.create', limitBody, (c) => proxy(c))

export const monidRoutes = router.mount()

async function run(url: string, headers: Headers, teamId: string, body: unknown) {
  const parsed = RunRequest.safeParse(body)

  if (!parsed.success) {
    throw new AppError(400, 'invalid_input', 'A run needs a provider, an endpoint and its input.')
  }
  const { provider, endpoint, maxCost } = parsed.data

  if (!(await isReadOnlyMonidEndpoint(provider, endpoint))) {
    throw new AppError(
      403,
      'monid_endpoint_not_allowed',
      `${provider} ${endpoint} can create or change something outside its response, so it is not available with the included budget. Use your own Monid key for it.`,
    )
  }
  const cap = config.monid.maxRunCostUsd * MICRO_USD
  const hold = await reserveMonidBudget(
    teamId,
    maxCost === undefined ? cap : Math.min(cap, maxCost * MICRO_USD),
  )
  const res = await upstream(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...parsed.data, maxCost: hold.microUsd / MICRO_USD }),
    signal: AbortSignal.timeout(RUN_TIMEOUT_MS),
  }).catch(async (error: unknown) => {
    // A request that never left, or one Monid refused for its own account,
    // created no run. One that went unanswered (a timeout, a dropped
    // connection) may have, so its hold stays reserved.
    if (error instanceof AppError && NO_RUN.has(error.code)) {
      await releaseMonidHold(hold)
    }
    throw error
  })
  const text = await res.text()
  const created = parseJson(text) as { runId?: unknown; status?: unknown } | null

  // A workspace control refuses a run with a 200. Its reason is written for the
  // workspace's members, which the team is not.
  if (created?.status === 'BLOCKED') {
    await releaseMonidHold(hold)
    throw accountUnavailable('run_blocked', created.runId)
  }
  if (typeof created?.runId === 'string') {
    await track(created.runId, hold, teamId, created)
  } else {
    // Monid answered without a run, so nothing will ever be billed against the hold.
    await releaseMonidHold(hold)
  }

  return reply(res, text)
}

async function track(runId: string, hold: MonidHold, teamId: string, body: unknown) {
  await trackMonidRun(runId, hold)
  const finished = finishedMonidRun(body)

  if (finished) await settleMonidRun(teamId, runId, finished.costMicroUsd)
}

async function upstream(url: string, init: RequestInit): Promise<Response> {
  let res: Response

  try {
    res = await fetch(url, init)
  } catch (error) {
    // Nothing from the request (its key included) goes into the message.
    if (NOT_SENT.has((error as { code?: string } | null)?.code ?? '')) {
      throw new AppError(503, 'monid_unreachable', 'Monid could not be reached. Try again shortly.')
    }
    throw new AppError(503, 'monid_no_answer', 'Monid did not answer in time. Try again shortly.')
  }
  // Monid answers 401 for the deployment's key and 402 for its wallet: every
  // team is stopped until the operator fixes the account, which is not theirs to see.
  if (res.status === 401 || res.status === 402) {
    await res.body?.cancel()
    throw accountUnavailable(res.status === 401 ? 'key_rejected' : 'wallet_exhausted')
  }

  return res
}

/** Alerts the operator, and returns what the team is told instead. */
function accountUnavailable(
  reason: 'key_rejected' | 'wallet_exhausted' | 'run_blocked',
  runId?: unknown,
) {
  logEvent('error', 'monid.account_unavailable', {
    reason,
    ...(typeof runId === 'string' && { runId }),
  })

  return new AppError(
    503,
    'monid_unavailable',
    'The managed Monid quota is temporarily limited. Try again later, or select your own Monid API key from Nuphos Vault for this conversation.',
  )
}

const TEAM_ID = /^[a-f\d]{24}$/u

/**
 * Monid's signed webhook. A finished run's cost is charged to the team it ran
 * for (its tenant), so a run the proxy stopped waiting for is still counted.
 * Any failure answers 5xx and Monid delivers the event again.
 */
const webhookRouter = createRouter('/monid', new Hono())

webhookRouter.handle('monid.webhook.create', async (c) => {
  const secret = config.monid.webhookSecret

  if (!secret) {
    throw new AppError(503, 'monid_not_configured', 'Monid is not available on this server.')
  }
  const body = await c.req.text()
  const signed = verifyStandardWebhook(
    secret,
    {
      id: c.req.header('webhook-id'),
      timestamp: c.req.header('webhook-timestamp'),
      signature: c.req.header('webhook-signature'),
    },
    body,
  )

  if (!signed) {
    throw new AppError(401, 'invalid_signature', 'Monid webhook signature verification failed')
  }
  const { type, data } = (parseJson(body) ?? {}) as {
    type?: unknown
    data?: { tenantId?: unknown; runId?: unknown; status?: unknown }
  }

  logEvent('info', 'monid.webhook_received', { type, runId: data?.runId, status: data?.status })
  if (type === 'wallet.balance_exhausted') accountUnavailable('wallet_exhausted')
  const finished = finishedMonidRun(data)
  const teamId = data?.tenantId

  if (finished && typeof teamId === 'string' && TEAM_ID.test(teamId)) {
    await chargeMonidRun(teamId, finished.runId, finished.costMicroUsd)
  }

  return c.body(null, 200)
})

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function reply(res: Response, body: string | ReadableStream | null) {
  return new Response(body, {
    status: res.status,
    headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' },
  })
}

export const monidWebhookRoutes = webhookRouter.mount()
