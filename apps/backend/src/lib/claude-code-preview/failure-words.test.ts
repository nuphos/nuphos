import { randomBytes } from 'node:crypto'

import { expect, test } from 'bun:test'

import { aroundFailureWords, PROVIDER_REJECTED } from './failure-words'
import {
  acpErrorCode,
  claudeNotice,
  isProviderRefusal,
  isRuntimeAuthRequired,
  isSignInRefused,
  isUpstreamRateLimit,
  OpenAbRpcError,
  runtimeUsageExhaustedMessage,
  shownErrorText,
  subscriptionRenewUrl,
  turnFailureCause,
} from './openab-acp-errors'
import { historyBeyondCompaction, interruptedTurnCause, plainTurnFailure } from './plain-failure'
import { agentLostSession } from './prompt-failure'
import { runtimeFailure } from './runtime-failure'
import { accountUnchecked, outOfUsageUntilReset, providerRateLimited } from './runtime-refusal'

// A computer that seals a turn's texts keeps the words the backend tells a failure by, so every
// reader must say the same of what is left as of the whole text.

const NOTICES = [
  "You've hit your weekly limit · resets 4pm (UTC)",
  'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:12 PM.',
  "You're out of usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
  'Example 5 requires usage credits. Switch to another model.',
  "API Error: Your account can't receive replies from Claude right now. You can find the next step in the Anthropic Verification Portal: https://portal.anthropic.com/verify",
  'API Error: 400 You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
  'Error running remote compact task: Your API project has reached its spend limit.',
  "Prompt is too long · automatic compaction failed: You've hit your weekly limit · resets Nov 25, 3am (UTC)",
  'Your workspace is out of credits. Add credits to continue.',
  'Quota exceeded. Check your plan and billing details.',
  'Key limit exceeded (total limit): $1.00 of $1.00',
  'turn failed: Insufficient Balance',
  'request rejected by model provider',
  'The model provider refused the request: Free usage limit reached. Free models work in OpenCode',
  'The model provider refused the request: Free usage exceeded, subscribe to Go',
  'This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 1000.',
  'API error (status 402 Payment Required): Grok Build usage balance exhausted requestId=r1',
  "API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model example-model for now.",
  "The OpenCode Go subscription for this API key's workspace has ended. An owner can get it back at https://opencode.ai/console.",
  "Claude Code can't use your Claude subscription, usually because your plan has ended · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
  'Failed to authenticate. API Error: 401 the sign-in expired',
  'Invalid API key · Please run /login',
  'unexpected status 401 Unauthorized: Incorrect API key provided.',
  'turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store it first',
  'The model provider refused the request: 403 Forbidden, Authorization failed',
  'Authentication required',
  'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}',
  'exceeded retry limit, last status: 429 Too Many Requests',
  'turn failed: 429: {"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (monthly, resets in 9h 3m)."}',
  'turn failed: 429: {"message":"you (example_user) have reached your weekly usage limit, upgrade for higher limits"}',
  'API Error: 529 {"type":"overloaded_error"}',
  'The model provider refused the request: 403: {"message":"You have used your one-time free allowance."}',
  'The model provider refused the request: 503: {"message":"The service is busy right now."}',
  'The model provider refused the request: The service is busy right now. Please try again in a moment.',
  'The monthly spend cap on this API key has 0.03 USD left, which does not cover this prompt',
  'Prompt is too long',
  "This model's maximum context length is 128000 tokens. However, your messages resulted in 130512 tokens.",
  "Codex ran out of room in the model's context window. Start a new thread.",
  'The total text input size exceeds 8 MB',
  'Prompt is too long · conversation too large to compact',
  "API Error: 400 400: {'error': 'anthropic_messages: Invalid model name passed in model=example-5. Call `/v1/models` to view available models for your key.'}",
  'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: example-5"}}',
  'The model `gpt-9` does not exist or you do not have access to it. (code: model_not_found)',
  'API error: 403 OpenCode Go: This model is not available in your country (HTTP 403, RegionError) · model not changed',
  "unknown model 'gpt-9'",
  "Model gpt-9 isn't included in OpenCode Go",
  'API Error: Unable to connect to API (ETIMEDOUT)',
  'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
  'Cannot connect to API: ECONNRESET: The socket connection was closed unexpectedly.',
  'workspace routing discovery timed out',
  'workspace routing discovery failed',
  'workspace routing discovery unauthorized',
  'spawn EINVAL',
  'Error: spawn /Users/me/codex-darwin-arm64/vendor/codex/codex ENOENT',
  'Error: spawn C:\\Users\\me\\AppData\\Local\\claude.exe UNKNOWN',
  'open /Users/me/work/codex ENOENT',
  'Error: Missing optional dependency @openai/codex-darwin-arm64. Reinstall Codex: npm install -g @openai/codex@latest',
  'Claude Code native binary at /home/me/.local/bin/claude exists but failed to launch.',
  'Autocompact is thrashing: the context refilled three times. Set CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'Error: Standalone server exited before reporting readiness\n    at <anonymous> (B:/~BUN/root/chunk-6ba1690c.js:2:1020)',
  "ENOSPC: no space left on device, mkdir '/home/node/x'",
  'Session not found',
  'Resource not found: 3f2a',
  // Told as nothing in particular.
  'something broke\nwhile reading the answer',
  'Tool failed: fetch returned HTTP 418',
  'model not found',
]
const DETAILS = [
  '> {"errorKind":"oauth_org_not_allowed"}',
  '> {"errorKind":"invalid_request","note":"the launch plan"}',
  '> {"errorName":"provider.quota","service":"session"}',
  '\n_The agent did not return any error details. Please check the agent’s own logs for more information._',
]
const CODED = '**Internal Error** (code: -32603)'
const FORMS: ((notice: string) => string)[] = [
  (notice) => notice,
  (notice) => `Internal error: ${notice}`,
  (notice) => `${CODED}\nInternal error: ${notice}`,
  (notice) => `${CODED}\nInternal error\n> ${notice}`,
  (notice) => `**Server Error** (code: -32002)\n${notice}`,
  (notice) => `**Agent Output**\n${notice}`,
  (notice) => `${CODED}\nThe Nuphos tools could not start: ${notice}`,
  ...DETAILS.map((detail) => (notice: string) => `${CODED}\nInternal error: ${notice}\n${detail}`),
]
const TEXTS = [...NOTICES.flatMap((notice) => FORMS.map((form) => form(notice))), 'Internal error']

const ENVELOPE = /e2e1\.1\.[\w-]{80}/g

function sealing() {
  const words = new Map<string, string>()

  return {
    seal: (text: string) => {
      const envelope = `e2e1.1.${randomBytes(60).toString('base64url')}`

      words.set(envelope, text)

      return envelope
    },
    open: (text: string) => text.replace(ENVELOPE, (envelope) => words.get(envelope) ?? envelope),
  }
}

/** What each reader says of a failure with this text, as the runtime relays it. */
function told(message: string, change = (text: string) => text) {
  return [-32603, -32000, -32002].map((code) => {
    const adapter = { code, message: change(message) }
    const error = new OpenAbRpcError(change(message), -32603, code === -32603 ? undefined : adapter)

    return {
      code: acpErrorCode(error),
      cause: turnFailureCause(error),
      interrupted: interruptedTurnCause(error),
      plain: plainTurnFailure(error),
      runtime: runtimeFailure(error),
      usage: runtimeUsageExhaustedMessage(error),
      waits: outOfUsageUntilReset(error),
      signIn: [isRuntimeAuthRequired(error), isSignInRefused(error)],
      renew: subscriptionRenewUrl(error),
      limited: [isUpstreamRateLimit(error), providerRateLimited(error)],
      refused: isProviderRefusal(error),
      rejected: PROVIDER_REJECTED.test(claudeNotice(error) ?? ''),
      lost: agentLostSession(error),
      account: accountUnchecked(error),
      startsOver: historyBeyondCompaction(error),
    }
  })
}

test('a failure sealed but for the words it is told by reads as it did', () => {
  const { seal, open } = sealing()

  const opened = (_key: string, value: unknown) => (typeof value === 'string' ? open(value) : value)

  for (const text of TEXTS) {
    const sealed = JSON.stringify(told(text, (message) => aroundFailureWords(message, seal)))

    expect({ text, told: JSON.parse(sealed, opened) as unknown }).toEqual({
      text,
      told: JSON.parse(JSON.stringify(told(text))) as unknown,
    })
  }
})

test('what a failure is not told by leaves sealed, whole and apart from the rest', () => {
  const { seal, open } = sealing()
  const said = (text: string) => aroundFailureWords(text, seal)

  for (const text of TEXTS) expect(open(said(text))).toBe(text)
  expect(said('something broke\nwhile reading')).toMatch(/^e2e1\.1\.[\w-]{80}$/)
  expect(said(`${CODED}\nInternal error: Mateo ships on Friday`)).toMatch(
    /^\*\*Internal Error\*\* \(code: -32603\)\nInternal error: e2e1\.1\.[\w-]{80}$/,
  )
  for (const text of [
    "ENOSPC: no space left on device, mkdir '/home/mateo/x'",
    'Error: spawn /home/mateo/.local/bin/codex ENOENT',
    '**Mateo ships on Friday**\nCould not start',
    "Mateo ships on Friday · automatic compaction failed: You've hit your weekly limit",
    'Internal error: Mateo ships on Friday · Please run /login',
    'Mateo ships on Friday requires usage credits. Switch to another model.',
    'Prompt is too long: Mateo ships on Friday',
    'Mateo ships on Friday; request timed out',
    'Internal error\n> {"errorKind":"oauth_org_not_allowed","note":"Mateo"}',
    'The Nuphos tools could not start: no route to mateo.example',
  ])
    expect(said(text)).not.toMatch(/mateo|friday/i)
  // An envelope beside other text opens only where nothing of a word touches it.
  for (const text of TEXTS) expect(said(text)).not.toMatch(/[\w-]e2e1\.|e2e1\.1\.[\w-]{81}/)
})

test('a sealed failure is shown whole', () => {
  // Not a random one: that can spell a key, and is then sealed again.
  const bytes = Buffer.from(Array.from({ length: 60 }, (_, i) => (i * 37) % 256))
  const envelope = `e2e1.1.${bytes.toString('base64url')}`

  for (const one of ['Internal error: Mateo ships on Friday', ...TEXTS]) {
    const text = aroundFailureWords(one, () => envelope)

    expect(shownErrorText(text)).toBe(text)
  }
})

test('a long text is read about as fast as its length', () => {
  const read = (length: number, words: string) => {
    const text = words.repeat(length / words.length)
    const start = performance.now()

    aroundFailureWords(text, (said) => said)

    return performance.now() - start
  }

  for (const words of [
    ...['timeout-', 'cancelled_', 'ENOSPC-', 'timeout ', 'spawn /', 'not_found_error'],
    ...['spawn /codex ENOENT ', '/codex ENOENT '],
    ...['API Error: Connection refused ', 'The Example subscription for ', '\n'],
  ])
    expect({ words, slow: read(32_000, words) > 500 }).toEqual({ words, slow: false })
})
