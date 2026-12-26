import { ObjectId } from 'mongodb'

import { canMintCredentials } from '@/lib/byos/credential-role'
import { AppError } from '@/lib/errors'
import { authenticateToken, getTeamMembership } from '@/lib/identity'
import { readAIConsent, shownConsentVersion } from '@/lib/identity/ai-consent'
import { cliTokenDenied } from '@/lib/identity/cli-token-access'
import { authenticateCliToken, isCliToken } from '@/lib/identity/cli-tokens'
import { cliTokenKind, mintPrincipal } from '@/lib/identity/principal'
import { isStepUpRequest, requireRecentVerification } from '@/lib/identity/step-up'
import { runInTokenTeamScope } from '@/lib/identity/token-team-scope'
import { bindingAccessPrincipals } from '@/middleware/auth/binding-access'

import type { NuphosTeamRole } from '@/lib/identity'
import type { AuthVariables, TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth/types'
import type { MiddlewareHandler } from 'hono'

export const requireAuth: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  const header = c.req.header('Authorization')

  if (!header?.startsWith('Bearer ')) {
    throw new AppError(401, 'unauthorized', 'Missing Bearer token')
  }
  const token = header.slice('Bearer '.length)

  const result = isCliToken(token)
    ? await authenticateCliToken(token)
    : await authenticateToken(token)

  if (!result) {
    throw new AppError(401, 'unauthorized', 'Invalid or expired token')
  }

  const { user } = result
  const cliToken = 'cliToken' in result ? result.cliToken : undefined
  const limited =
    cliToken ?? ('agentRun' in result && result.agentRun ? { kind: 'run' as const } : null)
  const denied = limited && cliTokenDenied(limited, c.req.method, c.req.path)

  if (denied) throw new AppError(403, 'cli_token_forbidden', denied)
  // CLI tokens and agent runs are exempt: minting them already took a step-up.
  if (!limited && isStepUpRequest(c)) {
    await requireRecentVerification(user.id, 'sessionId' in result ? result.sessionId : undefined)
  }

  if (!ObjectId.isValid(user.id)) {
    throw new AppError(500, 'invalid_user_id', 'Nuphos returned a non-ObjectId user id')
  }

  const consentVersion = c.req.header('x-nuphos-ai-consent-version')

  if (
    consentVersion &&
    !c.req.path.startsWith('/auth/') &&
    !c.req.path.startsWith('/push/devices') &&
    !/\/(abort|cancel|cancel-runtime)$/.test(c.req.path)
  ) {
    const shown = shownConsentVersion(consentVersion)

    if (!shown || !(await readAIConsent(user.id, shown)).accepted) {
      throw new AppError(
        403,
        'ai_consent_required',
        'Review and accept the current AI data sharing notice in the app before using AI features',
      )
    }
  }

  c.set('userId', user.id)
  c.set('principal', mintPrincipal(cliToken ? cliTokenKind(cliToken) : 'session', user.id))
  c.set('userEmail', user.email)
  c.set('userName', user.name)
  c.set('user', user)
  c.set('authToken', token)
  if ('sessionId' in result && result.sessionId) c.set('sessionId', result.sessionId)
  if (cliToken) c.set('cliToken', cliToken)
  if ('agentRun' in result && result.agentRun) c.set('agentRun', true)
  if (cliToken?.teamId) return runInTokenTeamScope(cliToken.teamId, next)
  await next()
}

export function requireTeamMember(): MiddlewareHandler<{ Variables: TeamAuthVariables }> {
  return async (c, next) => {
    const userId = c.get('userId')
    const teamIdParam = c.req.param('teamId')

    if (!teamIdParam) throw new AppError(400, 'invalid_request', 'Missing teamId param')
    if (!ObjectId.isValid(teamIdParam)) {
      throw new AppError(400, 'invalid_id', `Invalid teamId: ${teamIdParam}`)
    }

    const membership = await getTeamMembership(userId, teamIdParam)

    if (!membership) {
      throw new AppError(403, 'forbidden', 'You are not a member of this team')
    }

    c.set('teamId', teamIdParam as VerifiedTeamId)
    c.set('teamRole', membership.role)
    c.set('team', membership.team)
    const others = bindingAccessPrincipals(c).filter((id) => id !== userId)

    if (others.length > 0) {
      c.set('conversationMayUseShared', await canMintCredentials(teamIdParam, others))
    }
    await next()
  }
}

/** The roles a team-role gate admits, readable off the middleware so the route
 *  table test can check every route's gate without calling it. */
export type TeamRoleGate = MiddlewareHandler<{ Variables: TeamAuthVariables }> & {
  teamRoles: readonly NuphosTeamRole[]
}

export function requireTeamRole(...allowed: NuphosTeamRole[]): TeamRoleGate {
  const gate: MiddlewareHandler<{ Variables: TeamAuthVariables }> = async (c, next) => {
    const role = c.get('teamRole')

    if (!allowed.includes(role)) {
      throw new AppError(403, 'forbidden', `Requires one of: ${allowed.join(', ')}`)
    }
    await next()
  }

  return Object.assign(gate, { teamRoles: allowed })
}

/** Reads, plus the datasource query endpoint, which is a POST but changes nothing. */
export function isGrafanaRead(method: string, upstreamPath: string): boolean {
  return (
    method === 'GET' || method === 'HEAD' || (method === 'POST' && upstreamPath === 'api/ds/query')
  )
}

/** The Grafana proxy runs as the admin-bound service account, so viewers may only read. */
export function requireGrafanaWriteRole(): MiddlewareHandler<{ Variables: TeamAuthVariables }> {
  return async (c, next) => {
    const upstreamPath = c.req.path.slice(c.req.path.indexOf('/proxy/') + '/proxy/'.length)

    if (!isGrafanaRead(c.req.method, upstreamPath) && c.get('teamRole') === 'VIEWER') {
      throw new AppError(403, 'forbidden', 'Requires one of: ADMINISTRATOR, EDITOR')
    }
    await next()
  }
}
