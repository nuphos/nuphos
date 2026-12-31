// Keep this value in sync with ATLAS_ERROR_SENTINEL in electron/atlas.ts —
// the main/renderer split prevents a direct import.
const ATLAS_ERROR_SENTINEL = '__ATLAS_API_ERROR__'

export type AtlasError = {
  message: string
  code?: string
  details?: unknown
}

// Errors thrown by the atlas IPC `call()` helper encode `{message, code, details}`
// into Error.message under a sentinel prefix (custom Error fields don't survive
// the main→renderer hop). Recover the structured payload here.
//
// Electron's `ipcRenderer.invoke` wraps rejections with a prefix like
// `Error invoking remote method 'atlas:foo': Error: ...`, so the sentinel
// can be embedded mid-string — locate it with `indexOf`, not `startsWith`.
// Without a sentinel, only that wrapper and a plain `Error:` are dropped: a name
// such as `TimeoutError:` stays, because retryRead tells a timeout by it.
export function parseAtlasError(e: unknown): AtlasError {
  const raw = e instanceof Error ? e.message : String(e)
  const idx = raw.indexOf(ATLAS_ERROR_SENTINEL)

  if (idx === -1) return { message: withoutIpcWrapper(raw) || raw }
  try {
    const parsed = JSON.parse(raw.slice(idx + ATLAS_ERROR_SENTINEL.length)) as AtlasError

    if (typeof parsed?.message === 'string') return parsed
  } catch {
    // fall through
  }

  return { message: raw }
}

// `ipcRenderer.invoke` rejections arrive as
// `Error invoking remote method 'agent:foo': Error: <message>`. The group is the error's name.
const IPC_WRAPPER = /^Error invoking remote method '[^']*':\s*([A-Za-z]*Error:\s*)?/

/** The text without Electron's wrapper. A name other than a plain `Error:` stays. */
export function withoutIpcWrapper(raw: string): string {
  return raw
    .replace(IPC_WRAPPER, '$1')
    .replace(/^Error:\s*/i, '')
    .trim()
}

/** The message a failed IPC call carried, without Electron's wrapper or the backend's
 *  structured error encoding (a failed apply or status call arrives encoded). */
export const ipcErrorMessage = (cause: unknown, fallback: string) => {
  // Unwrapped before parsing, which would keep a name such as `TypeError:`.
  const message =
    cause instanceof Error
      ? parseAtlasError(cause.message.replace(IPC_WRAPPER, '')).message.trim()
      : ''

  return message || fallback
}

// Transient network-layer failures: offline, DNS lookup failure, connection
// refused/reset/timeout, or a request that exceeded its `AbortSignal.timeout()`
// budget. The main-process `fetch` surfaces these as a raw `TypeError: fetch
// failed` or a `TimeoutError: The operation was aborted due to timeout` (no
// atlas sentinel), so they read as opaque errors. The failed request itself
// stays rejected and must be retried (nothing here auto-recovers it) — but the
// underlying condition clears once connectivity returns or the backend catches
// up. Toast gating no longer relies on this classifier (see decideErrorToast —
// toasts are whitelist-only); isNetworkError remains for retry/reconnect
// decisions that need to distinguish connectivity loss from a real failure.
// Whitelist gate for error toasts (consumed by toast.apiError). Only failures
// the backend deliberately produced — a structured {code, message} recovered
// from the atlas sentinel — surface to the user: their messages are authored
// by our own error handler, so they are always meaningful. Everything else
// (network/TLS failures, proxy bodies, IPC wrapper noise, unexpected
// exceptions) reads as garbage in a toast and is suppressed; toast.apiError
// reports those to PostHog instead so failure rates stay queryable.
//
// subscription_required used to be suppressed here, back when every product
// route emitted it and a new team would get one toast per eager on-mount
// loader. The console is free now, so the only thing that raises it is an
// agent turn the user deliberately started — swallowing that would leave the
// composer looking broken. It goes through the whitelist like any other
// backend-authored error.
export type ErrorToastDecision =
  { action: 'show'; description: string } | { action: 'suppress'; reason: 'unexpected_error' }

// Hono's router 404 — "Route GET /teams/abc/missing-resource not found".
// The backend authored it, so it clears the whitelist, but it describes app ↔
// backend version skew, not anything the user did. Backends before the
// route_not_found code label it 'not_found', which real "Conversation not
// found" business errors also use, so those are matched by message shape.
const ROUTE_NOT_FOUND_MESSAGE = /^Route [A-Z]+ \S* not found$/

function isRouteNotFound(parsed: AtlasError): boolean {
  if (parsed.code === 'route_not_found') return true

  return parsed.code === 'not_found' && ROUTE_NOT_FOUND_MESSAGE.test(parsed.message)
}

// The backend answers every schema refusal "Invalid input"; which field and why are in `details`.
export function withRefusedFields({ message, code, details }: AtlasError): string {
  if (code !== 'validation_error') return message
  const { formErrors = [], fieldErrors = {} } = (details ?? {}) as {
    formErrors?: string[]
    fieldErrors?: Record<string, string[]>
  }
  const problems = [
    ...formErrors,
    ...Object.entries(fieldErrors).map(
      ([field, reasons]) => `${field}: ${[...new Set(reasons)].join(', ')}`,
    ),
  ]

  return problems.length > 0 ? `${message} (${problems.join('; ')})` : message
}

export function decideErrorToast(e: unknown): ErrorToastDecision {
  const parsed = parseAtlasError(e)

  if (isRouteNotFound(parsed)) {
    return { action: 'suppress', reason: 'unexpected_error' }
  }
  if (parsed.code !== undefined) {
    return { action: 'show', description: withRefusedFields(parsed) }
  }

  return { action: 'suppress', reason: 'unexpected_error' }
}

/**
 * Opening a chat failed because this reader can never see it: it is private to
 * people they are not, or it was deleted. The backend answers both with the
 * same 404 so a link never reveals that a private chat exists, so the two read
 * as one state. Offline, 5xx and version skew are not this: they can succeed on
 * a retry.
 */
export function isConversationUnavailable(e: unknown): boolean {
  if (parseAtlasError(e).code === 'forbidden') return true

  return isNotFound(e)
}

/** The backend says the requested resource does not exist. A route missing on
 *  an older backend is version skew, not this. */
export function isNotFound(e: unknown): boolean {
  const parsed = parseAtlasError(e)

  return parsed.code === 'not_found' && !isRouteNotFound(parsed)
}

/** Past its lifetime a file transfer is refused, then deleted: no retry brings it
 *  back. Only these codes say so; a missing chat is a 404 too. */
export function isTransferGone(e: unknown): boolean {
  const { code } = parseAtlasError(e)

  return code === 'transfer_expired' || code === 'transfer_not_found'
}

/** The backend refused the stored session itself (expired, revoked, or signed
 *  by another deployment); no retry can succeed, only signing in again. */
export function isSessionRejected(e: unknown): boolean {
  return parseAtlasError(e).code === 'unauthorized'
}

/** A connection's grant expired or was revoked (`<provider>_reconnect_required`);
 *  no retry can succeed until someone reconnects it. */
export function isReconnectRequired(e: unknown): boolean {
  return parseAtlasError(e).code?.endsWith('_reconnect_required') ?? false
}

/** The request outlived its account: a sign-out or account switch aborted it,
 *  or it went out after sign-out dropped the token and before the window
 *  reloaded. The window reloads into the next account; nothing failed. Only
 *  the message crosses IPC, so this reads the message. */
export function isAccountGone(e: unknown): boolean {
  const raw = e instanceof Error ? e.message : String(e)

  return raw.includes('AccountChangedError') || raw.endsWith('Error: Not signed in')
}

export function isNetworkError(e: unknown): boolean {
  const raw = (e instanceof Error ? e.message : String(e)).toLowerCase()

  return (
    raw.includes('fetch failed') ||
    // The main process's wording for an unanswered Kubernetes request.
    raw.includes("can't reach this cluster's api server") ||
    raw.includes('backend request failed') ||
    raw.includes('failed to fetch') ||
    raw.includes('networkerror when attempting to fetch resource') ||
    raw.includes('enotfound') ||
    raw.includes('econnrefused') ||
    raw.includes('econnreset') ||
    raw.includes('etimedout') ||
    raw.includes('eai_again') ||
    raw.includes('getaddrinfo') ||
    // Chromium's network stack (main-process net.fetch): net::ERR_CONNECTION_REFUSED, …
    raw.includes('net::err_') ||
    raw.includes('operation was aborted') ||
    raw.includes('aborted due to timeout') ||
    raw.includes('timed out') ||
    // undici fetch throws "Connect Timeout Error" / "Headers Timeout Error" /
    // "Body Timeout Error" — none of which contain "timed out". Match the
    // "timeout error" phrase specifically rather than a bare "timeout" so
    // app-level timeouts (e.g. a "query timeout" from the backend) still toast.
    raw.includes('timeout error') ||
    // Node TLS: "Client network socket disconnected before secure TLS
    // connection was established" — carries no ECONN* code in the message.
    raw.includes('socket disconnected') ||
    raw.includes('socket hang up')
  )
}
