import { AppError } from '@/lib/errors'
import { mcpServerUrlReason } from '@/lib/mcp/team-servers'
import { OutboundBlockedError, pinnedFetch } from '@/lib/net/safe-outbound'

export type OAuth21Fetch = typeof pinnedFetch

/** Why a request to an OAuth endpoint failed: no response at all, a non-2xx
 * response (a 3xx included, since redirects are not followed), or a body that
 * is not JSON. */
export type OAuth21FailureKind = 'network' | 'http' | 'invalid_json'

export class OAuth21UpstreamError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly oauthError?: string,
    public readonly failure?: { kind: OAuth21FailureKind; location?: string },
  ) {
    super(message)
    this.name = 'OAuth21UpstreamError'
  }
}

export const OAUTH21_FETCH_TIMEOUT_MS = 30_000
const MAX_JSON_BYTES = 256 * 1024

/** Validates OAuth/MCP endpoint URLs (`https://`, or private `http://` when allowed). */
export function assertSafeOAuthUrl(raw: string, label = 'OAuth endpoint'): URL {
  const reason = mcpServerUrlReason(raw)

  if (reason) throw new AppError(400, 'invalid_oauth_url', `${label}: ${reason}`)

  return new URL(raw)
}

export function assertSafeAuthorizeUrl(raw: string): URL {
  let url: URL

  try {
    url = new URL(raw)
  } catch {
    throw new AppError(400, 'invalid_oauth_url', 'Authorization endpoint is not a valid URL')
  }
  assertSafeOAuthUrl(`${url.origin}${url.pathname}`, 'Authorization endpoint')

  return url
}

async function readBoundedText(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  for (;;) {
    const { done, value } = await reader.read()

    if (done) break
    total += value.byteLength
    if (total > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => {
        /* ignore */
      })
      throw new OAuth21UpstreamError(502, 'Upstream OAuth response exceeded size limit')
    }
    chunks.push(value)
  }

  return Buffer.concat(chunks, total).toString('utf8')
}

export async function fetchOAuthJson<T>(
  url: string,
  init: Parameters<OAuth21Fetch>[1],
  fetchFn: OAuth21Fetch,
): Promise<T> {
  const parsed = new URL(url)
  let response: Response

  try {
    response = await fetchFn(url, {
      ...init,
      signal: AbortSignal.timeout(OAUTH21_FETCH_TIMEOUT_MS),
    })
  } catch (error) {
    if (error instanceof OutboundBlockedError) {
      throw new AppError(error.status, 'outbound_blocked', error.message)
    }
    throw new OAuth21UpstreamError(502, `OAuth request to ${parsed.pathname} failed`, undefined, {
      kind: 'network',
    })
  }
  const text = await readBoundedText(response).catch(() => '')

  if (!response.ok) {
    let oauthError: string | undefined

    try {
      const parsedError = JSON.parse(text) as { error?: unknown }

      if (typeof parsedError.error === 'string') oauthError = parsedError.error
    } catch {
      // Upstream body is not JSON; never echo it into errors.
    }
    throw new OAuth21UpstreamError(
      response.status,
      `OAuth ${parsed.pathname} failed (HTTP ${String(response.status)})`,
      oauthError,
      { kind: 'http', location: response.headers.get('location') ?? undefined },
    )
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new OAuth21UpstreamError(
      502,
      `OAuth ${parsed.pathname} returned invalid JSON`,
      undefined,
      { kind: 'invalid_json' },
    )
  }
}
