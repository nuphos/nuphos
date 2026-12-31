import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

const REFRESH_MS = 60 * 60 * 1000
const MAX_PAGES = 200

type List = { at: number; endpoints: Set<string> }

// One list per provider: the whole catalog is too long to page through while a run waits.
const lists = new Map<string, List>()
const loading = new Map<string, Promise<List | undefined>>()

/**
 * Monid's public list of a provider's read-only endpoints: those that create,
 * change or delete nothing in the workspace and take no action outside their
 * response.
 */
async function load(provider: string): Promise<List> {
  const endpoints = new Set<string>()
  let cursor: string | undefined

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${config.monid.upstreamUrl}/public/v1/endpoints`)

    url.searchParams.set('provider', provider)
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
      if (item.provider === provider && typeof item.endpoint === 'string') {
        endpoints.add(item.endpoint)
      }
    }
    if (typeof body.cursor !== 'string' || !body.cursor) return { at: Date.now(), endpoints }
    cursor = body.cursor
  }
  throw new Error('Monid catalog did not end')
}

async function refresh(provider: string): Promise<List | undefined> {
  try {
    const list = await load(provider)

    // Only providers with something listed are kept: the name is the caller's.
    if (list.endpoints.size) lists.set(provider, list)
    else lists.delete(provider)

    return list
  } catch (error) {
    logEvent('warn', 'monid.catalog_refresh_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
    const last = lists.get(provider)

    // Keep the last list for another hour rather than retry on every run.
    if (last) last.at = Date.now()

    return last
  }
}

/**
 * Whether Monid lists the endpoint as read-only. A provider's list is refreshed
 * hourly; a failed refresh keeps the last one, and with none loaded runs are
 * refused.
 */
export async function isReadOnlyMonidEndpoint(provider: string, endpoint: string) {
  let list = lists.get(provider)

  if (!list || Date.now() - list.at > REFRESH_MS) {
    let pending = loading.get(provider)

    if (!pending) {
      pending = refresh(provider).finally(() => loading.delete(provider))
      loading.set(provider, pending)
    }
    list = await pending
  }
  if (!list) {
    throw new AppError(
      503,
      'monid_catalog_unavailable',
      "Monid's endpoint list could not be loaded. Try again shortly.",
    )
  }

  return list.endpoints.has(endpoint)
}

/** Tests start from an empty list. */
export function resetMonidCatalog() {
  lists.clear()
}
