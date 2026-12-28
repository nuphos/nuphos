import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'

import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { findTargetHandler } from 'hono/utils/handler'

import openApiDocument from '@/generated/api/openapi.json'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import declared from '@/routes/route-access.json'

import { ALL_METHOD_ACCESS, OWN_AUTH, currentAgentAnswers, ownAuthOf } from './current-policy'
import { buildRegistry, renderRegistry } from './generate'
import { routeIdOf } from './router'

import type { AgentAnswers } from './generate'
import type { RouteAccess, RouteArea } from './types'
import type { MiddlewareHandler } from 'hono'

/*
 * The generated registry lists every served route once, and each policy says
 * what the access code in use today decides for it. A route added, removed or
 * re-gated without regenerating fails here.
 *
 * A write route declares who may call it: `agents` in its policy has an answer
 * for every kind of limited credential. Regenerating keeps those answers and
 * never fills one in, so add the policy row of a new write route by hand first.
 *
 * To regenerate, run this file with `ROUTE_REGISTRY_WRITE=1`, then `check:api`.
 * A route whose method and path are already in the registry keeps its id. A new
 * route gets one derived from its method and path; when another route has that
 * id, or to choose the id yourself, add the row by hand to
 * `src/generated/route-registry/<area>.routes.ts` and then regenerate.
 *
 * The id of a documented route is its public operationId, so generated clients
 * see a new id as a rename. `scripts/check-route-ids.mjs` compares the ids with
 * main in CI: removing one, or giving it another method or path, has to be
 * recorded in `route-id-changes.json` next to this file.
 */

const none = () => Promise.resolve(null)

useDb({ db: () => ({ collection: () => ({ findOne: none }) }) })
useIdentity({ authenticateToken: none, getTeamMembership: none })

// Route modules capture their middleware when they load, so load every double first.
for (const file of readdirSync(new URL('../../lib/test/doubles', import.meta.url))) {
  await import(`@/lib/test/doubles/${file}`)
}

const { app } = await import('@/index-app')

/*
 * `use()` middleware is listed as method ALL too. Middleware takes `(c, next)`;
 * an endpoint registered with `all()` takes `(c)`.
 */
const isEndpoint = (route: (typeof app.routes)[number]) =>
  route.method !== 'ALL' || route.handler.length === 1

const PROBE_ID = '0123456789abcdef01234567'
const PROBE_VALUES = [
  PROBE_ID,
  '01234567-89ab-cdef-0123-456789abcdef',
  '0a.json',
  '0123456789ab.json',
]

/** The path with each parameter filled by a value its pattern accepts. */
function probePath(path: string): string {
  return path
    .split('/')
    .map((segment) => {
      if (segment === '*') return 'x'
      const param = /^:\w+(?:\{(.+)\})?\??$/u.exec(segment)

      if (!param) return segment
      const pattern = param[1]

      if (pattern === undefined) return PROBE_ID

      return (
        PROBE_VALUES.find((value) => new RegExp(`^(?:${pattern})$`, 'u').test(value)) ?? PROBE_ID
      )
    })
    .join('/')
}

type Matched = [[MiddlewareHandler, { method: string; path: string }], unknown][]

const MISSING_BEARER = 'Missing Bearer token'

/*
 * Whether a request without credentials stops in `requireAuth`. The route's
 * own middleware runs in front of a stand-in endpoint, so no handler runs.
 * App-wide middleware (path `/*`) is left out; none of it authenticates.
 */
async function reachesRequireAuth(method: string, path: string): Promise<boolean> {
  const verb = method === 'ALL' ? 'GET' : method
  const url = probePath(path)
  const [matched] = app.router.match(verb, url) as unknown as [Matched]
  const at = matched.findLastIndex(([[, route]]) => route.method === method && route.path === path)

  if (at < 0) throw new Error(`${method} ${path} does not match ${url}`)
  const probe = new Hono()

  for (const [[handler, route]] of matched.slice(0, at)) {
    if (route.path !== '/*' && route.path !== '*') probe.use(path, handler)
  }
  probe.onError((error, c) => c.text(error instanceof Error ? error.message : 'error', 500))
  probe.on(verb, path, (c) => c.text('reached'))
  const response = await probe.request(url, { method: verb })

  return (await response.text()).includes(MISSING_BEARER)
}

const endpoints = [
  ...new Map(
    app.routes
      .filter(isEndpoint)
      .map((route) => [
        `${route.method} ${route.path}`,
        { method: route.method, path: route.path },
      ]),
  ).values(),
]
const served = await Promise.all(
  endpoints.map(async (route) => ({
    ...route,
    behindRequireAuth: await reachesRequireAuth(route.method, route.path),
  })),
)
const behind = new Map(
  served.map((route) => [`${route.method} ${route.path}`, route.behindRequireAuth]),
)
const behindRequireAuth = (route: { method: string; path: string }) =>
  behind.get(`${route.method.toUpperCase()} ${route.path}`) ?? false
/* Id prefixes whose every route is served through `handle()`. Add one once its area has moved. */
const HANDLED = [
  'admin',
  'agent.reminders',
  'agent.triggerHistory',
  'agent.triggers',
  'agentJournal',
  'agentSessions',
  'asanaApp',
  'auth',
  'avatars',
  'botFaces',
  'canvaApp',
  'cli',
  'cloudflareApp',
  'desktop',
  'discord',
  'discordApp',
  'feedback',
  'figmaApp',
  'githubApp',
  'gitlabApp',
  'health',
  'internal',
  'invitations',
  'invite',
  'jiraApp',
  'lark',
  'linearApp',
  'mcp',
  'meetings',
  'monid',
  'oauth',
  'plans',
  'plaudApp',
  'posthogApp',
  'push',
  'sentryApp',
  'slack',
  'slackApp',
  'supabaseApp',
  'teams.agentActivity',
  'teams.agentChanges',
  'teams.agentMemory',
  'teams.agentReminders',
  'teams.agentRuntime',
  'teams.agentRuntimes',
  'teams.agentStats',
  'teams.agentTriggers',
  'teams.aliyunAccounts',
  'teams.aliyunClusters',
  'teams.aliyunCredentials',
  'teams.aliyunEcsInstances',
  'teams.aliyunSwasInstances',
  'teams.allowedEmailDomains',
  'teams.architectureDiagrams',
  'teams.asanaAccounts',
  'teams.avatar',
  'teams.awsAccounts',
  'teams.awsCredentials',
  'teams.azureAccounts',
  'teams.betterstackIntegrations',
  'teams.billing',
  'teams.boxUsage',
  'teams.browserTabs',
  'teams.byTeamId.gitlabBindings',
  'teams.canvaIntegrations',
  'teams.claudeCodeRuntimes',
  'teams.cloudflareAccounts',
  'teams.cloudflareCredentials',
  'teams.clusters',
  'teams.codexRuntimes',
  'teams.composio',
  'teams.computerUsage',
  'teams.computers',
  'teams.connectorOauth',
  'teams.connectors',
  'teams.costDashboards',
  'teams.create',
  'teams.dashboards',
  'teams.databaseConnections',
  'teams.delete',
  'teams.designs',
  'teams.discord',
  'teams.discordInstallations',
  'teams.discoverable',
  'teams.encryption',
  'teams.entityRefs',
  'teams.favorites',
  'teams.figmaIntegrations',
  'teams.fileTransfers',
  'teams.gcpCloudRunRevisions',
  'teams.gcpCloudRunServices',
  'teams.gcpCredentials',
  'teams.gcpFirebase',
  'teams.gcpProjects',
  'teams.get',
  'teams.githubInstallations',
  'teams.gitlabBindings',
  'teams.grafanaInstances',
  'teams.hetznerAccounts',
  'teams.hetznerCredentials',
  'teams.hetznerServers',
  'teams.homeLayout',
  'teams.huaweiAccounts',
  'teams.huaweiCredentials',
  'teams.instaboxAccounts',
  'teams.instructions',
  'teams.invitations',
  'teams.jiraSites',
  'teams.knowledge',
  'teams.larkInstallations',
  'teams.leave',
  'teams.linearWorkspaces',
  'teams.linodeAccounts',
  'teams.linodeInstances',
  'teams.linodeLkeClusters',
  'teams.list',
  'teams.meetings',
  'teams.members',
  'teams.migration',
  'teams.monid',
  'teams.monidIntegrations',
  'teams.monitoring',
  'teams.notionIntegrations',
  'teams.onpremClusters',
  'teams.permissionGrantProposals',
  'teams.personalCredentials.token',
  'teams.plaudAccounts',
  'teams.posthogIntegrations',
  'teams.resendIntegrations',
  'teams.runtimeDesktop',
  'teams.runtimeFallbacks',
  'teams.runtimeTerminal',
  'teams.secureframeIntegrations',
  'teams.sentryAccounts',
  'teams.skills',
  'teams.slack',
  'teams.slackInstallations',
  'teams.sonarqubeIntegrations',
  'teams.supabaseIntegrations',
  'teams.tailscaleClients',
  'teams.tailscaleCredentials',
  'teams.tailscaleDevices',
  'teams.telegram',
  'teams.tencentAccounts',
  'teams.tencentClusters',
  'teams.tencentCredentials',
  'teams.transferOwnership',
  'teams.trelloIntegrations',
  'teams.update',
  'teams.upstashAccounts',
  'teams.uptimeKumaInstances',
  'teams.usage',
  'teams.vantaIntegrations',
  'teams.vault',
  'teams.vercelIntegrations',
  'teams.voiceCalls',
  'teams.voiceTranscriptions',
  'teams.voiceUsage',
  'teams.volcengineAccounts',
  'teams.volcengineClusters',
  'teams.volcengineCredentials',
  'teams.volcengineEcsInstances',
  'teams.webhooks',
  'teams.zeaburProjects',
  'teams.zeaburProviders',
  'teams.zeaburServers',
  'telegram',
  'trelloApp',
  'vault',
  'vercelApp',
  'webhooks',
  'wellKnown',
  'whatsapp',
]

const dir = new URL('../../generated/route-registry/', import.meta.url)
/* Read under another name, so that the import below still sees what is written here. */
const committed = await Promise.all(
  readdirSync(dir)
    .filter((name) => name.endsWith('.routes.ts'))
    .map(async (name) => {
      const file = `${new URL(name, dir).href}?committed`
      const areas = Object.values((await import(file)) as Record<string, RouteArea>)

      return areas.flatMap((area) =>
        Object.entries(area).map(([id, { method, path }]) => ({ id, method, path })),
      )
    }),
)
/* What clients see: a documented route's id is its operation id. */
const published = Object.entries(openApiDocument.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, { operationId }]) => ({ method, path, operationId })),
)
const declarations = Object.assign(
  {},
  ...(await Promise.all(
    readdirSync(dir)
      .filter((name) => name.endsWith('.policy.ts'))
      .map(async (name) => {
        const file = `${new URL(name, dir).href}?committed`
        const areas = Object.values(
          (await import(file)) as Record<string, Record<string, { agents?: AgentAnswers }>>,
        )

        return Object.fromEntries(
          areas.flatMap((area) => Object.entries(area).map(([id, { agents }]) => [id, agents])),
        )
      }),
  )),
) as Record<string, AgentAnswers | undefined>
const built = buildRegistry(
  served,
  declared as Record<string, RouteAccess>,
  committed.flat(),
  declarations,
)
const files = renderRegistry(built)

if (process.env.ROUTE_REGISTRY_WRITE === '1') {
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of files) writeFileSync(new URL(name, dir), content)
}

const { policies, routes } = await import('@/generated/route-registry')

type Policy = {
  access: RouteAccess
  scope: string
  agents?: Record<string, string>
  refine?: string
}
const policyMap = policies as unknown as Record<string, Policy>
const routeMap = routes as unknown as Record<string, { method: string; path: string }>

describe('generated route registry', () => {
  test('is up to date with the served routes and the access code', () => {
    const stale = [...files]
      .filter(([name, content]) => {
        const file = new URL(name, dir)

        return !existsSync(file) || readFileSync(file, 'utf8') !== content
      })
      .map(([name]) => name)
    const extra = readdirSync(dir).filter((name) => !files.has(name))

    expect({ stale, extra }).toEqual({ stale: [], extra: [] })
  })

  test('declares every served route once, and nothing else', () => {
    const declaredRoutes = Object.values(routeMap)
      .map((route) => `${route.method.toUpperCase()} ${route.path}`)
      .sort((a, b) => a.localeCompare(b))
    const servedRoutes = served
      .map((route) => `${route.method} ${route.path}`)
      .sort((a, b) => a.localeCompare(b))

    expect(declaredRoutes).toEqual(servedRoutes)
  })

  test('every route has exactly one policy', () => {
    expect(Object.keys(policyMap).sort((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(routeMap).sort((a, b) => a.localeCompare(b)),
    )
  })

  test('access matches route-access.json', () => {
    const table = declared as Record<string, RouteAccess>
    const mismatched = Object.entries(routeMap)
      .map(([id, route]) => ({
        id,
        declared:
          route.method === 'all'
            ? ALL_METHOD_ACCESS[route.path]?.access
            : table[`${route.method.toUpperCase()} ${route.path}`],
        policy: policyMap[id]?.access,
      }))
      .filter((row) => row.declared !== row.policy)

    expect(mismatched).toEqual([])
  })

  test('routes that authenticate on their own carry their refine hook', () => {
    // Every OWN_AUTH router still serves a route.
    expect(
      Object.keys(OWN_AUTH).filter(
        (prefix) =>
          !Object.values(routeMap).some((route) => ownAuthOf(route.path) === OWN_AUTH[prefix]),
      ),
    ).toEqual([])

    const missing = Object.entries(routeMap)
      .filter(([id, route]) => {
        const own = ownAuthOf(route.path)

        return own !== undefined && policyMap[id]?.refine !== own.refine
      })
      .map(([id]) => id)
    const covered = Object.values(routeMap).filter((route) => ownAuthOf(route.path)).length

    expect({ missing, covered: covered > 0 }).toEqual({ missing: [], covered: true })
  })

  test('every all-method entry is a served endpoint with its refine hook', () => {
    const servedAll = new Set(
      served.filter((route) => route.method === 'ALL').map((route) => route.path),
    )
    const refines = Object.fromEntries(
      Object.entries(routeMap)
        .filter(([, route]) => route.method === 'all')
        .map(([id, route]) => [route.path, policyMap[id]?.refine]),
    )

    expect(Object.keys(ALL_METHOD_ACCESS).filter((path) => !servedAll.has(path))).toEqual([])
    expect(refines).toEqual(
      Object.fromEntries(
        Object.entries(ALL_METHOD_ACCESS).map(([path, entry]) => [path, entry.refine]),
      ),
    )
  })

  test('the requireAuth probe matches how the routers authenticate', () => {
    const sample = [
      'GET /auth/cli-tokens',
      'GET /teams/:teamId',
      'GET /teams/:teamId/boards',
      'GET /agent-sessions/:sessionId',
      'POST /mcp',
      'GET /admin/session',
      'GET /internal/claude-code-runtime-skills/:teamId',
      'POST /webhooks/:triggerId',
      'GET /health',
    ]

    expect(Object.fromEntries(sample.map((key) => [key, behind.get(key)]))).toEqual({
      'GET /auth/cli-tokens': true,
      'GET /teams/:teamId': true,
      'GET /teams/:teamId/boards': true,
      'GET /agent-sessions/:sessionId': true,
      'POST /mcp': false,
      'GET /admin/session': false,
      'GET /internal/claude-code-runtime-skills/:teamId': false,
      'POST /webhooks/:triggerId': false,
      'GET /health': false,
    })
  })

  test('routes outside requireAuth answer only for the kinds OWN_AUTH names', () => {
    const extra = Object.entries(routeMap)
      .filter(([, route]) => !behindRequireAuth(route))
      .filter(([id, route]) => {
        const accepts = ownAuthOf(route.path)?.accepts ?? []

        return Object.entries(policyMap[id]?.agents ?? {}).some(
          ([kind, answer]) =>
            answer !== 'deny' && !accepts.includes(kind as (typeof accepts)[number]),
        )
      })
      .map(([id]) => id)

    expect(extra).toEqual([])
  })

  test('agent answers match what the access functions decide today', () => {
    const mismatched = Object.entries(routeMap)
      .map(([id, route]) => {
        const live = currentAgentAnswers(route.method, route.path, behindRequireAuth(route))
        const agents = policyMap[id]?.agents ?? {}

        return {
          id,
          live,
          policy: Object.fromEntries(
            Object.keys(live).map((kind) => [kind, agents[kind] ?? 'deny']),
          ),
        }
      })
      .filter((row) => JSON.stringify(row.live) !== JSON.stringify(row.policy))

    expect(mismatched).toEqual([])
  })

  test('routes served through handle() sit at the method and path of their id', () => {
    const tagged = app.routes.flatMap((route) => {
      // Hono wraps the handlers of a sub-app that has its own error handler.
      const id = routeIdOf(findTargetHandler(route.handler))

      return id === undefined ? [] : [{ id, method: route.method, path: route.path }]
    })
    const misplaced = tagged
      .filter(({ id, method, path }) => {
        const route = routeMap[id]

        return route?.method.toUpperCase() !== method || route.path !== path
      })
      .map(({ id }) => id)

    const under = (prefix: string) =>
      Object.keys(routeMap).filter((id) => id === prefix || id.startsWith(`${prefix}.`))

    expect({
      misplaced,
      unknown: HANDLED.filter((prefix) => under(prefix).length === 0),
      ids: tagged.map(({ id }) => id).sort((a, b) => a.localeCompare(b)),
    }).toEqual({
      misplaced: [],
      unknown: [],
      ids: HANDLED.flatMap(under).sort((a, b) => a.localeCompare(b)),
    })
  })

  test('published OpenAPI operations keep their operation id', () => {
    const missing = published
      .filter((op) => {
        const route = routeMap[op.operationId]

        return (
          route?.method !== op.method || route.path !== op.path.replace(/\{([^{}]+)\}/gu, ':$1')
        )
      })
      .map((op) => op.operationId)

    expect(missing).toEqual([])
  })
})
