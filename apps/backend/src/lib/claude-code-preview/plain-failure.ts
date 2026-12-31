import { AppError } from '@/lib/errors'

import {
  AGENT_CLI_UNSTARTABLE,
  CODEX_ACCOUNT_UNCHECKED,
  COMPACTION_THRASH,
  CONTEXT_TOO_LONG,
  HISTORY_BEYOND_COMPACTION,
  MODEL_UNAVAILABLE,
  OPENCODE_START_COLLISION,
  PROVIDER_UNREACHABLE,
} from './failure-words'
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
