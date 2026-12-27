import { ALL_METHOD_ACCESS, currentAgentAnswers, ownAuthOf } from './current-policy'
import { invalidRouteIds } from './route-ids'

import type {
  AgentAnswer,
  LimitedCredentialKind,
  RefineHookName,
  RouteAccess,
  RouteMethod,
} from './types'

/** `behindRequireAuth`: the route's middleware reaches `requireAuth`. */
export type ServedRoute = { method: string; path: string; behindRequireAuth: boolean }

/** A row of the committed `*.routes.ts` files. */
export type CommittedRoute = { id: string; method: string; path: string }

export type GeneratedRoute = {
  id: string
  method: RouteMethod
  path: string
  access: RouteAccess
  scope: 'none' | 'user' | 'team' | 'conversation'
  agents: Partial<Record<LimitedCredentialKind, AgentAnswer>>
  refine?: RefineHookName
}

const VERBS: Record<string, string> = {
  get: 'get',
  post: 'create',
  put: 'put',
  patch: 'update',
  delete: 'delete',
  all: 'all',
}

const isParam = (segment: string) => segment.startsWith(':')

function camel(text: string): string {
  const words = text.split(/[^a-zA-Z0-9]+/u).filter(Boolean)
  const joined = words
    .map((word, i) => (i === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join('')
  const head = joined.charAt(0).toLowerCase() + joined.slice(1)

  return /^\d/u.test(head) ? `n${head}` : head
}

/** `GET /teams/:teamId/boards/:boardId` is `teams.boards.get`. */
function derivedId(method: string, path: string): string {
  const segments = path.split('/').filter(Boolean)
  const names = segments
    .filter((segment) => !isParam(segment))
    .map((segment) => (segment === '*' ? 'any' : camel(segment)))
  const last = segments.at(-1)
  const verb = method === 'get' && (last === undefined || !isParam(last)) ? 'list' : VERBS[method]

  return [...(names.length === 0 ? ['root'] : names.filter(Boolean)), verb ?? method].join('.')
}

function scopeOf(path: string, access: RouteAccess): GeneratedRoute['scope'] {
  if (/:teamId(?![\w?])/u.test(path)) return 'team'
  if (/:sessionId(?![\w?])/u.test(path)) return 'conversation'

  return access === 'public' ? 'none' : 'user'
}

const areaOf = (id: string) => id.split('.')[0] ?? id

const fileOf = (area: string) => area.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)

const routeKey = (route: { method: string; path: string }) =>
  `${route.method.toUpperCase()} ${route.path}`

/** The id of each committed route; a route may have one id only. */
function committedIds(committed: readonly CommittedRoute[]): Map<string, string> {
  const ids = new Map<string, string>()

  for (const route of committed) {
    const key = routeKey(route)
    const other = ids.get(key)

    if (other) throw new Error(`${key} has two ids, ${other} and ${route.id}. Remove one row.`)
    ids.set(key, route.id)
  }

  return ids
}

/**
 * A committed route keeps its id. Only a new one gets an id from its method and
 * path, and never one that another route has: adding a route renames nothing.
 */
function assignIds(
  routes: readonly ServedRoute[],
  committed: readonly CommittedRoute[],
): Map<string, string> {
  const ids = committedIds(committed)
  const holders = new Map(committed.map((route) => [route.id, routeKey(route)]))

  for (const route of routes) {
    const key = routeKey(route)

    if (ids.has(key)) continue
    const id = derivedId(route.method, route.path)
    const holder = holders.get(id)

    if (holder) {
      throw new Error(
        `${key} would get the id ${id}, which ${holder} has. Pick another id, add its row to ` +
          `src/generated/route-registry/${fileOf(areaOf(id))}.routes.ts and run this again.`,
      )
    }
    ids.set(key, id)
    holders.set(id, key)
  }

  return ids
}

const refineOf = (refine: RefineHookName | undefined) => (refine ? { refine } : {})

/** Every served route with its id and the policy the access code enforces today. */
export function buildRegistry(
  served: readonly ServedRoute[],
  access: Readonly<Record<string, RouteAccess>>,
  committed: readonly CommittedRoute[],
): GeneratedRoute[] {
  const routes = served
    .map((route) => ({ ...route, method: route.method.toLowerCase() }))
    .sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`))
  const ids = assignIds(routes, committed)

  return routes.map((route) => {
    const key = routeKey(route)
    const allMethods = route.method === 'all' ? ALL_METHOD_ACCESS[route.path] : undefined
    const declared = allMethods?.access ?? access[key]

    if (!declared) {
      throw new Error(
        route.method === 'all'
          ? `${key} has no entry in ALL_METHOD_ACCESS`
          : `${key} has no entry in route-access.json`,
      )
    }
    const agents = Object.fromEntries(
      Object.entries(currentAgentAnswers(route.method, route.path, route.behindRequireAuth)).filter(
        ([, answer]) => answer !== 'deny',
      ),
    )

    return {
      id: ids.get(key) ?? '',
      method: route.method as RouteMethod,
      path: route.path,
      access: declared,
      scope: scopeOf(route.path, declared),
      agents,
      ...refineOf(allMethods?.refine ?? ownAuthOf(route.path)?.refine),
    }
  })
}

const HEADER =
  '// Generated from the served routes and the current access code. Do not edit by hand:\n' +
  '// run `ROUTE_REGISTRY_WRITE=1 bun test src/routes/registry/parity.test.ts`.\n'

const q = (value: string) => JSON.stringify(value).replaceAll('"', "'")

function renderArea(area: string, routes: readonly GeneratedRoute[]): [string, string][] {
  const defs = routes.map(
    (r) => `  ${q(r.id)}: { method: ${q(r.method)}, path: ${JSON.stringify(r.path)} },`,
  )
  const policies = routes.map((r) => {
    const agents = Object.entries(r.agents).map(([kind, answer]) => `${kind}: ${q(answer)}`)
    const agentField = agents.length > 0 ? `, agents: { ${agents.join(', ')} }` : ''

    const refineField = r.refine ? `, refine: ${q(r.refine)}` : ''

    return `  ${q(r.id)}: { access: ${q(r.access)}, scope: ${q(r.scope)}${agentField}${refineField} },`
  })
  const file = fileOf(area)

  return [
    [
      `${file}.routes.ts`,
      `${HEADER}import type { RouteArea } from '@/routes/registry/types'\n\n` +
        `export const ${area}Routes = {\n${defs.join('\n')}\n} as const satisfies RouteArea\n`,
    ],
    [
      `${file}.policy.ts`,
      `${HEADER}import type { ${area}Routes } from './${file}.routes'\n` +
        `import type { PolicyFor } from '@/routes/registry/types'\n\n` +
        `export const ${area}Policies = {\n${policies.join('\n')}\n} as const satisfies PolicyFor<typeof ${area}Routes>\n`,
    ],
  ]
}

/** File name to content for `src/generated/route-registry/`. */
export function renderRegistry(routes: readonly GeneratedRoute[]): Map<string, string> {
  const invalid = invalidRouteIds(routes.map((route) => route.id))

  if (invalid.length > 0) throw new Error(`Invalid route ids: ${invalid.join(', ')}`)
  const areas = [...new Set(routes.map((route) => areaOf(route.id)))].sort((a, b) =>
    a.localeCompare(b),
  )
  const files = new Map<string, string>()

  for (const area of areas) {
    for (const [name, content] of renderArea(
      area,
      routes.filter((route) => areaOf(route.id) === area),
    )) {
      files.set(name, content)
    }
  }
  const imports = areas.flatMap((area) => [
    `import { ${area}Policies } from './${fileOf(area)}.policy'`,
    `import { ${area}Routes } from './${fileOf(area)}.routes'`,
  ])
  const list = (suffix: string) => areas.map((area) => `  ${area}${suffix},`).join('\n')

  files.set(
    'index.ts',
    `${HEADER}import { mergeAreas } from '@/routes/registry/merge-areas'\n\n${imports.join('\n')}\n\n` +
      `export const routes = mergeAreas(\n${list('Routes')}\n)\n\n` +
      `export const policies = mergeAreas(\n${list('Policies')}\n)\n`,
  )

  return files
}
