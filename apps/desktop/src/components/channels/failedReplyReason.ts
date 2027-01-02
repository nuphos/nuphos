import { t } from '../../i18n'

/**
 * Why a Bot's reply failed, in the backend's own terms (`plain-failure.ts` and
 * `acp-refusal-notice.ts`), so its chat and its channels name a failure alike. Only the cause is
 * said: the provider's text can hold key fragments, internal hosts and request ids, and stays
 * in the logs.
 */
export type FailedReplyCause =
  | 'context_too_long'
  | 'model_unavailable'
  | 'agent_cli_unstartable'
  | 'provider_unreachable'
  | 'codex_account_unchecked'
  | 'usage_limit'
  | 'auth'
  | 'plan_lapsed'
  | 'other'

// A notice may follow the adapter's `Internal error: ` or a `> ` line, not only start the text.
const LEAD = String.raw`(?:^|\n|[:>] )`
const CAUSES: [Exclude<FailedReplyCause, 'other'>, RegExp][] = [
  [
    'context_too_long',
    /context_length_exceeded|exceeds? the (?:model(?:['’]s)? )?context (?:limit|length|window)|maximum context length|prompt is too long|out of room in the model['’]s context window|total text input size exceeds|too large to compact/iu,
  ],
  [
    'model_unavailable',
    /Invalid model name passed in model=|not_found_error[^}]*"model: |model_not_found|The model `[^`]+` does not exist|\bThis model is not available in your country\b|\bunknown model '[^'\n]+'|\bModel \S+ isn['’]t included in\b/iu,
  ],
  [
    'agent_cli_unstartable',
    /\bspawn (?:[^\n]*[\\/](?:codex|claude)(?:\.exe)? )?(?:EINVAL|ENOENT|EACCES|UNKNOWN)\b|\bMissing optional dependency @openai\/codex-|\bClaude Code native binary\b/u,
  ],
  // OpenCode's server exiting before it was ready (the backend's OPENCODE_START_COLLISION).
  ['agent_cli_unstartable', /\bStandalone server exited before reporting readiness\b/u],
  [
    'provider_unreachable',
    /\b(?:(?:Unable to connect to API \(|Cannot connect to API: )(?:EPROTO|ECONNREFUSED|ECONNRESET|ETIMEDOUT)|API Error: Connection refused\b[^\n]*\(ECONNREFUSED|workspace routing discovery timed out|DeepSeek Messages transport failed)\b/u,
  ],
  // Codex could not look up the ChatGPT account, for a reason it does not say.
  ['codex_account_unchecked', /\bworkspace routing discovery failed\b/u],
  [
    'usage_limit',
    new RegExp(
      String.raw`\(status 402 Payment Required\)|\bsubscription:free-usage-exhausted\b|${LEAD}(?:You['’]ve hit your|You['’]ve reached your|(?:API Error: 400 )?You have reached your specified (?:[\w-]+ )?API usage limits|You['’]re out of usage credits|[^\n]+? requires usage credits\.|Your org is out of usage|(?:API Error: )?Your account can['’]t receive replies from Claude|Your workspace is out of credits\b|Credit balance is too low\b|(?:turn failed: )?Insufficient Balance\b|(?:The model provider refused the request: )?(?:Free usage (?:limit reached|exceeded)|Key limit exceeded|This request requires more credits|Prompt tokens limit exceeded)\b)`,
      'u',
    ),
  ],
  [
    'auth',
    new RegExp(
      String.raw`${LEAD}(?:Failed to authenticate\b|Invalid API key\b|unexpected status 401 Unauthorized\b|.*Please run \/login\b|workspace routing discovery unauthorized\b|Your access token could not be refreshed\b|(?:The model provider refused the request: )?403 Forbidden, Authorization failed\b|Authentication required\b|(?:turn failed: )?(?:[\w-]+: )?no API key for provider route\b)`,
      'u',
    ),
  ],
  // Claude Code signed in with a Claude subscription it can no longer use: signing in again does
  // not renew it.
  [
    'plan_lapsed',
    new RegExp(String.raw`${LEAD}Claude Code can['’]t use your Claude subscription\b`, 'u'),
  ],
]

export function failedReplyCause(message: string): FailedReplyCause {
  return CAUSES.find(([, pattern]) => pattern.test(message))?.[0] ?? 'other'
}

export function failedReplyReason(cause: FailedReplyCause): string {
  switch (cause) {
    case 'context_too_long':
      return t('The conversation is too long for the model')
    case 'model_unavailable':
      return t('The model isn’t available')
    case 'agent_cli_unstartable':
      return t('The runtime couldn’t start')
    case 'provider_unreachable':
      return t('Couldn’t reach the model provider')
    case 'codex_account_unchecked':
      return t('Codex couldn’t check the ChatGPT account')
    case 'usage_limit':
      return t('Usage limit reached')
    case 'auth':
      return t(
        'Its sign-in is no longer valid. Sign it in again, ask its owner to, or switch to another runtime.',
      )
    case 'plan_lapsed':
      return t('The Claude plan has ended or has a payment past due')
    case 'other':
      return t('Something went wrong')
  }
}
