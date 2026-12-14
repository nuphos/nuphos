import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

const REFRESH_MS = 60 * 60 * 1000
const MAX_PAGES = 200

let cached: { at: number; endpoints: Set<string> } | null = null
let loading: Promise<void> | null = null

const key = (provider: string, endpoint: string) => `${provider} ${endpoint}`

/**
 * Monid's public list of read-only endpoints: those that create, change or
 * delete nothing in the workspace and take no action outside their response.
 */
async function load(): Promise<void> {
  const endpoints = new Set<string>()
  let cursor: string | undefined

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${config.monid.upstreamUrl}/public/v1/endpoints`)

    url.searchParams.set('readonly', 'true')
    url.searchParams.set('limit', '100')
    if (cursor) url.searchParams.set('cursor', cursor)
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })

    if (!res.ok) throw new Error(`Monid catalog returned ${String(res.status)}`)
    const body = (await res.json()) as {
      items?: { provider?: unknown; endpoint?: unknown }[]
      cursor?: unknown
    }

    for (const item of body.items ?? []) {
      if (typeof item.provider === 'string' && typeof item.endpoint === 'string') {
        endpoints.add(key(item.provider, item.endpoint))
      }
    }
    if (typeof body.cursor !== 'string' || !body.cursor) {
      cached = { at: Date.now(), endpoints }

      return
    }
    cursor = body.cursor
  }
  throw new Error('Monid catalog did not end')
}

/**
 * Whether Monid lists the endpoint as read-only. The list is refreshed hourly;
 * a failed refresh keeps the last one, and with none loaded runs are refused.
 */
export async function isReadOnlyMonidEndpoint(provider: string, endpoint: string) {
  if (!cached || Date.now() - cached.at > REFRESH_MS) {
    loading ??= load()
      .catch((error: unknown) => {
        // Keep the last list for another hour rather than retry on every run.
        if (cached) cached = { ...cached, at: Date.now() }
        logEvent('warn', 'monid.catalog_refresh_failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        loading = null
      })
    await loading
  }
  if (!cached) {
    throw new AppError(
      503,
      'monid_catalog_unavailable',
      "Monid's endpoint list could not be loaded. Try again shortly.",
    )
  }

  return cached.endpoints.has(key(provider, endpoint))
}

/** Tests start from an empty list. */
export function resetMonidCatalog() {
  cached = null
}
