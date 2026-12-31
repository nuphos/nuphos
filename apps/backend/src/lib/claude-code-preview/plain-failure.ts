import { AppError } from '@/lib/errors'

import { runtimeProductStateMessage, turnFailureCause } from './openab-acp-errors'

export const CONTEXT_TOO_LONG_MESSAGE =
  'This conversation is too long for the model. Start a new Task, or switch to a model with a larger context.'
export const HISTORY_STARTED_OVER_MESSAGE =
  'This conversation grew too long for the model. Your next message continues from its recent history. If this happens again, send a shorter message or switch to a model with a larger context.'
export const MODEL_UNAVAILABLE_MESSAGE =
  "This model isn't available through the agent's current API endpoint or key. Pick another model, or check the endpoint's model list."
export const PROVIDER_UNREACHABLE_MESSAGE =
  "This computer couldn't reach the model provider's API. Check its network, proxy, VPN or API base URL, or switch to another computer if you have one, then resend your message."
export const AGENT_CLI_UNSTARTABLE_MESSAGE =
  "This runtime couldn't start on its computer. Switch this Bot to another runtime, or reinstall it there from its official installer, then resend your message."
export const COMPACTION_THRASH_MESSAGE =
  'The agent stopped because its context kept filling up again right after being summarized, usually because of very large files or tool results. Ask it to read them in smaller parts, or start a new Task.'
const CODEX_ACCOUNT_UNCHECKED_MESSAGE =
  "Codex couldn't check your ChatGPT account. Resend your message. If it keeps failing, check this computer's network, proxy or VPN, and whether Codex works there on its own."
const OPENCODE_START_COLLISION_MESSAGE =
  "OpenCode couldn't start, usually because several OpenCode sessions on this computer started at once and collided while preparing its local data. Resend your message; it usually works the second time. If it keeps failing, update OpenCode on that computer or switch this Bot to another runtime."

/**
 * How each provider words a prompt over its model's context, through any adapter. DeepSeek
 * caps a request's text at 8 MB, which a long conversation can reach before its token limit, and
 * the agent's CLI gives up when even compacting the history would not fit.
 */
const CONTEXT_TOO_LONG =
  /context_length_exceeded|exceeds? the (?:model(?:['’]s)? )?context (?:limit|length|window)|maximum context length|prompt is too long|out of room in the model['’]s context window|total text input size exceeds|too large to compact/iu
/** The agent's CLI giving up on compaction: its session cannot take another prompt. */
const HISTORY_BEYOND_COMPACTION = /too large to compact/iu
/**
 * How providers and proxies word a model they do not serve: LiteLLM, Anthropic, OpenAI;
 * OpenCode Go's region block (`This model is not available in your country`, relayed by
 * OpenCode with no status and by Codex as a 403 RegionError); MiniMax's code 2013 (`unknown
 * model 'gpt-…'`); and a model outside an OpenCode Go plan (`Model gpt-… isn't included in
 * OpenCode Go`, also through the CC Switch proxy).
 */
const MODEL_UNAVAILABLE =
  /Invalid model name passed in model=|not_found_error[^}]*"model: |model_not_found|The model `[^`]+` does not exist|\bThis model is not available in your country\b|\bunknown model '[^'\n]+'|\bModel \S+ isn['’]t included in\b/iu
/**
 * The agent's CLI could not connect to its provider's API: Claude Code's `Unable to connect to
 * API (<code>)`, its `Connection refused — … (ECONNREFUSED)`, or OpenCode's
 * `Cannot connect to API: <code>: …` for a TLS failure, a refusal, a reset or a timeout, which the
 * computer's own network, proxy, VPN or base URL causes. Codex says `workspace routing
 * discovery timed out` when ChatGPT does not answer it in time.
 */
const PROVIDER_UNREACHABLE =
  /\b(?:(?:Unable to connect to API \(|Cannot connect to API: )(?:EPROTO|ECONNREFUSED|ECONNRESET|ETIMEDOUT)|API Error: Connection refused\b[^\n]*\(ECONNREFUSED|workspace routing discovery timed out)\b/u
/**
 * Codex could not look up the ChatGPT account before the turn. It drops the reason: ChatGPT may
 * be unreachable or may have refused the request, so this is neither PROVIDER_UNREACHABLE nor a
 * sign-in to renew.
 */
const CODEX_ACCOUNT_UNCHECKED = /\bworkspace routing discovery failed\b/u
/**
 * Node's refusal to start the agent's CLI: missing, not executable, not a program (npm's
 * placeholder claude.exe before its postinstall ran, which Windows reports as UNKNOWN), or a
 * Windows .cmd spawned without a shell. Node names the path when it has one, npm's `codex`
 * wrapper names the platform package it cannot find, and the Claude Agent SDK checks the file
 * before it spawns; another program an agent spawns is not its CLI.
 */
const AGENT_CLI_UNSTARTABLE =
  /\bspawn (?:[^\n]*[\\/](?:codex|claude)(?:\.exe)? )?(?:EINVAL|ENOENT|EACCES|UNKNOWN)\b|\bMissing optional dependency @openai\/codex-|\bClaude Code native binary\b/u
/**
 * Claude Code giving up after three compactions that refilled at once. Its own advice names
 * CLAUDE_CODE_AUTO_COMPACT_WINDOW, which the backend sets and the user cannot.
 */
const COMPACTION_THRASH = /\bAutocompact is thrashing\b/u
/**
 * OpenCode 2.x's `opencode acp` when the server it starts first exits before it is ready. Its
 * stderr, the real cause, is dropped; the usual one is several OpenCode processes on one data
 * directory racing its database migration on their first start after an update, which a
 * resend gets past. Unlike a CLI that cannot start, the install is not broken, so this is not
 * a lasting setup failure.
 */
const OPENCODE_START_COLLISION = /\bStandalone server exited before reporting readiness\b/u

/** The sentence for each failure the user's own setup caused. */
export const USER_SETUP_MESSAGE = {
  context_too_long: CONTEXT_TOO_LONG_MESSAGE,
  model_unavailable: MODEL_UNAVAILABLE_MESSAGE,
  agent_cli_unstartable: AGENT_CLI_UNSTARTABLE_MESSAGE,
  provider_unreachable: PROVIDER_UNREACHABLE_MESSAGE,
}

const said = (error: unknown, pattern: RegExp) => {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if (pattern.test(cause.message)) return true

  return false
}

/** Either way Codex's lookup of the ChatGPT account's workspace fails. */
export const codexAccountLookupFailed = (error: unknown) =>
  said(error, /\bworkspace routing discovery (?:failed|timed out)\b/u)

export const historyBeyondCompaction = (error: unknown) => said(error, HISTORY_BEYOND_COMPACTION)

/**
 * A failure the user's own setup caused: a conversation too long for the model, a model the
 * endpoint does not serve, an agent CLI that cannot start, or a computer that cannot reach
 * the model API.
 */
export function userSetupFailure(error: unknown): keyof typeof USER_SETUP_MESSAGE | undefined {
  if (said(error, CONTEXT_TOO_LONG)) return 'context_too_long'
  if (said(error, MODEL_UNAVAILABLE)) return 'model_unavailable'
  if (said(error, AGENT_CLI_UNSTARTABLE)) return 'agent_cli_unstartable'
  if (said(error, PROVIDER_UNREACHABLE)) return 'provider_unreachable'

  return undefined
}

/**
 * The sentence for a failure only the user can resolve, whichever agent hit it, or undefined.
 * The provider's own text stays in the logs.
 */
export function plainTurnFailure(error: unknown): string | undefined {
  if (historyBeyondCompaction(error)) return HISTORY_STARTED_OVER_MESSAGE
  const setup = userSetupFailure(error)

  if (setup) return USER_SETUP_MESSAGE[setup]
  if (said(error, COMPACTION_THRASH)) return COMPACTION_THRASH_MESSAGE
  if (said(error, OPENCODE_START_COLLISION)) return OPENCODE_START_COLLISION_MESSAGE
  if (said(error, CODEX_ACCOUNT_UNCHECKED)) return CODEX_ACCOUNT_UNCHECKED_MESSAGE

  // attachmentFailure's message already names the file and what to change.
  return error instanceof AppError && error.code === 'attachment_failed'
    ? error.message
    : runtimeProductStateMessage(error)
}

/** The known cause that ended a turn; `cli` is the agent's CLI failing to start. */
export function interruptedTurnCause(error: unknown) {
  return userSetupFailure(error) === 'agent_cli_unstartable' ? 'cli' : turnFailureCause(error)
}
