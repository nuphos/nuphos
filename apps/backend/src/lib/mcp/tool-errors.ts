// Classification of tool-execution failures for the MCP layer.
//
// A handler that throws otherwise reaches the agent as an opaque "-32603
// Internal error", so it cannot tell a rate limit (wait and retry) from a bad
// argument (fix the call). This module maps the throw to a small, stable
// vocabulary without leaking the original message, which can carry stack
// traces and connection strings.
//
// Only structured signals are read: an HTTP-ish `status` (AppError.status) and
// a string `code` (AppError.code, or a Node errno). Messages are never parsed.
// AppError is classified structurally because importing lib/errors for it
// would reach @/config through lib/posthog and break this module's
// dependency-free contract (see the note atop protocol.ts).

import type { ToolResult } from './protocol-rpc'

export type ToolErrorCode =
  | 'TRANSIENT_NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'RESOURCE_NOT_FOUND'
  | 'INVALID_ARGUMENTS'
  | 'INTERNAL_SERVER_ERROR'

export type ClassifiedToolError = {
  code: ToolErrorCode
  message: string
  isRetryable: boolean
}

/** What the agent reads: the classified error, as JSON, in an MCP tool result. */
export type ToolErrorPayload = {
  error: true
  code: ToolErrorCode
  message: string
  is_retryable: boolean
}

// Rate limited, or timed out / too early / a gateway momentarily unavailable:
// each passes with time. Overlaps the set the turn queue retries on
// (lib/agent/queued-turn.ts).
const RATE_LIMIT_STATUS = 429
const TRANSIENT_STATUS = new Set([408, 425, 502, 503, 504])
// An expired or insufficient credential. Terminal for this call, and never
// read as bad arguments: a 401 carrying an `invalid_*` code or an "Invalid
// ..." message is the caller's auth, not a call it can fix by reshuffling args.
const AUTH_STATUS = new Set([401, 403])

// Node/Bun network and DNS errno values. These arrive on `error.code` as a
// string, the same field AppError uses for its own (differently shaped) code —
// so both are read from one place below.
const TRANSIENT_ERRNO = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
])

// AppError codes and similar string codes the backend raises for these classes.
const RATE_LIMITED_CODE = /(^|_)rate_?limit(ed)?$/
const NOT_FOUND_CODE = /(_|^)not_?found$/
const INVALID_CODE = /^(invalid|validation)_|_invalid$/
const TRANSIENT_CODE = /_offline$|_unavailable$|_timeout$|^timeout$/

const transient = (): ClassifiedToolError => ({
  code: 'TRANSIENT_NETWORK_ERROR',
  message: 'A transient network error occurred.',
  isRetryable: true,
})
const rateLimited = (): ClassifiedToolError => ({
  code: 'RATE_LIMITED',
  message: 'The request was rate limited.',
  isRetryable: true,
})
const notFound = (): ClassifiedToolError => ({
  code: 'RESOURCE_NOT_FOUND',
  message: 'The requested resource was not found.',
  isRetryable: false,
})
const invalidArguments = (): ClassifiedToolError => ({
  code: 'INVALID_ARGUMENTS',
  message: 'The provided arguments were invalid.',
  isRetryable: false,
})
const internalError = (): ClassifiedToolError => ({
  code: 'INTERNAL_SERVER_ERROR',
  message: 'An internal error occurred while executing the tool.',
  isRetryable: false,
})

/** The numeric HTTP-ish status an error carries, if any (AppError.status). */
function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status

  return typeof status === 'number' ? status : undefined
}

/** The string code an error carries (AppError.code, or a Node errno). */
function codeOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code

  return typeof code === 'string' ? code : undefined
}

/**
 * A status is the strongest signal, so it is read first and is final when it
 * maps to a class. An unrecognised status (409, 500, …) yields undefined and
 * lets a structured `code` refine it — `AppError(409, 'runtime_offline')` is
 * retryable — before falling back to INTERNAL_SERVER_ERROR.
 */
function classifyStatus(status: number | undefined): ClassifiedToolError | undefined {
  if (status === undefined) return undefined
  if (status === RATE_LIMIT_STATUS) return rateLimited()
  if (TRANSIENT_STATUS.has(status)) return transient()
  if (status === 404) return notFound()
  if (status === 400 || status === 422) return invalidArguments()
  if (AUTH_STATUS.has(status)) return internalError()

  return undefined
}

function classifyCode(code: string | undefined): ClassifiedToolError | undefined {
  if (code === undefined) return undefined
  if (TRANSIENT_ERRNO.has(code) || TRANSIENT_CODE.test(code)) return transient()
  if (RATE_LIMITED_CODE.test(code)) return rateLimited()
  if (NOT_FOUND_CODE.test(code)) return notFound()
  if (INVALID_CODE.test(code)) return invalidArguments()

  return undefined
}

/**
 * Sorts a thrown tool error into a code the agent can act on and whether
 * another attempt could plausibly succeed. The returned message is always
 * generic: the original never reaches the agent.
 */
export function classifyToolError(err: unknown): ClassifiedToolError {
  return classifyStatus(statusOf(err)) ?? classifyCode(codeOf(err)) ?? internalError()
}

export function toolErrorPayload(classified: ClassifiedToolError): ToolErrorPayload {
  return {
    error: true,
    code: classified.code,
    message: classified.message,
    is_retryable: classified.isRetryable,
  }
}

/**
 * A failed tool call, shaped as an MCP tool result rather than a JSON-RPC error.
 *
 * The spec draws the line at provenance: a JSON-RPC error is a protocol fault,
 * a `result` with `isError: true` is a tool failure the model should read and
 * react to (see `toolError` in protocol-rpc.ts). A handler that threw is the
 * second kind, so returning `-32603` for it hid the whole class from the agent.
 * The runtime's circuit breaker reads these two shapes alike — neither trips it
 * (openab-mcp meta_tool.rs) — so this is not a retry-storm risk.
 */
export function toolErrorResult(err: unknown): ToolResult {
  const payload = toolErrorPayload(classifyToolError(err))

  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: true,
  }
}
