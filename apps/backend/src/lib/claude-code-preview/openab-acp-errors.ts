import { AppError } from '@/lib/errors'
import { redactSentenceSync } from '@/lib/secrets/sentence'

import {
  OpenAbRpcError,
  runtimeUsageExhaustedMessage,
  sanitizeUpstreamErrorText,
  isRuntimeAuthRequired,
  RUNTIME_AUTH_REQUIRED_MESSAGE,
  subscriptionInactive,
  subscriptionRenewMessage,
  subscriptionRenewUrl,
} from './acp-refusal-notice'

import type { AcpAdapterError } from './acp-refusal-notice'

export * from './acp-refusal-notice'

/** Upstream error text as a person may be shown it, or have it stored: secrets masked. */
export const shownErrorText = (text: string): string =>
  redactSentenceSync(sanitizeUpstreamErrorText(text))

/** The sign-in itself was refused. A lapsed plan is not that: the same sign-in works once renewed. */
export function isSignInRefused(error: unknown): boolean {
  return (
    error instanceof OpenAbRpcError && isRuntimeAuthRequired(error) && !subscriptionInactive(error)
  )
}

/** The runtime transport closed under in-flight calls, with the close reason when one was given. */
export class OpenAbConnectionLostError extends Error {
  /** `admitted`: the runtime had accepted this prompt, so the turn outlives the transport. */
  constructor(
    readonly reason = '',
    readonly admitted = false,
  ) {
    super(reason ? `OpenAB ACP connection closed: ${reason}` : 'OpenAB ACP connection closed')
    this.name = 'OpenAbConnectionLostError'
  }

  get userMessage(): string {
    const detail = this.reason ? `: ${this.reason}` : ''

    return `Lost the connection to the agent runtime${detail}.`
  }
}

type SocketFailureEvent = { code?: number; message?: string; reason?: string }
type PendingSessionCall = {
  reject: (error: Error) => void
  sessionId?: string
  timer: ReturnType<typeof setTimeout>
}
type SessionSocket = { send: (data: string) => void }

export const SESSION_OUTPUT_SINK_UNAVAILABLE = 'ACP session output sink is unavailable'
export const SESSION_OUTPUT_SINK_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000]

/** The runtime cannot take the turn (offline, signed out, disabled, gone), not a busy conversation. */
const RUNTIME_UNAVAILABLE =
  /(?:^|_)runtime_(?:offline|unreachable|unavailable|login_required|disabled|not_found)$/u

/** Why an agent could not take a turn, when the cause was the agent itself; `other` when it was not. */
export type TurnFailureCause = 'usage_limit' | 'auth' | 'offline' | 'other'

export function turnFailureCause(error: unknown): TurnFailureCause {
  if (runtimeUsageExhaustedMessage(error)) return 'usage_limit'
  if (isRuntimeAuthRequired(error)) return 'auth'
  if (!(error instanceof AppError) || !RUNTIME_UNAVAILABLE.test(error.code)) return 'other'

  return error.code.endsWith('login_required') ? 'auth' : 'offline'
}

/** The sentence for a runtime that cannot bill a turn — signed out or out of usage — or undefined. */
export function runtimeProductStateMessage(error: unknown): string | undefined {
  if (!isRuntimeAuthRequired(error)) return runtimeUsageExhaustedMessage(error)
  // Signing in again with the same account does not renew a lapsed plan.
  const renewUrl = subscriptionRenewUrl(error)

  return renewUrl ? subscriptionRenewMessage(renewUrl) : RUNTIME_AUTH_REQUIRED_MESSAGE
}

export function isSessionOutputSinkUnavailable(error: unknown): boolean {
  if (error instanceof OpenAbRpcError && error.kind) return error.kind === 'output_sink_unavailable'

  return error instanceof Error && error.message.includes(SESSION_OUTPUT_SINK_UNAVAILABLE)
}

function retryAbortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('ACP prompt retry cancelled')
}

function retryDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms))
  if (signal.aborted) return Promise.reject(retryAbortError(signal))

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(retryAbortError(signal))
    }

    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
}

/** The gateway rejects this error before dispatching the prompt, so retrying
 * after the previous sink drains cannot duplicate model work. */
export async function retrySessionPromptWhenBusy<T>(
  prompt: () => Promise<T>,
  options: {
    delaysMs?: number[]
    signal?: AbortSignal
    onRetry?: (attempt: number, delayMs: number) => void
  } = {},
): Promise<T> {
  const delays = options.delaysMs ?? SESSION_OUTPUT_SINK_RETRY_DELAYS_MS

  for (let attempt = 0; ; attempt++) {
    try {
      return await prompt()
    } catch (error) {
      const delayMs = delays[attempt]

      if (!isSessionOutputSinkUnavailable(error) || delayMs === undefined) throw error
      options.onRetry?.(attempt + 1, delayMs)
      await retryDelay(delayMs, options.signal)
    }
  }
}

export function cancelSession(
  socket: SessionSocket,
  sessionId: string,
  stopBackground = false,
): boolean {
  try {
    socket.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/cancel',
        params: {
          sessionId,
          ...(stopBackground ? { _meta: { 'dev.openab/stopBackground': true } } : {}),
        },
      }),
    )

    return true
  } catch {
    // The prompt remains pending until the socket disconnect or its deadline;
    // neither path may be replaced with a synthetic successful cancellation.
    return false
  }
}

export function connectionFailureMessage(event: SocketFailureEvent): string {
  const detail =
    (typeof event.reason === 'string' && event.reason) ||
    (typeof event.message === 'string' && event.message) ||
    ''
  const safeDetail = detail.replaceAll(/\s+/gu, ' ').trim().slice(0, 200)
  const closeCode = typeof event.code === 'number' ? `close code ${String(event.code)}` : ''
  const context = [closeCode, safeDetail].filter(Boolean).join(': ')
  const suffix = context ? ` (${context})` : ''

  return `Failed to connect to OpenAB ACP endpoint${suffix}`
}

/** Resolve or reject a pending JSON-RPC call from its response frame. */
export function settlePendingCall(
  pending: PendingSessionCall & {
    resolve: (value: Record<string, unknown>) => void
    onTextDelta?: (text: string) => void
  },
  message: Record<string, unknown>,
  cancelledSessions?: Set<string>,
): void {
  clearTimeout(pending.timer)
  const error = message.error

  if (error && typeof error === 'object') {
    const detail = error as Record<string, unknown>

    const data = detail.data as (Partial<AcpAdapterError> & { kind?: unknown }) | null | undefined
    const rejection = new OpenAbRpcError(
      typeof detail.message === 'string' ? detail.message : 'OpenAB ACP error',
      typeof detail.code === 'number' ? detail.code : undefined,
      typeof data?.code === 'number' && typeof data.message === 'string'
        ? { code: data.code, message: data.message }
        : undefined,
      typeof data?.kind === 'string' ? data.kind : undefined,
    )

    // Fence late cancellation output before the caller's catch can run.
    // A busy rejection must leave the other live prompt's observer intact.
    if (
      pending.sessionId &&
      pending.onTextDelta &&
      !isSessionOutputSinkUnavailable(rejection) &&
      detail.code !== -32001
    ) {
      cancelledSessions?.add(pending.sessionId)
    }
    pending.reject(rejection)

    return
  }
  const result = message.result

  pending.resolve(result && typeof result === 'object' ? (result as Record<string, unknown>) : {})
}
