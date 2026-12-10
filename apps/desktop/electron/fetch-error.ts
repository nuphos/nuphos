import { randomUUID } from 'node:crypto'

import { captureMain } from './analytics.ts'
import { AccountChangedError } from './auth-session.ts'

type ErrorLike = {
  name?: unknown
  message?: unknown
  code?: unknown
  syscall?: unknown
  cause?: unknown
  errors?: unknown
  socket?: unknown
}

type SocketInfo = {
  localAddress?: unknown
  localPort?: unknown
  remoteAddress?: unknown
  remotePort?: unknown
  bytesWritten?: unknown
  bytesRead?: unknown
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function endpoint(address: unknown, port: unknown): string | undefined {
  if (typeof address !== 'string' || !address) return undefined

  return typeof port === 'number' ? `${address}:${String(port)}` : address
}

function describeSocket(socket: unknown): string | undefined {
  if (!socket || typeof socket !== 'object') return undefined
  const s = socket as SocketInfo
  const local = endpoint(s.localAddress, s.localPort)
  const remote = endpoint(s.remoteAddress, s.remotePort)
  const parts = [
    local && `local=${local}`,
    remote && `remote=${remote}`,
    typeof s.bytesWritten === 'number' && `written=${String(s.bytesWritten)}`,
    typeof s.bytesRead === 'number' && `read=${String(s.bytesRead)}`,
  ].filter(Boolean)

  return parts.length ? parts.join(' ') : undefined
}

function describeCause(cause: unknown, depth: number): string | undefined {
  if (!cause || typeof cause !== 'object' || depth > 3) return text(cause)
  const e = cause as ErrorLike
  const code = text(e.code)
  const message = text(e.message)
  const name = text(e.name)
  const fallback = message ?? code ?? (name === 'Error' ? undefined : name)
  const head = code && message && !message.includes(code) ? `${code}: ${message}` : fallback
  // Happy-eyeballs connects throw an AggregateError with an empty message.
  const children = Array.isArray(e.errors)
    ? e.errors.map((child) => describeCause(child, depth + 1)).filter(Boolean)
    : []
  const nested = describeCause(e.cause, depth + 1)
  const parts = [
    head,
    children.length ? `[${children.join('; ')}]` : undefined,
    describeSocket(e.socket),
    nested && nested !== head ? `<- ${nested}` : undefined,
  ].filter(Boolean)

  return parts.length ? parts.join(' ') : undefined
}

/** undici's "fetch failed" with the cause it hides (code, sub-errors, socket). For logs only. */
export function describeFetchError(error: unknown): string {
  const message = text((error as ErrorLike | undefined)?.message) ?? String(error)
  const cause = describeCause((error as ErrorLike | undefined)?.cause, 0)

  return cause ? `${message} (${cause})` : message
}

// One line a person can read: no addresses, ports or byte counts. A system
// error reads as its syscall and code ("connect ECONNREFUSED"), since its
// message carries the address; undici's own messages lose their trailing
// "(attempted addresses: …)".
function reason(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return text(error)
  const e = error as ErrorLike
  const code = text(e.code)
  const syscall = text(e.syscall)

  if (syscall && code) return `${syscall} ${code}`
  const message = text(text(e.message)?.split(' (')[0])
  const child = Array.isArray(e.errors) ? reason(e.errors[0]) : undefined

  return message ?? child ?? code
}

/** Tag a backend request with the X-Request-Id the backend's requestId() adopts. */
export function tagRequest(headers: Record<string, string>): string {
  const requestId = randomUUID()

  headers['x-request-id'] = requestId

  return requestId
}

// While the backend is unreachable every polled route fails on every attempt.
// The log keeps every failure; analytics gets one event per route and reason
// per window, carrying how many identical failures it stands in for.
const REPORT_WINDOW_MS = 60_000
const MAX_REPORT_KEYS = 200
const lastReport = new Map<string, { sentAt: number; suppressed: number }>()

/** The suppressed count to report for this failure, or undefined to skip the event. */
function claimReport(key: string): number | undefined {
  const now = Date.now()
  const entry = lastReport.get(key)

  if (entry && now - entry.sentAt < REPORT_WINDOW_MS) {
    entry.suppressed += 1

    return undefined
  }
  if (lastReport.size >= MAX_REPORT_KEYS) {
    for (const [k, v] of lastReport) if (now - v.sentAt >= REPORT_WINDOW_MS) lastReport.delete(k)
  }
  if (lastReport.size >= MAX_REPORT_KEYS) {
    const oldest = lastReport.keys().next().value

    if (oldest !== undefined) lastReport.delete(oldest)
  }
  const suppressed = entry?.suppressed ?? 0

  lastReport.set(key, { sentAt: now, suppressed: 0 })

  return suppressed
}

/**
 * A backend request that never got a response. The full cause goes to the log
 * under the request id; the error, which is all IPC keeps, carries only the
 * reason and the id. Aborts pass through so cancel handling still sees them.
 */
export function backendFailure(error: unknown, route: string, requestId: string): unknown {
  if (error instanceof Error && error.name === 'AbortError') return error
  if (error instanceof AccountChangedError) return error
  const detail = describeFetchError(error)
  const why = reason((error as ErrorLike | undefined)?.cause) ?? reason(error) ?? 'unknown error'

  console.warn(`[backend] ${route} failed request_id=${requestId}: ${detail}`)
  const suppressed = claimReport(`${route} ${why}`)

  if (suppressed !== undefined) {
    captureMain('backend_request_failed', {
      request_id: requestId,
      route,
      error: detail,
      suppressed_count: suppressed,
      $process_person_profile: false,
    })
  }

  return new Error(`Nuphos backend request failed: ${why} (trace ${requestId.slice(0, 8)}…)`, {
    cause: error,
  })
}
