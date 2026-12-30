import { OpenAbRpcError, adapterError, isRuntimeAuthRequired } from './openab-acp-errors'
import { plainTurnFailure } from './plain-failure'
import type { PreviewTurnInterruption } from './preview-transcript'

export const CUSTOM_AGENT_HOME_HINT =
  'Each conversation gives a Custom ACP program its own HOME. To reuse its sign-in or settings, point it to its config folder in the runtime’s Environment.'

/**
 * A custom agent is the owner's own program, so only its words say what to fix. They replace the
 * sentences that would say nothing, or to sign in where this conversation cannot see it.
 */
export function customAgentInterruption(error: unknown): PreviewTurnInterruption | undefined {
  if (!(error instanceof OpenAbRpcError)) return undefined
  if (!isRuntimeAuthRequired(error) && (error.code !== -32603 || plainTurnFailure(error)))
    return undefined

  // The program's words, without openab's `**Internal Error** (code: N)` display wrapper.
  const said = adapterError(error)?.message ?? error.message

  return { reason: 'error', message: `${said}\n${CUSTOM_AGENT_HOME_HINT}` }
}
