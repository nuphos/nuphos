import { scopedPathAllowed } from '@/lib/claude-code-preview/mcp-token'
import { cliTokenDenied } from '@/lib/identity/cli-token-access'
import {
  conversationTeamApiPathAllowed,
  conversationTeamApiRoute,
  dashboardPanelTeamApiRoute,
} from '@/routes/teams/conversation-api-routes'

import type { AgentAnswer, LimitedCredentialKind, RefineHookName, RouteAccess } from './types'

const ID = '64b5f1c2e4b0a1d2c3e4f501'

/** A path the route matches: an id for each param, `x` for a wildcard. */
export function concretePath(path: string): string {
  return path
    .replace(/:file\{[^}]*\}\}/, '0a')
    .replace(/:version\{[^}]*\}\}/, '0123456789ab')
    .replace(/:\w+(\{[^}]*\})?\??/g, ID)
    .replace(/\*/g, 'x')
}

function teamSuffix(path: string): string | null {
  const prefix = `/teams/${ID}`

  return path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : null
}

/** The rest of an `/agent-sessions/:sessionId/teams/:teamId/...` path. */
function agentSessionTeamSuffix(path: string): string | null {
  const prefix = `/agent-sessions/${ID}/teams/${ID}`

  return path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : null
}

/**
 * Endpoints registered for every method. route-access.json lists one method
 * per entry, so their access is kept here; the refine hook decides by method.
 */
export const ALL_METHOD_ACCESS: Readonly<
  Record<string, { access: RouteAccess; refine: RefineHookName }>
> = {
  '/teams/:teamId/grafana-instances/:instanceId/proxy/*': {
    access: 'member',
    refine: 'grafanaProxy',
  },
}

/**
 * Only routes behind `requireAuth` take their answers from `cliTokenDenied`.
 * Every other route denies each limited credential, unless its router
 * authenticates requests itself and is listed here with the kinds it accepts.
 * - `/mcp` (`requireMcpAuth`) accepts every CLI token and agent run; its
 *   refine hook limits what a Bot token may call.
 */
export const OWN_AUTH: Readonly<
  Record<string, { accepts: readonly LimitedCredentialKind[]; refine?: RefineHookName }>
> = {
  '/mcp': { accepts: ['personal', 'agent', 'run', 'bot'], refine: 'mcpTool' },
}

/** The `OWN_AUTH` entry whose router serves this path. */
export function ownAuthOf(path: string) {
  const prefix = Object.keys(OWN_AUTH).find((key) => path === key || path.startsWith(`${key}/`))

  return prefix === undefined ? undefined : OWN_AUTH[prefix]
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

const allowed = (denied: string | null): AgentAnswer => (denied === null ? 'allow' : 'deny')

/**
 * What the access functions in use today answer for each limited credential
 * on this route. `behindRequireAuth` says whether the route's middleware
 * reaches `requireAuth`. Checks a handler makes on its own are not seen
 * here, so an `allow` is an upper bound. The policies of read routes are
 * written from this, those of write routes are declared, and the parity test
 * holds both to it.
 */
export function currentAgentAnswers(
  method: string,
  path: string,
  behindRequireAuth: boolean,
): Record<LimitedCredentialKind, AgentAnswer> {
  if (method.toUpperCase() !== 'ALL') {
    return answersFor(method.toUpperCase(), path, behindRequireAuth)
  }
  const perMethod = METHODS.map((verb) => answersFor(verb, path, behindRequireAuth))
  const kinds = Object.keys(perMethod[0] ?? {}) as LimitedCredentialKind[]

  return Object.fromEntries(
    kinds.map((kind) => [
      kind,
      openAnswer(
        path,
        kind,
        perMethod.map((answers) => answers[kind]),
      ),
    ]),
  ) as Record<LimitedCredentialKind, AgentAnswer>
}

/**
 * An all-method endpoint records the answer of the methods that open it to a
 * kind; its refine hook (`ALL_METHOD_ACCESS`) narrows the request by method.
 */
function openAnswer(path: string, kind: string, answers: readonly AgentAnswer[]): AgentAnswer {
  const open = [...new Set(answers.filter((answer) => answer !== 'deny'))]

  if (open.length > 1) throw new Error(`ALL ${path} opens ${kind} in more than one way`)

  return open[0] ?? 'deny'
}

function answersFor(
  verb: string,
  path: string,
  behindRequireAuth: boolean,
): Record<LimitedCredentialKind, AgentAnswer> {
  const concrete = concretePath(path)
  const suffix = teamSuffix(concrete)
  const sessionSuffix = agentSessionTeamSuffix(concrete)
  // dashboardPanelSessionAuth: GETs of the panel's own session and team.
  const panelSession =
    verb === 'GET' && sessionSuffix !== null && conversationTeamApiPathAllowed(verb, sessionSuffix)
  const conversationScoped = scopedPathAllowed(concrete, { sid: ID, tid: ID })

  const answers: Record<LimitedCredentialKind, AgentAnswer> = {
    personal: allowed(cliTokenDenied({ kind: 'personal' }, verb, concrete)),
    agent: allowed(cliTokenDenied({ kind: 'agent' }, verb, concrete)),
    run: allowed(cliTokenDenied({ kind: 'run' }, verb, concrete)),
    bot: allowed(cliTokenDenied({ kind: 'agent', botSessionId: ID }, verb, concrete)),
    conversation:
      (suffix === null ? null : conversationTeamApiRoute(verb, suffix)) ??
      (conversationScoped ? 'allow' : 'deny'),
    panel:
      (suffix === null ? null : dashboardPanelTeamApiRoute(verb, suffix)) ??
      (panelSession ? 'allow' : 'deny'),
  }
  const own = ownAuthOf(path)

  if (!own && behindRequireAuth) return answers
  const accepts = own?.accepts ?? []

  return Object.fromEntries(
    Object.keys(answers).map((kind) => [
      kind,
      accepts.includes(kind as LimitedCredentialKind) ? 'allow' : 'deny',
    ]),
  ) as Record<LimitedCredentialKind, AgentAnswer>
}

export type CurrentPolicy = {
  access: RouteAccess
  agents: Record<LimitedCredentialKind, AgentAnswer>
}
