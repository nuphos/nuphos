// How an agent's refusal reads: its adapter error, its notice, and whether it is out of usage.
// Only files without imports, so logging can classify a refusal without importing the backend's errors.

import {
  CLAUDE_SUBSCRIPTION_INACTIVE,
  isAuthNotice,
  isProductStateNotice,
  isUsageLimitNotice,
  PROVIDER_REFUSED,
  PROVIDER_THROTTLED,
  PROVIDER_USAGE_SPENT,
  SUBSCRIPTION_INACTIVE_KIND,
} from './failure-words'
import { sanitizeUpstreamErrorText } from './provider-links'

export { sanitizeUpstreamErrorText }

/** The adapter's own JSON-RPC error, relayed by the gateway in `error.data` under -32603. */
export type AcpAdapterError = { code: number; message: string }

export class OpenAbRpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly adapter?: AcpAdapterError,
    /**
     * The gateway's `error.data.kind`, which tells apart refusals that share a code. Runtimes up to
     * v0.1.123 send none: delete the text matches that back it up once they are unsupported.
     */
    readonly kind?: string,
  ) {
    super(message)
    this.name = 'OpenAbRpcError'
  }
}

/**
 * ACP assigns -32000 to `auth_required`: the agent holds no provider credential it
 * can bill, so a sign-in unblocks the turn and a retry never does. There is no
 * cheaper pre-flight — the agent CLI re-reads its own credential store, so a
 * session that was signed in a minute ago can raise this on the next turn.
 */
const ACP_AUTH_REQUIRED_CODE = -32000
/**
 * The prefix `RequestError.authRequired()` always carries, with or without an
 * adapter's own suffix. The code alone does not prove auth: JSON-RPC reserves
 * -32000..-32099 for implementation-defined server errors, and openab already
 * spends neighbours in that range on other conditions (-32003 key rejected,
 * -32004 dormant, -32005 busy). Requiring both fails closed — an adapter that
 * reuses -32000 for something else keeps its diagnostics instead of being
 * mislabelled as a sign-out.
 */
const ACP_AUTH_REQUIRED_MESSAGE = 'Authentication required'

/** Product code every client keys on to render sign-in guidance. */
export const RUNTIME_AUTH_REQUIRED_CODE = 'runtime_auth_required'
export const RUNTIME_AUTH_REQUIRED_MESSAGE =
  'This agent’s sign-in is no longer valid, so it could not start the turn. Sign it in again, ask its owner to, or switch to another runtime, then resend your message.'

// Runtimes before v0.1.50 send the adapter's error only in openab-core's display wrapper,
// `**<Label>** (code: N)\n<message>`. Delete this fallback once they are unsupported.
const ACP_WRAPPED = /^\*\*[^*\n]+\*\* \(code: (-?\d+)\)\n([\s\S]*)/u

/** The adapter's own error behind the gateway's -32603, from runtime v0.1.50 on its `data`. */
export function adapterError(error: OpenAbRpcError): AcpAdapterError | undefined {
  if (error.code !== -32603) return undefined
  if (error.adapter) return error.adapter
  const wrapped = ACP_WRAPPED.exec(error.message)

  return wrapped ? { code: Number(wrapped[1]), message: wrapped[2] ?? '' } : undefined
}

export function acpErrorCode(error: OpenAbRpcError): number | undefined {
  return adapterError(error)?.code ?? error.code
}

/** Claude: -32603 `Internal error: <notice>`. Codex: bare `Internal error`, notice on a `> ` line. */
const CLAUDE_NOTICE = /^Internal error: (?:.* automatic compaction failed: )?([^\n]*)/u
const DETAIL_NOTICE = /(?:^|\n)Internal error\n> (?:Error running remote compact task: )?([^\n]*)/u
const SUBSCRIPTION_RENEW_URL = /\bPay or renew at (https:\/\/[^\s)]+)/u

/** The agent's own reason: after `Internal error: `, or a usage/sign-in notice on a `> ` line. */
export function claudeNotice(error: unknown): string | undefined {
  const adapter = error instanceof OpenAbRpcError ? adapterError(error) : undefined

  if (adapter?.code !== -32603) return undefined
  const notice = CLAUDE_NOTICE.exec(adapter.message)?.[1]?.trim()
  const detail = DETAIL_NOTICE.exec((error as OpenAbRpcError).message)?.[1]?.trim()

  return notice || (detail && isProductStateNotice(detail) ? detail : undefined)
}

/** Claude Code can no longer use its Claude subscription: `errorKind`, else the notice's words. */
export function subscriptionInactive(error: OpenAbRpcError): boolean {
  const messages = [adapterError(error)?.message, error.message]

  return (
    CLAUDE_SUBSCRIPTION_INACTIVE.test(claudeNotice(error) ?? '') ||
    messages.some((message) => message && SUBSCRIPTION_INACTIVE_KIND.test(message))
  )
}

/** Where to renew, when Claude Code's notice for an unusable subscription names it. */
export function subscriptionRenewUrl(error: unknown): string | undefined {
  const notice = claudeNotice(error)

  return notice && CLAUDE_SUBSCRIPTION_INACTIVE.test(notice)
    ? SUBSCRIPTION_RENEW_URL.exec(notice)?.[1]
    : undefined
}

/**
 * The provider's own words behind an adapter's refusal: codex-acp reports them as a failed turn,
 * with a lead of its own when compacting, every other agent as the notice after `Internal error: `.
 * codex-acp also ends some refused turns with `end_turn`, which CodexTurnFailedError carries.
 */
export const providerNotice = (error: unknown): string | undefined =>
  error instanceof Error && error.name === 'CodexTurnFailedError'
    ? error.message.replace(/^Error running remote compact task: /u, '')
    : claudeNotice(error)

/** Why the agent stopped and the three ways out, for a Claude plan that has lapsed. */
function subscriptionRenewSentence(renewUrl: string, consequence = ''): string {
  return `This agent’s Claude plan has ended or has a payment past due${consequence}. Renew it at ${renewUrl}, sign it in with another account, or switch to another runtime`
}

/** The sentence for a Claude subscription Claude Code can no longer use, naming where to renew. */
export function subscriptionRenewMessage(renewUrl: string): string {
  return `${subscriptionRenewSentence(renewUrl, ', so it could not start the turn')}, then resend your message.`
}

/** The same sentence for the agent's owner, outside any one turn: a channel push or a Trigger pause (#7807). */
export function subscriptionRenewNotice(renewUrl: string): string {
  return `${subscriptionRenewSentence(renewUrl)}.`
}

export function isRuntimeAuthRequired(error: unknown): boolean {
  if (!(error instanceof OpenAbRpcError)) return false
  if (isAuthNotice(claudeNotice(error) ?? '') || subscriptionInactive(error)) return true

  const { code, message } = adapterError(error) ?? error

  return code === ACP_AUTH_REQUIRED_CODE && message.includes(ACP_AUTH_REQUIRED_MESSAGE)
}

/**
 * No wait ends these: Anthropic holds the account until its holder verifies it, an OpenRouter key
 * past its total limit has no reset (unlike a daily, weekly or monthly one), and an API account
 * out of credit or quota needs billing.
 */
export const NEVER_RESETS =
  /^(?:(?:API Error: )?Your account can['’]t receive replies from Claude\b|Quota exceeded\. Check your plan and billing details\b|Credit balance is too low\b|(?:The model provider refused the request: )?(?:Key limit exceeded \(total limit\)|(?:This request requires more credits|Prompt tokens limit exceeded)\b.*\badjust the key['’]s total limit\b))/u

export const RUNTIME_USAGE_EXHAUSTED_CODE = 'runtime_usage_exhausted'

function usageExhaustedNotice(reason?: string, resets = true): string {
  const detail = reason ? ` (${reason})` : ''
  const remedy = resets ? 'Add credits or wait for its allowance to reset' : 'Add credits'

  return `This agent’s provider account has no usage left${detail}. ${remedy}, or switch to another agent, then resend your message.`
}

/** The sentence a client shows for a provider that refuses to bill, or undefined. */
export function runtimeUsageExhaustedMessage(error: unknown): string | undefined {
  const notice = providerNotice(error)

  if (notice && isUsageLimitNotice(notice)) {
    return sanitizeUpstreamErrorText(notice) === notice
      ? notice
      : usageExhaustedNotice(undefined, !NEVER_RESETS.test(notice))
  }
  // A caller may wrap the gateway's refusal, so its causes are read too.
  let match: RegExpExecArray | null = null
  let cause = error

  while (!match && cause instanceof Error) {
    match = PROVIDER_USAGE_SPENT.exec(cause.message)
    cause = cause.cause
  }
  if (!match) return undefined
  // The gateway appends its request id, which means nothing to the user.
  const reason = sanitizeUpstreamErrorText(match[1]?.split(' requestId=')[0]?.trim() ?? '')

  return usageExhaustedNotice(reason)
}

export function isUpstreamRateLimit(error: unknown): boolean {
  let cause: unknown = error

  while (cause instanceof Error) {
    const { message } = cause

    // The backend's own errors and other SDKs' (Slack, Mongo, Node) carry a string `code`; the
    // runtime's JSON-RPC error has a numeric one. Only the latter relays the model provider.
    if ('code' in cause && typeof cause.code === 'string') return false
    if (PROVIDER_THROTTLED.some((pattern) => pattern.test(message))) return true
    cause = cause.cause
  }

  return false
}

export function isProviderRefusal(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    // Only the runtime's -32603 relays what the provider answered; the backend's own errors do not.
    const adapter = cause instanceof OpenAbRpcError ? adapterError(cause) : undefined

    if (!adapter) continue
    const text = `${cause.message}\n${adapter.message}`

    if (PROVIDER_REFUSED.some((pattern) => pattern.test(text))) return true
  }

  return false
}
