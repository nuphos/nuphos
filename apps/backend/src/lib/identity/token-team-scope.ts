import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * The one team an agent token may reach, for the rest of its request. Team
 * access is checked in a few central places (membership, the team list,
 * conversation access) rather than in every route, so those consult this
 * instead of each route learning about agent tokens.
 */
const scope = new AsyncLocalStorage<{ teamIds: readonly string[] }>()

export function runInTokenTeamScope<T>(teamId: string | readonly string[], fn: () => T): T {
  const teamIds = typeof teamId === 'string' ? [teamId] : [...teamId]

  return scope.run({ teamIds }, fn)
}

/**
 * Runs `fn` with no token limit. A connection shared by every request must be made this way:
 * its events run where it was made, so one made inside a limited request would limit them all.
 */
export function outsideTokenTeamScope<T>(fn: () => T): T {
  return scope.exit(fn)
}

/** The team the current request is limited to, or undefined for no limit. */
export function tokenTeamScope(): string | undefined {
  const teamIds = scope.getStore()?.teamIds

  return teamIds?.length === 1 ? teamIds[0] : undefined
}

/** Every team the current request is limited to, or undefined for no limit. */
export function tokenTeamScopes(): readonly string[] | undefined {
  return scope.getStore()?.teamIds
}

/**
 * The `teamId` a query must match under an agent token: its own team, or
 * nothing at all when the caller names another one. Undefined without a token
 * limit, so callers keep their usual filter. Team-less rows never match.
 */
// eslint-disable-next-line sonarjs/function-return-type -- a team id or a Mongo $in filter
export function tokenTeamFilter(
  teamId: string | undefined,
): string | { $in: string[] } | undefined {
  const limit = tokenTeamScopes()

  if (limit === undefined) return undefined
  if (teamId !== undefined) return limit.includes(teamId) ? teamId : { $in: [] }
  if (limit.length === 1) return limit[0]

  return { $in: [...limit] }
}

/** Whether a request limited by an agent token may touch `teamId`. */
export function inTokenTeamScope(teamId: string | undefined): boolean {
  const limit = tokenTeamScopes()

  if (limit === undefined) return true

  return teamId !== undefined && limit.includes(teamId)
}
