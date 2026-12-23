import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

import { OAuth21UpstreamError } from './oauth21-http'

/** One metadata URL tried during discovery and what came back, so a failed
 * discovery can say which URLs failed and how instead of one generic error. */
export type DiscoveryAttempt = { url: string; outcome: string }

/** Origin and path only: a query string can carry tokens and is never logged.
 * A relative `raw` (a redirect's Location) resolves against `base`. */
export function urlForLog(raw: string, base?: string): string {
  try {
    const url = new URL(raw, base)

    return `${url.origin}${url.pathname}`
  } catch {
    return '(invalid URL)'
  }
}

export function attemptOutcome(error: unknown, url: string): string {
  if (!(error instanceof OAuth21UpstreamError)) return 'error'
  switch (error.failure?.kind) {
    case 'network':
      return 'network error'
    case 'invalid_json':
      return 'not JSON'
    case 'http': {
      const status = String(error.status)

      if (error.status < 300 || error.status >= 400) return `HTTP ${status}`
      const location = error.failure.location

      return location
        ? `redirect HTTP ${status} to ${urlForLog(location, url)}`
        : `redirect HTTP ${status}`
    }
    case undefined:
      return 'error'
  }
}

/** Marks the latest attempt as fetched but unusable (valid JSON, wrong shape). */
export function markUnusable(attempts: DiscoveryAttempt[], outcome: string): void {
  const last = attempts.at(-1)

  if (last?.outcome === 'ok') last.outcome = outcome
}

/**
 * Every metadata URL answering 404 means the server publishes no OAuth
 * metadata, which no retry fixes: a 4xx that points to a token instead. Any
 * other failure (a redirect, a 5xx, a network error, a document without the
 * endpoints) may be ours or transient, so it stays a 502 that lists each URL
 * and what it returned.
 */
export function discoveryFailure(mcpUrl: URL, attempts: DiscoveryAttempt[]): AppError {
  const notPublished =
    attempts.length > 0 && attempts.every((attempt) => attempt.outcome === 'HTTP 404')
  const tried = attempts.map((attempt) => `${attempt.url} (${attempt.outcome})`)

  logEvent('warn', 'mcp.oauth.discovery_failed', {
    mcp_url: urlForLog(mcpUrl.toString()),
    not_published: notPublished,
    attempts: tried,
  })
  if (notPublished) {
    return new AppError(
      400,
      'oauth_metadata_not_found',
      'This MCP server does not publish OAuth 2.1 metadata, so browser sign-in is not available. Switch this connector to Static headers with an API token instead.',
      { attempts },
    )
  }

  return new AppError(
    502,
    'oauth_discovery_failed',
    `Could not discover OAuth 2.1 authorization metadata for this MCP server. Tried: ${tried.join('; ')}`,
    { attempts },
  )
}
