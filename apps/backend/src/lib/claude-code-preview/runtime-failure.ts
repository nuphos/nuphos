import { OpenAbRpcError } from './openab-acp-errors'

export const RUNTIME_DISK_FULL_CODE = 'runtime_disk_full'
export const RUNTIME_INTERNAL_ERROR_CODE = 'runtime_internal_error'
export const MESSAGE_TOO_LARGE_CODE = 'message_too_large'
export const RUNTIME_NUPHOS_TOOLS_FAILED_CODE = 'runtime_nuphos_tools_failed'

const RUNTIME_FAILURES = {
  [RUNTIME_DISK_FULL_CODE]:
    'The computer this Bot or Task runs on is out of disk space, so this turn could not run. Ask someone who can use that computer to free space, or switch to another runtime, then resend your message.',
  [RUNTIME_INTERNAL_ERROR_CODE]:
    'The agent failed without saying why. Resend your message; if it keeps happening, check the runtime’s logs or switch this conversation to another runtime.',
  [MESSAGE_TOO_LARGE_CODE]:
    'This message is too long to send to the agent: one turn carries at most about 1 MB of text. Shorten it, or attach the text as a file, then send it again.',
} as const

export type RuntimeFailure = {
  code:
    | keyof typeof RUNTIME_FAILURES
    | 'runtime_agent_output'
    | typeof RUNTIME_NUPHOS_TOOLS_FAILED_CODE
  message: string
}

const DISK_FULL = /\bENOSPC\b|no space left on device/iu
/** The runtime gateway's refusal of a prompt over its 1 MiB frame cap: resending it is refused again. */
const PROMPT_TOO_LARGE = /^Frame too large: \d+ exceeds the \d+-byte limit for `session\/prompt`/u
/** The shapes an adapter's -32603 takes on its way here when it carries no cause at all. */
const BARE_INTERNAL_ERROR =
  /^(?:JSON-RPC error -32603: Internal error|(?:\*\*Internal Error\*\* \(code: -32603\)\n)?Internal error(?:\n\n_The agent did not return any error details\.[^\n]*_)?)$/u
/** Prefix authored by the runtime's own MCP-bridge startup check (acp-shim.mjs). */
const NUPHOS_TOOLS_START_PREFIX = 'The Nuphos tools could not start:'
const ACP_WRAPPED = /^\*\*[^*\n]+\*\* \(code: -?\d+\)\n([\s\S]*)/u

function nuphosToolsStartMessage(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (!(cause instanceof OpenAbRpcError)) continue
    for (const candidate of [
      cause.adapter?.message,
      ACP_WRAPPED.exec(cause.message)?.[1],
      cause.message,
    ]) {
      const trimmed = candidate?.trim()

      if (trimmed?.startsWith(NUPHOS_TOOLS_START_PREFIX)) return trimmed
    }
  }

  return undefined
}

function runtimeFailureCode(error: unknown): keyof typeof RUNTIME_FAILURES | undefined {
  const messages = typeof error === 'string' ? [error] : []

  for (let cause = error; cause instanceof Error; cause = cause.cause) messages.push(cause.message)
  if (messages.some((message) => DISK_FULL.test(message))) return RUNTIME_DISK_FULL_CODE
  if (error instanceof OpenAbRpcError && PROMPT_TOO_LARGE.test(error.message)) {
    return MESSAGE_TOO_LARGE_CODE
  }
  if (error instanceof OpenAbRpcError && BARE_INTERNAL_ERROR.test(error.message.trim())) {
    return RUNTIME_INTERNAL_ERROR_CODE
  }

  return undefined
}

/**
 * A runtime failure with a deterministic cause (an errno, or no cause at all) and a next
 * step, or undefined. Prose such as a process-death notice is the adapter's to word.
 */
export function runtimeFailure(error: unknown): RuntimeFailure | undefined {
  if (error instanceof OpenAbRpcError && error.message.startsWith('**Agent Output**\n')) {
    return {
      code: 'runtime_agent_output',
      message: error.message.slice('**Agent Output**\n'.length),
    }
  }
  const toolsStart = nuphosToolsStartMessage(error)

  if (toolsStart) {
    return {
      code: RUNTIME_NUPHOS_TOOLS_FAILED_CODE,
      message: toolsStart,
    }
  }

  const code = runtimeFailureCode(error)

  return code ? { code, message: RUNTIME_FAILURES[code] } : undefined
}
