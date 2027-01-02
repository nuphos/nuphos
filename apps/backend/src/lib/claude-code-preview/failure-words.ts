// The words the backend tells an agent's failure by. No imports: a computer that seals a turn's
// texts keeps these as they are (`aroundFailureWords`), so both sides go by one list.

/**
 * How each provider words a prompt over its model's context, through any adapter. DeepSeek
 * caps a request's text at 8 MB, which a long conversation can reach before its token limit, and
 * the agent's CLI gives up when even compacting the history would not fit.
 */
export const CONTEXT_TOO_LONG =
  /context_length_exceeded|exceeds? the (?:model(?:['’]s)? )?context (?:limit|length|window)|maximum context length|prompt is too long|out of room in the model['’]s context window|total text input size exceeds|too large to compact/iu
/** The agent's CLI giving up on compaction: its session cannot take another prompt. */
export const HISTORY_BEYOND_COMPACTION = /too large to compact/iu
/**
 * How providers and proxies word a model they do not serve: LiteLLM, Anthropic, OpenAI;
 * OpenCode Go's region block (`This model is not available in your country`, relayed by
 * OpenCode with no status and by Codex as a 403 RegionError); MiniMax's code 2013 (`unknown
 * model 'gpt-…'`); and a model outside an OpenCode Go plan (`Model gpt-… isn't included in
 * OpenCode Go`, also through the CC Switch proxy).
 */
export const MODEL_UNAVAILABLE =
  /Invalid model name passed in model=|not_found_error[^}]{0,80}"model: |model_not_found|The model `[^`]+` does not exist|\bThis model is not available in your country\b|\bunknown model '[^'\n]+'|\bModel \S+ isn['’]t included in\b/iu
/**
 * The agent's CLI could not connect to its provider's API: Claude Code's `Unable to connect to
 * API (<code>)`, its `Connection refused — … (ECONNREFUSED)`, or OpenCode's
 * `Cannot connect to API: <code>: …` for a TLS failure, a refusal, a reset or a timeout (2.x words
 * a refusal `ECONNREFUSED: Unable to connect. Is the computer able to access the url?`, or
 * `ConnectionRefused: …` with the same words), which the
 * computer's own network, proxy, VPN or base URL causes. Codex says `workspace routing
 * discovery timed out` when ChatGPT does not answer it in time. DeepSeek Harness says
 * `DeepSeek Messages transport failed` when a request fails without an answer from the API.
 */
export const PROVIDER_UNREACHABLE =
  /\b(?:(?:Unable to connect to API \(|Cannot connect to API: )(?:EPROTO|ECONNREFUSED|ECONNRESET|ETIMEDOUT)|API Error: Connection refused\b[^\n]{0,200}\(ECONNREFUSED|(?:ECONNREFUSED|ConnectionRefused|Cannot connect to API): Unable to connect\. Is the computer able|workspace routing discovery timed out|DeepSeek Messages transport failed)\b/u
/**
 * Codex could not look up the ChatGPT account before the turn. It drops the reason: ChatGPT may
 * be unreachable or may have refused the request, so this is neither PROVIDER_UNREACHABLE nor a
 * sign-in to renew.
 */
export const CODEX_ACCOUNT_UNCHECKED = /\bworkspace routing discovery failed\b/u
const CLI_CODE = String.raw`(?:EINVAL|ENOENT|EACCES|UNKNOWN)\b`
const CLI_FILE = String.raw`[\\/](?:codex|claude)(?:\.exe)? ${CLI_CODE}`
const CLI_BY_NAME = String.raw`\bMissing optional dependency @openai/codex-|\bClaude Code native binary\b`

/**
 * Node's refusal to start the agent's CLI: missing, not executable, not a program (npm's
 * placeholder claude.exe before its postinstall ran, which Windows reports as UNKNOWN), or a
 * Windows .cmd spawned without a shell. Node names the path when it has one, npm's `codex`
 * wrapper names the platform package it cannot find, and the Claude Agent SDK checks the file
 * before it spawns; another program an agent spawns is not its CLI.
 */
export const AGENT_CLI_UNSTARTABLE = new RegExp(
  String.raw`\bspawn (?:${CLI_CODE}|[^\n]{0,500}${CLI_FILE})|${CLI_BY_NAME}`,
  'u',
)
/** The same without the folders of the path, which are the user's. */
const CLI_UNSTARTABLE_WORDS = new RegExp(
  String.raw`\bspawn (?:${CLI_CODE}|(?=[^\n]{0,500}${CLI_FILE}))|${CLI_FILE}(?<=\bspawn [^\n]{0,520})|${CLI_BY_NAME}`,
  'u',
)

/**
 * Claude Code giving up after three compactions that refilled at once. Its own advice names
 * CLAUDE_CODE_AUTO_COMPACT_WINDOW, which the backend sets and the user cannot.
 */
export const COMPACTION_THRASH = /\bAutocompact is thrashing\b/u
/**
 * OpenCode 2.x's `opencode acp` when the server it starts first exits before it is ready. Its
 * stderr, the real cause, is dropped; the usual one is several OpenCode processes on one data
 * directory racing its database migration on their first start after an update, which a
 * resend gets past. Unlike a CLI that cannot start, the install is not broken, so this is not
 * a lasting setup failure.
 */
export const OPENCODE_START_COLLISION = /\bStandalone server exited before reporting readiness\b/u

export const DISK_FULL = /\bENOSPC\b|no space left on device/iu

/** Prefix authored by the runtime's own MCP-bridge startup check (acp-shim.mjs). */
export const NUPHOS_TOOLS_START_PREFIX = 'The Nuphos tools could not start:'

/** claude-agent-acp's plain "Session not found", which the ACP SDK relays under -32603. */
export const SESSION_NOT_FOUND = /(?:^|\n)> Session not found$/u

/**
 * The provider's own 429, in the form each adapter reports it: Claude Code's `API Error: <status>`
 * and Codex's last retry status. Anchored, because a notice that merely quotes a 429 — an MCP
 * server's upstream failure, a count — is a failure of the turn's work, not a refusal to run it.
 */
export const PROVIDER_RATE_LIMIT = /^(?:API Error: 429\b|exceeded retry limit, last status: 429\b)/u

/**
 * The provider's 403 for a plan that has ended (OpenCode Go: `The OpenCode Go subscription for this
 * API key's workspace has ended.`). Only its owner renewing the plan helps, so it is neither a usage
 * limit the queue waits out nor a sign-in; it is told apart here, for Error Tracking alone.
 */
export const PROVIDER_SUBSCRIPTION_ENDED =
  /^The [^\n]{0,80}? subscription for [^\n]{0,200}? has ended\b/u

/**
 * No usage left: the provider answered HTTP 402 (Grok Build: `usage balance exhausted`), or Grok
 * Build's 429 for a spent free allowance. Only credits or a reset fix it, so it is a product
 * state, not a transport failure or a passing throttle.
 */
export const PROVIDER_USAGE_SPENT =
  /\(status (?:402 Payment Required\)|429 Too Many Requests\): subscription:free-usage-exhausted): ?([^\n]*)/u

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
 * (`turn failed: Insufficient Balance`), and an API account out of credit or quota (Claude Code's
 * `Credit balance is too low`, Codex's `Quota exceeded.`).
 */
const CREDITS_EXHAUSTED =
  /^(?:Your workspace is out of credits|(?:API Error: 400 )?You have reached your specified (?:[\w-]+ )?API usage limits|(?:turn failed: )?Insufficient Balance|Quota exceeded\. Check your plan and billing details|Credit balance is too low|(?:The model provider refused the request: )?(?:Free usage exceeded|This request requires more credits|Prompt tokens limit exceeded))\b/u

/**
 * Claude Code signed in with a Claude subscription it can no longer use (plan ended, payment past
 * due), kept apart like CREDITS_EXHAUSTED. Adapters that send it also add `errorKind` on a `> `
 * line, read first; the wording is the fallback.
 */
export const CLAUDE_SUBSCRIPTION_INACTIVE = /^Claude Code can['’]t use your Claude subscription\b/u
export const SUBSCRIPTION_INACTIVE_KIND = /(?:^|\n)> \{[^\n]*"errorKind":"oauth_org_not_allowed"/u

/** Codex's API key, project or organization at its configured spend limit. */
const CODEX_SPEND_LIMIT = /^Your API (?:key|project|organization) has reached its spend limit\b/u

export const isAuthNotice = (n: string) =>
  CLAUDE_AUTH_FAILED.test(n) || CLAUDE_SUBSCRIPTION_INACTIVE.test(n)
export const isUsageLimitNotice = (n: string) =>
  CLAUDE_USAGE_LIMIT.test(n) || CREDITS_EXHAUSTED.test(n) || CODEX_SPEND_LIMIT.test(n)
export const isProductStateNotice = (n: string) => isUsageLimitNotice(n) || isAuthNotice(n)

/**
 * The provider throttled or could not serve the request: HTTP 429, a rate limit, or an overload
 * (Anthropic's `overloaded_error`, 529). It clears on its own, so it is not a fault of ours. Only
 * errors from outside the backend count. Agent turn sites apply it; `logError` does not, so
 * other integrations' throttles keep their severity.
 */
export const PROVIDER_THROTTLED = [
  /\b(?:status|HTTP|API Error:?)\s*(?:429|529)\b/iu,
  /\b429 Too Many Requests\b/iu,
  /\brate[_ -]?limit(?:ed|_error| exceeded| reached)?\b/iu,
  /\boverloaded_error\b/iu,
  // A runtime relaying the provider's bare status: OpenCode's `turn failed: 429: {…}`, a gateway's
  // `The model provider refused the request: 429: {…}`.
  /\b(?:turn failed|refused the request): 429\b/u,
]

/**
 * The model provider itself refused the turn, told by how the runtime relays it rather than by
 * each provider's wording: a provider-scoped `errorName` on a `> ` detail line (`provider.quota`),
 * or the provider's own 402, 403 or 503 status, which mean the account, plan or availability.
 * Other 4xx stay reported: a 400, 404 or 422 often means the request we built was malformed. The
 * shim's `The model provider refused the request:` prefix alone is not enough, since it also wraps
 * transport and runtime failures; only the busy wording without a status is matched with it.
 * Two limits carry none of these: Ollama's `you (<account>) have reached your weekly usage limit`
 * (or its session one) and a key's `monthly spend cap`, without the word `key`: a value after it
 * reads as a secret. The user's provider account or plan decides it, not our code.
 */
export const PROVIDER_REFUSED = [
  /^> \{[^\n]*"errorName":"provider\.[\w.-]+"/mu,
  /\b(?:turn failed|refused the request|API error): (?:402|403|503)\b/iu,
  /^Internal error: The model provider refused the request: The service is busy right now\b/mu,
  /\bhave reached your (?:session|hourly|daily|weekly|monthly) usage limit\b/u,
  /\bmonthly spend cap on this API\b/u,
]

/**
 * A provider's rejection that names no status or reason, as OpenCode relays it once it will not
 * retry. Not in PROVIDER_REFUSED: it may be a request we built wrong, so it stays reported.
 */
export const PROVIDER_REJECTED = /^request rejected by model provider$/iu

/** The runtime's titles that are read, and its code beside any title. */
const TITLED =
  /^\*\*(?:Internal Error|Agent Output)\*\*|(?<=^\*\*[^*\n]{1,40}\*\* )\(code: -?\d+\)$/u
/** What the runtime and the adapters put around a failure's own words. */
const WRAPPING =
  /^(?:JSON-RPC error -32603: )?Internal error(?::|$)|^_The agent did not return any error details\.[^\n]*_$/u
/** The two kinds read on a `> ` detail line. */
const DETAIL = /(?:^> \{)|"errorKind":"oauth_org_not_allowed"|"errorName":"provider\.[\w.-]+"/u
/** ACP's own refusals, and what tells a stopped turn from one that ran out of time. */
const PLAIN =
  /Authentication required|Resource not found|no model output for \d+s|no turn progress/iu
const STOPPED = /cancelled|timed out|timeout/iu
const [, ...REFUSED_BY_WORDS] = PROVIDER_REFUSED
/** Each of these, wherever it is in the text. */
const ANYWHERE = [
  ...[CONTEXT_TOO_LONG, MODEL_UNAVAILABLE, PROVIDER_UNREACHABLE, CODEX_ACCOUNT_UNCHECKED],
  ...[CLI_UNSTARTABLE_WORDS, COMPACTION_THRASH, OPENCODE_START_COLLISION, DISK_FULL],
  ...[SESSION_NOT_FOUND, PROVIDER_USAGE_SPENT, TITLED, WRAPPING, DETAIL, PLAIN, STOPPED],
  ...[...PROVIDER_THROTTLED, ...REFUSED_BY_WORDS, new RegExp(NUPHOS_TOOLS_START_PREFIX, 'u')],
].map(({ source, flags }) => new RegExp(source, [...new Set(`${flags}gm`)].join('')))
/** What can stand before the notice in its line. */
const LEAD =
  /^(?:> )?(?:Internal error: )?(?:.* automatic compaction failed: )?(?:Error running remote compact task: )?/u
/** What a notice is told by at its start. */
const OPENINGS = [PROVIDER_RATE_LIMIT, PROVIDER_REJECTED, PROVIDER_SUBSCRIPTION_ENDED]

const COMPACTION_FAILED = 'automatic compaction failed: '
/** What a notice told by words further on has before them: a model's name, or anything at all. */
const BEFORE_NOTICE = /^.*?(?=\bPlease run \/login\b| requires usage credits\.)/u

/** What of a line is read: all of a product state's own notice, for its reset time and its link. */
function readOf(line: string): [start: number, end: number] {
  const lead = LEAD.exec(line)?.[0] ?? ''
  const notice = line.slice(lead.length)
  const from = Math.max(0, lead.lastIndexOf(COMPACTION_FAILED))

  if (isProductStateNotice(notice)) {
    const before = BEFORE_NOTICE.exec(notice)?.[0] ?? ''

    return [
      before && !isProductStateNotice(before) ? lead.length + before.length : from,
      line.length,
    ]
  }
  const opening = OPENINGS.map((pattern) => pattern.exec(notice)?.[0].length).find(Boolean)

  return opening ? [from, lead.length + opening] : [0, 0]
}

const inWord = (text: string, at: number) =>
  /[\w-]/.test(text.charAt(at - 1)) && /[\w-]/.test(text.charAt(at))

/** Where `text` holds words the backend reads, in order. */
function readSpans(text: string): [start: number, end: number][] {
  const spans: [number, number][] = []
  let start = 0

  for (const line of text.split('\n')) {
    const [from, to] = readOf(line)

    spans.push([start + from, start + to])
    start += line.length + 1
  }
  for (const pattern of ANYWHERE) {
    let read = 0

    for (const { 0: words, index } of text.matchAll(pattern)) {
      let [from, to] = [index, index + words.length]

      if (to <= read) continue
      // To the ends of the words it starts and stops in, so nothing sealed touches them.
      while (from > read && inWord(text, from)) from--
      while (inWord(text, to)) to++
      spans.push([from, to])
      read = to
    }
  }

  return spans.filter(([from, to]) => to > from).sort(([a], [b]) => a - b)
}

const WORDS = /[\p{L}\p{N}_-](?:.*[\p{L}\p{N}_-])?/su

/**
 * `text` with everything but the words above as `change` gives it, one stretch at a time. The
 * spaces and marks around a stretch stay, so what `change` gives never touches a word.
 */
export function aroundFailureWords(text: string, change: (words: string) => string): string {
  const between = (from: number, to: number) =>
    text
      .slice(from, to)
      .replace(WORDS, (words) => (/[\p{L}\p{N}]/u.test(words) ? change(words) : words))
  let shown = ''
  let done = 0

  for (const [from, to] of readSpans(text)) {
    if (to <= done) continue
    shown += between(done, from) + text.slice(Math.max(done, from), to)
    done = to
  }

  return shown + between(done, text.length)
}
