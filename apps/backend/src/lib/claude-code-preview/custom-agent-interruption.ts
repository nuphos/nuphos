import { OpenAbRpcError, adapterError, isRuntimeAuthRequired } from './openab-acp-errors'
import { plainTurnFailure } from './plain-failure'
import { runtimeFailure } from './runtime-failure'
import type { PreviewTurnInterruption } from './preview-transcript'

export const CUSTOM_AGENT_HOME_HINT =
  'Each conversation gives a Custom ACP program its own HOME. To reuse its sign-in or settings, point it to its config folder in the runtime’s Environment.'

/**
 * The words of a failure only the program can explain: not one Nuphos already explains, such as a
 * full disk or a spent account.
 */
function programWords(error: unknown): string | undefined {
  if (!(error instanceof OpenAbRpcError) || runtimeFailure(error)) return undefined
  if (!isRuntimeAuthRequired(error) && (error.code !== -32603 || plainTurnFailure(error)))
    return undefined

  // Without openab's `**Internal Error** (code: N)` display wrapper.
  return adapterError(error)?.message ?? error.message
}

/**
 * A custom agent is the owner's own program, so only its words say what to fix. They replace the
 * sentences that would say nothing, or to sign in where this conversation cannot see it.
 */
export function customAgentInterruption(error: unknown): PreviewTurnInterruption | undefined {
  const said = programWords(error)

  return said ? { reason: 'error', message: `${said}\n${CUSTOM_AGENT_HOME_HINT}` } : undefined
}

/** Adds those words to a runtime's recorded outcome as `error.said`, for a Bot chat to show. */
export function withProgramWords(outcome: unknown): unknown {
  const { error } = (outcome ?? {}) as { error?: { code?: unknown; message?: unknown } | null }

  if (typeof error?.message !== 'string') return outcome
  const said = programWords(new OpenAbRpcError(error.message, Number(error.code)))

  return said ? { ...(outcome as object), error: { ...error, said } } : outcome
}
