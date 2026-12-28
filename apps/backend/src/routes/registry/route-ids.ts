/** Coarse shape for the type system; `ROUTE_ID_PATTERN` is the exact rule. */
export type RouteIdFormat = `${string}.${string}`

/** Dotted camelCase segments, starting with the mount area: `teams.boards.create`. */
export const ROUTE_ID_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/

export function invalidRouteIds(ids: Iterable<string>): string[] {
  return [...ids].filter((id) => !ROUTE_ID_PATTERN.test(id))
}
