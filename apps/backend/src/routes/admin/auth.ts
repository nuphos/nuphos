import { config } from '@/config'
import { collectCookieTokenCandidates } from '@/lib/cookie-auth'
import { AppError } from '@/lib/errors'
import { authenticateSession, getTeamMembership } from '@/lib/identity'

import type { NuphosUser } from '@/lib/identity'
import type { Router } from '@/routes/registry/router'
import type { MiddlewareHandler } from 'hono'

export type AdminVars = {
  adminAuthSource: 'nuphos-token'
  adminUserId?: string
}

export type AdminRouter = Router<'/admin', { Variables: AdminVars }>

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export const requireAdmin: MiddlewareHandler<{ Variables: AdminVars }> = async (c, next) => {
  // Admin auth is cookie-only, so refuse state changes a cross-site page
  // triggered (CSRF). Browsers always send Sec-Fetch-Site; server-side callers
  // that omit it are unaffected.
  if (!SAFE_METHODS.has(c.req.method) && c.req.header('Sec-Fetch-Site') === 'cross-site') {
    throw new AppError(403, 'forbidden', 'Cross-site admin requests are not allowed')
  }
  const cookieAuth = await authenticateCookieAdmin(c.req.header('Cookie'))

  if (cookieAuth.status === 'ok') {
    c.set('adminAuthSource', 'nuphos-token')
    c.set('adminUserId', cookieAuth.user.id)
    await next()

    return
  }
  if (cookieAuth.status === 'not-admin') {
    throw new AppError(403, 'forbidden', `Nuphos user ${cookieAuth.user.id} is not an Nuphos admin`)
  }
  throw new AppError(401, 'unauthorized', 'Missing Nuphos token')
}

type CookieAdminAuthResult =
  | { status: 'ok'; user: NuphosUser }
  | { status: 'missing' }
  | { status: 'not-admin'; user: NuphosUser }

async function authenticateCookieAdmin(
  cookieHeader: string | undefined,
): Promise<CookieAdminAuthResult> {
  let authenticatedUser: NuphosUser | null = null

  for (const token of collectCookieTokenCandidates(cookieHeader, config.admin.cookieNames)) {
    const result = await authenticateSession(token)

    if (!result) continue
    authenticatedUser = result.user
    if (await isAdminUser(result.user.id)) {
      return { status: 'ok', user: result.user }
    }
  }

  return authenticatedUser
    ? { status: 'not-admin', user: authenticatedUser }
    : { status: 'missing' }
}

// Admin = Administrator of the admin team (config.admin.teamId). Unconfigured
// means nobody is an admin, which is the safe end of that choice.
// The answer is cached in-memory so the check doesn't add a Mongo query to
// every admin request; a revoked role keeps access for at most the TTL.
const ADMIN_MEMBERSHIP_TTL_MS = 5 * 60_000
const ADMIN_MEMBERSHIP_CACHE_MAX = 1000
const adminMembershipCache = new Map<string, { isAdmin: boolean; expiresAt: number }>()

async function isAdminUser(userId: string): Promise<boolean> {
  const now = Date.now()
  const cached = adminMembershipCache.get(userId)

  if (cached && cached.expiresAt > now) return cached.isAdmin
  const adminTeamId = config.admin.teamId

  if (!adminTeamId) return false
  const membership = await getTeamMembership(userId, adminTeamId)
  const isAdmin = membership?.role === 'ADMINISTRATOR'

  if (adminMembershipCache.size >= ADMIN_MEMBERSHIP_CACHE_MAX) {
    const oldest = adminMembershipCache.keys().next().value

    if (oldest !== undefined) adminMembershipCache.delete(oldest)
  }
  adminMembershipCache.set(userId, { isAdmin, expiresAt: now + ADMIN_MEMBERSHIP_TTL_MS })

  return isAdmin
}
