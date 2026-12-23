import { scopedPathAllowed } from '@/lib/claude-code-preview/mcp-token'
import { cliTokenDenied } from '@/lib/identity/cli-token-access'
import {
  conversationTeamApiRoute,
  dashboardPanelTeamApiRoute,
} from '@/routes/teams/conversation-api-routes'

import type { AgentAnswer, LimitedCredentialKind, RouteAccess } from './types'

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

const allowed = (denied: string | null): AgentAnswer => (denied === null ? 'allow' : 'deny')

/**
 * What the access functions in use today answer for each limited credential
 * on this route. The generated policies are written from this, and the
 * parity test holds them to it.
 */
export function currentAgentAnswers(
  method: string,
  path: string,
): Record<LimitedCredentialKind, AgentAnswer> {
  const concrete = concretePath(path)
  const verb = method.toUpperCase()
  const suffix = teamSuffix(concrete)
  const conversationScoped = scopedPathAllowed(concrete, { sid: ID, tid: ID })

  return {
    personal: allowed(cliTokenDenied({ kind: 'personal' }, verb, concrete)),
    agent: allowed(cliTokenDenied({ kind: 'agent' }, verb, concrete)),
    run: allowed(cliTokenDenied({ kind: 'run' }, verb, concrete)),
    bot: allowed(cliTokenDenied({ kind: 'agent', botSessionId: ID }, verb, concrete)),
    conversation:
      (suffix === null ? null : conversationTeamApiRoute(verb, suffix)) ??
      (conversationScoped ? 'allow' : 'deny'),
    panel: (suffix === null ? null : dashboardPanelTeamApiRoute(verb, suffix)) ?? 'deny',
  }
}

export type CurrentPolicy = {
  access: RouteAccess
  agents: Record<LimitedCredentialKind, AgentAnswer>
}
