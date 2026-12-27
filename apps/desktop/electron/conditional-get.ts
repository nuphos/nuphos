// GET bodies the backend tagged with an ETag, so a poll that finds nothing new
// costs a 304 instead of the whole list. Node's fetch has no HTTP cache. A body is stored as it
// came: an end-to-end encrypted team's titles and names are opened each time it is read.

import { holdsName } from './vault/envelope.ts'

import type { SignedIn } from './account-request.ts'

type Stored = { readonly etag: string; readonly text: string }

/** One GET in flight: where its body is stored, and the body it revalidates. */
export type ConditionalGet = { readonly key: string; readonly stored?: Stored }

// Set by vault/conversation.ts, whose own requests are read here, so it cannot be imported.
let openNames: (<T>(teamId: string, value: T) => Promise<T>) | undefined

export const openNamesWith = (open: typeof openNames) => {
  openNames = open
}

const TEAM = /(?:^\/teams\/|[?&]teamId=)([^/?&]+)/

/** A body parsed, with its titles and names opened when `route` says whose team they are. */
async function parsed<T>(text: string, route: string): Promise<T> {
  const value = JSON.parse(text) as T
  const team = holdsName(text) ? TEAM.exec(route)?.[1] : undefined

  return team && openNames ? openNames(decodeURIComponent(team), value) : value
}

const NO_STORE = /(?:^|,)\s*no-store\s*(?:,|$)/i
const MAX_CHARS = 8_000_000
const MAX_ENTRY_CHARS = 2_000_000
const entries = new Map<string, Stored>()
const watched = new WeakSet<AbortSignal>()
let chars = 0

const opaque = (tag: string) => tag.trim().replace(/^W\//, '')

function forget(key: string): void {
  const stored = entries.get(key)

  if (!stored) return
  chars -= stored.text.length
  entries.delete(key)
}

export function clearConditionalGets(): void {
  entries.clear()
  chars = 0
}

/** Adds `If-None-Match` to a GET whose body is stored. Other methods are untouched. */
export function beginGet(
  account: SignedIn,
  method: string,
  route: string,
  headers: Record<string, string>,
): ConditionalGet | undefined {
  if (method.toUpperCase() !== 'GET') return undefined
  // A sign-out or account switch aborts the signal; stored bodies go with it.
  if (!watched.has(account.signal)) {
    watched.add(account.signal)
    account.signal.addEventListener('abort', clearConditionalGets, { once: true })
  }
  const key = `${account.api} ${account.userId ?? ''} ${route}`
  const stored = entries.get(key)

  if (stored) {
    entries.delete(key)
    entries.set(key, stored)
    headers['if-none-match'] = stored.etag
  }

  return { key, stored }
}

/**
 * The stored body when the backend answered 304 to its tag. RFC 9111 §4.3.4:
 * only a 304 whose ETag matches the stored one may reuse it; otherwise the
 * entry is dropped and the 304 is left to fail like any non-2xx.
 */
export function notModified(
  get: ConditionalGet | undefined,
  res: Response,
  route: string,
): { value: Promise<unknown> } | null {
  if (res.status !== 304 || !get?.stored) return null
  const etag = res.headers.get('etag')

  if (!etag || opaque(etag) !== opaque(get.stored.etag)) {
    forget(get.key)

    return null
  }

  return { value: parsed(get.stored.text, route) }
}

/** Parses a 2xx body; a GET's is stored when it carries an ETag and allows storing. */
export async function readJson<T>(
  get: ConditionalGet | undefined,
  res: Response,
  route: string,
): Promise<T> {
  const text = await res.text()

  if (!get) return parsed(text, route)
  const etag = res.headers.get('etag')
  const value = await parsed<T>(text, route)

  const storable = !NO_STORE.test(res.headers.get('cache-control') ?? '')

  forget(get.key)
  if (etag && storable && text.length <= MAX_ENTRY_CHARS) {
    entries.set(get.key, { etag, text })
    chars += text.length
    for (const key of entries.keys()) {
      if (chars <= MAX_CHARS) break
      forget(key)
    }
  }

  return value
}
