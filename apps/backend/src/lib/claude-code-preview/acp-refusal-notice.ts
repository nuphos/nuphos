// How an agent's refusal reads: its adapter error, its notice, and whether it is out of usage.
// No imports, so logging can classify a refusal without importing the backend's errors.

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

/**
 * No usage left: the provider answered HTTP 402 (Grok Build: `usage balance exhausted`), or Grok
 * Build's 429 for a spent free allowance. Only credits or a reset fix it, so it is a product
 * state, not a transport failure or a passing throttle.
 */
const PROVIDER_USAGE_SPENT =
  /\(status (?:402 Payment Required\)|429 Too Many Requests\): subscription:free-usage-exhausted): ?([^\n]*)/u

/** Claude: -32603 `Internal error: <notice>`. Codex: bare `Internal error`, notice on a `> ` line. */
const CLAUDE_NOTICE = /^Internal error: (?:.* automatic compaction failed: )?([^\n]*)/u
const DETAIL_NOTICE = /(?:^|\n)Internal error\n> (?:Error running remote compact task: )?([^\n]*)/u
/**
 * The SDK's `USAGE_LIMIT_ERROR_PREFIXES`, Claude Code's `<model> requires usage credits.`, Codex's
 * (curly apostrophe), Anthropic's hold, OpenCode's free tier (1.x as the runtime relays it, 2.x
 * in its own error), and a spent OpenRouter key (`Key limit exceeded (total limit)`).
 */
const CLAUDE_USAGE_LIMIT =
  /^(?:You['’]ve hit your|You['’]ve reached your|You['’]re out of usage credits|[^\n]+? requires usage credits\.|Your org is out of usage|(?:API Error: )?Your account can['’]t receive replies from Claude|(?:The model provider refused the request: )?(?:Free usage limit reached|Key limit exceeded)\b)/u
/**
 * A credential the CLI can no longer use: Claude's `Failed to authenticate: …`, Codex's refusals and
 * 401s, a provider key disabled or revoked (403), and DeepSeek Harness with no key for the provider
 * route it was set to use (`turn failed: llm-deepseek: no API key for provider route "…"`).
 */
const CLAUDE_AUTH_FAILED =
  /^(?:Failed to authenticate\b|Invalid API key\b|unexpected status 401 Unauthorized\b|.*Please run \/login\b|workspace routing discovery unauthorized\b|Your access token could not be refreshed\b|(?:The model provider refused the request: )?403 Forbidden, Authorization failed\b|(?:turn failed: )?(?:[\w-]+: )?no API key for provider route\b)/u
/**
 * Credits run out, kept apart to hold each pattern's complexity down: Codex's workspace, an
 * Anthropic API key's own spend limit, OpenCode's newer `Free usage exceeded`, an OpenRouter
 * balance too low for the request (`This request requires more credits, or fewer max_tokens.` or
 * `Prompt tokens limit exceeded`) and DeepSeek's 402 as DeepSeek Harness fails the turn
 * (`turn failed: Insufficient Balance`), and Codex's API account out of quota (`Quota exceeded.`).
 */
const CREDITS_EXHAUSTED =
  /^(?:Your workspace is out of credits|(?:API Error: 400 )?You have reached your specified (?:[\w-]+ )?API usage limits|(?:turn failed: )?Insufficient Balance|Quota exceeded\. Check your plan and billing details|(?:The model provider refused the request: )?(?:Free usage exceeded|This request requires more credits|Prompt tokens limit exceeded))\b/u
/**
 * Claude Code signed in with a Claude subscription it can no longer use (plan ended, payment past
 * due), kept apart like CREDITS_EXHAUSTED. Adapters that send it also add `errorKind` on a `> `
 * line, read first; the wording is the fallback.
 */
const CLAUDE_SUBSCRIPTION_INACTIVE = /^Claude Code can['’]t use your Claude subscription\b/u
const SUBSCRIPTION_INACTIVE_KIND = /(?:^|\n)> \{[^\n]*"errorKind":"oauth_org_not_allowed"/u
const SUBSCRIPTION_RENEW_URL = /\bPay or renew at (https:\/\/[^\s)]+)/u
/** Codex's API key, project or organization at its configured spend limit. */
const CODEX_SPEND_LIMIT = /^Your API (?:key|project|organization) has reached its spend limit\b/u
const isAuthNotice = (n: string) =>
  CLAUDE_AUTH_FAILED.test(n) || CLAUDE_SUBSCRIPTION_INACTIVE.test(n)
const isUsageLimitNotice = (n: string) =>
  CLAUDE_USAGE_LIMIT.test(n) || CREDITS_EXHAUSTED.test(n) || CODEX_SPEND_LIMIT.test(n)
const isProductStateNotice = (n: string) => isUsageLimitNotice(n) || isAuthNotice(n)

/**
 * Provider workspace and key management links embedded in upstream error text (such as
 * OpenRouter's `/workspaces/...` or `/settings/keys/...` URLs) are trimmed to the provider origin
 * so end users are not shown unactionable dashboard paths.
 */
const PROVIDER_MANAGEMENT_URL =
  /https?:\/\/(?:www\.)?openrouter\.ai\/(?:workspaces|keys|settings\/keys)\/[^\s"'<>()`*\]]+/giu
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':'])

export function sanitizeUpstreamErrorText(text: string): string {
  return text.replace(PROVIDER_MANAGEMENT_URL, (url) => {
    let end = url.length

    while (end > 0 && TRAILING_PUNCTUATION.has(url.charAt(end - 1))) end -= 1

    return `https://openrouter.ai${url.slice(end)}`
  })
}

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
 * past its total limit has no reset (unlike a daily, weekly or monthly one), and Codex's
 * `Quota exceeded` is an API account that needs billing.
 */
export const NEVER_RESETS =
  /^(?:(?:API Error: )?Your account can['’]t receive replies from Claude\b|Quota exceeded\. Check your plan and billing details\b|(?:The model provider refused the request: )?(?:Key limit exceeded \(total limit\)|(?:This request requires more credits|Prompt tokens limit exceeded)\b.*\badjust the key['’]s total limit\b))/u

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

/**
 * The provider throttled or could not serve the request: HTTP 429, a rate limit, or an overload
 * (Anthropic's `overloaded_error`, 529). It clears on its own, so it is not a fault of ours. Only
 * errors from outside the backend count. Agent turn sites apply it; `logError` does not, so
 * other integrations' throttles keep their severity.
 */
const PROVIDER_THROTTLED = [
  /\b(?:status|HTTP|API Error:?)\s*(?:429|529)\b/iu,
  /\b429 Too Many Requests\b/iu,
  /\brate[_ -]?limit(?:ed|_error| exceeded| reached)?\b/iu,
  /\boverloaded_error\b/iu,
  // A runtime relaying the provider's bare status: OpenCode's `turn failed: 429: {…}`, a gateway's
  // `The model provider refused the request: 429: {…}`.
  /\b(?:turn failed|refused the request): 429\b/u,
]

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

/**
 * The model provider itself refused the turn, told by how the runtime relays it rather than by
 * each provider's wording: a provider-scoped `errorName` on a `> ` detail line (`provider.quota`),
 * or the provider's own 402, 403 or 503 status, which mean the account, plan or availability.
 * Other 4xx stay reported: a 400, 404 or 422 often means the request we built was malformed. The
 * shim's `The model provider refused the request:` prefix alone is not enough, since it also wraps
 * transport and runtime failures; only the busy wording without a status is matched with it.
 * Two limits carry none of these: Ollama's `you (<account>) have reached your weekly usage limit`
 * (or its session one) and a key's `monthly spend cap`. The user's provider account or plan
 * decides it, not our code.
 */
const PROVIDER_REFUSED = [
  /^> \{[^\n]*"errorName":"provider\.[\w.-]+"/mu,
  /\b(?:turn failed|refused the request|API error): (?:402|403|503)\b/iu,
  /^Internal error: The model provider refused the request: The service is busy right now\b/mu,
  /\bhave reached your (?:session|hourly|daily|weekly|monthly) usage limit\b/u,
  /\bmonthly spend cap on this API key\b/u,
]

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
