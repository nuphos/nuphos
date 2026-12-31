const PATH_ID = /^[A-Za-z0-9_-]{1,128}$/

export function isValidPathId(value: string): boolean {
  return PATH_ID.test(value)
}

export function requirePathId(value: string, label = 'id'): string {
  if (!isValidPathId(value)) throw new Error(`Invalid ${label}`)

  return value
}

/**
 * Refuses API routes whose pathname does not start with a single `/`,
 * contains `#` or `\`, has `.` or `..` segments, or carries percent-encoded
 * dots or slashes (`%2e`, `%2f`, `%5c`, case-insensitive). Query parameters
 * after the first `?` are left untouched.
 */
export function isSafeRequestRoute(route: string): boolean {
  if (!route.startsWith('/') || route.startsWith('//')) return false
  const queryIndex = route.indexOf('?')
  const pathname = queryIndex === -1 ? route : route.slice(0, queryIndex)

  if (pathname.includes('#') || pathname.includes('\\')) return false

  return pathname.split('/').every((segment) => {
    const lower = segment.toLowerCase()

    return (
      lower !== '.' &&
      lower !== '..' &&
      !lower.includes('%2e') &&
      !lower.includes('%2f') &&
      !lower.includes('%5c')
    )
  })
}

export function assertSafeRequestRoute(route: string): string {
  if (!isSafeRequestRoute(route)) throw new Error('Invalid request route')

  return route
}
